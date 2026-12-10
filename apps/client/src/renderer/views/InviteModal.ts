import { createServerInviteLink, MessageType, PUBLIC_IP_INTERFACE_NAME, ServerInviteInfoPayload, ServerNetworkInterface } from '@monky/shared';
import { v4 as uuidv4 } from 'uuid';
import { getActiveNetworkClient, networkClient, type NetworkClient } from '../core/NetworkClient';
import { serverStore } from '../stores/serverStore';
import { connectionStore } from '../stores/connectionStore';
import { sessionManager } from '../core/SessionManager';
import { knownServerPassword } from '../core/hostedServerStart';
import { escapeHtml } from '../utils/html';
import { getLanguage, t } from '../i18n';
import { openModal, type ModalShell } from '../utils/modalShell';
import { copyText, reportError } from '../utils/feedback';
import { setSurfaceVisible } from '../utils/surfaceVisibility';
import { renderLoadingError, renderLoadingSkeleton } from '../utils/loadingSkeleton';
import { parseServerUrl } from '../utils/serverAddress';

/** The select value of the TLS address of this connection. */
const TLS_OPTION = '__tls__';

function isNetworkInterface(value: unknown): value is ServerNetworkInterface {
  return !!value && typeof value === 'object'
    && 'name' in value && typeof value.name === 'string'
    && 'address' in value && typeof value.address === 'string'
    && 'description' in value && typeof value.description === 'string'
    && 'family' in value && (value.family === 'IPv4' || value.family === 'IPv6')
    && 'type' in value && (value.type === 'public' || value.type === 'lan' || value.type === 'vpn' || value.type === 'loopback')
    && (!('secure' in value) || value.secure === undefined || value.secure === true);
}

function parseInviteInfo(value: unknown): ServerInviteInfoPayload {
  if (!value || typeof value !== 'object'
    || !('port' in value) || typeof value.port !== 'number' || !Number.isInteger(value.port) || value.port < 1 || value.port > 65535
    || !('serverName' in value) || typeof value.serverName !== 'string'
    || !('networkInterfaces' in value) || !Array.isArray(value.networkInterfaces)
    || !value.networkInterfaces.every(isNetworkInterface)) throw new Error('Invalid server invite information');
  return { port: value.port, serverName: value.serverName, networkInterfaces: value.networkInterfaces };
}

/**
 * The server's `description` is always Portuguese, so the label is rebuilt in
 * the app language from the same name/address hints the server classifies by.
 */
function describeServerInterface(iface: ServerNetworkInterface): string {
  const name = iface.name;
  const lowerName = name.toLowerCase();
  // Adapter names like "Wi-Fi" or "Radmin VPN" only repeat the label; numbered or custom names still help tell adapters apart.
  const named = (label: string): string => {
    const key = (value: string) => value.toLowerCase().replace(/[^a-z0-9]/g, '');
    const nameKey = key(name);
    if (!nameKey || key(label).includes(nameKey) || /^(wifi|ethernet|wlan|wireless)$/.test(nameKey)) return label;
    return t('invite.ifaceNamed', { label, name });
  };
  switch (iface.type) {
    case 'loopback':
      return t('invite.ifaceLoopback');
    case 'public':
      return name === PUBLIC_IP_INTERFACE_NAME ? t('invite.ifacePublic') : named(t('invite.ifaceExternal'));
    case 'vpn': {
      if (lowerName.includes('radmin') || iface.address.startsWith('26.')) return named('Radmin VPN');
      if (lowerName.includes('hamachi') || iface.address.startsWith('25.')) return named('Hamachi VPN');
      if (lowerName.includes('tailscale')) return named('Tailscale');
      if (lowerName.includes('zerotier')) return named('ZeroTier');
      return named(t('invite.ifaceVpnGeneric'));
    }
    case 'lan':
      if (/wi-?fi|wlan|wireless/.test(lowerName)) return named(t('invite.ifaceLanWifi'));
      if (/ethernet|^eth|^en[ops]?\d/.test(lowerName)) return named(t('invite.ifaceLanCable'));
      return named(t('invite.ifaceLan'));
  }
}

export class InviteModal {
  private shell: ModalShell | null = null;
  private modalEl: HTMLElement | null = null;
  private selectedIp: string = '';
  private selectedPort: number = 3000;
  private serverName: string = 'Monky';
  private networkInterfaces: ServerNetworkInterface[] = [];
  private isLoading = true;
  private requestAbort: AbortController | null = null;
  private pendingRequest: { client: NetworkClient; id: string } | null = null;
  private knownPassword: string | undefined;
  /** The address of this connection when it runs over TLS: the proxy's, which the server's own interfaces are not. */
  private tlsAddress: { host: string; port: number } | null = null;
  /** The port the server listens on, for the invitations that skip the proxy. */
  private serverPort = 3000;
  /** The key the active server signed in with here, so the invited sign in bound to it (#821). */
  private serverKey: string | undefined;

  public async open(): Promise<void> {
    this.close();

    this.serverName = serverStore.serverDetails?.name || 'Monky';
    this.selectedPort = this.getFallbackPort();
    this.serverPort = this.selectedPort;
    this.selectedIp = this.getFallbackHost();
    this.tlsAddress = InviteModal.tlsAddressOf(getActiveNetworkClient().getCurrentServerUrl());
    this.isLoading = true;
    this.networkInterfaces = [];

    const active = sessionManager.getActive();
    this.knownPassword = active ? knownServerPassword(active) : undefined;
    this.serverKey = active ? connectionStore.serverKeyExpectation(active).pinned : undefined;

    const shell = openModal({
      card: `
      <div class="modal-card" style="max-width: 520px;">
        <div class="modal-header">
          <div class="modal-title" style="display: flex; align-items: center; gap: 8px;">
            <span class="material-symbols-outlined" style="color: var(--accent-primary);" aria-hidden="true">person_add</span>
            <span>${t('invite.title')}</span>
          </div>
          <button type="button" id="modal-close" class="modal-close-btn" data-modal-close aria-label="${escapeHtml(t('common.close'))}">&times;</button>
        </div>

        <div style="font-size: 13px; color: var(--text-secondary); line-height: 1.5;">
          ${t('invite.intro', { join: t('addServer.joinTitle') })}
        </div>

        <div style="background: var(--bg-card); border: 1px solid var(--border-color); border-radius: var(--radius-md); padding: 16px; display: flex; flex-direction: column; gap: 12px;">
          <div style="display: flex; justify-content: space-between; align-items: center; font-size: 13px;">
            <span style="color: var(--text-muted); font-weight: 500;">${t('invite.serverLabel')}</span>
            <span id="invite-server-name" style="font-weight: 700; color: var(--text-primary);">${escapeHtml(this.serverName)}</span>
          </div>

          <div class="form-group" style="margin-bottom: 0;">
            <label for="select-invite-ip" style="display: flex; align-items: center; justify-content: space-between; margin-bottom: 6px; font-size: 12px;">
              <span>${t('invite.ipLabel')}</span>
            </label>
            <div id="invite-loading-tag">${renderLoadingSkeleton('lines', 2)}</div>
            <div id="invite-ip-control" hidden><select id="select-invite-ip" style="width: 100%; font-size: 13px; padding: 8px 10px;">
              <option value="${this.selectedIp}">${t('invite.loadingIps')}</option>
            </select></div>
            <div id="invite-network-error" hidden></div>
          </div>

          <div id="custom-ip-container" hidden style="margin-top: -4px;">
            <input id="input-custom-ip" type="text" placeholder="${t('invite.customIpPlaceholder')}" aria-label="${escapeHtml(t('invite.customIpPlaceholder'))}" style="width: 100%; font-size: 12px; padding: 6px 10px;">
          </div>

          <div style="display: flex; justify-content: space-between; align-items: center; font-size: 13px; border-top: 1px solid var(--border-color); padding-top: 10px; margin-top: 2px;">
            <span style="color: var(--text-muted); font-weight: 500;">${t('invite.portLabel')}</span>
            <span id="invite-port" style="font-family: var(--font-mono); font-weight: 700; color: var(--accent-primary); font-size: 14px;">${this.selectedPort}</span>
          </div>

          <!-- Password Option -->
          <div style="border-top: 1px solid var(--border-color); padding-top: 10px; margin-top: 2px; display: flex; flex-direction: column; gap: 8px;">
            <div style="display: flex; align-items: center; justify-content: space-between; gap: 12px;">
              <label for="chk-invite-password" style="font-size: 12px; font-weight: 500; color: var(--text-primary); cursor: pointer; user-select: none; -webkit-user-select: none;">${t('invite.includePassword')}</label>
              <label class="toggle-switch">
                <input id="chk-invite-password" type="checkbox" role="switch" ${this.knownPassword ? '' : 'disabled'}>
                <span class="toggle-slider"></span>
              </label>
            </div>
            <small>${t(this.knownPassword ? 'invite.passwordSharingWarning' : 'invite.passwordUnavailable')}</small>
          </div>
        </div>

        <!-- Explanatory Notice -->
        <div style="background: rgba(255, 255, 255, 0.03); border: 1px solid var(--border-color); border-radius: var(--radius-md); padding: 10px 12px; font-size: 11px; color: var(--text-muted); line-height: 1.4;">
          ${t('invite.notice')}
        </div>

        <!-- Dynamic Context Tip Box -->
        <div id="invite-tip-box" style="background: color-mix(in srgb, var(--accent-primary) 10%, transparent); border: 1px solid color-mix(in srgb, var(--accent-primary) 30%, transparent); border-radius: var(--radius-md); padding: 10px 12px; font-size: 11px; color: var(--text-secondary); line-height: 1.4; display: flex; gap: 8px; align-items: flex-start;">
          <span class="material-symbols-outlined md-16" style="color: var(--accent-primary); flex-shrink: 0; margin-top: 1px;" aria-hidden="true">info</span>
          <div id="invite-tip-text">
            ${t('invite.tip')}
          </div>
        </div>

        <div class="modal-footer">
          <button type="button" id="btn-copy-invite" class="btn btn-primary" disabled style="width: 100%; font-size: 13px; padding: 10px 16px; display: flex; align-items: center; justify-content: center; gap: 8px;">
            <span class="material-symbols-outlined md-18" aria-hidden="true">content_copy</span>
            <span>${t('invite.copyButton')}</span>
          </button>
        </div>
      </div>
    `,
      closeWithSession: true,
      onClose: () => this.teardown(shell),
    });
    this.shell = shell;
    this.modalEl = shell.element;
    this.attachEvents();
    await this.fetchServerInviteInfo();
  }

  private getFallbackHost(): string {
    const url = networkClient.getCurrentServerUrl();
    if (url) {
      try {
        const parsed = new URL(url);
        return parsed.hostname || '127.0.0.1';
      } catch {}
    }
    return '127.0.0.1';
  }

  private getFallbackPort(): number {
    const url = networkClient.getCurrentServerUrl();
    if (url) {
      try {
        const parsed = new URL(url);
        if (parsed.port) return parseInt(parsed.port, 10);
      } catch {}
    }
    return 3000;
  }

  private async fetchServerInviteInfo(): Promise<void> {
    const modal = this.modalEl;
    if (!modal) return;
    this.requestAbort?.abort();
    if (this.pendingRequest) this.pendingRequest.client.cancelRequest(this.pendingRequest.id);
    const abort = new AbortController();
    this.requestAbort = abort;
    const client = getActiveNetworkClient();
    const request = { client, id: uuidv4() };
    const fallbackHost = this.getFallbackHost();
    const httpBase = client.getHttpBaseUrl();
    const isCurrent = (): boolean => this.modalEl === modal && this.requestAbort === abort
      && !abort.signal.aborted && getActiveNetworkClient() === client;
    this.pendingRequest = request;
    this.isLoading = true;
    const loading = modal.querySelector<HTMLElement>('#invite-loading-tag');
    const control = modal.querySelector<HTMLElement>('#invite-ip-control');
    const failure = modal.querySelector<HTMLElement>('#invite-network-error');
    const copy = modal.querySelector<HTMLButtonElement>('#btn-copy-invite');
    if (loading) loading.hidden = false;
    if (control) { control.hidden = true; control.setAttribute('aria-busy', 'true'); }
    if (failure) failure.hidden = true;
    if (copy) copy.disabled = true;
    try {
      // 1. Try WebSocket request
      let info: ServerInviteInfoPayload | null = null;
      try {
        info = parseInviteInfo(await client.sendRequest<unknown>(
          MessageType.SERVER_GET_INVITE_INFO,
          {},
          request.id,
          4000
        ));
      } catch {
        if (!isCurrent()) return;
        // 2. Fallback to HTTP endpoint
        if (httpBase) {
          const res = await fetch(`${httpBase}/invite-info`, {
            signal: AbortSignal.any([abort.signal, AbortSignal.timeout(4000)]),
          });
          if (!res.ok) throw new Error(`Invite information request failed: HTTP ${res.status}`);
          info = parseInviteInfo(await res.json());
        }
      }

      if (!isCurrent()) return;
      if (info && info.networkInterfaces && info.networkInterfaces.length > 0) {
        this.networkInterfaces = info.networkInterfaces.map((iface) => ({ ...iface, description: describeServerInterface(iface) }));
        if (info.port) this.selectedPort = this.serverPort = info.port;
        if (info.serverName) this.serverName = info.serverName;
        this.renderInterfaceOptions();
        return;
      }
    } catch (e) {
      if (!isCurrent()) return;
      console.warn('[InviteModal] Could not fetch server network interfaces, falling back to local detection', e);
    } finally {
      if (this.pendingRequest === request) this.pendingRequest = null;
    }

    // Fallback: build default options with connected host
    if (!isCurrent()) return;
    this.networkInterfaces = [
      {
        name: t('invite.connectedServer'),
        address: fallbackHost,
        family: 'IPv4',
        type: fallbackHost === '127.0.0.1' || fallbackHost === 'localhost' ? 'loopback' : 'lan',
        description: t('invite.connectedIpDesc', { host: fallbackHost }),
      },
    ];
    this.renderInterfaceOptions();
    if (failure) {
      failure.hidden = false;
      failure.innerHTML = renderLoadingError(t('invite.discoveryUnavailable'));
      failure.querySelector('[data-loading-retry]')?.addEventListener('click', () => {
        if (isCurrent()) void this.fetchServerInviteInfo();
      });
    }
  }

  private renderInterfaceOptions(): void {
    if (!this.modalEl) return;

    const selectEl = this.modalEl.querySelector('#select-invite-ip') as HTMLSelectElement | null;
    const portEl = this.modalEl.querySelector('#invite-port') as HTMLElement | null;
    const loadingTag = this.modalEl.querySelector('#invite-loading-tag') as HTMLElement | null;
    const control = this.modalEl.querySelector<HTMLElement>('#invite-ip-control');
    const copy = this.modalEl.querySelector<HTMLButtonElement>('#btn-copy-invite');
    const name = this.modalEl.querySelector('#invite-server-name');

    this.isLoading = false;
    if (loadingTag) loadingTag.hidden = true;
    if (control) { control.hidden = false; control.setAttribute('aria-busy', 'false'); }
    if (copy) copy.disabled = false;
    if (name) name.textContent = this.serverName;
    if (portEl) portEl.textContent = String(this.selectedPort);

    if (!selectEl) return;

    selectEl.innerHTML = '';

    // Group interfaces by type for clear selection
    const getIconForType = (type: string) => {
      switch (type) {
        case 'public': return '🌐 ';
        case 'vpn': return '🔒 ';
        case 'lan': return '🏠 ';
        default: return '💻 ';
      }
    };

    let firstIp = '';

    if (this.tlsAddress) {
      firstIp = TLS_OPTION;
      const opt = document.createElement('option');
      opt.value = TLS_OPTION;
      opt.textContent = `🔐 wss://${this.tlsAddress.host} — ${t('invite.ifaceTls')}`;
      selectEl.appendChild(opt);
    }

    for (const iface of this.networkInterfaces) {
      if (!firstIp) firstIp = iface.address;
      const opt = document.createElement('option');
      opt.value = iface.address;
      opt.setAttribute('data-type', iface.type);
      opt.setAttribute('data-desc', iface.description);
      // Covered by the server's automatic TLS certificate: the invitation goes out as wss:// (#860).
      opt.textContent = iface.secure
        ? `🔐 wss://${iface.address} — ${iface.description}`
        : `${getIconForType(iface.type)} ${iface.address} — ${iface.description}`;
      selectEl.appendChild(opt);
    }

    // Add Custom IP option
    const optCustom = document.createElement('option');
    optCustom.value = '__custom__';
    optCustom.setAttribute('data-type', 'custom');
    optCustom.textContent = `✏️ ${t('invite.customOption')}`;
    selectEl.appendChild(optCustom);

    this.selectedIp = firstIp || this.getFallbackHost();
    selectEl.value = this.selectedIp;
    const custom = this.modalEl.querySelector<HTMLElement>('#custom-ip-container');
    if (custom) setSurfaceVisible(custom, false);
    this.showPort();
    this.updateTip(this.selectedIp);
  }

  /** Behind the proxy the invitation carries the proxy's port; the server's own interfaces, the server's. */
  private showPort(): void {
    const tls = this.selectedIp === TLS_OPTION ? this.tlsAddress : null;
    this.selectedPort = tls?.port ?? this.serverPort;
    const portEl = this.modalEl?.querySelector<HTMLElement>('#invite-port');
    if (portEl) portEl.textContent = String(this.selectedPort);
  }

  private static tlsAddressOf(url: string): { host: string; port: number } | null {
    if (!url.startsWith('wss://')) return null;
    const address = parseServerUrl(url);
    return address ? { host: address.host.replace(/^\[(.+)\]$/, '$1'), port: address.port } : null;
  }

  private updateTip(selectedAddress: string): void {
    if (!this.modalEl) return;

    const tipText = this.modalEl.querySelector('#invite-tip-text') as HTMLElement | null;
    if (!tipText) return;
    if (selectedAddress === TLS_OPTION) {
      tipText.innerHTML = t('invite.tipTls');
      return;
    }

    const iface = this.networkInterfaces.find((i) => i.address === selectedAddress);
    if (iface?.secure) {
      tipText.innerHTML = t('invite.tipSecure', { port: this.selectedPort });
      return;
    }
    const type = iface ? iface.type : 'custom';

    switch (type) {
      case 'public':
        tipText.innerHTML = t('invite.tipPublic', { port: this.selectedPort });
        break;
      case 'vpn':
        tipText.innerHTML = t('invite.tipVpn');
        break;
      case 'lan':
        tipText.innerHTML = t('invite.tipLan');
        break;
      case 'loopback':
        tipText.innerHTML = t('invite.tipLoopback');
        break;
      default:
        tipText.innerHTML = t('invite.tipCustom', { port: this.selectedPort });
        break;
    }
  }

  private attachEvents(): void {
    const shell = this.shell;
    if (!shell) return;
    const modal = shell.element;
    const options = { signal: shell.signal };

    const btnCopy = modal.querySelector('#btn-copy-invite');
    const selectIp = modal.querySelector('#select-invite-ip') as HTMLSelectElement | null;
    const customContainer = modal.querySelector('#custom-ip-container') as HTMLElement | null;
    const inputCustomIp = modal.querySelector('#input-custom-ip') as HTMLInputElement | null;
    const chkPassword = modal.querySelector('#chk-invite-password') as HTMLInputElement | null;

    selectIp?.addEventListener('change', () => {
      if (selectIp.value === '__custom__') {
        if (customContainer) setSurfaceVisible(customContainer, true);
        inputCustomIp?.focus();
        this.selectedIp = inputCustomIp?.value.trim() || '';
      } else {
        if (customContainer) setSurfaceVisible(customContainer, false);
        this.selectedIp = selectIp.value;
      }
      this.showPort();
      this.updateTip(this.selectedIp);
    }, options);

    inputCustomIp?.addEventListener('input', () => {
      this.selectedIp = inputCustomIp.value.trim();
      this.updateTip(this.selectedIp);
    }, options);

    btnCopy?.addEventListener('click', () => {
      if (this.isLoading || shell.closed) return;
      let link: string;
      try {
        const secure = this.networkInterfaces.some((iface) => iface.secure && iface.address === this.selectedIp);
        const tls = selectIp?.value === TLS_OPTION ? this.tlsAddress
          : secure ? { host: this.selectedIp, port: this.selectedPort } : null;
        link = createServerInviteLink({
          v: 1, name: this.serverName, host: tls?.host ?? this.selectedIp, port: tls?.port ?? this.selectedPort,
          ...(tls ? { tls: true as const } : {}),
          ...(chkPassword?.checked && this.knownPassword ? { password: this.knownPassword } : {}),
          ...(this.serverKey ? { serverKey: this.serverKey } : {}),
        }, getLanguage());
      } catch (error: unknown) {
        reportError(t('invite.copyFailed'), { log: 'APP', error });
        return;
      }
      void copyText(link, { copied: t('invite.copied'), failed: t('invite.copyFailed') });
    }, options);
  }

  public close(): void {
    this.shell?.close('api');
  }

  private teardown(shell: ModalShell): void {
    if (this.shell !== shell) return;
    this.knownPassword = undefined;
    this.serverKey = undefined;
    this.requestAbort?.abort();
    this.requestAbort = null;
    if (this.pendingRequest) this.pendingRequest.client.cancelRequest(this.pendingRequest.id);
    this.pendingRequest = null;
    this.networkInterfaces = [];
    this.shell = null;
    this.modalEl = null;
  }
}

export const inviteModal = new InviteModal();
