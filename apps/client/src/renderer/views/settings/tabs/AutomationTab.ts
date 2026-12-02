import {
  AUTOMATION_CAPABILITIES, type AutomationCapability, type AutomationConnection, type AutomationMutation,
  type AutomationMutationResult, type AutomationSnapshot,
} from '@monky/shared';
import { sessionManager } from '../../../core/SessionManager';
import { connectionStore } from '../../../stores/connectionStore';
import { t, type TranslationKey } from '../../../i18n';
import { html, type SafeHtml } from '../../../utils/html';
import { renderSwitch } from '../../../utils/formControls';
import { copyText, reportError } from '../../../utils/feedback';
import { preserveViewState } from '../../../utils/preserveViewState';
import { cancelVisibilityMotion, setSurfaceVisible } from '../../../utils/surfaceVisibility';
import { showConfirm } from '../../Dialog';
import { renderSettingsCard, renderSettingsSection } from '../settingsLayout';
import '../automation.css';

const SCOPE_ICONS: Record<AutomationCapability, string> = {
  read: 'visibility', send_messages: 'send', create_events: 'event', control_calls: 'call',
  files: 'attach_file', direct_messages: 'forum', update_status: 'mood',
};
const RESULT_ICONS: Record<AutomationSnapshot['audit'][number]['result'], string> = {
  completed: 'check_circle', rejected: 'block', unknown: 'help',
};
const CONNECTION_ACTIONS: ReadonlyArray<{ id: 'edit' | 'rotate' | 'revoke'; icon: string; label: TranslationKey; danger?: boolean }> = [
  { id: 'edit', icon: 'edit', label: 'common.edit' },
  { id: 'rotate', icon: 'sync', label: 'automation.reconnect' },
  { id: 'revoke', icon: 'block', label: 'automation.revoke', danger: true },
];

export class AutomationTab {
  private lifetime = new AbortController();
  private unsubscribe: (() => void) | null = null;
  private root: HTMLElement | null = null;
  private snapshot: AutomationSnapshot | null = null;
  private updateVersion = 0;
  /** What the panel under the assistants shows now; it opens in the tab, never as a modal over the settings. */
  private panel: { connectionId: string | null; controller: AbortController } | null = null;

  renderHtml(): string {
    return html`${renderSettingsSection({
      id: 'automation-integration', icon: 'smart_toy', label: t('automation.integration'), description: t('automation.description'),
      content: html`${renderSettingsCard({
        icon: 'power_settings_new', title: t('automation.enabled'), titleId: 'automation-enabled-title',
        description: html`<span data-automation-status role="status"></span>`,
        control: renderSwitch({ id: 'automation-enabled', labelledBy: 'automation-enabled-title', checked: false }),
      })}
      ${renderSettingsCard({
        icon: 'link', title: t('automation.address'),
        description: html`<code class="automation-url" data-automation-url></code>`,
        control: html`<button type="button" class="btn btn-secondary" data-action="change_port">
          <span class="material-symbols-outlined md-16" aria-hidden="true">autorenew</span>${t('automation.newPort')}</button>`,
      })}`,
    })}
    ${renderSettingsSection({
      id: 'automation-assistants', icon: 'group', label: t('automation.assistants'), description: t('automation.assistantsDescription'),
      content: html`<div class="settings-group-list automation-list" data-automation-connections></div>
        <div class="settings-group-actions"><button type="button" class="btn btn-primary" data-action="add" aria-expanded="false" aria-controls="automation-panel">
          <span class="material-symbols-outlined md-16" aria-hidden="true">add</span>${t('automation.add')}</button></div>
        <div class="automation-panel" id="automation-panel" data-automation-panel hidden></div>`,
    })}
    ${renderSettingsSection({
      id: 'automation-history', icon: 'history', label: t('automation.history'),
      content: html`<div class="settings-group-list automation-list" data-automation-history></div>`,
    })}`.toString();
  }

  async attachEvents(root: HTMLElement): Promise<void> {
    this.cleanup();
    this.lifetime = new AbortController();
    const signal = this.lifetime.signal;
    this.root = root;
    root.addEventListener('change', event => {
      if (event.target instanceof HTMLInputElement && event.target.id === 'automation-enabled') {
        void this.mutate({ action: 'enable', enabled: event.target.checked });
      }
    }, { signal });
    root.addEventListener('click', event => {
      const button = event.target instanceof Element ? event.target.closest<HTMLButtonElement>('[data-action]') : null;
      if (!button || button.disabled) return;
      const connection = this.snapshot?.connections.find(item => item.id === button.dataset.connection);
      switch (button.dataset.action) {
        case 'add': if (this.panel?.connectionId === null) this.closePanel(); else this.edit(); break;
        case 'edit': if (connection) this.edit(connection); break;
        case 'change_port': void this.mutate({ action: 'change_port' }); break;
        case 'revoke': if (connection) void this.mutate({ action: 'revoke', id: connection.id }); break;
        case 'rotate': {
          if (!this.snapshot?.url) { reportError(t('automation.enableFirst')); break; }
          if (connection) void this.reconnect(connection);
          break;
        }
      }
    }, { signal });
    this.unsubscribe = window.api.onAutomationChanged(snapshot => {
      if (!signal.aborted) { this.updateVersion++; this.snapshot = snapshot; this.render(); }
    });
    const version = this.updateVersion;
    try {
      const snapshot = await window.api.getAutomationSnapshot();
      if (signal.aborted) return;
      if (version === this.updateVersion) this.snapshot = snapshot;
      this.render();
      if (snapshot.error) reportError(t(`automation.error.${snapshot.error}`));
    } catch { if (!signal.aborted) reportError(t('automation.error.failed')); }
  }

  private render(): void {
    const root = this.root;
    const snapshot = this.snapshot;
    if (!root || !snapshot) return;
    const enabled = root.querySelector<HTMLInputElement>('#automation-enabled');
    if (enabled) enabled.checked = snapshot.enabled;
    const status = root.querySelector('[data-automation-status]');
    if (status) status.textContent = t(snapshot.error ? 'automation.unavailable' : snapshot.url ? 'automation.running' : 'automation.stopped');
    const url = root.querySelector('[data-automation-url]');
    if (url) url.textContent = snapshot.url ?? t('automation.addressUnavailable');
    const shown = this.panel?.connectionId;
    if (shown && !snapshot.connections.some(connection => connection.id === shown)) this.closePanel({ immediate: true });
    const list = root.querySelector<HTMLElement>('[data-automation-connections]');
    if (list) preserveViewState(list, () => {
      list.innerHTML = html`${snapshot.connections.length ? snapshot.connections.map(connection => renderSettingsCard({
        icon: 'smart_toy', title: connection.name, item: true, attributes: html`data-connection="${connection.id}"`,
        description: connection.capabilities.map(scope => t(`automation.scope.${scope}`)).join(' · '),
        control: html`${CONNECTION_ACTIONS.map(action => html`<button type="button" class="btn ${action.danger ? 'btn-danger' : 'btn-secondary'}"
          data-action="${action.id}" data-connection="${connection.id}"${action.id === 'edit' ? html` aria-controls="automation-panel"` : null}><span class="material-symbols-outlined md-16" aria-hidden="true">${action.icon}</span>${t(action.label)}</button>`)}`,
      })) : html`<p class="settings-group-empty">${t('automation.noConnections')}</p>`}`.toString();
    }, { itemKeys: ['data-connection'], fallback: () => root.querySelector('[data-action=add]') });
    const history = root.querySelector<HTMLElement>('[data-automation-history]');
    if (history) history.innerHTML = html`${snapshot.audit.length ? [...snapshot.audit].reverse().map(entry => renderSettingsCard({
      icon: RESULT_ICONS[entry.result], item: true, title: `${entry.connection} · ${t(`automation.tool.${entry.tool}`)}`,
      description: [new Date(entry.timestamp).toLocaleString(), t(`automation.${entry.result}`), entry.destination].filter(Boolean).join(' · '),
    })) : html`<p class="settings-group-empty">${t('automation.noHistory')}</p>`}`.toString();
  }

  private async mutate(input: AutomationMutation): Promise<AutomationMutationResult | null> {
    const signal = this.lifetime.signal;
    const version = this.updateVersion;
    try {
      const result = await window.api.mutateAutomation(input);
      if (signal.aborted) return null;
      if (version === this.updateVersion) this.snapshot = result.snapshot;
      this.render();
      const error = result.error ?? result.snapshot.error;
      if (error) { reportError(t(`automation.error.${error}`)); return null; }
      return result;
    } catch { if (!signal.aborted) reportError(t('automation.error.failed')); return null; }
  }

  private edit(connection?: AutomationConnection): void {
    if (!this.snapshot?.url) { reportError(t('automation.enableFirst')); return; }
    const servers = new Map<string, string>();
    for (const server of connectionStore.savedServers) if (server.serverId) servers.set(server.serverId, server.name);
    for (const session of sessionManager.getAll()) {
      const server = session.serverStore.serverDetails;
      if (server) servers.set(server.id, server.name);
    }
    for (const id of connection?.serverIds ?? []) if (!servers.has(id)) servers.set(id, id);
    const opened = this.openPanel(connection?.id ?? null, html`
      <div class="settings-card-title" id="automation-panel-title"><span class="material-symbols-outlined md-16" aria-hidden="true">${connection ? 'edit' : 'add'}</span>${t(connection ? 'automation.edit' : 'automation.add')}</div>
      <div class="form-group"><label for="automation-assistant-name">${t('automation.name')}</label>
        <input id="automation-assistant-name" type="text" name="assistant" maxlength="80" value="${connection?.name ?? ''}"></div>
      <div class="form-group" role="group" aria-labelledby="automation-servers-label"><label id="automation-servers-label">${t('automation.servers')}</label>
        ${servers.size ? [...servers].map(([id, name], index) => renderSettingsCard({
          icon: 'dns', title: name, item: true, titleId: `automation-server-${index}`,
          control: renderSwitch({ labelledBy: `automation-server-${index}`, checked: connection?.serverIds.includes(id) ?? false, attributes: html`data-server="${id}"` }),
        })) : html`<p class="settings-group-empty">${t('automation.noServers')}</p>`}</div>
      <div class="form-group" role="group" aria-labelledby="automation-actions-label"><label id="automation-actions-label">${t('automation.actions')}</label>
        ${AUTOMATION_CAPABILITIES.map(scope => renderSettingsCard({
          icon: SCOPE_ICONS[scope], title: t(`automation.scope.${scope}`), titleId: `automation-scope-${scope}`,
          control: renderSwitch({ labelledBy: `automation-scope-${scope}`, checked: connection?.capabilities.includes(scope) ?? false, attributes: html`data-scope="${scope}"` }),
        }))}</div>
      <div class="automation-panel-actions"><button type="button" class="btn btn-secondary" data-panel-close>${t('common.cancel')}</button>
        <button type="button" class="btn btn-primary" data-save>${t('common.save')}</button></div>`);
    if (!opened) return;
    const { host, signal } = opened;
    const nameInput = host.querySelector<HTMLInputElement>('[name=assistant]');
    const buttons = [...host.querySelectorAll<HTMLButtonElement>('[data-save], [data-panel-close]')];
    let busy = false;
    const save = (): void => {
      if (busy || !nameInput) return;
      const name = nameInput.value.trim();
      const serverIds = [...host.querySelectorAll<HTMLInputElement>('[data-server]:checked')].flatMap(input => input.dataset.server ? [input.dataset.server] : []);
      const capabilities = AUTOMATION_CAPABILITIES.filter(scope => host.querySelector<HTMLInputElement>(`[data-scope="${scope}"]`)?.checked);
      if (!name) { reportError(t('automation.error.invalid_input'), { field: nameInput, focus: true }); return; }
      if (!serverIds.length || !capabilities.length) { reportError(t('automation.error.invalid_input')); return; }
      busy = true;
      buttons.forEach(button => { button.disabled = true; });
      void this.mutate({ action: 'save', connection: { id: connection?.id, name, serverIds, capabilities } }).then(result => {
        if (signal.aborted) return;
        busy = false;
        buttons.forEach(button => { button.disabled = false; });
        if (!result) return;
        if (result.credential) this.showCredential(result);
        else this.closePanel();
      });
    };
    host.querySelector('[data-save]')?.addEventListener('click', save, { signal });
    // Enter saves this form; the settings around it have no form to submit.
    nameInput?.addEventListener('keydown', event => { if (event.key === 'Enter') { event.preventDefault(); save(); } }, { signal });
    nameInput?.focus({ preventScroll: true });
  }

  /** A new credential replaces the current one, which stops working at once: the person confirms first. */
  private async reconnect(connection: AutomationConnection): Promise<void> {
    const signal = this.lifetime.signal;
    const confirmed = await showConfirm({
      title: t('automation.reconnectTitle'),
      message: t('automation.reconnectMessage', { name: connection.name }),
      confirmLabel: t('automation.reconnect'),
      variant: 'warning',
      signal,
    });
    if (!confirmed || signal.aborted) return;
    const result = await this.mutate({ action: 'rotate', id: connection.id });
    if (result?.credential && !signal.aborted) this.showCredential(result);
  }

  /** The credential appears only once: in the same panel, right after it is generated. */
  private showCredential(result: AutomationMutationResult): void {
    const credential = result.credential;
    const url = result.snapshot.url;
    if (!credential || !url) return;
    const name = `monky-${credential.id.replaceAll('-', '').slice(0, 12)}`;
    const values: Record<string, string> = {
      url,
      token: credential.token,
      prompt: t('automation.prompt', { name, url, token: credential.token }),
    };
    const field = (key: 'url' | 'token', label: string, copyLabel: string) => html`
      <div class="automation-field"><span>${label}</span>
        <div class="automation-copy-row"><code>${values[key]}</code>
          <button type="button" class="btn btn-secondary" data-copy="${key}" aria-label="${copyLabel}" title="${copyLabel}">
            <span class="material-symbols-outlined md-16" aria-hidden="true">content_copy</span></button></div></div>`;
    const opened = this.openPanel(credential.id, html`<div class="automation-setup">
      <div class="settings-card-title" id="automation-panel-title"><span class="material-symbols-outlined md-16" aria-hidden="true">key</span>${t('automation.setup')}</div>
      <p class="settings-group-desc">${t('automation.setupDescription')}</p>
      ${field('url', t('automation.setupUrl'), t('automation.copyUrl'))}
      ${field('token', t('automation.setupToken'), t('automation.copyToken'))}
      <div class="automation-panel-actions"><button type="button" class="btn btn-secondary" data-panel-close>${t('common.close')}</button>
        <button type="button" class="btn btn-primary" data-copy="prompt">
          <span class="material-symbols-outlined md-16" aria-hidden="true">content_copy</span>${t('automation.copyPrompt')}</button></div></div>`);
    if (!opened) return;
    opened.host.addEventListener('click', event => {
      const key = event.target instanceof Element ? event.target.closest<HTMLElement>('[data-copy]')?.dataset.copy : undefined;
      const text = key ? values[key] : undefined;
      if (text) void copyText(text, { copied: t('automation.copied'), failed: t('automation.copyFailed') });
    }, { signal: opened.signal });
    opened.host.querySelector<HTMLButtonElement>('[data-copy="prompt"]')?.focus({ preventScroll: true });
  }

  /** Puts `content` in the panel under the assistants, replacing what it showed, and unfolds it. */
  private openPanel(connectionId: string | null, content: SafeHtml): { host: HTMLElement; signal: AbortSignal } | null {
    const host = this.root?.querySelector<HTMLElement>('[data-automation-panel]');
    if (!host) return null;
    this.panel?.controller.abort();
    const controller = new AbortController();
    this.lifetime.signal.addEventListener('abort', () => controller.abort(), { once: true, signal: controller.signal });
    this.panel = { connectionId, controller };
    host.innerHTML = html`<div class="automation-panel-body" role="group" aria-labelledby="automation-panel-title">${content}</div>`.toString();
    host.querySelector('[data-panel-close]')?.addEventListener('click', () => this.closePanel(), { signal: controller.signal });
    this.root?.querySelector('[data-action=add]')?.setAttribute('aria-expanded', String(connectionId === null));
    setSurfaceVisible(host, true, 'panel');
    return { host, signal: controller.signal };
  }

  /** Folds the panel and gives the focus back to the button that opened it; `immediate` drops revoked content at once. */
  private closePanel(options: { immediate?: boolean } = {}): void {
    const panel = this.panel;
    const root = this.root;
    const host = root?.querySelector<HTMLElement>('[data-automation-panel]');
    if (!panel || !root || !host) return;
    this.panel = null;
    panel.controller.abort();
    const add = root.querySelector<HTMLElement>('[data-action=add]');
    add?.setAttribute('aria-expanded', 'false');
    const trigger = options.immediate ? add
      : root.querySelector<HTMLElement>(`[data-action=edit][data-connection="${CSS.escape(panel.connectionId ?? '')}"]`) ?? add;
    const hadFocus = host.contains(document.activeElement);
    if (options.immediate) {
      cancelVisibilityMotion(host);
      host.hidden = true;
      host.innerHTML = '';
    } else setSurfaceVisible(host, false, 'panel', undefined, () => { if (!this.panel) host.innerHTML = ''; });
    if (hadFocus || !options.immediate) trigger?.focus({ preventScroll: true });
  }

  cleanup(): void {
    this.lifetime.abort();
    this.panel = null;
    this.unsubscribe?.();
    this.unsubscribe = null;
    this.root = null;
    this.snapshot = null;
  }
}
