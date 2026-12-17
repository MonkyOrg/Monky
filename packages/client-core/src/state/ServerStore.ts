import { ChannelSummary, DEFAULT_PERMISSIONS, Permission, Role, ServerDetails, SlashCommand, TurnAvailability, UserRoleSummary, UserSummary, VoiceRestrictions, hasPermission, type AttachmentStorageInfo, type ServerSettingsUpdatedPayload, type ServerSoundPack } from '@monky/shared';
import type { ChannelCategory } from '@monky/shared';
import { getChannelPermissions, hasChannelPermission, resolveLegacyMemberPermissions, resolveMemberPermissions, resolveRoleDenyMemberPermissions, resolveChannelPermissions, roleModelFor, withVoicePresence, channelTreeRoot, type ChannelAccessRules, type ChannelTreeRootItem, type RoleModel } from '@monky/shared';
import { silentLogger, type CoreLogger } from '../log';
import { memoryStorage, type KeyValueStorage, type ServerStoreEvents } from './events';
import type { EventChannel } from '../events/EventBus';

export interface ServerStoreOptions {
  bus: EventChannel<ServerStoreEvents>;
  /** Where per-account view state (folded categories) is kept. */
  storage?: KeyValueStorage;
  log?: CoreLogger;
}

export class ServerStore {
  /**
   * Where change notifications go. Only the server being looked at points at
   * the app-wide bus; the others hold a silent one so their updates stay
   * invisible until the user switches to them (#400).
   */
  public bus: EventChannel<ServerStoreEvents>;
  private readonly storage: KeyValueStorage;
  private readonly log: CoreLogger;
  public serverDetails: ServerDetails | null = null;
  public currentUser: UserSummary | null = null;
  public voiceRestrictions: VoiceRestrictions = { serverMuted: false, serverDeafened: false, permissionMuted: false };
  public activeTextChannelId: string | null = null;
  public roles: Role[] = [];
  public userRoles: UserRoleSummary[] = [];
  public ownerId: string | null = null;
  public myPermissions: number = 0;
  public communityEventsEnabled: boolean | null = null;
  // Everyone who has ever connected (keyed by userId), so offline users remain
  // mentionable in chat (#14). Kept separate from the live members list.
  public knownMembers: Map<string, UserSummary> = new Map();
  /** Slash commands registered by online bots (#569). */
  public slashCommands: SlashCommand[] = [];
  /**
   * The voice room this connection is in. VIEW_CHANNEL only gates finding a
   * room and joining it alone, so the room stays visible while inside it.
   */
  public connectedVoiceChannelId: () => string | null = () => null;

  constructor(options: ServerStoreOptions) {
    this.bus = options.bus;
    this.storage = options.storage ?? memoryStorage();
    this.log = options.log ?? silentLogger;
  }

  public setServerDetails(details: ServerDetails, currentUser: UserSummary): void {
    this.log.info('SERVER_HOST', `Server details received: "${details.name}"`, {
      channels: details.channels.length,
      members: details.members.length,
      turnEnabled: details.turnEnabled,
    });
    // The server sends one entry per live connection (#309). The member list is
    // per person, so it holds a collapsed copy — the untouched original still
    // feeds the per-session voice lists.
    this.serverDetails = { ...details, members: ServerStore.dedupeMembers(details.members) };
    this.currentUser = currentUser;
    this.roles = details.roles ?? [];
    this.userRoles = details.userRoles ?? [];
    this.ownerId = details.ownerId ?? null;
    this.myPermissions = details.myPermissions ?? 0;

    // Seed the known-members map from the persisted list (falling back to the
    // live members), then make sure the live members and self are present.
    this.knownMembers = new Map();
    const seed = details.knownMembers && details.knownMembers.length > 0 ? details.knownMembers : details.members;
    for (const m of seed) this.knownMembers.set(m.id, m);
    for (const m of details.members) this.rememberMember(m);
    this.rememberMember(currentUser);

    // Set active text channel if not set
    const textChannels = details.channels.filter((c) => c.type === 'TEXT');
    if (textChannels.length > 0 && !this.activeTextChannelId) {
      this.activeTextChannelId = textChannels[0].id;
    }
    this.bus.emit('server.updated');
  }

  /** Keeps the oldest connection of each person, so the list has one row each (#309). */
  private static dedupeMembers(members: UserSummary[]): UserSummary[] {
    const byUser = new Map<string, UserSummary>();
    for (const member of members) {
      const existing = byUser.get(member.id);
      if (!existing || (member.connectedAt || 0) < (existing.connectedAt || 0)) {
        byUser.set(member.id, member);
      }
    }
    return Array.from(byUser.values());
  }

  /** Upserts a user into the persistent known-members map. */
  private rememberMember(user: UserSummary): void {
    const existing = this.knownMembers.get(user.id);
    // Prefer the most informative record: an online summary should not be
    // overwritten by a stale offline one, but nickname/avatar updates apply.
    if (!existing || user.status !== 'DISCONNECTED' || existing.status === 'DISCONNECTED') {
      this.knownMembers.set(user.id, user);
    }
  }

  /**
   * Includes offline members, but only readers of the selected channel.
   * Orders online members first, then alphabetically, excluding self. Bots are
   * never mentionable: "@Lucas Bot" mentions a member called Lucas.
   */
  public getMentionableUsers(channelId: string): UserSummary[] {
    const list = Array.from(this.knownMembers.values()).filter((user) =>
      !user.isBot && user.id !== this.currentUser?.id && this.canUserReadChannel(user.id, channelId));
    return list.sort((a, b) => {
      const aOnline = a.status !== 'DISCONNECTED' ? 0 : 1;
      const bOnline = b.status !== 'DISCONNECTED' ? 0 : 1;
      if (aOnline !== bOnline) return aOnline - bOnline;
      return a.nickname.localeCompare(b.nickname);
    });
  }

  public canUserReadChannel(userId: string, channelId: string): boolean {
    const channel = this.getChannel(channelId);
    if (!channel || (channel.type !== 'TEXT' && channel.type !== 'VOICE')) return false;
    const permissions = this.getUserChannelPermissions(userId, channelId);
    return hasPermission(permissions, Permission.VIEW_CHANNEL) && hasPermission(permissions, Permission.READ_MESSAGES);
  }

  /** Updates commands from a COMMANDS_LIST_RESPONSE message (#569). */
  public setSlashCommands(commands: SlashCommand[]): void {
    this.slashCommands = commands;
    this.bus.emit('server.commands_updated');
  }

  /** True when the id refers to this very connection, not just to this person (#309). */
  public isMySession(sessionId?: string): boolean {
    return !!sessionId && sessionId === this.currentUser?.sessionId;
  }

  /** All devices of this identity share the same server policy, even outside voice. */
  public updateVoiceRestrictions(userId: string, restrictions: VoiceRestrictions): void {
    if (!this.currentUser || userId !== this.currentUser.id) return;
    const { serverMuted, serverDeafened, permissionMuted = this.voiceRestrictions.permissionMuted ?? false } = restrictions;
    if (this.voiceRestrictions.serverMuted === serverMuted && this.voiceRestrictions.serverDeafened === serverDeafened &&
        this.voiceRestrictions.permissionMuted === permissionMuted) return;
    this.voiceRestrictions = { serverMuted, serverDeafened, permissionMuted };
    this.bus.emit('server.voice_restrictions_updated');
  }

  public setActiveTextChannel(channelId: string): void {
    this.activeTextChannelId = channelId;
    this.bus.emit('channel.selected', channelId);
  }

  public addChannel(channel: ChannelSummary): void {
    if (this.serverDetails) {
      this.serverDetails.channels.push(channel);
      this.sortChannels();
      this.bus.emit('server.updated');
    }
  }

  public setCategories(categories: ChannelCategory[]): void {
    if (!this.serverDetails) return;
    const sorted = [...categories].sort((a, b) => a.position - b.position || a.createdAt - b.createdAt);
    // Servers resend the list after any permission change; an identical copy must not redraw the sidebar.
    if (JSON.stringify(sorted) === JSON.stringify(this.serverDetails.categories ?? [])) return;
    this.serverDetails.categories = sorted;
    this.bus.emit('server.updated');
  }

  private categoryCollapseKey(): string | null {
    return this.serverDetails && this.currentUser
      ? `monky.categories.collapsed.${this.serverDetails.id}.${this.currentUser.id}` : null;
  }

  public isCategoryCollapsed(categoryId: string): boolean {
    const key = this.categoryCollapseKey();
    if (!key) return false;
    try {
      const stored: unknown = JSON.parse(this.storage.getItem(key) ?? '[]');
      return Array.isArray(stored) && stored.includes(categoryId);
    } catch { return false; }
  }

  /**
   * Only the sidebar shows which categories are collapsed, and it applies the
   * change itself: the rest of the app has nothing to redraw, nor anything to
   * ask the server for, when one folds (R-SHELL-11).
   */
  public toggleCategoryCollapsed(categoryId: string): void {
    const key = this.categoryCollapseKey();
    if (!key) return;
    try {
      const stored: unknown = JSON.parse(this.storage.getItem(key) ?? '[]');
      const ids = new Set<string>(Array.isArray(stored) ? stored.filter((id): id is string => typeof id === 'string') : []);
      if (ids.has(categoryId)) ids.delete(categoryId);
      else ids.add(categoryId);
      this.storage.setItem(key, JSON.stringify([...ids]));
    } catch {
      this.log.warn('SERVER_HOST', 'Could not persist category collapse state');
    }
  }

  public removeChannel(channelId: string): void {
    if (this.serverDetails) {
      this.serverDetails.channels = this.serverDetails.channels.filter((c) => c.id !== channelId);
      if (this.activeTextChannelId === channelId) {
        const textChannels = this.serverDetails.channels.filter((c) => c.type === 'TEXT');
        this.activeTextChannelId = textChannels.length > 0 ? textChannels[0].id : null;
      }
      this.bus.emit('server.updated');
    }
  }

  /** Applies an edit to a channel already in the list (#384). */
  public updateChannel(channel: ChannelSummary): void {
    if (!this.serverDetails) return;

    const index = this.serverDetails.channels.findIndex((c) => c.id === channel.id);
    if (index === -1) return;
    // Older servers resend every channel when a role changes; unchanged ones must not redraw the sidebar.
    if (JSON.stringify(this.serverDetails.channels[index]) === JSON.stringify(channel)) return;

    this.serverDetails.channels[index] = channel;
    this.sortChannels();
    this.bus.emit('server.updated');
  }

  /** Servers with `channel-tree-order` let loose channels sit anywhere among the categories. */
  public get hasChannelTreeOrder(): boolean {
    return !!this.serverDetails?.protocol?.features.includes('channel-tree-order');
  }

  /** Loose channels and categories as the sidebar shows them; older servers keep loose channels on top. */
  public getChannelTreeRoot(): ChannelTreeRootItem[] {
    return channelTreeRoot(this.serverDetails?.channels ?? [], this.serverDetails?.categories ?? [], !this.hasChannelTreeOrder);
  }

  /**
   * Applies a new channel order (#471).
   *
   * Only the positions of channels this client can see are sent, so anything
   * not mentioned is left where it is. Sorting here (rather than in the view)
   * keeps a single source of truth for the order: the list in the store is
   * always the list as it should be shown.
   */
  public applyChannelPositions(positions: Array<{ channelId: string; position: number }>): void {
    if (!this.serverDetails || positions.length === 0) return;

    const byId = new Map(positions.map((p) => [p.channelId, p.position]));
    let changed = false;
    for (const channel of this.serverDetails.channels) {
      const next = byId.get(channel.id);
      if (next !== undefined && next !== channel.position) {
        channel.position = next;
        changed = true;
      }
    }
    if (!changed) return;

    this.sortChannels();
    this.bus.emit('server.updated');
  }

  /**
   * Orders channels the way the server does: by position, falling back to
   * creation time so channels sharing a position keep a stable order (#471).
   */
  private sortChannels(): void {
    this.serverDetails?.channels.sort((a, b) => a.position - b.position || a.createdAt - b.createdAt);
  }

  public updateCurrentUser(user: UserSummary): void {
    // Profile updates arrive without connection fields, so ours are kept (#309).
    this.currentUser = {
      ...user,
      sessionId: user.sessionId ?? this.currentUser?.sessionId,
      connectedAt: user.connectedAt ?? this.currentUser?.connectedAt,
    };
    this.rememberMember(user);
    if (this.serverDetails) {
      const idx = this.serverDetails.members.findIndex((m) => m.id === user.id);
      if (idx >= 0) {
        this.serverDetails.members[idx] = user;
      }
    }
    this.bus.emit('user.updated', user);
  }

  public addMember(user: UserSummary): void {
    this.rememberMember(user);
    if (this.serverDetails) {
      const idx = this.serverDetails.members.findIndex((m) => m.id === user.id);
      if (idx >= 0) {
        this.serverDetails.members[idx] = user;
      } else {
        this.serverDetails.members.push(user);
      }
      this.bus.emit('server.members_updated', this.serverDetails.members);
    }
  }

  public removeMember(userId: string): void {
    if (this.serverDetails) {
      this.serverDetails.members = this.serverDetails.members.filter((m) => m.id !== userId);
      this.bus.emit('server.members_updated', this.serverDetails.members);
    }
  }

  public removeMemberCompletely(userId: string): void {
    this.knownMembers.delete(userId);
    this.removeMember(userId);
  }

  public updateMember(user: UserSummary): void {
    if (user.status === 'DISCONNECTED') {
      this.knownMembers.set(user.id, user);
      this.removeMember(user.id);
    } else {
      this.addMember(user);
    }
  }

  /**
   * Applies a SERVER_SETTINGS_UPDATED. Name and password always come; every
   * other setting only when the server sent it, so a server that does not know
   * a setting leaves the value from login untouched.
   */
  public applySettings(settings: ServerSettingsUpdatedPayload): void {
    const details = this.serverDetails;
    if (!details) return;
    details.name = settings.name;
    details.hasPassword = settings.hasPassword;
    if (settings.maxMessageLength !== undefined) details.maxMessageLength = settings.maxMessageLength;
    if (settings.afkChannelId !== undefined) details.afkChannelId = settings.afkChannelId;
    if (settings.afkTimeoutSeconds !== undefined) details.afkTimeoutSeconds = settings.afkTimeoutSeconds;
    if (settings.allowSoundboard !== undefined) details.allowSoundboard = settings.allowSoundboard;
    if (settings.iconUrl !== undefined) details.iconUrl = settings.iconUrl;
    if (settings.attachmentStorage !== undefined) details.attachmentStorage = settings.attachmentStorage;
    if (settings.maxUsers !== undefined) details.maxUsers = settings.maxUsers;
    if (settings.turnEnabled !== undefined) details.turnEnabled = settings.turnEnabled;
    if (settings.allowEveryoneMention !== undefined) details.allowEveryoneMention = settings.allowEveryoneMention;
    if (settings.allowMessageEdit !== undefined) details.allowMessageEdit = settings.allowMessageEdit;
    if (settings.messageDeleteUndoSeconds !== undefined) details.messageDeleteUndoSeconds = settings.messageDeleteUndoSeconds;
    if (settings.recentSoundCacheEnabled !== undefined) details.recentSoundCacheEnabled = settings.recentSoundCacheEnabled;
    if (settings.recentSoundCacheLimit !== undefined) details.recentSoundCacheLimit = settings.recentSoundCacheLimit;
    if (settings.dmRelayEnabled !== undefined) details.dmRelayEnabled = settings.dmRelayEnabled;
    if (settings.voiceMode !== undefined) details.voiceMode = settings.voiceMode;
    if (settings.showRoleBadgesToEveryone !== undefined) details.showRoleBadgesToEveryone = settings.showRoleBadgesToEveryone;
    this.bus.emit('server.updated');
    this.bus.emit('server.meta_updated', details);
  }

  /** The server's whole sound pack, after any change to it (server-sound-pack). */
  public setSoundPack(soundPack: ServerSoundPack): void {
    const details = this.serverDetails;
    if (!details) return;
    details.soundPack = soundPack;
    this.bus.emit('server.updated');
  }

  /** How much of its storage the server's files use now, as a file list or a removal reported it (server-files). */
  public setAttachmentStorage(storage: AttachmentStorageInfo): void {
    const details = this.serverDetails;
    if (!details) return;
    const previous = details.attachmentStorage;
    if (previous?.usedBytes === storage.usedBytes && previous.maxTotalBytes === storage.maxTotalBytes
      && previous.maxFileBytes === storage.maxFileBytes) return;
    details.attachmentStorage = storage;
    this.bus.emit('server.updated');
  }

  /**
   * Refreshes what the host can do about the relay (#438).
   *
   * Separate from `applySettings` because this is not a setting somebody
   * chose: it is the host reporting a capability that may have changed on its
   * own — switching the relay on installs coturn, and from then on the answer
   * from login is stale.
   */
  public setTurnAvailability(availability: TurnAvailability | undefined): void {
    if (!this.serverDetails || availability === undefined) return;
    this.log.info('SERVER_HOST', 'TURN availability updated', { availability });
    this.serverDetails.turnAvailability = availability;
    this.bus.emit('server.updated');
    this.bus.emit('server.meta_updated', this.serverDetails);
  }

  public updateRoles(roles: Role[], userRoles: UserRoleSummary[], everyonePermissions?: number): void {
    this.roles = roles;
    this.userRoles = userRoles;
    if (this.serverDetails) {
      if (everyonePermissions !== undefined) this.serverDetails.everyonePermissions = everyonePermissions;
      this.serverDetails.roles = roles;
      this.serverDetails.userRoles = userRoles;
    }
    this.recalculateMyPermissions();
    this.bus.emit('server.roles_updated');
    this.bus.emit('server.updated');
  }

  public getRole(roleId: string): Role | undefined {
    return this.roles.find((role) => role.id === roleId);
  }

  /**
   * The built-in Admin role, which every server has. It is a permission state
   * rather than a user-facing role, so it is hidden from role listings (#265).
   */
  public getAdminRole(): Role | undefined {
    return this.roles.find((role) => this.isAdminRole(role));
  }

  public isAdminRole(role: Role): boolean {
    return role.name === 'Admin';
  }

  /** Roles that should be listed and assigned as regular roles in the UI (#265). */
  public getVisibleRoles(): Role[] {
    return this.roles.filter((role) => !this.isAdminRole(role));
  }

  public getUserRoleIds(userId: string): string[] {
    return this.userRoles.find((entry) => entry.userId === userId)?.roleIds ?? [];
  }

  /**
   * Permissions of any member, resolved the same way the server does it: the
   * owner/admin gets everything; otherwise Everyone plus whatever any of their
   * roles grants (36.1 and older servers resolve roles their own way).
   */
  public getUserPermissions(userId: string): number {
    if (this.ownerId && userId === this.ownerId) return 0xFFFFFFFF;
    const roleIds = new Set(this.getUserRoleIds(userId));
    const roles = this.roles.filter((role) => roleIds.has(role.id));
    switch (this.roleModel) {
      case 'grants': return resolveMemberPermissions(this.everyonePermissions, roles);
      case 'deny': return resolveRoleDenyMemberPermissions(this.everyonePermissions, roles);
      default: return resolveLegacyMemberPermissions(this.everyonePermissions, roles);
    }
  }

  /** How this server reads roles, from the negotiated protocol features. */
  public get roleModel(): RoleModel {
    const protocol = this.serverDetails?.protocol;
    if (protocol) return roleModelFor(protocol.features);
    return this.roles.length > 0 && this.roles.every((role) => typeof role.deny === 'number') ? 'deny' : 'legacy';
  }

  public get everyonePermissions(): number {
    return this.serverDetails?.everyonePermissions ?? DEFAULT_PERMISSIONS;
  }

  public getUserChannelPermissions(userId: string, channelId: string): number {
    const channel = this.channelAccessRules(channelId);
    return channel ? getChannelPermissions(channel, this.getUserPermissions(userId), this.getUserRoleIds(userId), false, userId) : 0;
  }

  private channelAccessRules(channelId: string): ChannelAccessRules | undefined {
    let channel = this.getChannel(channelId);
    if (channel?.forumId) {
      channel = this.getChannel(channel.forumId);
      if (channel?.type !== 'FORUM') return undefined;
    }
    if (!channel) return undefined;
    const category = this.serverDetails?.categories?.find(item => item.id === channel.categoryId) ?? null;
    return resolveChannelPermissions(channel, category);
  }

  public getChannel(channelId: string): ChannelSummary | undefined {
    return this.serverDetails?.channels.find((c) => c.id === channelId);
  }

  public getUserRoles(userId: string): Role[] {
    const roleIds = new Set(this.getUserRoleIds(userId));
    return this.roles.filter((role) => roleIds.has(role.id)).sort((a, b) => b.position - a.position);
  }

  /**
   * The role tags shown next to members (#530): all of them while badges are public, and always to
   * admins, who moderate the server; otherwise only the roles the viewer holds too. Read once per list.
   */
  public badgeRoles(): (userId: string) => Role[] {
    const everyone = this.serverDetails?.showRoleBadgesToEveryone !== false || this.hasPermission(Permission.ADMINISTRATOR);
    const mine = everyone ? null : new Set(this.getUserRoleIds(this.currentUser?.id ?? ''));
    return (userId) => this.getUserRoles(userId).filter((role) => !role.isDefault && (!mine || mine.has(role.id)));
  }

  /**
   * Highest role position held by a user, used to order the member list in the
   * sidebar according to the role ranking defined by drag-and-drop (#262).
   * Users with no role rank last.
   */
  public getUserHighestRolePosition(userId: string): number {
    return this.getUserRoles(userId).reduce(
      (highest, role) => Math.max(highest, role.position),
      -1
    );
  }

  /**
   * Whether a member holds ADMINISTRATOR (the owner included, since the owner
   * is handed every permission bit). Admin comes from the built-in Admin role,
   * whose position in the drag-and-drop ranking is arbitrary, so it is checked
   * by permission instead of by position.
   */
  public isAdminMember(userId: string): boolean {
    return hasPermission(this.getUserPermissions(userId), Permission.ADMINISTRATOR);
  }

  /**
   * Ranking used inside each member-list group: admins are pinned above
   * everyone else regardless of role ordering (#489), then the highest role
   * position decides, and finally the nickname.
   */
  private compareMembersForDisplay(a: UserSummary, b: UserSummary): number {
    const adminDiff = Number(this.isAdminMember(b.id)) - Number(this.isAdminMember(a.id));
    if (adminDiff !== 0) return adminDiff;
    const diff = this.getUserHighestRolePosition(b.id) - this.getUserHighestRolePosition(a.id);
    if (diff !== 0) return diff;
    return a.nickname.localeCompare(b.nickname);
  }

  /** Members ordered by admin, then role ranking, then alphabetically (#262, #489). */
  public getMembersInDisplayOrder(): UserSummary[] {
    const members = [...(this.serverDetails?.members ?? [])];
    return members.sort((a, b) => this.compareMembersForDisplay(a, b));
  }

  /**
   * Returns all known members (online + offline), sorted with online/voice
   * users first, then offline, each sub-group sorted by admin, then role, then
   * name (#401, #489).
   */
  public getAllMembersInDisplayOrder(): UserSummary[] {
    const all = new Map<string, UserSummary>();

    // Online members first (authoritative state)
    for (const m of (this.serverDetails?.members ?? [])) {
      all.set(m.id, m.invisible ? { ...m, status: 'DISCONNECTED' } : m);
    }
    // Offline members from knownMembers
    for (const [id, m] of this.knownMembers) {
      if (!all.has(id)) {
        all.set(id, { ...m, status: 'DISCONNECTED' as const });
      }
    }

    return Array.from(all.values()).sort((a, b) => {
      const aOnline = a.status !== 'DISCONNECTED' ? 0 : 1;
      const bOnline = b.status !== 'DISCONNECTED' ? 0 : 1;
      if (aOnline !== bOnline) return aOnline - bOnline;
      return this.compareMembersForDisplay(a, b);
    });
  }

  /** Bot user arguments reference persisted human users, not separate bot accounts. */
  public getHumanMembersInDisplayOrder(): UserSummary[] {
    return this.getAllMembersInDisplayOrder().filter((member) => !member.isBot);
  }

  public recalculateMyPermissions(): number {
    if (!this.currentUser) {
      this.myPermissions = 0;
      this.communityEventsEnabled = null;
      return this.myPermissions;
    }
    this.myPermissions = this.getUserPermissions(this.currentUser.id);
    if (this.serverDetails) {
      this.serverDetails.myPermissions = this.myPermissions;
    }
    return this.myPermissions;
  }

  public hasPermission(permission: Permission, channelId?: string | null): boolean {
    if (permission === Permission.MANAGE_CHANNELS || permission === Permission.MOVE_MEMBERS) {
      return hasPermission(this.myPermissions, permission);
    }
    if (channelId) {
      const channel = this.channelAccessRules(channelId);
      if (!channel || !this.currentUser) return false;
      const rules = this.connectedVoiceChannelId() === channelId ? withVoicePresence(channel, this.currentUser.id) : channel;
      return hasChannelPermission(rules, this.myPermissions, this.getUserRoleIds(this.currentUser.id), permission, false, this.currentUser.id);
    }
    return hasPermission(this.myPermissions, permission);
  }

  public hasCategoryPermission(permission: Permission, categoryId: string): boolean {
    if (permission === Permission.MANAGE_CHANNELS || permission === Permission.MOVE_MEMBERS) {
      return hasPermission(this.myPermissions, permission);
    }
    const category = this.serverDetails?.categories?.find(item => item.id === categoryId);
    return !!category && !!this.currentUser &&
      hasChannelPermission(category, this.myPermissions, this.getUserRoleIds(this.currentUser.id), permission, false, this.currentUser.id);
  }

  public clear(): void {
    this.log.info('SERVER_HOST', 'Server store cleared');
    this.serverDetails = null;
    this.currentUser = null;
    this.voiceRestrictions = { serverMuted: false, serverDeafened: false, permissionMuted: false };
    this.activeTextChannelId = null;
    this.roles = [];
    this.userRoles = [];
    this.ownerId = null;
    this.myPermissions = 0;
    this.knownMembers = new Map();
    this.slashCommands = [];
    this.bus.emit('server.voice_restrictions_updated');
    this.bus.emit('server.updated');
  }
}

const PERMISSIONS = Object.values(Permission).filter((value): value is Permission => typeof value === 'number');

/**
 * What the current member can reach, as a comparable value: equal results mean
 * no server or channel permission of theirs, nor their own roles (which decide
 * private audiences), was granted or revoked. `channelIds` limits it to those
 * channels, so channels created or removed elsewhere leave it as it was.
 */
export function accessSignature(
  server: Pick<ServerStore, 'serverDetails' | 'currentUser' | 'hasPermission'> & { userRoles?: UserRoleSummary[] },
  channelIds?: readonly string[],
): string {
  const user = server.currentUser;
  if (!server.serverDetails || !user) return '';
  const granted = (channelId?: string) =>
    PERMISSIONS.reduce((mask, permission) => server.hasPermission(permission, channelId) ? mask | permission : mask, 0);
  const channels = server.serverDetails.channels.filter((channel) => !channelIds || channelIds.includes(channel.id))
    .map((channel) => `${channel.id}:${granted(channel.id)}`).sort();
  const roleIds = [...(server.userRoles?.find((entry) => entry.userId === user.id)?.roleIds ?? [])].sort();
  return JSON.stringify([granted(), roleIds, channels]);
}

/**
 * What a view of one channel reads from the server, as a comparable value (#850):
 * the member's access to it, the channel itself and the server's own settings.
 * `server.updated` does not say what changed; with this, a view stays as it is
 * when another channel, the categories or someone else's roles change.
 */
export function channelViewSignature(
  server: Pick<ServerStore, 'serverDetails' | 'currentUser' | 'hasPermission'> & { userRoles?: UserRoleSummary[] },
  channelId: string | null,
): string {
  const details = server.serverDetails;
  if (!details) return '';
  // Lists (channels, members, roles) and live state belong to other views; the protocol decides what may be sent.
  const settings = Object.entries(details).filter(([key, value]) => key === 'protocol' || value === null || typeof value !== 'object');
  return JSON.stringify([accessSignature(server, channelId ? [channelId] : []),
    details.channels.find((channel) => channel.id === channelId) ?? null, settings]);
}
