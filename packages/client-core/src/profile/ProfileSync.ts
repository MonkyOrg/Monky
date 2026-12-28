import type { DmSelfProfile, DmSelfProfileInput } from '@monky/shared';
import type { DmEvents } from '../dm/DmStore';
import type { EventChannel } from '../events/EventBus';
import type { CoreLogger } from '../log';
import type { KeyValueStorage } from '../state/events';

const STAMPS_KEY = 'monky_profile_at';
/** Data URL length the avatar thumbnail aims for; the hard cap lives in shared. */
export const PROFILE_THUMBNAIL_TARGET_LENGTH = 60_000;

interface ProfileStamps {
  nicknameAt: number;
  avatarAt: number;
}

export interface ProfileChange {
  nickname?: string;
  avatar?: string | null;
}

/** What one app gives the profile exchange: its own copy of the profile and how to change it everywhere. */
export interface ProfileSyncHost {
  readonly storage: Pick<KeyValueStorage, 'getItem' | 'setItem' | 'removeItem'>;
  /** The nickname and avatar (a data URL) this device keeps. */
  local(): { nickname: string; avatar: string | null };
  /** A small WebP of the avatar for DMs, as close to the target size as the platform can make it. */
  encodeThumbnail(avatar: string): Promise<string | null>;
  /** Writes the profile to this device and to every server it is on. */
  apply(change: ProfileChange): void;
  readonly dms: () => { setSelfProfile(input: DmSelfProfileInput): Promise<DmSelfProfile | null>; readonly bus: EventChannel<DmEvents> } | null;
  readonly log: CoreLogger;
}

/**
 * Nickname and avatar travel with the identity (#743 follow-up): every device of the same identity
 * converges on the newest choice, and friends see it in their DMs. The DM engine keeps the shared profile;
 * this keeps the device's own copy in step with it, by when each part was last chosen.
 */
export class ProfileSync {
  constructor(private readonly host: ProfileSyncHost) {}

  private readStamps(): ProfileStamps {
    try {
      const value: unknown = JSON.parse(this.host.storage.getItem(STAMPS_KEY) || '{}');
      if (typeof value !== 'object' || value === null) return { nicknameAt: 0, avatarAt: 0 };
      const positive = (raw: unknown) => typeof raw === 'number' && raw > 0 ? raw : 0;
      return {
        nicknameAt: 'nicknameAt' in value ? positive(value.nicknameAt) : 0,
        avatarAt: 'avatarAt' in value ? positive(value.avatarAt) : 0,
      };
    } catch {
      return { nicknameAt: 0, avatarAt: 0 };
    }
  }

  private writeStamps(stamps: ProfileStamps): void {
    try {
      this.host.storage.setItem(STAMPS_KEY, JSON.stringify(stamps));
    } catch {
      // Without stamps the local values only seed an empty profile; nothing breaks.
    }
  }

  clear(): void {
    try {
      this.host.storage.removeItem(STAMPS_KEY);
    } catch {
      // Nothing to clear.
    }
  }

  /** Marks the local nickname/avatar as chosen now, even before DMs are running. */
  stamp(fields: { nickname?: boolean; avatar?: boolean }, at = Date.now()): void {
    const stamps = this.readStamps();
    if (fields.nickname) stamps.nicknameAt = Math.max(stamps.nicknameAt + 1, at);
    if (fields.avatar) stamps.avatarAt = Math.max(stamps.avatarAt + 1, at);
    this.writeStamps(stamps);
  }

  /**
   * The avatar as DMs carry it. A picture received from another device is already a thumbnail; encoding
   * it again would yield different bytes and restart the exchange on every launch.
   */
  async thumbnail(source: string): Promise<string | null> {
    if (!source.startsWith('data:image/')) return null;
    if (source.startsWith('data:image/webp;base64,') && source.length <= PROFILE_THUMBNAIL_TARGET_LENGTH) return source;
    try {
      return await this.host.encodeThumbnail(source);
    } catch (error) {
      this.host.log.warn('DM', 'Could not prepare the profile picture', { error: error instanceof Error ? error.message : String(error) });
      return null;
    }
  }

  /**
   * Adopts the shared profile. `pushed` is what this device just sent: when the same value comes back only
   * its timestamp is kept, so the full-size local avatar is not replaced by its own thumbnail.
   */
  private adopt(profile: DmSelfProfile, pushed: ProfileChange = {}): void {
    const stamps = this.readStamps();
    const change: ProfileChange = {};
    if (profile.nickname && profile.nicknameAt > stamps.nicknameAt) {
      stamps.nicknameAt = profile.nicknameAt;
      if (profile.nickname !== (pushed.nickname ?? this.host.local().nickname)) change.nickname = profile.nickname;
    }
    if (profile.avatarAt > stamps.avatarAt) {
      stamps.avatarAt = profile.avatarAt;
      const same = pushed.avatar !== undefined && profile.avatar === pushed.avatar;
      // A missing picture never erases a local one: remote removal is not something the apps offer.
      if (!same && profile.avatar) change.avatar = profile.avatar;
    }
    this.writeStamps(stamps);
    if (change.nickname !== undefined || change.avatar !== undefined) this.host.apply(change);
  }

  private async push(): Promise<void> {
    const dms = this.host.dms();
    if (!dms) return;
    const stamps = this.readStamps();
    const local = this.host.local();
    const nickname = local.nickname.trim();
    const input: DmSelfProfileInput = {};
    const pushed: ProfileChange = {};
    if (nickname) {
      input.nickname = nickname;
      input.nicknameAt = stamps.nicknameAt;
      pushed.nickname = nickname;
    }
    const thumbnail = local.avatar ? await this.thumbnail(local.avatar) : null;
    if (thumbnail) {
      input.avatar = thumbnail;
      input.avatarAt = stamps.avatarAt;
      pushed.avatar = thumbnail;
    }
    const profile = await dms.setSelfProfile(input);
    if (profile) this.adopt(profile, pushed);
  }

  /** Records an explicit nickname/avatar change and shares it with own devices and friends. */
  async record(fields: { nickname?: boolean; avatar?: boolean }): Promise<void> {
    this.stamp(fields);
    await this.push();
  }

  /** Starts the exchange once DMs are running; the returned function stops listening. */
  async start(): Promise<() => void> {
    const off = this.host.dms()?.bus.on('self-profile', data => { if (data) this.adopt(data.profile); }) ?? (() => undefined);
    await this.push().catch((error: unknown) => {
      this.host.log.warn('DM', 'Profile sync failed to start', { error: error instanceof Error ? error.message : String(error) });
    });
    return off;
  }
}
