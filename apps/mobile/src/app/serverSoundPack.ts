import { createAudioPlayer } from 'expo-audio';
import { Directory, File, Paths } from 'expo-file-system';
import { LIMITS, SERVER_SOUND_EXTENSIONS, serverSoundMimeTypeOf, type AppSoundKey, type ServerSoundMimeType } from '@monky/shared';
import {
  MAX_MUTED_SOUND_PACK_OFFERS, hasPackSounds, packSoundDurationAllowed, packSoundFileName, packSoundGain, packSounds,
  resolveImageUrl, samePackSounds, shouldOfferSoundPack, wavStats, type PackSounds,
} from '@monky/client-core';
import { reportError, reportNotice, reportSuccess } from '../components/feedback';
import { t } from '../i18n';
import { mobileLog } from '../platform/log';
import { monky } from './monky';
import { preferenceEvents, preferences, updatePreferences } from './preferences';
import { setPackCueResolver, type PackCue } from './sounds';

const DIRECTORY = new Directory(Paths.cache, 'server-sounds');
/** A sound released may still be playing (a leave cue): its file goes only after the longest a pack sound lasts. */
const RELEASE_AFTER_MS = LIMITS.SERVER_SOUND_MAX_DURATION_MS + 1000;
/** How long the phone waits to learn how long a compressed sound lasts. */
const PROBE_TIMEOUT_MS = 5000;

/** How long a sound lasts by what the phone's player reads of it, without playing it; NaN when it does not say. */
function probeDurationMs(uri: string): Promise<number> {
  return new Promise((resolve) => {
    let player: ReturnType<typeof createAudioPlayer> | null = null;
    const started = Date.now();
    const poll = setInterval(() => {
      if (player?.isLoaded && player.duration > 0) finish(player.duration * 1000);
      else if (Date.now() - started > PROBE_TIMEOUT_MS) finish(Number.NaN);
    }, 100);
    const finish = (ms: number) => {
      clearInterval(poll);
      player?.remove();
      player = null;
      resolve(ms);
    };
    try {
      player = createAudioPlayer({ uri });
    } catch {
      finish(Number.NaN);
    }
  });
}

/**
 * Whether a sound may be part of a pack, as the desktop checks it: a format every Monky app
 * plays (told by its bytes), within the size and the duration allowed. A WAV is measured to
 * bring it down when loud; a compressed sound, which the phone cannot decode by itself, plays at
 * the cue volume.
 */
export async function checkPackSound(uri: string, bytes: Uint8Array): Promise<{ mimeType: ServerSoundMimeType; gain: number } | null> {
  if (bytes.length < 1 || bytes.length > LIMITS.MAX_SERVER_SOUND_SIZE) return null;
  const mimeType = serverSoundMimeTypeOf(bytes);
  if (!mimeType) return null;
  const stats = mimeType === 'audio/wav' ? wavStats(bytes) : null;
  if (stats) return packSoundDurationAllowed(stats.durationMs) ? { mimeType, gain: packSoundGain(stats.rms) } : null;
  return packSoundDurationAllowed(await probeDurationMs(uri)) ? { mimeType, gain: 1 } : null;
}

/** A kept or fetched pack sound, checked, whose name is also its format and its SHA-256 (the server names each sound so). */
async function checkPackFile(file: File, name: string): Promise<PackCue | null> {
  const size = file.size ?? 0;
  if (size < 1 || size > LIMITS.MAX_SERVER_SOUND_SIZE) return null;
  const bytes = await file.bytes();
  const checked = await checkPackSound(file.uri, bytes);
  if (!checked || `${name.slice(0, 64)}.${SERVER_SOUND_EXTENSIONS[checked.mimeType]}` !== name) return null;
  if ((await file.digest('SHA-256')).toLowerCase() !== name.slice(0, 64)) return null;
  return { uri: file.uri, gain: checked.gain };
}

/**
 * A pack sound brought to this phone and checked. One that is not a sound a pack may hold stays
 * so (its address is its hash); one that could not be reached may be tried again.
 */
export type FetchedPackSound = ({ ok: true } & PackCue) | { ok: false; retry: boolean };

/**
 * Brings a pack sound to the phone's cache, refusing it as soon as it passes the size a pack
 * sound may have, whatever the server announced. It is kept under its hash, so the next time
 * (another app run included) it is only checked again.
 */
export async function fetchPackSound(url: string, signal?: AbortSignal): Promise<FetchedPackSound> {
  const name = packSoundFileName(url);
  if (!name) return { ok: false, retry: false };
  if (!DIRECTORY.exists) DIRECTORY.create({ intermediates: true });
  const target = new File(DIRECTORY, name);
  if (target.exists) {
    const kept = await checkPackFile(target, name).catch(() => null);
    if (kept) return { ok: true, ...kept };
    target.delete();
  }
  const download = new AbortController();
  const abort = () => download.abort();
  signal?.addEventListener('abort', abort);
  // A moved File follows its file: once in place, nothing is left behind to clean up.
  let part: File | null = new File(DIRECTORY, `${name}.${Date.now()}-${Math.random().toString(36).slice(2)}.part`);
  try {
    let tooBig = false;
    try {
      await File.downloadFileAsync(url, part, {
        idempotent: true,
        signal: download.signal,
        onProgress: ({ bytesWritten }) => {
          if (bytesWritten <= LIMITS.MAX_SERVER_SOUND_SIZE) return;
          tooBig = true;
          download.abort();
        },
      });
    } catch (error) {
      if (tooBig) return { ok: false, retry: false };
      if (!signal?.aborted) {
        mobileLog.warn('AUDIO', 'A server sound could not be reached; the app sound plays meanwhile', {
          error: error instanceof Error ? error.message : String(error),
        });
      }
      return { ok: false, retry: true };
    }
    const fetched: File = part;
    const checked = await checkPackFile(fetched, name).catch(() => null);
    if (!checked) {
      mobileLog.warn('AUDIO', 'A server sound was left out: too big, too long or not audio; the app sound plays instead');
      return { ok: false, retry: false };
    }
    if (signal?.aborted) return { ok: false, retry: true };
    fetched.moveSync(target, { overwrite: true });
    part = null;
    return { ok: true, uri: target.uri, gain: checked.gain };
  } finally {
    signal?.removeEventListener('abort', abort);
    if (part?.exists) part.delete();
  }
}

interface Entry {
  /** `unreachable` is fetched again the next time the sound is wanted; `invalid` never, its address being its hash. */
  state: 'loading' | 'ready' | 'unreachable' | 'invalid';
  cue?: PackCue;
  abort: AbortController;
  releaseTimer?: ReturnType<typeof setTimeout>;
}

/**
 * The sounds of the pack that may play, on the phone before they are needed: a cue never waits
 * for the network. What is no longer wanted leaves the cache, so it holds one pack at most.
 */
class PackSoundCache {
  private readonly entries = new Map<string, Entry>();
  private swept = false;

  /** Keeps exactly these sounds ready, fetching the missing ones and letting the others go. */
  public retain(urls: Iterable<string>): void {
    const wanted = new Set(urls);
    for (const url of wanted) {
      const entry = this.entries.get(url);
      if (entry?.state === 'unreachable') this.release(url);
      if (!this.entries.has(url)) this.load(url);
      else if (entry && entry.releaseTimer !== undefined) {
        clearTimeout(entry.releaseTimer);
        entry.releaseTimer = undefined;
      }
    }
    for (const [url, entry] of this.entries) {
      if (!wanted.has(url) && entry.releaseTimer === undefined) entry.releaseTimer = setTimeout(() => this.release(url), RELEASE_AFTER_MS);
    }
    if (!this.swept) this.sweep(wanted);
  }

  /** The sound at `url` ready to play, or null while it loads, after it failed, or when it was never asked for. */
  public ready(url: string): PackCue | null {
    const entry = this.entries.get(url);
    return entry?.state === 'ready' && entry.cue ? entry.cue : null;
  }

  public dispose(): void {
    for (const url of [...this.entries.keys()]) this.release(url);
  }

  /** What an earlier run left that the pack in use does not hold. */
  private sweep(wanted: ReadonlySet<string>): void {
    this.swept = true;
    if (!DIRECTORY.exists) return;
    const keep = new Set([...wanted].map(packSoundFileName));
    for (const entry of DIRECTORY.list()) {
      if (entry instanceof File && !keep.has(entry.name)) entry.delete();
    }
  }

  private load(url: string): void {
    const entry: Entry = { state: 'loading', abort: new AbortController() };
    this.entries.set(url, entry);
    void fetchPackSound(url, entry.abort.signal).then((fetched) => {
      if (this.entries.get(url) !== entry) return;
      if (!fetched.ok) {
        entry.state = fetched.retry ? 'unreachable' : 'invalid';
        return;
      }
      entry.cue = { uri: fetched.uri, gain: fetched.gain };
      entry.state = 'ready';
    });
  }

  private release(url: string): void {
    const entry = this.entries.get(url);
    if (!entry) return;
    this.entries.delete(url);
    if (entry.releaseTimer !== undefined) clearTimeout(entry.releaseTimer);
    entry.abort.abort();
    const name = packSoundFileName(url);
    // Two servers may hold the same sound: the file stays while another wanted address names it.
    if (!name || [...this.entries.keys()].some(other => packSoundFileName(other) === name)) return;
    const file = new File(DIRECTORY, name);
    if (file.exists) file.delete();
  }
}

/** A server whose sounds can be chosen, drawn with its picture when it has one. */
export interface PinnableServer {
  key: string;
  name: string;
  icon: string | null;
}

/**
 * Whose sounds the phone plays (server-sound-pack), as on the desktop: Monky's own unless the
 * person chose a server's pack, which then plays wherever they are. The chosen pack is kept on
 * the phone, so a cue never waits for it, and its last known sounds still play while that
 * server is out of reach. A server with sounds of its own offers them once per app run.
 */
export class MobileServerSoundPack {
  private readonly cache = new PackSoundCache();
  /** Servers already offered since the app opened, whatever the answer. */
  private readonly offered = new Set<string>();
  private lastCall: string | null = null;
  private unbind: Array<() => void> = [];
  private refreshQueued = false;

  public start(): () => void {
    if (!this.unbind.length) {
      setPackCueResolver((key) => {
        const url = this.soundUrl(key);
        return url ? this.cache.ready(url) : null;
      });
      const queue = () => this.queueRefresh();
      this.unbind = [
        monky.bus.on('sessions.changed', queue),
        monky.bus.on('server.sound_pack_updated', queue),
        monky.bus.on('server.signed_in', (event) => {
          queue();
          if (event) this.consider(event.key);
        }),
        monky.bus.on('call.changed', () => this.considerCall()),
        preferenceEvents.on('changed', queue),
      ];
      this.refresh();
    }
    return () => this.dispose();
  }

  public dispose(): void {
    for (const off of this.unbind) off();
    this.unbind = [];
    setPackCueResolver(null);
    this.cache.dispose();
  }

  /** The pack sounds of a connected server, or of the chosen one as last seen; empty when it has none. */
  public soundsOf(sessionKey: string | null): PackSounds {
    if (!sessionKey) return {};
    const session = monky.session(sessionKey);
    const details = session?.stores.server.serverDetails;
    if (session && details) return packSounds(details.soundPack, session.client.getHttpBaseUrl());
    const pinned = preferences().serverSoundPackPinned;
    return pinned?.sessionKey === sessionKey ? pinned.sounds : {};
  }

  /** The address of the pack sound that plays for `key` now, or null when Monky's own plays. */
  public soundUrl(key: AppSoundKey): string | null {
    return this.soundsOf(this.chosenKey())[key] ?? null;
  }

  /** The connected servers, and the one chosen before while it is not connected, as it was last seen. */
  public pinnableServers(): PinnableServer[] {
    const servers = monky.allSessions().flatMap((session) => {
      const details = session.stores.server.serverDetails;
      return details?.name
        ? [{ key: session.key, name: details.name, icon: resolveImageUrl(details.iconUrl, session.client.getHttpBaseUrl()) }]
        : [];
    });
    const pinned = preferences().serverSoundPackPinned;
    if (pinned && !servers.some(server => server.key === pinned.sessionKey)) {
      servers.push({ key: pinned.sessionKey, name: pinned.serverName || pinned.sessionKey, icon: null });
    }
    return servers;
  }

  /** The server the person is with now, the natural one to choose first: the call's, else the conversation on screen. */
  public currentServerKey(): string | null {
    return monky.call?.session.key ?? monky.viewingServerKey();
  }

  /** Back to Monky's own sounds; the chosen server is remembered for when the person picks it again. */
  public useAppSounds(): void {
    updatePreferences({ serverSoundPackMode: 'off' });
  }

  /** Plays the pack of this server from now on; false when it is neither connected nor the one chosen before. */
  public pin(sessionKey: string): boolean {
    const session = monky.session(sessionKey);
    const details = session?.stores.server.serverDetails;
    if (session && details) {
      updatePreferences({
        serverSoundPackMode: 'pinned',
        serverSoundPackPinned: { sessionKey, serverName: details.name, sounds: packSounds(details.soundPack, session.client.getHttpBaseUrl()) },
      });
      return true;
    }
    if (preferences().serverSoundPackPinned?.sessionKey !== sessionKey) return false;
    updatePreferences({ serverSoundPackMode: 'pinned' });
    return true;
  }

  /** The first choice when the person turns server sounds on: the one chosen before, the server they are with, or any. */
  public pinDefault(): boolean {
    const key = preferences().serverSoundPackPinned?.sessionKey ?? this.currentServerKey() ?? this.pinnableServers()[0]?.key;
    return !!key && this.pin(key);
  }

  /**
   * Tells the person a server has its own app sounds, on connecting to it or joining its call,
   * and lets them use those sounds, leave it for now (until the app opens again) or never be
   * asked for that server.
   */
  public consider(sessionKey: string): void {
    const details = monky.session(sessionKey)?.stores.server.serverDetails;
    const prefs = preferences();
    if (!details || !shouldOfferSoundPack({
      hasPack: hasPackSounds(details.soundPack),
      serverId: details.id,
      sessionKey,
      mode: prefs.serverSoundPackMode,
      pinnedKey: prefs.serverSoundPackPinned?.sessionKey ?? null,
      offeredThisRun: this.offered,
      muted: prefs.serverSoundPackOfferMuted,
    })) return;
    this.offered.add(details.id);
    const { id: serverId, name } = details;
    reportNotice({
      title: t('serverSounds.offerTitle', { name }),
      message: t('serverSounds.offerMessage'),
      icon: 'graphic-eq',
      visibleMs: 20_000,
      actions: [
        {
          label: t('serverSounds.offerUse'),
          run: () => {
            if (this.pin(sessionKey)) reportSuccess(t('serverSounds.offerUsing', { name }));
            else reportError(null, t('settings.serverSoundPackNoServers'));
          },
        },
        { label: t('serverSounds.offerLater'), run: () => {} },
        { label: t('serverSounds.offerNever'), run: () => this.mute(serverId) },
      ],
    });
  }

  private considerCall(): void {
    const call = monky.call;
    const current = call ? `${call.session.key}\n${call.channelId}` : null;
    if (current === this.lastCall) return;
    this.lastCall = current;
    if (call) this.consider(call.session.key);
  }

  private mute(serverId: string): void {
    const muted = preferences().serverSoundPackOfferMuted;
    if (muted.includes(serverId)) return;
    updatePreferences({ serverSoundPackOfferMuted: [...muted, serverId].slice(-MAX_MUTED_SOUND_PACK_OFFERS) });
  }

  private chosenKey(): string | null {
    const prefs = preferences();
    return prefs.serverSoundPackMode === 'pinned' ? prefs.serverSoundPackPinned?.sessionKey ?? null : null;
  }

  /** Several triggers of one change refresh once, after all of them (and after the stores took the change in). */
  private queueRefresh(): void {
    if (this.refreshQueued) return;
    this.refreshQueued = true;
    queueMicrotask(() => {
      this.refreshQueued = false;
      if (this.unbind.length) this.refresh();
    });
  }

  private refresh(): void {
    this.rememberPinned();
    this.cache.retain(Object.values(this.soundsOf(this.chosenKey())).filter((url): url is string => Boolean(url)));
  }

  /** The chosen server's pack as it is now, so it still plays while that server is out of reach. */
  private rememberPinned(): void {
    const pinned = preferences().serverSoundPackPinned;
    if (!pinned) return;
    const session = monky.session(pinned.sessionKey);
    const details = session?.stores.server.serverDetails;
    if (!session || !details || session.client.getStatus() !== 'CONNECTED') return;
    const sounds = packSounds(details.soundPack, session.client.getHttpBaseUrl());
    if (details.name === pinned.serverName && samePackSounds(sounds, pinned.sounds)) return;
    updatePreferences({ serverSoundPackPinned: { sessionKey: pinned.sessionKey, serverName: details.name, sounds } });
  }
}

export const serverSoundPack = new MobileServerSoundPack();
