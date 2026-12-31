import { CLIENT_LOG_DEFAULTS } from '@monky/shared';
import { clientLog } from '../../../core/ClientLogService';
import { connectionStore } from '../../../stores/connectionStore';
import { t } from '../../../i18n';
import { escapeHtml } from '../../../utils/html';
import { renderSwitch } from '../../../utils/formControls';
import { openSendLogsModal } from '../SendLogsModal';

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

export class LogsTab {
  private lifetime = new AbortController();

  public renderHtml(): string {
    return `
      <!-- Logging Toggle -->
      <div data-settings-section="logging" data-settings-label="${escapeHtml(t('settings.logsSection'))}" class="form-group" style="margin-bottom: 16px;">
        <label style="display: flex; align-items: center; gap: 6px;">
          <span class="material-symbols-outlined md-16" style="color: var(--accent-primary);" aria-hidden="true">description</span>
          ${t('settings.logsSection')}
        </label>
        <small style="display: block; margin-bottom: 8px; color: var(--text-muted); font-size: var(--font-option-hint);">
          ${t('settings.logsDesc')}
        </small>

        <div class="settings-card">
          <div class="settings-card-info">
            <label class="settings-card-title" style="cursor: pointer;" for="checkbox-logs-enabled">
              <span class="material-symbols-outlined md-16" style="color: var(--accent-primary);" aria-hidden="true">toggle_on</span>
              ${t('settings.logsEnabled')}
            </label>
            <div style="font-size: var(--font-option-hint); color: var(--text-muted);">
              ${t('settings.logsEnabledDesc')}
            </div>
          </div>
          ${renderSwitch({ id: 'checkbox-logs-enabled', label: t('settings.logsEnabled'), checked: false })}
        </div>
      </div>

      <!-- Size Limit -->
      <div data-settings-section="log-size" data-settings-label="${escapeHtml(t('settings.logsSizeLimit'))}" class="form-group" style="margin-bottom: 16px; border-top: 1px solid var(--border-color); padding-top: 14px;">
        <label for="select-logs-max-size" style="display: flex; align-items: center; gap: 6px; margin-bottom: 4px; font-weight: 600;">
          <span class="material-symbols-outlined md-16" style="color: var(--accent-primary);" aria-hidden="true">storage</span>
          ${t('settings.logsSizeLimit')}
        </label>
        <div style="display: flex; align-items: center; gap: 12px;">
          <select id="select-logs-max-size" style="flex: 1; padding: 6px 10px; border-radius: var(--radius-md); border: 1px solid var(--border-color); background: var(--bg-tertiary); color: var(--text-primary); font-size: 13px;">
            <option value="10485760">10 MB</option>
            <option value="26214400">25 MB</option>
            <option value="52428800">50 MB</option>
            <option value="104857600">100 MB</option>
            <option value="209715200">200 MB</option>
          </select>
        </div>
        <div id="logs-current-size" style="font-size: var(--font-option-hint); color: var(--text-muted); margin-top: 4px;"></div>
      </div>

      <!-- Actions -->
      <div data-settings-section="log-actions" data-settings-label="${escapeHtml(t('settings.logsActions'))}" class="form-group" style="border-top: 1px solid var(--border-color); padding-top: 14px;">
        <label style="display: flex; align-items: center; gap: 6px; margin-bottom: 8px;">
          <span class="material-symbols-outlined md-16" style="color: var(--accent-primary);" aria-hidden="true">build</span>
          ${t('settings.logsActions')}
        </label>
        <div style="display: flex; gap: 8px; flex-wrap: wrap;">
          <button id="btn-export-logs" class="btn btn-secondary" style="font-size: 12px; padding: 6px 12px;">
            <span class="material-symbols-outlined md-16" style="margin-right: 4px;" aria-hidden="true">download</span>
            ${t('settings.logsExport')}
          </button>
          <button id="btn-send-logs" class="btn btn-secondary" style="font-size: 12px; padding: 6px 12px;">
            <span class="material-symbols-outlined md-16" style="margin-right: 4px;" aria-hidden="true">send</span>
            ${t('settings.logsSendToChannel')}
          </button>
          <button id="btn-clear-logs" class="btn btn-secondary" style="font-size: 12px; padding: 6px 12px; color: var(--danger-text); border-color: color-mix(in srgb, var(--danger) 40%, transparent);">
            <span class="material-symbols-outlined md-16" style="margin-right: 4px;" aria-hidden="true">delete</span>
            ${t('settings.logsClear')}
          </button>
        </div>
        <div id="logs-action-status" style="font-size: var(--font-option-hint); color: var(--text-muted); margin-top: 6px;"></div>
      </div>
    `;
  }

  public async attachEvents(container: HTMLElement): Promise<void> {
    this.cleanup();
    this.lifetime = new AbortController();
    const signal = this.lifetime.signal;
    const checkboxEnabled = container.querySelector<HTMLInputElement>('#checkbox-logs-enabled');
    const selectMaxSize = container.querySelector<HTMLSelectElement>('#select-logs-max-size');
    const currentSizeEl = container.querySelector<HTMLElement>('#logs-current-size');
    const btnExport = container.querySelector<HTMLButtonElement>('#btn-export-logs');
    const btnClear = container.querySelector<HTMLButtonElement>('#btn-clear-logs');
    const statusEl = container.querySelector<HTMLElement>('#logs-action-status');

    // Load current config
    try {
      const config = await window.api.getClientLogConfig();
      if (checkboxEnabled) checkboxEnabled.checked = config.enabled;
      if (selectMaxSize) selectMaxSize.value = String(config.maxSizeBytes);
    } catch {
      // defaults
      if (checkboxEnabled) checkboxEnabled.checked = CLIENT_LOG_DEFAULTS.enabled;
      if (selectMaxSize) selectMaxSize.value = String(CLIENT_LOG_DEFAULTS.maxSizeBytes);
    }

    // Load current size
    this.updateSize(currentSizeEl);

    // Toggle enabled
    checkboxEnabled?.addEventListener('change', async () => {
      const enabled = checkboxEnabled.checked;
      await window.api.setClientLogConfig({ enabled });
      clientLog.setEnabled(enabled);
      if (statusEl) statusEl.textContent = enabled ? t('settings.logsEnabledStatus') : t('settings.logsDisabledStatus');
    });

    // Size limit
    selectMaxSize?.addEventListener('change', async () => {
      const maxSizeBytes = parseInt(selectMaxSize.value, 10);
      if (maxSizeBytes > 0) {
        await window.api.setClientLogConfig({ maxSizeBytes });
      }
    });

    // Export
    btnExport?.addEventListener('click', async () => {
      if (statusEl) statusEl.textContent = t('settings.logsExporting');
      try {
        const result = await window.api.exportClientLogs(connectionStore.logOwner());
        if (result.success) {
          if (statusEl) statusEl.textContent = t('settings.logsExportSuccess');
        } else if (result.error === 'cancelled') {
          if (statusEl) statusEl.textContent = '';
        } else if (result.error === 'no-logs') {
          if (statusEl) statusEl.textContent = t('settings.logsEmpty');
        } else {
          if (statusEl) statusEl.textContent = t('settings.logsExportError');
        }
      } catch {
        if (statusEl) statusEl.textContent = t('settings.logsExportError');
      }
      this.updateSize(currentSizeEl);
    });

    container.querySelector('#btn-send-logs')?.addEventListener('click', () => openSendLogsModal(signal), { signal });

    // Clear
    btnClear?.addEventListener('click', async () => {
      await window.api.clearClientLogs();
      if (statusEl) statusEl.textContent = t('settings.logsClearSuccess');
      this.updateSize(currentSizeEl);
    });
  }

  public cleanup(): void {
    this.lifetime.abort();
  }

  private async updateSize(el: HTMLElement | null): Promise<void> {
    if (!el) return;
    try {
      const size = await window.api.getClientLogSize();
      el.textContent = `${t('settings.logsCurrentSize')}: ${formatBytes(size)}`;
    } catch {
      el.textContent = '';
    }
  }
}
