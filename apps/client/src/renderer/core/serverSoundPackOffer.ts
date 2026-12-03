import type { ServerSoundPack } from '@monky/shared';
import { appEvents } from './EventBus';
import { sessionManager } from './SessionManager';
import { serverSoundPack } from './serverSoundPack';
import { MAX_MUTED_SOUND_PACK_OFFERS, shouldOfferSoundPack } from './serverSoundPackSources';
import { currentEventOrigin } from './sessionRouting';
import { settingsStore } from '../stores/settingsStore';
import { voiceStore } from '../stores/voiceStore';
import { reportError } from '../utils/feedback';
import { showOfferNotice, showSuccessToast } from '../views/CopyToast';
import { t } from '../i18n';

const hasSounds = (pack: ServerSoundPack | undefined) => Boolean(pack && Object.keys(pack).length);

/**
 * Tells the person a server has its own app sounds (server-sound-pack), on
 * connecting to it or joining its call, and lets them use those sounds, leave
 * it for now (until the app opens again) or never be asked for that server.
 */
export class ServerSoundPackOffer {
  /** Servers already offered since the app opened, whatever the answer. */
  private readonly offered = new Set<string>();
  private unbind: Array<() => void> = [];

  public start(): void {
    if (this.unbind.length) return;
    this.unbind = [
      appEvents.on('network.connected', () => {
        const origin = currentEventOrigin();
        // After the store of that server took in what signing in brought.
        if (origin) queueMicrotask(() => this.consider(origin));
      }),
      appEvents.on('voice.channel_changed', () => {
        const key = voiceStore.voiceSessionKey;
        if (key) this.consider(key);
      }),
    ];
  }

  public dispose(): void {
    for (const off of this.unbind) off();
    this.unbind = [];
  }

  public consider(sessionKey: string): void {
    const details = sessionManager.get(sessionKey)?.serverStore.serverDetails;
    if (!details || !shouldOfferSoundPack({
      hasPack: hasSounds(details.soundPack),
      serverId: details.id,
      sessionKey,
      mode: settingsStore.serverSoundPackMode,
      pinnedKey: settingsStore.serverSoundPackPinned?.sessionKey ?? null,
      offeredThisRun: this.offered,
      muted: settingsStore.serverSoundPackOfferMuted,
    })) return;
    this.offered.add(details.id);
    const { id: serverId, name } = details;
    showOfferNotice({
      title: t('serverSounds.offerTitle', { name }),
      message: t('serverSounds.offerMessage'),
      actions: [
        {
          label: t('serverSounds.offerUse'),
          run: () => {
            if (serverSoundPack.pin(sessionKey)) showSuccessToast(t('serverSounds.offerUsing', { name }));
            else reportError(t('settings.serverSoundPackNoServers'));
          },
        },
        { label: t('serverSounds.offerLater'), run: () => {} },
        { label: t('serverSounds.offerNever'), run: () => this.mute(serverId) },
      ],
    });
  }

  private mute(serverId: string): void {
    if (settingsStore.serverSoundPackOfferMuted.includes(serverId)) return;
    settingsStore.serverSoundPackOfferMuted = [...settingsStore.serverSoundPackOfferMuted, serverId].slice(-MAX_MUTED_SOUND_PACK_OFFERS);
    settingsStore.save();
  }
}

export const serverSoundPackOffer = new ServerSoundPackOffer();
