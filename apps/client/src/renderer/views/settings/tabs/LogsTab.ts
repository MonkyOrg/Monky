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
      <div data-settings-section="logging" data-settings-label="${escapeHtml(t('settings.logsSection'))}" class="settings-group">
        <label class="settings-group-title">
          <span class="material-symbols-outlined md-16" aria-hidden="true">description</span>
          ${t('settings.logsSection')}
        </label>
        <small class="settings-group-desc">
          ${t('settings.logsDesc')}
        </small>

        <div class="settings-card">
          <div class="settings-card-info">
            <label class="settings-card-title" for="checkbox-logs-enabled">
              <span class="material-symbols-outlined md-16" aria-hidden="true">toggle_on</span>
              ${t('settings.logsEnabled')}
            </label>
            <div class="settings-card-desc">
              ${t('settings.logsEnabledDesc')}
            </div>
          </div>
          ${renderSwitch({ id: 'checkbox-logs-enabled', label: t('settings.logsEnabled'), checked: false })}
        </div>
      </div>

      <!-- Size Limit -->
      <div data-settings-section="log-size" data-settings-label="${escapeHtml(t('settings.logsSizeLimit'))}" class="settings-group">
        <label for="select-logs-max-size" class="settings-group-title">
          <span class="material-symbols-outlined md-16" aria-hidden="true">storage</span>
          ${t('settings.logsSizeLimit')}
        </label>
        <select id="select-logs-max-size">
          <option value="10485760">10 MB</option>
          <option value="26214400">25 MB</option>
          <option value="52428800">50 MB</option>
          <option value="104857600">100 MB</option>
          <option value="209715200">200 MB</option>
        </select>
        <div class="settings-card-desc" id="logs-current-size"></div>
      </div>

      <!-- Actions -->
      <div data-settings-section="log-actions" data-settings-label="${escapeHtml(t('settings.logsActions'))}" class="settings-group">
        <label class="settings-group-title">
          <span class="material-symbols-outlined md-16" aria-hidden="true">build</span>
          ${t('settings.logsActions')}
        </label>
        <div class="settings-group-actions">
          <button id="btn-export-logs" class="btn btn-secondary">
            <span class="material-symbols-outlined md-16" aria-hidden="true">download</span>
            ${t('settings.logsExport')}
          </button>
          <button id="btn-send-logs" class="btn btn-secondary">
            <span class="material-symbols-outlined md-16" aria-hidden="true">send</span>
            ${t('settings.logsSendToChannel')}
          </button>
          <button id="btn-clear-logs" class="btn btn-secondary settings-btn-danger">
            <span class="material-symbols-outlined md-16" aria-hidden="true">delete_sweep</span>
            ${t('settings.logsClear')}
          </button>
        </div>
        <div class="settings-card-desc" id="logs-action-status"></div>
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
