import { MessageType, type AppSoundKey } from '@monky/shared';
import { appEvents } from './EventBus';
import { sessionKeyFor, sessionManager } from './SessionManager';
import { ServerSoundCache } from './serverSoundCache';
import { packSounds, samePackSounds, type PackSounds } from './serverSoundPackSources';
import { soundEffects } from './SoundEffects';
import { connectionStore } from '../stores/connectionStore';
import { settingsChanged, settingsStore } from '../stores/settingsStore';
import { firstInitial } from '../utils/initial';
import { serverPictureOf, type ServerPicture } from '../utils/serverPicture';
import { voiceStore } from '../stores/voiceStore';

/**
 * Whose sounds the app plays (server-sound-pack): Monky's own unless the
 * person chose a server's pack, which then plays wherever they are. The
 * chosen pack is kept loaded, so a cue never waits for it.
 */
export class ServerSoundPackController {
  private readonly cache = new ServerSoundCache();
  private unbind: Array<() => void> = [];
  private refreshQueued = false;

  public start(): void {
    if (this.unbind.length) return;
    soundEffects.setPackResolver((key) => {
      const url = this.soundUrl(key);
      return url ? this.cache.ready(url) : null;
    });
    const queue = () => this.queueRefresh();
    this.unbind = [
      appEvents.on('session.connections_changed', queue),
      appEvents.on('network.connected', queue),
      appEvents.on(`message.${MessageType.SERVER_SOUND_PACK_UPDATED}`, queue),
      appEvents.on('settings.updated', (update) => {
        if (settingsChanged(update, 'serverSoundPackMode', 'serverSoundPackPinned')) queue();
      }),
    ];
    this.refresh();
  }

  public dispose(): void {
    for (const off of this.unbind) off();
    this.unbind = [];
    soundEffects.setPackResolver(null);
    this.cache.dispose();
  }

  /** The pack sounds of a connected server, or of the chosen one as last seen; empty when it has none. */
  public soundsOf(sessionKey: string | null): PackSounds {
    if (!sessionKey) return {};
    const session = sessionManager.get(sessionKey);
    const details = session?.serverStore.serverDetails;
    if (session && details) return packSounds(details.soundPack, session.client.getHttpBaseUrl());
    const pinned = settingsStore.serverSoundPackPinned;
    return pinned?.sessionKey === sessionKey ? pinned.sounds : {};
  }

  /** The address of the pack sound that plays for `key` now, or null when Monky's own plays. */
  public soundUrl(key: AppSoundKey): string | null {
    return this.soundsOf(this.chosenKey())[key] ?? null;
  }

  /**
   * Servers whose pack can be chosen, with their picture: the connected ones,
   * and the one chosen before while it is not connected, drawn as the server
   * rail last saw it.
   */
  public pinnableServers(): Array<{ key: string; name: string } & ServerPicture> {
    const servers = sessionManager.getAll().flatMap((session) => {
      const name = session.serverStore.serverDetails?.name;
      return name ? [{ key: session.key, name, ...serverPictureOf(session) }] : [];
    });
    const pinned = settingsStore.serverSoundPackPinned;
    if (pinned && !servers.some(server => server.key === pinned.sessionKey)) {
      const name = pinned.serverName || pinned.sessionKey;
      const saved = connectionStore.savedServers.find(server => sessionKeyFor(server.host, server.port) === pinned.sessionKey);
      servers.push({ key: pinned.sessionKey, name, image: saved?.iconUrl ?? null, initial: firstInitial(name) });
    }
    return servers;
  }

  /** The server the person is with now, the natural one to choose first: the call's, else the one on screen. */
  public currentServerKey(): string | null {
    return voiceStore.voiceSessionKey ?? (sessionManager.isHome() ? null : sessionManager.getActiveKey());
  }

  /** Back to Monky's own sounds; the chosen server is remembered for when the person picks it again. */
  public useAppSounds(): void {
    settingsStore.serverSoundPackMode = 'off';
    settingsStore.save();
  }

  /** Plays the pack of this server from now on; false when it is neither connected nor the one chosen before. */
  public pin(sessionKey: string): boolean {
    const pinned = settingsStore.serverSoundPackPinned;
    const session = sessionManager.get(sessionKey);
    const details = session?.serverStore.serverDetails;
    if (session && details) {
      settingsStore.serverSoundPackPinned = {
        sessionKey, serverName: details.name, sounds: packSounds(details.soundPack, session.client.getHttpBaseUrl()),
      };
    } else if (pinned?.sessionKey !== sessionKey) {
      return false;
    }
    settingsStore.serverSoundPackMode = 'pinned';
    settingsStore.save();
    return true;
  }

  private chosenKey(): string | null {
    return settingsStore.serverSoundPackMode === 'pinned' ? settingsStore.serverSoundPackPinned?.sessionKey ?? null : null;
  }

  /** Several triggers of one change refresh once, after all of them. */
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
    const pinned = settingsStore.serverSoundPackPinned;
    if (!pinned) return;
    const session = sessionManager.get(pinned.sessionKey);
    const details = session?.serverStore.serverDetails;
    if (!session || !details || session.client.getStatus() !== 'CONNECTED') return;
    const sounds = packSounds(details.soundPack, session.client.getHttpBaseUrl());
    if (details.name === pinned.serverName && samePackSounds(sounds, pinned.sounds)) return;
    settingsStore.serverSoundPackPinned = { sessionKey: pinned.sessionKey, serverName: details.name, sounds };
    settingsStore.save();
  }
}

export const serverSoundPack = new ServerSoundPackController();
