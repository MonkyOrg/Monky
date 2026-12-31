import { OWN_SESSIONS_REFRESH_MS, OwnIdentitySessions, type OwnDevice } from '@monky/client-core';
import { sessionManager, type ServerSession } from '../core/SessionManager';
import { connectionStore } from '../stores/connectionStore';
import { getLanguage, t } from '../i18n';
import { html, trustedHtml } from '../utils/html';
import { preserveViewState } from '../utils/preserveViewState';
import { reportError } from '../utils/feedback';
import { renderLoadingIndicator } from '../utils/loadingIndicator';
import { cancelVisibilityMotion, setSurfaceVisible } from '../utils/surfaceVisibility';
import { setButtonLoading } from '../utils/buttonLoading';
import '../styles/identitySessions.css';

type ReachedDevice = OwnDevice<ServerSession>;

export function renderOwnIdentitySessions(): string {
  if (!connectionStore.hasIdentity || connectionStore.guest) return '';
  return String(html`<section class="settings-group identity-sessions" data-settings-section="identity-sessions"
    data-settings-label="${t('identity.sessionsTitle')}" aria-labelledby="identity-sessions-title">
    <div class="identity-sessions-header">
      <h3 id="identity-sessions-title" class="settings-group-title" tabindex="-1"><span class="material-symbols-outlined md-16" aria-hidden="true">devices</span>${t('identity.sessionsTitle')}</h3>
      <button type="button" class="btn btn-secondary" data-refresh>
        <span class="material-symbols-outlined md-16" aria-hidden="true">refresh</span>${t('common.refresh')}
      </button>
    </div>
    <p class="settings-group-desc">${t('identity.sessionsScope')}</p>
    <p class="settings-group-desc" data-session-coverage role="status">${t('common.loading')}</p>
    <div class="identity-sessions-list" data-identity-sessions aria-busy="true">${trustedHtml(renderLoadingIndicator(t('common.loading')))}</div>
  </section>`);
}

/** `onCount` hears how many devices are connected after each reading, or null when no server answered. */
export function mountOwnIdentitySessions(root: HTMLElement, onCount?: (count: number | null) => void): () => void {
  const section = root.querySelector<HTMLElement>('[data-settings-section="identity-sessions"]');
  if (!section) return () => {};
  const publicKey = connectionStore.publicKey;
  const controller = new AbortController();
  const sessions = new OwnIdentitySessions<ServerSession>({
    publicKey,
    servers: () => sessionManager.getAll(),
    failed: (action, error) => {
      if (current()) reportError(t(action === 'read' ? 'identity.sessionsFailed' : 'identity.disconnectFailed'), { log: 'CONNECTION', error });
    },
  });
  let devices: ReachedDevice[] = [];
  let consulted = 0;
  let refreshing = false;
  let changing = false;
  let confirmation: { device: ReachedDevice; button: HTMLButtonElement; panel: HTMLElement } | null = null;
  let submitting = false;
  let renderedContent = '';
  let interval: ReturnType<typeof setInterval> | undefined;
  const dispose = () => {
    if (controller.signal.aborted) return;
    controller.abort();
    clearInterval(interval);
    sessions.cancel();
    list.querySelectorAll<HTMLElement>('[data-device-confirmation]').forEach(cancelVisibilityMotion);
    confirmation = null;
    list.replaceChildren();
  };
  const current = () => {
    if (controller.signal.aborted) return false;
    if (!section.isConnected || !connectionStore.hasIdentity || connectionStore.guest || publicKey !== connectionStore.publicKey) {
      dispose();
      section.remove();
      return false;
    }
    return true;
  };
  const list = section.querySelector<HTMLElement>('[data-identity-sessions]')!;
  const refreshButton = section.querySelector<HTMLButtonElement>('[data-refresh]')!;
  const render = () => preserveViewState(list, () => {
    const content = consulted === 0
      ? String(html`<p class="settings-group-empty">${t('identity.sessionsUnreachable')}</p>`)
      : devices.map(device => html`<article class="settings-card settings-card-item identity-session-card" data-device="${device.id}">
      <div class="settings-card-info">
        <span class="settings-card-title"><span class="material-symbols-outlined md-16" aria-hidden="true">devices</span>
          <span>${t('identity.deviceLabel', { id: device.id.slice(0, 8) })}</span>
          ${device.current ? html`<span class="identity-session-current">${t('identity.thisDevice')}</span>` : ''}
        </span>
        ${device.connections.map(({ server, session }) => html`<p class="identity-session-connection"><span>${server.serverStore.serverDetails?.name ?? server.host}</span>
          <span>${t('identity.connectedSince', { time: new Date(session.connectedAt).toLocaleString(getLanguage()) })}</span></p>`)}
      </div>
      <div class="settings-card-control">
        <button type="button" class="btn btn-danger" data-disconnect-device="${device.id}"
          aria-expanded="false" aria-controls="identity-device-confirm-${device.id}"><span class="material-symbols-outlined md-16" aria-hidden="true">logout</span>${t('identity.disconnectDevice')}</button>
      </div>
      <div class="identity-session-confirmation" id="identity-device-confirm-${device.id}" data-device-confirmation hidden
        role="group" aria-label="${t('identity.disconnectDevice')}">
        <p>${t('identity.disconnectScope', { count: device.connections.length })}</p>
        <div class="identity-session-confirmation-actions">
          <button type="button" class="btn btn-secondary" data-cancel-disconnect>${t('common.cancel')}</button>
          <button type="button" class="btn btn-danger" data-confirm-disconnect>${t('identity.disconnectDevice')}</button>
        </div>
      </div>
    </article>`).join('') || html`<p class="settings-group-empty">${t('identity.noSessions')}</p>`.toString();
    if (renderedContent !== content) {
      list.querySelectorAll<HTMLElement>('[data-device-confirmation]').forEach(cancelVisibilityMotion);
      list.innerHTML = content;
      renderedContent = content;
    }
  }, { itemKeys: ['data-device'], fallback: () => refreshButton });
  const refresh = async () => {
    if (!current() || refreshing || changing) return;
    refreshing = true;
    refreshButton.disabled = true;
    list.setAttribute('aria-busy', 'true');
    const read = await sessions.read();
    if (current() && read && !changing) {
      ({ devices, consulted } = read);
      render();
      onCount?.(consulted === 0 ? null : devices.length);
      section.querySelector('[data-session-coverage]')!.textContent =
        t('identity.sessionsCoverage', { count: consulted, unavailable: read.unavailable });
    }
    if (current()) {
      refreshButton.disabled = changing;
      list.setAttribute('aria-busy', 'false');
    }
    refreshing = false;
  };
  const closeConfirmation = () => {
    if (!confirmation || submitting) return;
    const { button, panel } = confirmation;
    confirmation = null;
    changing = false;
    button.setAttribute('aria-expanded', 'false');
    setSurfaceVisible(panel, false);
    refreshButton.disabled = refreshing;
    if (button.isConnected) button.focus({ preventScroll: true });
  };
  refreshButton.addEventListener('click', () => { void refresh(); }, { signal: controller.signal });
  list.addEventListener('click', event => {
    const target = event.target instanceof Element ? event.target.closest<HTMLButtonElement>('button') : null;
    if (!target || !current() || submitting) return;
    if (target.hasAttribute('data-cancel-disconnect') && confirmation?.panel.contains(target)) {
      closeConfirmation();
      return;
    }
    if (target.hasAttribute('data-confirm-disconnect') && confirmation?.panel.contains(target)) {
      const pending = confirmation;
      submitting = true;
      setButtonLoading(target, true);
      pending.panel.querySelector<HTMLButtonElement>('[data-cancel-disconnect]')!.disabled = true;
      list.setAttribute('aria-busy', 'true');
      void (async () => {
        await sessions.disconnect(pending.device);
        submitting = false;
        if (!current()) return;
        setButtonLoading(target, false);
        pending.panel.querySelector<HTMLButtonElement>('[data-cancel-disconnect]')!.disabled = false;
        closeConfirmation();
        await refresh();
      })();
      return;
    }
    const button = target.hasAttribute('data-disconnect-device') ? target : null;
    const device = devices.find(d => d.id === button?.dataset.disconnectDevice);
    if (!button || !device || !current() || changing) return;
    const panel = button.closest('[data-device]')!.querySelector<HTMLElement>('[data-device-confirmation]')!;
    confirmation = { device, button, panel };
    changing = true;
    refreshButton.disabled = true;
    button.setAttribute('aria-expanded', 'true');
    setSurfaceVisible(panel, true);
    panel.querySelector<HTMLButtonElement>('[data-cancel-disconnect]')!.focus({ preventScroll: true });
  }, { signal: controller.signal });
  interval = setInterval(() => { void refresh(); }, OWN_SESSIONS_REFRESH_MS);
  void refresh();
  return dispose;
}
