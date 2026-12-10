import { MessageType, Permission, serverSoundMimeTypeOf, type ServerSoundPackUpdatedPayload } from '@monky/shared';
import { serverStore } from '../../../stores/serverStore';
import { getSoundLabels, isSoundEffectType, soundEffects, SOUND_EFFECT_TYPES, type SoundEffectType } from '../../../core/SoundEffects';
import { checkPackSound, CUE_VOLUME, fetchPackSound } from '../../../core/serverSoundCache';
import { packSounds } from '../../../core/serverSoundPackSources';
import { base64ToBytes, bytesToBase64 } from '../../../platform/web/webFiles';
import { t } from '../../../i18n';
import { html } from '../../../utils/html';
import { reportError } from '../../../utils/feedback';
import { renderSettingsCard, renderSettingsSection } from '../../settings/settingsLayout';
import type { ServerSettingsContext } from '../ServerSettingsContext';

const DATA_URL = /^data:[^,]*;base64,([A-Za-z0-9+/]*={0,2})$/u;

function operationKey(key: SoundEffectType): string {
  return `serverSound:${key}`;
}

function soundButton(action: 'play' | 'upload' | 'remove', key: SoundEffectType, label: string, hidden = false) {
  const icon = action === 'play' ? 'play_arrow' : action === 'upload' ? 'upload' : 'restart_alt';
  const name = t(action === 'play' ? 'serverSounds.play' : action === 'upload' ? 'serverSounds.upload' : 'serverSounds.remove');
  return html`<button type="button" class="btn btn-secondary" data-server-sound-action="${action}" data-sound="${key}"
    aria-label="${name}: ${label}" data-tooltip="${name}"${hidden ? html` hidden` : null}>
    <span class="material-symbols-outlined md-16" aria-hidden="true">${icon}</span></button>`;
}

/**
 * The server's sound pack (server-sound-pack): each app sound, the one the
 * server plays for its members or the app's own, with a preview, a file to
 * replace it and the way back to the app's sound.
 */
export class ServerSoundsTab {
  public renderHtml(): string {
    const details = serverStore.serverDetails;
    if (!details) return '';
    const supported = details.protocol?.features.includes('server-sound-pack') === true;
    const labels = getSoundLabels();
    const content = supported
      ? html`<fieldset class="server-settings-fieldset" data-server-permission="${Permission.MANAGE_SERVER}"><div class="settings-group-list">${SOUND_EFFECT_TYPES.map((key) => {
        const custom = Boolean(details.soundPack?.[key]);
        return renderSettingsCard({
          item: true, icon: 'music_note', title: labels[key],
          description: html`<span data-server-sound-status="${key}">${t(custom ? 'serverSounds.fromServer' : 'serverSounds.appDefault')}</span>`,
          control: html`${soundButton('play', key, labels[key])}${soundButton('upload', key, labels[key])}${soundButton('remove', key, labels[key], !custom)}`,
          attributes: html`data-server-sound="${key}"`,
        });
      })}</div></fieldset>`
      : html`<p class="settings-group-empty">${t('serverSounds.unsupported')}</p>`;
    return renderSettingsSection({
      id: 'server-sound-pack', label: t('serverSounds.section'), icon: 'graphic_eq',
      description: t('serverSounds.sectionDesc'), content,
    }).toString();
  }

  public attach(root: HTMLElement, context: ServerSettingsContext, signal: AbortSignal): void {
    root.addEventListener('click', (event) => {
      const button = event.target instanceof Element
        ? event.target.closest<HTMLButtonElement>('[data-server-sound-action]') : null;
      const key = button?.dataset.sound;
      if (!button || !root.contains(button) || button.disabled || !isSoundEffectType(key)) return;
      const action = button.dataset.serverSoundAction;
      if (action === 'play') void this.preview(key, context);
      else if (action === 'upload' || action === 'remove') this.change(action, key, context);
    }, { signal });
  }

  public refreshState(root: HTMLElement, context: ServerSettingsContext): void {
    const pack = context.store.serverDetails?.soundPack;
    for (const card of root.querySelectorAll<HTMLElement>('[data-server-sound]')) {
      const key = card.dataset.serverSound;
      if (!isSoundEffectType(key)) continue;
      const custom = Boolean(pack?.[key]);
      const pending = context.operations.isPending(operationKey(key));
      card.setAttribute('aria-busy', String(pending));
      const status = card.querySelector('[data-server-sound-status]');
      if (status) status.textContent = t(custom ? 'serverSounds.fromServer' : 'serverSounds.appDefault');
      for (const button of card.querySelectorAll<HTMLButtonElement>('[data-server-sound-action]')) {
        const action = button.dataset.serverSoundAction;
        if (action === 'remove') button.hidden = !custom;
        if (action !== 'play') button.disabled = pending;
      }
    }
  }

  /** Plays what members hear for this sound on this server: its pack sound, or the app's own. */
  private async preview(key: SoundEffectType, context: ServerSettingsContext): Promise<void> {
    const url = packSounds(context.store.serverDetails?.soundPack, context.client.getHttpBaseUrl())[key];
    if (!url) {
      soundEffects.playDefault(key);
      return;
    }
    const sound = await fetchPackSound(url);
    if (!sound.ok) {
      reportError(t('serverSounds.previewFailed'));
      return;
    }
    const objectUrl = URL.createObjectURL(sound.blob);
    const audio = await soundEffects.playOnce(objectUrl, CUE_VOLUME * sound.gain);
    if (!audio) URL.revokeObjectURL(objectUrl);
    else for (const end of ['ended', 'error'] as const) audio.addEventListener(end, () => URL.revokeObjectURL(objectUrl), { once: true });
  }

  private change(action: 'upload' | 'remove', key: SoundEffectType, context: ServerSettingsContext): void {
    if (context.operations.isPending(operationKey(key))) return;
    void context.operations.run(operationKey(key), getSoundLabels()[key], Permission.MANAGE_SERVER, async () => {
      if (action === 'remove') {
        await context.request<ServerSoundPackUpdatedPayload>(
          [MessageType.SERVER_SOUND_REMOVE, { sound: key }], Permission.MANAGE_SERVER);
        return;
      }
      if (!window.api?.selectSoundFile) throw new Error(t('serverSounds.invalidFile'));
      const dataUrl = await window.api.selectSoundFile();
      if (!dataUrl) return;
      const encoded = DATA_URL.exec(dataUrl)?.[1];
      const bytes = encoded ? base64ToBytes(encoded) : null;
      const mimeType = bytes ? serverSoundMimeTypeOf(bytes) : null;
      if (!bytes || !mimeType || !await checkPackSound(bytes.buffer)) throw new Error(t('serverSounds.invalidFile'));
      await context.request<ServerSoundPackUpdatedPayload>(
        [MessageType.SERVER_SOUND_SET, { sound: key, mimeType, audioBase64: bytesToBase64(bytes) }], Permission.MANAGE_SERVER, 60_000);
    });
  }
}
