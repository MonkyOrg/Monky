import { settingsStore } from '../../../stores/settingsStore';
import { t } from '../../../i18n';
import { escapeHtml } from '../../../utils/html';
import { renderSwitch } from '../../../utils/formControls';

/** The official Discord inside Monky: its rail button and whether it runs while put away. */
export class DiscordTab {
  private unbind: AbortController | null = null;

  public renderHtml(): string {
    return `
      <div class="settings-group">
        <div class="settings-card">
          <div class="settings-card-info">
            <label class="settings-card-title" data-settings-section="discord-web" data-settings-label="${escapeHtml(t('discordWeb.settingLabel'))}" for="checkbox-discord-web">
              <span class="material-symbols-outlined md-16" aria-hidden="true">open_in_browser</span>
              ${t('discordWeb.settingLabel')}
            </label>
            <div class="settings-card-desc">
              ${t('discordWeb.settingDesc')}
            </div>
          </div>
          ${renderSwitch({ id: 'checkbox-discord-web', label: t('discordWeb.settingLabel'), checked: settingsStore.discordWebEnabled })}
        </div>
        <div class="settings-card">
          <div class="settings-card-info">
            <label class="settings-card-title" data-settings-section="discord-web-background" data-settings-label="${escapeHtml(t('discordWeb.backgroundLabel'))}" for="checkbox-discord-web-background">
              <span class="material-symbols-outlined md-16" aria-hidden="true">energy_savings_leaf</span>
              ${t('discordWeb.backgroundLabel')}
            </label>
            <div class="settings-card-desc">
              ${t('discordWeb.backgroundDesc')}
            </div>
            <ul class="settings-card-desc settings-card-points">
              <li>${t('discordWeb.backgroundOn')}</li>
              <li>${t('discordWeb.backgroundOff')}</li>
            </ul>
          </div>
          ${renderSwitch({ id: 'checkbox-discord-web-background', label: t('discordWeb.backgroundLabel'), checked: settingsStore.discordWebBackground })}
        </div>
      </div>
    `;
  }

  public attachEvents(container: HTMLElement): void {
    this.cleanup();
    const unbind = new AbortController();
    this.unbind = unbind;
    const enabled = container.querySelector<HTMLInputElement>('#checkbox-discord-web');
    enabled?.addEventListener('change', () => {
      settingsStore.discordWebEnabled = enabled.checked;
      settingsStore.save();
    }, { signal: unbind.signal });
    const background = container.querySelector<HTMLInputElement>('#checkbox-discord-web-background');
    background?.addEventListener('change', () => {
      settingsStore.discordWebBackground = background.checked;
      settingsStore.save();
    }, { signal: unbind.signal });
  }

  public cleanup(): void {
    this.unbind?.abort();
    this.unbind = null;
  }
}
