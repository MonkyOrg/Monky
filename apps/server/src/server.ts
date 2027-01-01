import http from 'http';
import path from 'path';
import { readUpdateInventory } from './infrastructure/database/updateInventory';
import { v4 as uuidv4 } from 'uuid';
import { ADMIN_PERMISSIONS, DEFAULT_PERMISSIONS, LIMITS, Permission, ServerStats, UserSummary, VoiceMode, parseTrustedProxies, stripAdministrator, type AutoTlsStatus, type LogEntry, type ServerInviteInfoPayload, type ServerShutdownReason, type TrustedProxyProblem } from '@monky/shared';
import { AuthService } from './application/services/AuthService';
import { AttachmentService } from './application/services/AttachmentService';
import { BotService } from './application/services/BotService';
import { BotSelectorService } from './application/services/BotSelectorService';
import { CommunityService } from './application/services/CommunityService';
import { MessageSearchService } from './application/services/MessageSearchService';
import { NativePollService } from './application/services/NativePollService';
import { SqliteCommunityRepository } from './infrastructure/database/SqliteCommunityRepository';
import { SqliteMessageSearchRepository } from './infrastructure/database/SqliteMessageSearchRepository';
import { SqliteNativePollRepository } from './infrastructure/database/SqliteNativePollRepository';
import { SqliteForumRepository } from './infrastructure/database/SqliteForumRepository';
import { ForumService } from './application/services/ForumService';
import { BotSettingsService } from './application/services/BotSettingsService';
import { SqliteBotSettingsRepository } from './infrastructure/database/SqliteBotSettingsRepository';
import { SqliteBotPermissionRepository } from './infrastructure/database/SqliteBotPermissionRepository';
import { BotPermissionService } from './application/services/BotPermissionService';
import { BotStorageService } from './application/services/BotStorageService';
import { SqliteBotStorageRepository } from './infrastructure/database/SqliteBotStorageRepository';
import { BotStorageFileStore } from './infrastructure/security/BotStorageFileStore';
import { SqliteBotSelectorRepository } from './infrastructure/database/SqliteBotSelectorRepository';
import { CommandRegistry } from './application/services/CommandRegistry';
import { ChannelService } from './application/services/ChannelService';
import { ChatService } from './application/services/ChatService';
import { PermissionService } from './application/services/PermissionService';
import { ServerMonitorService } from './application/services/ServerMonitorService';
import { ServerAuditService } from './application/services/ServerAuditService';
import { ServerFilesService } from './application/services/ServerFilesService';
import { SqliteServerAuditRepository } from './infrastructure/database/SqliteServerAuditRepository';
import { RecentSoundCacheService } from './application/services/RecentSoundCacheService';
import { ServerSoundPackService } from './application/services/ServerSoundPackService';
import { RoleService } from './application/services/RoleService';
import { SignalingService } from './application/services/SignalingService';
import { UserService } from './application/services/UserService';
import { listOnlineHumans } from './application/services/onlineHumans';
import { DatabaseConnection } from './infrastructure/database/DatabaseConnection';
import { SqliteVoiceRestrictionRepository } from './infrastructure/database/SqliteVoiceRestrictionRepository';
import { SqliteIdentityAccessRepository } from './infrastructure/database/SqliteIdentityAccessRepository';
import {
  SqliteAttachmentRepository,
  SqliteBotRepository,
  SqliteChannelRepository,
  SqliteMentionRepository,
  SqliteMessageRepository,
  SqliteRoleRepository,
  SqliteServerRepository,
  SqliteUserRepository,
} from './infrastructure/database/SqliteRepositories';
import { Logger } from './infrastructure/logger/Logger';
import { ServerLogScope } from './infrastructure/logger/ServerLogScope';
import { LanBroadcaster } from './infrastructure/discovery/LanBroadcaster';
import { getPublicIp } from './infrastructure/discovery/ServerIpScanner';
import { AttachmentStorageService } from './infrastructure/security/AttachmentStorageService';
import { AvatarStorageService } from './infrastructure/security/AvatarStorageService';
import { PasswordService } from './infrastructure/security/PasswordService';
import { RateLimiter } from './infrastructure/security/RateLimiter';
import { ServerIdentity } from './infrastructure/security/ServerIdentity';
import { CoturnManager } from './infrastructure/turn/CoturnManager';
import { SfuManager } from './infrastructure/sfu/SfuManager';
import { WebSocketServer } from './infrastructure/websocket/WebSocketServer';
import { closeHttpServer, listenHttpServer } from './infrastructure/lifecycle/httpLifecycle';
import { ServerResourceScope } from './infrastructure/lifecycle/ServerResourceScope';
import { acquireServerLock } from './infrastructure/lifecycle/serverLock';
import { createHttpRequestListener } from './infrastructure/http/HttpRouter';
import { publicRoutes } from './infrastructure/http/publicRoutes';
import { attachmentRoutes } from './infrastructure/http/attachmentRoutes';
import { resolveServerVersion } from './runtimeVersion';
import { describeServerInvite } from './infrastructure/discovery/inviteInfo';
import { AcmeChallenges, AutoTlsService, LetsEncryptIssuer, acmeTestOverrides, allowValidationPort, type AutoTlsEnableOptions } from '@monky/shared/dist/tls';
import { DualProtocolListener } from './infrastructure/tls/DualProtocolListener';
import { acmeRoutes, serverTlsStorage } from './infrastructure/tls/sharedTls';

export interface ServerConfig {
  port: number;
  dataDir: string;
  version?: string;
  serverName?: string;
  discoveryPort?: number;
  password?: string;
  maxUsers?: number;
  voiceMode?: VoiceMode;
  initialVoiceChannel?: string;
  initialTextChannel?: string;
  categoryLocale?: 'pt-BR' | 'en';
  /**
   * Reverse proxies whose forwarding headers name the client (#829): IPs or
   * networks. Empty by default, and then those headers are ignored.
   */
  trustedProxies?: readonly string[];
}

type ServerSeedConfig = Pick<
  ServerConfig,
  'serverName' | 'password' | 'maxUsers' | 'voiceMode' | 'initialVoiceChannel' | 'initialTextChannel' | 'categoryLocale'
>;

export async function ensureServerSeedData(
  config: ServerSeedConfig,
  serverRepo: SqliteServerRepository,
  channelRepo: SqliteChannelRepository,
  roleRepo: SqliteRoleRepository
): Promise<void> {
  const server = await serverRepo.getServer();
  const now = Date.now();
  if (!server) {
    const serverId = uuidv4();
    const passwordHash = config.password ? PasswordService.hashPassword(config.password) : '';

    await serverRepo.createServer({
      id: serverId,
      name: config.serverName || 'Monky Server',
      passwordHash,
      createdAt: now,
      maxUsers: config.maxUsers ?? LIMITS.MAX_USERS_DEFAULT,
      ownerUserId: null,
      allowSoundboard: true,
      allowEveryoneMention: true,
      voiceMode: config.voiceMode || 'p2p',
    });

    const textCategoryId = uuidv4();
    const voiceCategoryId = uuidv4();
    for (const [id, name, position] of [
      [textCategoryId, config.categoryLocale === 'en' ? 'Text channels' : 'Canais de texto', 0],
      [voiceCategoryId, config.categoryLocale === 'en' ? 'Voice channels' : 'Canais de voz', 1],
    ] as const) {
      await channelRepo.categories.create({ id, serverId, name, position, createdAt: now, isPrivate: false, allowedRoleIds: [] });
    }
    await channelRepo.create({
      categoryId: textCategoryId,
      inheritCategoryPermissions: true,
      id: uuidv4(),
      serverId,
      name: config.initialTextChannel || 'geral',
      botCommandsEnabled: true,
      type: 'TEXT',
      position: 0,
      createdAt: now,
      maxParticipants: LIMITS.VOICE_USER_LIMIT_NONE,
      isPrivate: false,
      allowedRoleIds: [],
    });

    await channelRepo.create({
      id: uuidv4(),
      serverId,
      name: config.initialVoiceChannel || 'Geral',
      categoryId: voiceCategoryId,
      inheritCategoryPermissions: true,
      botCommandsEnabled: true,
      type: 'VOICE',
      position: 1,
      createdAt: now,
      maxParticipants: LIMITS.VOICE_USER_LIMIT_NONE,
      isPrivate: false,
      allowedRoleIds: [],
    });

    Logger.info('DATABASE', 'Server seeded successfully with default channels.');
  }

  const adminRole = await roleRepo.findByName('Admin');
  if (!adminRole) {
    await roleRepo.create({
      id: uuidv4(),
      name: 'Admin',
      color: '#ed4245',
      position: 100,
      permissions: ADMIN_PERMISSIONS,
      isDefault: false,
      createdAt: now,
    });
  }

  await migrateAdministratorRoles(roleRepo);
}

/**
 * The ADMINISTRATOR permission was dropped from the role editor: admin rights
 * now come only from the Admin role. Legacy roles lose the bit and every member
 * who held one is promoted to Admin so nobody loses access (#277).
 */
async function migrateAdministratorRoles(roleRepo: SqliteRoleRepository): Promise<void> {
  const adminRole = await roleRepo.findByName('Admin');
  if (!adminRole) return;

  const legacyRoles = (await roleRepo.listAll()).filter(
    (role) => role.id !== adminRole.id && (role.permissions & Permission.ADMINISTRATOR) !== 0
  );
  if (legacyRoles.length === 0) return;

  const legacyRoleIds = new Set(legacyRoles.map((role) => role.id));
  const userRoles = await roleRepo.listUserRoles();
  const usersToPromote = new Set(
    userRoles.filter((entry) => legacyRoleIds.has(entry.roleId)).map((entry) => entry.userId)
  );

  for (const role of legacyRoles) {
    await roleRepo.update(role.id, { permissions: stripAdministrator(role.permissions) });
  }
  for (const userId of usersToPromote) {
    await roleRepo.assignRole(userId, adminRole.id);
  }

  Logger.info(
    'DATABASE',
    `Removed the legacy ADMINISTRATOR permission from ${legacyRoles.length} role(s) and promoted ${usersToPromote.size} member(s) to Admin.`
  );
}

function describeTrustedProxyProblem(problem: TrustedProxyProblem): string {
  switch (problem.code) {
    case 'invalid': return `Invalid trusted proxy "${problem.entry}": use an IP address or a network such as 10.0.0.0/8.`;
    case 'everyone': return `Trusted proxy "${problem.entry}" would trust every address; list the proxies themselves.`;
    case 'too-many': return `Too many trusted proxies: at most ${problem.max}.`;
  }
}

export class MonkyServer {
  private dbConn: DatabaseConnection;
  private httpServer: http.Server;
  private wsServer: WebSocketServer;
  private avatarStorage: AvatarStorageService;
  private rateLimiter: RateLimiter;
  private lanBroadcaster: LanBroadcaster;
  private attachmentService: AttachmentService;
  private coturnManager: CoturnManager;
  private sfuManager: SfuManager;
  private serverRepo: SqliteServerRepository;
  private startedAt: number | null = null;
  private startPromise: Promise<void> | null = null;
  private readonly startupTasks: Promise<void>[] = [];
  private stopping = false;
  private stopped = false;
  private shutdownReason: ServerShutdownReason = 'stopped';

  private constructor(
    private config: ServerConfig,
    dbConn: DatabaseConnection,
    httpServer: http.Server,
    private readonly listener: DualProtocolListener,
    private readonly autoTls: AutoTlsService,
    wsServer: WebSocketServer,
    avatarStorage: AvatarStorageService,
    rateLimiter: RateLimiter,
    lanBroadcaster: LanBroadcaster,
    attachmentService: AttachmentService,
    coturnManager: CoturnManager,
    sfuManager: SfuManager,
    serverRepo: SqliteServerRepository,
    private readonly resources: ServerResourceScope,
    private readonly logScope: ServerLogScope,
    public readonly identityPublicKey: string,
  ) {
    this.dbConn = dbConn;
    this.httpServer = httpServer;
    this.wsServer = wsServer;
    this.avatarStorage = avatarStorage;
    this.rateLimiter = rateLimiter;
    this.lanBroadcaster = lanBroadcaster;
    this.attachmentService = attachmentService;
    this.coturnManager = coturnManager;
    this.sfuManager = sfuManager;
    this.serverRepo = serverRepo;
  }

  public static async create(config: ServerConfig): Promise<MonkyServer> {
    // Refused before anything is opened: a list that cannot be read would
    // otherwise start a server that silently trusts nobody, or worse.
    const proxies = parseTrustedProxies(config.trustedProxies ?? []);
    if (!proxies.ok) throw new Error(describeTrustedProxyProblem(proxies.problem));
    config = { ...config, trustedProxies: proxies.entries };
    const resources = new ServerResourceScope();
    const logScope = new ServerLogScope();
    resources.defer('monitor log history', () => logScope.close());
    return Logger.withScope(logScope, async () => {
      let setupComplete = false;
      try {
        // Claimed before the database is read and released only after its last
        // write, so the CLI never sees the directory as free while it is used.
        const lock = acquireServerLock(config.dataDir);
        let database: DatabaseConnection | undefined;
        resources.defer('database', () => {
          database?.close({ discardChanges: !setupComplete });
          lock.release();
        });
        const dbConn = await DatabaseConnection.create(path.join(config.dataDir, 'server.db'));
        database = dbConn;
        const server = await dbConn.getDb().transactionAsync(() => MonkyServer.createResources(config, dbConn, resources, logScope));
        // What setup wrote, the server identity included, reaches the file before
        // any member can pin that key; a crash right after must not lose it (#821).
        dbConn.getDb().flush();
        setupComplete = true;
        return server;
      } catch (error) {
        return resources.fail(error);
      }
    });
  }

  private static async createResources(
    config: ServerConfig, dbConn: DatabaseConnection, resources: ServerResourceScope,
    logScope: ServerLogScope,
  ): Promise<MonkyServer> {
    const avatarStorage = new AvatarStorageService(config.dataDir);
    const attachmentStorage = new AttachmentStorageService(config.dataDir);
    const rateLimiter = new RateLimiter();
    resources.defer('rate limiter', () => rateLimiter.dispose());

    const db = dbConn.getDb();
    const serverRepo = new SqliteServerRepository(db);
    const userRepo = new SqliteUserRepository(db);
    const identityAccess = new SqliteIdentityAccessRepository(db);
    identityAccess.retireAllGuests();
    const channelRepo = new SqliteChannelRepository(db);
    const messageRepo = new SqliteMessageRepository(db);
    const mentionRepo = new SqliteMentionRepository(db);
    const attachmentRepo = new SqliteAttachmentRepository(db);
    const roleRepo = new SqliteRoleRepository(db);
    let communityService!: CommunityService;

    const attachmentService = new AttachmentService(attachmentRepo, serverRepo, attachmentStorage, rateLimiter);
    const permissionService = new PermissionService(serverRepo, roleRepo);
    const roleService = new RoleService(roleRepo, userRepo, permissionService);

    const signalingService = new SignalingService(channelRepo, new SqliteVoiceRestrictionRepository(db));
    const botPermissions = new BotPermissionService(new SqliteBotPermissionRepository(db));
    const channelService = new ChannelService(channelRepo, serverRepo, roleRepo, permissionService, botPermissions, userRepo,
      channelRepo.categories, attachmentService);
    const pollService = new NativePollService(new SqliteNativePollRepository(db), {
      consume: (refs, userId, channelId) => communityService.consumeImageAssets(refs, userId, channelId)
        .map(url => url.split('/').pop()!),
      delete: paths => communityService.deleteImagePaths(paths),
    }, {
      canView: async (userId, poll) =>
        await channelService.canUserAccessChannel(userId, poll.channelId, Permission.READ_MESSAGES) &&
        await permissionService.canAccessAudience(userId, poll.creatorUserId, poll.audience),
      canRevealAudience: (userId, poll) => permissionService.canRevealAudience(userId, poll.creatorUserId),
    }, avatarPath => avatarStorage.getPublicUrl(avatarPath));
    const chatService = new ChatService(
      messageRepo,
      channelRepo,
      userRepo,
      mentionRepo,
      avatarStorage,
      rateLimiter,
      attachmentService,
      serverRepo,
      (userId, channelId, permission) => channelService.canUserAccessChannel(userId, channelId, permission),
      (userId, channelId) => channelService.canUserAccessChannel(userId, channelId, Permission.READ_MESSAGES),
      (channelId, userIds) => channelService.membersWithAccess(channelId, userIds, [Permission.VIEW_CHANNEL, Permission.READ_MESSAGES]),
      pollService,
    );

    let getOnlineUsers: () => Map<string, { user: UserSummary }> = () => new Map();

    // Before any connection: created here on the first start, and on disk before the server listens.
    const serverIdentity = await ServerIdentity.load(serverRepo);
    const authService = new AuthService(
      serverRepo,
      userRepo,
      channelRepo,
      mentionRepo,
      avatarStorage,
      () => getOnlineUsers(),
      attachmentService,
      permissionService,
      roleService,
      serverIdentity,
      channelRepo.categories,
      identityAccess,
    );

    const userService = new UserService(
      userRepo,
      avatarStorage,
      () => getOnlineUsers()
    );

    // Bot infrastructure (#569).
    const botRepo = new SqliteBotRepository(db);
    const botStorage = new BotStorageService(new SqliteBotStorageRepository(db), new BotStorageFileStore(config.dataDir));
    resources.defer('bot storage', () => botStorage.dispose());
    try {
      // Before any connection can write: a file written meanwhile would look unreferenced.
      await botStorage.reconcile();
    } catch (error) {
      Logger.warn('BOT', 'Bot storage reconciliation failed; unreferenced files may remain until the next start.', error);
    }
    const botService = new BotService(
      botRepo,
      serverRepo,
      avatarStorage,
      () => {
        // Online bots: filter sessions where isBot flag is set.
        const bots = new Map<string, UserSummary>();
        for (const { user } of getOnlineUsers().values()) {
          if (user.isBot) bots.set(user.id, user);
        }
        return bots;
      },
      botPermissions,
      botStorage,
    );
    const commandRegistry = new CommandRegistry();

    // Seed server and default channels if new database
    await ensureServerSeedData(config, serverRepo, channelRepo, roleRepo);

    // What a visitor sees before joining. People are counted once however many
    // devices they use (#309), and invisible people are counted but never named.
    const describePreview = async () => {
      const onlineSessions = getOnlineUsers();
      const people = listOnlineHumans(onlineSessions.values());
      const voiceStates = signalingService.getAllVoiceStates();
      const voicePeople = listOnlineHumans(
        [...onlineSessions.entries()].filter(([sessionId]) => voiceStates[sessionId]).map(([, value]) => value)
      );
      const named = (list: UserSummary[]) => list
        .filter((user) => !user.invisible)
        .slice(0, 10)
        .map((user) => ({ nickname: user.nickname, avatarUrl: user.avatarUrl || null }));
      const [server, memberCount, botCompatibility] =
        await Promise.all([serverRepo.getServer(), userRepo.count(), botService.getCompatibility()]);
      return {
        name: server?.name || config.serverName || 'Monky Server',
        hasPassword: !!(server?.passwordHash && server.passwordHash.length > 0),
        iconUrl: avatarStorage.getPublicUrl(server?.iconPath),
        userCount: people.length,
        voiceUserCount: voicePeople.length,
        voiceUsers: named(voicePeople),
        botCompatibility,
        // Registered members and the cap they count against, so a visitor
        // can tell whether there is room before trying to join (#403).
        // `??` rather than `||`: 0 is the "unlimited" sentinel and must
        // survive, otherwise it would silently become the default of 20.
        memberCount,
        maxUsers: server?.maxUsers ?? LIMITS.MAX_USERS_DEFAULT,
        users: named(people),
      };
    };
    const describeInvite = (): Promise<ServerInviteInfoPayload> => describeServerInvite({
      serverRepo,
      port: () => {
        const address = listener.address();
        return address && typeof address === 'object' ? address.port : config.port || null;
      },
      fallbackName: config.serverName,
      publicIp,
      secureAddress: () => autoTls.secureAddress(),
    });
    const acmeChallenges = new AcmeChallenges();
    const acmeOverrides = acmeTestOverrides();
    const publicIp = async (): Promise<string | null> => acmeOverrides.publicIp || getPublicIp();
    let serverSounds: ServerSoundPackService | undefined;
    try {
      const sounds = new ServerSoundPackService(config.dataDir);
      if ((await sounds.initialize()).recoveredCorruptIndex) {
        Logger.warn('SOUNDBOARD', 'Recovered a corrupt server sound pack index; the app defaults play until sounds are added again.');
      }
      serverSounds = sounds;
    } catch (error) {
      Logger.error('SOUNDBOARD', 'The server sound pack is unavailable; members hear the app defaults.', error);
    }

    // No deadline for a whole request: Node's default of 5 minutes cut large
    // uploads on slow links. An upload stops on inactivity or below a minimum
    // pace instead, and every request with a body ends its connection once
    // answered (HttpRouter). The head keeps its own deadline, set explicitly
    // because Node derives it from requestTimeout and would turn it off as well (S-WS-11).
    const httpServer = http.createServer({ requestTimeout: 0, headersTimeout: 60_000 }, createHttpRequestListener([
      ...publicRoutes({ avatars: avatarStorage, serverSounds, preview: describePreview, inviteInfo: describeInvite, identity: serverIdentity }),
      ...acmeRoutes(acmeChallenges),
      ...attachmentRoutes({
        attachments: attachmentService,
        storage: attachmentStorage,
        canUpload: async (userId, channelId) =>
          await channelService.canUserAccessChannel(userId, channelId, Permission.ATTACH_FILES) &&
          await channelService.canUserAccessChannel(userId, channelId, Permission.SEND_MESSAGES),
      }),
    ]));
    resources.defer('HTTP listener', () => closeHttpServer(httpServer));
    // Plain and TLS connections share the port (#860); it stops accepting before the HTTP side drains.
    const listener = new DualProtocolListener(httpServer);
    resources.defer('TLS listener', () => listener.close());
    const tlsStorage = serverTlsStorage(config.dataDir);
    const autoTls = new AutoTlsService({
      ...tlsStorage,
      issuer: new LetsEncryptIssuer({
        store: tlsStorage.store,
        challenges: acmeChallenges,
        serverPort: config.port,
        directoryOverride: acmeOverrides.directoryOverride,
        validationPort: acmeOverrides.validationPort,
      }),
      publicIp,
      install: (context) => listener.setSecureContext(context),
      allowNonPublicAddress: !!acmeOverrides.directoryOverride,
      grantPortPermission: allowValidationPort,
    });
    resources.defer('automatic TLS', () => autoTls.dispose());

    const coturnManager = new CoturnManager(config.dataDir);
    resources.defer('TURN relay', () => coturnManager.stop());
    const sfuManager = new SfuManager({ dataDir: config.dataDir });
    resources.defer('SFU runtime', () => sfuManager.close());
    const lanBroadcaster = new LanBroadcaster({
      serverName: config.serverName || 'Monky Server',
      serverPort: config.port,
      discoveryPort: config.discoveryPort,
    });
    resources.defer('LAN broadcaster', () => lanBroadcaster.stop());
    let instance: MonkyServer | undefined;
    resources.defer('startup tasks', async () => { await instance?.waitForStartupTasks(); });
    const serverRecord = await serverRepo.getServer();
    if (!serverRecord) throw new Error('The initialized server record is missing.');
    const monitorService = new ServerMonitorService(serverRecord.id, logScope, () => {
      if (!instance) throw new Error('The server monitor is not ready.');
      return instance.getStats();
    }, rateLimiter);
    let recentSoundCache: RecentSoundCacheService | undefined;
    try {
      const cache = new RecentSoundCacheService(config.dataDir);
      const recovery = await cache.initialize();
      if (recovery.recoveredCorruptIndex) {
        Logger.warn('SOUNDBOARD', 'Recovered a corrupt recent sound cache index.');
      }
      const configuration = await cache.configure(serverRecord.recentSoundCacheEnabled, serverRecord.recentSoundCacheLimit);
      if (configuration.cleanupError) {
        Logger.warn('SOUNDBOARD', 'Could not remove every unreferenced recent sound during startup.',
          configuration.cleanupError);
      }
      recentSoundCache = cache;
    } catch (error) {
      Logger.error('SOUNDBOARD', 'Recent sound cache is unavailable; the server will continue without it.', error);
    }

    const selectorService = new BotSelectorService(new SqliteBotSelectorRepository(db));
    communityService = new CommunityService(
      new SqliteCommunityRepository(db), channelService, permissionService, avatarStorage, selectorService,
      botId => botPermissions.allows(botId, 'live_actions', 'commands'),
      pollService,
    );
    const messageSearchService = new MessageSearchService(
      new SqliteMessageSearchRepository(db), messageRepo, channelService, permissionService, chatService,
      () => wsServer.getChannelAccessVersion(),
    );
    const wsServer: WebSocketServer = new WebSocketServer({
      httpServer,
      authService,
      userService,
      channelService,
      chatService,
      signalingService,
      serverRepo,
      attachmentService,
      permissionService,
      roleService,
      coturnManager,
      rateLimiter,
      sfuManager,
      botService,
      commandRegistry,
      selectorService,
      botSettings: new BotSettingsService(new SqliteBotSettingsRepository(db), botPermissions),
      monitorService,
      serverVersion: resolveServerVersion(config.version),
      communityService,
      messageSearchService,
      forumService: new ForumService(
        new SqliteForumRepository(db),
        channelService,
        permissionService,
        chatService,
        channelId => communityService.prepareChannelDeletion(channelId),
      ),
      pollService,
      recentSoundCache,
      serverSounds,
      audit: new ServerAuditService(serverRecord.id, new SqliteServerAuditRepository(db), rateLimiter),
      serverFiles: new ServerFilesService(attachmentService, attachmentRepo, channelService),
      botStorageService: botStorage,
      trustedProxies: config.trustedProxies,
      inviteInfo: describeInvite,
    });
    resources.defer('WebSocket server', () => wsServer.close(instance?.shutdownReason ?? 'stopped'));

    getOnlineUsers = () => wsServer.getOnlineUsersMap();

    instance = new MonkyServer(
      config,
      dbConn,
      httpServer,
      listener,
      autoTls,
      wsServer,
      avatarStorage,
      rateLimiter,
      lanBroadcaster,
      attachmentService,
      coturnManager,
      sfuManager,
      serverRepo,
      resources,
      logScope,
      serverIdentity.publicKey,
    );
    return instance;
  }

  public start(): Promise<void> {
    if (this.stopping || this.stopped) return Promise.reject(new Error('Server shutdown has already started'));
    if (this.startPromise) return this.startPromise;
    const attempt = Logger.withScope(this.logScope, () => this.startListening());
    this.startPromise = attempt;
    void attempt.catch(() => { if (this.startPromise === attempt) this.startPromise = null; });
    return attempt;
  }

  private async startListening(): Promise<void> {
    await listenHttpServer(this.listener.listener, this.config.port, '0.0.0.0');
    if (this.stopping) throw new Error('Server startup was interrupted by shutdown');
    this.startedAt = Date.now();
    Logger.info('INFO', `Monky Server running on 0.0.0.0:${this.config.port}`);
    Logger.info('INFO', `Data directory: ${this.config.dataDir}`);
    if (this.config.trustedProxies?.length) {
      Logger.info('NETWORK', `Client addresses forwarded by trusted proxies are honored: ${this.config.trustedProxies.join(', ')}`);
    }
    this.startupTasks.push(
      this.attachmentService.reconcile().catch((error) => Logger.warn('ATTACHMENT', 'Startup reconciliation failed', error)),
      this.startTurnIfEnabled(),
    );
    this.autoTls.start();
    await this.lanBroadcaster.start()
      .catch((error) => Logger.warn('NETWORK', 'LAN discovery broadcast unavailable; continuing without it.', error));
    if (this.stopping) throw new Error('Server startup was interrupted by shutdown');
  }

  private async waitForStartupTasks(): Promise<void> {
    // Start owns its rejection; shutdown must still wait until that work settles.
    await Promise.allSettled([...(this.startPromise ? [this.startPromise] : []), ...this.startupTasks]);
  }

  /**
   * Brings the TURN relay up when the operator has enabled it (#425).
   *
   * Deliberately not awaited by `start()`: a relay that fails to launch must
   * not hold up (or take down) the server, since calls still work without it
   * for everyone whose NAT allows a direct path.
   */
  private async startTurnIfEnabled(): Promise<void> {
    try {
      const server = await this.serverRepo.getServer();
      if (this.stopping) return;
      if (!server?.turnEnabled) return;

      // TURN and SFU are mutually exclusive (#515), but the pair was legal
      // before that rule existed, so an upgraded database can still carry it.
      // Leaving coturn up would be worse than redundant: the SFU path hands
      // out no TURN credentials at all, so the relay would hold port 3478 and
      // its whole relay range without ever serving an allocation. The row is
      // repaired so the next boot is clean.
      if (server.voiceMode === 'sfu') {
        Logger.warn('NETWORK', 'TURN relay was enabled alongside SFU mode; disabling it (the SFU is the relay).');
        await this.serverRepo.updateServer({ turnEnabled: false });
        return;
      }

      const secret = server.turnSecret;
      if (!secret) {
        Logger.warn('NETWORK', 'TURN relay is enabled but has no shared secret; leaving it off.');
        return;
      }
      await this.coturnManager.start(secret);
    } catch (error) {
      Logger.error('NETWORK', 'Failed to evaluate the TURN relay configuration', error);
    }
  }

  public async stop(reason: ServerShutdownReason = 'stopped'): Promise<void> {
    await Logger.withScope(this.logScope, async () => {
      if (this.stopped) return;
      if (!this.stopping) this.shutdownReason = reason;
      this.stopping = true;
      Logger.info('INFO', 'Stopping Monky Server...');
      await this.resources.close();
      this.stopped = true;
      this.startedAt = null;
      this.startupTasks.length = 0;
      Logger.info('INFO', 'Server stopped.');
    });
  }

  /** Automatic TLS of this server (#860), managed only by whoever hosts it: the desktop app or the CLI. */
  public getAutoTlsStatus(): AutoTlsStatus {
    return this.autoTls.status();
  }

  public enableAutoTls(options?: AutoTlsEnableOptions): Promise<AutoTlsStatus> {
    return Logger.withScope(this.logScope, () => this.autoTls.enable(options));
  }

  public disableAutoTls(): Promise<AutoTlsStatus> {
    return Logger.withScope(this.logScope, () => this.autoTls.disable());
  }

  public subscribeAutoTls(listener: (status: AutoTlsStatus) => void): () => void {
    return this.autoTls.subscribe(listener);
  }

  public getUpdateInventory(): ReturnType<typeof readUpdateInventory> {
    return readUpdateInventory(this.dbConn.getDb());
  }

  /**
   * Full log entries of this instance only. The global Logger buffer mixes
   * every server in the process, which is wrong once the desktop app hosts
   * more than one at a time.
   */
  public subscribeLogs(listener: (entry: LogEntry) => void): () => void {
    return this.logScope.subscribeLocal(listener);
  }

  public getRecentLogs(): LogEntry[] {
    return this.logScope.recentLocal();
  }

  public clearLogs(): void {
    this.logScope.clearLocal();
  }

  /**
   * Snapshot reused by local hosting and the authorized remote monitor.
   *
   * This exists as a public method on purpose: the Server GUI used to read the
   * same numbers by casting the instance to reach `dbConn` and `wsServer`
   * directly, which TypeScript could not check and which broke silently every
   * time an internal changed (#309).
   *
   * Deliberately cheap — it is polled by the UI, so it counts rows and open
   * sessions but never walks the data directory.
   */
  public async getStats(): Promise<ServerStats> {
    const db = this.dbConn.getDb();
    const serverRecord = await new SqliteServerRepository(db).getServer();
    const members = await new SqliteUserRepository(db).listAll();
    const messages = await new SqliteMessageRepository(db).countAll();
    const channels = serverRecord
      ? await new SqliteChannelRepository(db).listByServerId(serverRecord.id)
      : [];

    // Counts people rather than sockets: one person may hold several sessions
    // since a single identity can be connected from more than one device.
    const onlineUsers = listOnlineHumans(this.wsServer.getOnlineUsersMap().values()).length;
    const address = this.listener.address();

    return {
      serverName: serverRecord?.name ?? this.config.serverName ?? 'Monky Server',
      port: address && typeof address === 'object' ? address.port : this.config.port,
      dataDir: this.config.dataDir,
      startedAt: this.startedAt,
      uptimeMs: this.startedAt ? Date.now() - this.startedAt : 0,
      onlineUsers,
      maxUsers: serverRecord?.maxUsers ?? LIMITS.MAX_USERS_DEFAULT,
      members: members.length,
      channels: channels.length,
      messages,
      sfuMediaPort: serverRecord?.voiceMode === 'sfu' ? this.sfuManager.getFirewallPort() : null,
    };
  }
}
