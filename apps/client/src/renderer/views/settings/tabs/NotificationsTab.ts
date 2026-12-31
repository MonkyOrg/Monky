import { MessageType } from '@monky/shared';
import { settingsStore } from '../../../stores/settingsStore';
import { sessionManager } from '../../../core/SessionManager';
import { soundEffects, getSoundLabels, isSoundEffectType, SOUND_EFFECT_TYPES } from '../../../core/SoundEffects';
import { appEvents } from '../../../core/EventBus';
import { serverSoundPack } from '../../../core/serverSoundPack';
import type { ServerSoundPackMode } from '@monky/client-core';
import { t } from '../../../i18n';
import { escapeHtml } from '../../../utils/html';
import { pictureOption, showFieldPicture } from '../../../utils/serverPicture';
import { renderChoiceCards, renderSwitch, selectChoiceCard } from '../../../utils/formControls';
import { setSurfaceVisible } from '../../../utils/surfaceVisibility';
import { clientLog } from '../../../core/ClientLogService';
import { reportError } from '../../../utils/feedback';
import { setButtonLoading } from '../../../utils/buttonLoading';
import { haptic, hapticsSupported } from '../../../utils/haptics';

export class NotificationsTab {
  private unbind: (() => void) | null = null;
  private generation = 0;

  public cleanup(): void {
    this.generation++;
    this.unbind?.();
    this.unbind = null;
  }

  public renderHtml(): string {
    return `
      <!-- Chat Notifications -->
      <div data-settings-section="chat-notifications" data-settings-label="${escapeHtml(t('settings.chatNotifications'))}" class="settings-group">
        <label class="settings-group-title">
          <span class="material-symbols-outlined md-16" aria-hidden="true">chat</span>
          ${t('settings.chatNotifications')}
        </label>
        <div class="settings-group-desc">
          ${t('settings.chatNotificationsDesc')}
        </div>
        <div class="settings-card">
          <div class="settings-card-info">
            <label class="settings-card-title" for="checkbox-chat-sound">
              <span class="material-symbols-outlined md-16" aria-hidden="true">notifications_active</span>
              ${t('settings.chatSoundEnabled')}
            </label>
            <div class="settings-card-desc">
              ${t('settings.chatSoundEnabledDesc')}
            </div>
          </div>
          ${renderSwitch({ id: 'checkbox-chat-sound', label: t('settings.chatSoundEnabled'), checked: settingsStore.chatMessageSoundEnabled })}
        </div>
        <div class="settings-card">
          <div class="settings-card-info">
            <label class="settings-card-title" for="checkbox-chat-sound-mentions">
              <span class="material-symbols-outlined md-16" aria-hidden="true">alternate_email</span>
              ${t('settings.chatSoundMentionsOnly')}
            </label>
            <div class="settings-card-desc">
              ${t('settings.chatSoundMentionsDesc')}
            </div>
          </div>
          ${renderSwitch({ id: 'checkbox-chat-sound-mentions', label: t('settings.chatSoundMentionsOnly'), checked: settingsStore.chatMessageSoundMentionsOnly })}
        </div>
      </div>

      <!-- "Chamar a atenção" from people in the same voice channel -->
      <div data-settings-section="voice-attention" data-settings-label="${escapeHtml(t('settings.voiceAttentionEnabled'))}" class="settings-group">
        <div class="settings-card">
          <div class="settings-card-info">
            <label class="settings-card-title" for="checkbox-voice-attention">
              <span class="material-symbols-outlined md-16" aria-hidden="true">notifications_active</span>
              ${t('settings.voiceAttentionEnabled')}
            </label>
            <div class="settings-card-desc">
              ${t('settings.voiceAttentionEnabledDesc')}
            </div>
          </div>
          ${renderSwitch({ id: 'checkbox-voice-attention', label: t('settings.voiceAttentionEnabled'), checked: settingsStore.voiceAttentionEnabled })}
        </div>
      </div>

      ${hapticsSupported() ? `
      <!-- Haptics: only where the device can reply to the touch -->
      <div data-settings-section="haptics" data-settings-label="${escapeHtml(t('settings.haptics'))}" class="settings-group">
        <div class="settings-card">
          <div class="settings-card-info">
            <label class="settings-card-title" for="checkbox-haptics">
              <span class="material-symbols-outlined md-16" aria-hidden="true">vibration</span>
              ${t('settings.haptics')}
            </label>
            <div class="settings-card-desc">
              ${t('settings.hapticsDesc')}
            </div>
          </div>
          ${renderSwitch({ id: 'checkbox-haptics', label: t('settings.haptics'), checked: settingsStore.hapticsEnabled })}
        </div>
      </div>` : ''}

      <!-- Server sound packs (server-sound-pack) -->
      ${this.serverSoundPackHtml()}

      <!-- Custom Sounds -->
      <div data-settings-section="custom-sounds" data-settings-label="${escapeHtml(t('settings.customSounds'))}" class="settings-group">
        <label class="settings-group-title">
          <span class="material-symbols-outlined md-16" aria-hidden="true">music_note</span>
          ${t('settings.customSounds')}
        </label>
        <div id="custom-sounds-list" class="settings-group-list">
          ${this.getCustomSoundsHtml()}
        </div>
        <div class="settings-group-actions">
          <button id="btn-reset-all-sounds" class="btn btn-secondary" ${this.hasCustomSounds() ? '' : 'disabled'}>
            <span class="material-symbols-outlined md-14" aria-hidden="true">restart_alt</span>
            ${t('settings.resetAllSounds')}
          </button>
        </div>
      </div>
    `;
  }

  /** Whose sounds play: Monky's own, or those of one chosen server (server-sound-pack). */
  private serverSoundPackHtml(): string {
    const mode = settingsStore.serverSoundPackMode;
    return `
      <div data-settings-section="server-sound-pack" data-settings-label="${escapeHtml(t('settings.serverSoundPack'))}" class="settings-group">
        <label class="settings-group-title">
          <span class="material-symbols-outlined md-16" aria-hidden="true">graphic_eq</span>
          ${escapeHtml(t('settings.serverSoundPack'))}
        </label>
        <div class="settings-group-desc">
          ${escapeHtml(t('settings.serverSoundPackDesc'))}
        </div>
        ${renderChoiceCards<ServerSoundPackMode>({
    id: 'server-sound-pack-mode', label: t('settings.serverSoundPack'), attribute: 'data-sound-pack-mode', selected: mode,
    choices: [
      { value: 'off', icon: 'music_note', title: t('settings.serverSoundPackOff'), description: t('settings.serverSoundPackOffDesc') },
      { value: 'pinned', icon: 'dns', title: t('settings.serverSoundPackPinned'), description: t('settings.serverSoundPackPinnedDesc') },
    ],
  })}
        <div id="server-sound-pack-server" class="form-group" ${mode === 'pinned' ? '' : 'hidden'}>
          <label for="select-server-sound-pack">${escapeHtml(t('settings.serverSoundPackServer'))}</label>
          <div class="picture-select-field" data-server-sound-pack-field><select id="select-server-sound-pack" class="input-field"></select></div>
        </div>
      </div>`;
  }

  /** Lists the servers that can be chosen, each with its picture, and shows the chosen one's in the closed field. */
  private syncPinnableServers(container: HTMLElement): void {
    const select = container.querySelector<HTMLSelectElement>('#select-server-sound-pack');
    const field = container.querySelector<HTMLElement>('[data-server-sound-pack-field]');
    if (!select || !field) return;
    const servers = serverSoundPack.pinnableServers();
    const pinned = settingsStore.serverSoundPackPinned?.sessionKey ?? '';
    const signature = JSON.stringify(servers);
    // Only a different list replaces the options, so an open popup is not redrawn for nothing.
    if (select.dataset.servers !== signature) {
      select.dataset.servers = signature;
      select.replaceChildren(...servers.map(server => pictureOption(server.name, server.key, server)));
    }
    select.value = pinned;
    const chosen = servers.find(server => server.key === pinned);
    showFieldPicture(field, chosen ?? null);
  }

  /** Brings the sound pack controls and the "from the server" marks in line with what plays now. */
  private refreshServerSoundPack(container: HTMLElement): void {
    const mode = settingsStore.serverSoundPackMode;
    const cards = container.querySelector<HTMLElement>('#server-sound-pack-mode');
    if (cards) selectChoiceCard(cards, 'data-sound-pack-mode', mode);
    const serverBox = container.querySelector<HTMLElement>('#server-sound-pack-server');
    if (serverBox) setSurfaceVisible(serverBox, mode === 'pinned');
    this.syncPinnableServers(container);
    for (const badge of container.querySelectorAll<HTMLElement>('[data-server-sound-badge]')) {
      const key = badge.dataset.serverSoundBadge;
      badge.hidden = !isSoundEffectType(key) || soundEffects.hasCustomSound(key) || !serverSoundPack.soundUrl(key);
    }
  }

  private chooseSoundPackMode(mode: string | undefined, container: HTMLElement): void {
    if (mode === 'off') serverSoundPack.useAppSounds();
    else if (mode === 'pinned') {
      const key = settingsStore.serverSoundPackPinned?.sessionKey ?? serverSoundPack.currentServerKey()
        ?? serverSoundPack.pinnableServers()[0]?.key;
      if (!key || !serverSoundPack.pin(key)) reportError(t('settings.serverSoundPackNoServers'));
    }
    this.refreshServerSoundPack(container);
  }

  private hasCustomSounds(): boolean {
    return Object.values(settingsStore.customSounds).some(Boolean);
  }

  public getCustomSoundsHtml(): string {
    const labels = getSoundLabels();
    return SOUND_EFFECT_TYPES.map((key) => {
      const label = labels[key];
      const isCustom = Boolean(settingsStore.customSounds[key]);
      return `
        <div class="settings-card settings-card-item">
          <span class="settings-card-title settings-card-title-fill">${label}</span>
          ${isCustom ? `<span class="settings-card-value">${t('settings.customBadge')}</span>` : ''}
          <span data-server-sound-badge="${key}" class="settings-card-desc" ${isCustom || !serverSoundPack.soundUrl(key) ? 'hidden' : ''}>${t('settings.serverSoundBadge')}</span>
          <span class="settings-card-control">
          <button class="btn-sound-preview btn btn-secondary" data-sound-key="${key}" title="${t('settings.playSound')}">
            <span class="material-symbols-outlined md-14" aria-hidden="true">play_arrow</span>
          </button>
          <button class="btn-sound-change btn btn-secondary" data-sound-key="${key}" title="${t('settings.changeSound')}">
            <span class="material-symbols-outlined md-14" aria-hidden="true">folder_open</span>
          </button>
          <button class="btn-sound-reset btn btn-secondary" data-sound-key="${key}" title="${t('settings.resetSound')}" ${isCustom ? '' : 'disabled'}>
            <span class="material-symbols-outlined md-14" aria-hidden="true">restart_alt</span>
          </button>
          </span>
        </div>`;
    }).join('');
  }

  public attachEvents(container: HTMLElement): void {
    this.cleanup();
    const generation = this.generation;
    const checkboxChatSound = container.querySelector<HTMLInputElement>('#checkbox-chat-sound');
    const checkboxChatSoundMentions = container.querySelector<HTMLInputElement>('#checkbox-chat-sound-mentions');

    const onChatSound = () => {
      if (checkboxChatSound) {
        settingsStore.chatMessageSoundEnabled = checkboxChatSound.checked;
        settingsStore.save();
      }
    };

    const checkboxHaptics = container.querySelector<HTMLInputElement>('#checkbox-haptics');
    const onHaptics = () => {
      if (checkboxHaptics) {
        settingsStore.hapticsEnabled = checkboxHaptics.checked;
        settingsStore.save();
        // The tap itself came before the reply was on: it confirms that it now is.
        if (checkboxHaptics.checked) haptic('selection');
      }
    };

    const onMentions = () => {
      if (checkboxChatSoundMentions) {
        settingsStore.chatMessageSoundMentionsOnly = checkboxChatSoundMentions.checked;
        settingsStore.save();
      }
    };

    const checkboxVoiceAttention = container.querySelector<HTMLInputElement>('#checkbox-voice-attention');
    const onVoiceAttention = () => {
      if (checkboxVoiceAttention) {
        settingsStore.voiceAttentionEnabled = checkboxVoiceAttention.checked;
        settingsStore.save();
        sessionManager.setVoiceAttentionEnabled(checkboxVoiceAttention.checked);
      }
    };

    const onClick = (event: MouseEvent) => {
      const button = event.target instanceof Element ? event.target.closest<HTMLButtonElement>(
        '.btn-sound-preview, .btn-sound-change, .btn-sound-reset, #btn-reset-all-sounds') : null;
      if (!button || !container.contains(button) || button.disabled) return;
      event.preventDefault();
      void this.handleSoundAction(button, container, generation);
    };
    checkboxChatSound?.addEventListener('change', onChatSound);
    checkboxChatSoundMentions?.addEventListener('change', onMentions);
    checkboxVoiceAttention?.addEventListener('change', onVoiceAttention);
    checkboxHaptics?.addEventListener('change', onHaptics);
    container.addEventListener('click', onClick);
    const onModeCard = (event: MouseEvent) => {
      const card = event.target instanceof Element ? event.target.closest<HTMLButtonElement>('[data-sound-pack-mode]') : null;
      if (card && container.contains(card)) this.chooseSoundPackMode(card.dataset.soundPackMode, container);
    };
    const serverSelect = container.querySelector<HTMLSelectElement>('#select-server-sound-pack');
    const onServerSelect = () => {
      if (serverSelect?.value && !serverSoundPack.pin(serverSelect.value)) reportError(t('settings.serverSoundPackNoServers'));
      this.refreshServerSoundPack(container);
    };
    container.addEventListener('click', onModeCard);
    serverSelect?.addEventListener('change', onServerSelect);
    this.syncPinnableServers(container);
    // After the store of the server that sent it took the change in.
    const refreshPack = () => queueMicrotask(() => {
      if (generation === this.generation && container.isConnected) this.refreshServerSoundPack(container);
    });
    const unbindPack = [
      appEvents.on('settings.updated', refreshPack),
      appEvents.on('session.changed', refreshPack),
      appEvents.on('session.connections_changed', refreshPack),
      appEvents.on('server.updated', refreshPack),
      appEvents.on(`message.${MessageType.SERVER_SOUND_PACK_UPDATED}`, refreshPack),
    ];
    this.unbind = () => {
      checkboxChatSound?.removeEventListener('change', onChatSound);
      checkboxChatSoundMentions?.removeEventListener('change', onMentions);
      checkboxVoiceAttention?.removeEventListener('change', onVoiceAttention);
      checkboxHaptics?.removeEventListener('change', onHaptics);
      container.removeEventListener('click', onClick);
      container.removeEventListener('click', onModeCard);
      serverSelect?.removeEventListener('change', onServerSelect);
      for (const off of unbindPack) off();
    };
  }

  private saveCustomSounds(next: typeof settingsStore.customSounds): void {
    const previous = settingsStore.customSounds;
    settingsStore.customSounds = next;
    try {
      settingsStore.save();
    } catch (error: unknown) {
      settingsStore.customSounds = previous;
      throw error;
    }
  }

  private async handleSoundAction(button: HTMLButtonElement, container: HTMLElement, generation: number): Promise<void> {
    const nativePicker = button.classList.contains('btn-sound-change');
    if (nativePicker) setButtonLoading(button, true);
    else button.disabled = true;
    try {
      if (button.id === 'btn-reset-all-sounds') {
        this.saveCustomSounds({});
        soundEffects.loadAll();
      } else {
        const key = button.dataset.soundKey;
        if (!isSoundEffectType(key)) throw new Error('Unknown sound effect control');
        if (button.classList.contains('btn-sound-preview')) {
          soundEffects.play(key);
          return;
        }
        if (button.classList.contains('btn-sound-change')) {
          if (!window.api?.selectSoundFile) throw new Error('Native sound selection is unavailable');
          const dataUrl = await window.api.selectSoundFile();
          if (generation !== this.generation || !button.isConnected || !dataUrl) return;
          this.saveCustomSounds({ ...settingsStore.customSounds, [key]: dataUrl });
          soundEffects.reloadSound(key, dataUrl);
        } else {
          const next = { ...settingsStore.customSounds };
          delete next[key];
          this.saveCustomSounds(next);
          soundEffects.reloadSound(key);
        }
      }
      const list = container.querySelector<HTMLElement>('#custom-sounds-list');
      if (list) list.innerHTML = this.getCustomSoundsHtml();
    } catch (error: unknown) {
      clientLog.warn('AUDIO', 'Could not update custom sound preferences', {
        error: error instanceof Error ? error.message : String(error),
      });
      if (generation === this.generation && container.isConnected) reportError(t('settings.customSoundFailed'));
    } finally {
      if (button.isConnected) {
        if (nativePicker) setButtonLoading(button, false);
        else button.disabled = false;
      }
      const resetAll = container.querySelector<HTMLButtonElement>('#btn-reset-all-sounds');
      if (resetAll) resetAll.disabled = !this.hasCustomSounds();
    }
  }
}
