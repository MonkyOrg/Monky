import { createServerInviteLink, MessageType, type ServerInviteInfoPayload } from '@monky/shared';
import {
  addInviteAddress, draftServerInvite, inviteAddresses, inviteAddressText, inviteAudience, inviteServerPort, inviteTakesSeveralAddresses,
  parseInviteInfo, setInviteAddress,
  type InviteAddress, type InviteAddressKind, type InviteAudience, type InviteAudienceKind, type InviteDraft, type InviteSource,
} from '@monky/client-core';
import { v4 as uuidv4 } from 'uuid';
import { getActiveNetworkClient, type NetworkClient } from '../core/NetworkClient';
import { serverStore } from '../stores/serverStore';
import { connectionStore } from '../stores/connectionStore';
import { sessionManager } from '../core/SessionManager';
import { knownServerPassword } from '../core/hostedServerStart';
import { html, trustedHtml, type SafeHtml } from '../utils/html';
import { getLanguage, t } from '../i18n';
import { openModal, type ModalShell } from '../utils/modalShell';
import { clearFieldError, copyText, openExternalUrl, reportError } from '../utils/feedback';
import { renderChoiceCards, renderSwitch, selectChoiceCard } from '../utils/formControls';
import { renderSettingsCard } from './settings/settingsLayout';
import { setSurfaceVisible } from '../utils/surfaceVisibility';
import { renderLoadingError, renderLoadingSkeleton } from '../utils/loadingSkeleton';
import { parseServerUrl } from '../utils/serverAddress';
import { docsUrl } from '../utils/docsLinks';

const KIND_ICONS: Readonly<Record<InviteAudienceKind | InviteAddressKind, string>> = {
  home: 'home', lan: 'home', vpn: 'group', internet: 'public', public: 'public', virtual: 'dns', loopback: 'computer', custom: 'link',
};

/**
 * "Invite friends": one button that copies one invitation carrying every useful
 * address of the server. Which one works is found out by whoever opens it, so
 * nothing about networks has to be chosen here; the addresses are listed in the
 * advanced options.
 */
export class InviteModal {
  private shell: ModalShell | null = null;
  private requestAbort: AbortController | null = null;
  private pendingRequest: { client: NetworkClient; id: string } | null = null;
  private serverName = '';
  private knownPassword: string | undefined;
  /** The key the active server signed in with here, so the invited sign in bound to it (#821). */
  private serverKey: string | undefined;
  /** `null` while the server is still being asked where it is reached. */
  private source: InviteSource | null = null;
  private addresses: InviteAddress[] = [];
  /** Whether the invitation may carry more than one address. */
  private several = false;

  public async open(): Promise<void> {
    this.close();

    const active = sessionManager.getActive();
    const details = serverStore.serverDetails;
    this.serverName = details?.name ?? '';
    this.knownPassword = active ? knownServerPassword(active) : undefined;
    this.serverKey = active ? connectionStore.serverKeyExpectation(active).pinned : undefined;
    this.source = null;
    this.addresses = [];

    const withPassword = details?.hasPassword !== false && this.knownPassword !== undefined;
    const passwordHint = details?.hasPassword === false ? 'invite.passwordNotNeeded'
      : withPassword ? 'invite.passwordHint' : 'invite.passwordUnavailable';

    const shell = openModal({
      card: html`
      <div class="modal-card invite-modal" aria-labelledby="invite-title">
        <div class="modal-header">
          <div class="modal-title" id="invite-title">${t('invite.title')}</div>
          <button type="button" id="modal-close" class="modal-close-btn" data-modal-close aria-label="${t('common.close')}">&times;</button>
        </div>
        <p class="invite-intro">${t('invite.intro')}</p>
        <button type="button" id="btn-copy-invite" class="btn btn-primary invite-wide-btn" disabled>
          <span class="material-symbols-outlined md-18" aria-hidden="true">content_copy</span>
          <span>${t('invite.copyButton')}</span>
        </button>
        <div id="invite-loading-tag">${trustedHtml(renderLoadingSkeleton('lines', 3))}</div>
        <div id="invite-network-error" hidden></div>
        <div id="invite-audience" class="invite-audience" aria-live="polite" hidden></div>
        ${renderSettingsCard({
          item: true, icon: 'lock', titleId: 'invite-password-title', title: t('invite.passwordTitle'),
          description: html`<span id="invite-password-hint">${t(passwordHint)}</span>`,
          control: renderSwitch({
            id: 'chk-invite-password', labelledBy: 'invite-password-title', describedBy: 'invite-password-hint',
            checked: withPassword, disabled: !withPassword,
          }),
        })}
        <div class="invite-advanced">
          <button type="button" id="invite-advanced-toggle" class="invite-advanced-toggle" aria-expanded="false" aria-controls="invite-advanced-panel">
            <span class="material-symbols-outlined md-18" aria-hidden="true">tune</span>
            <span>${t('invite.advanced')}</span>
            <span class="material-symbols-outlined md-20" data-disclosure-icon aria-hidden="true">expand_more</span>
          </button>
          <div id="invite-advanced-panel" hidden>
            <div class="invite-advanced-body">
              <div id="invite-addresses" class="invite-addresses"></div>
              <button type="button" id="invite-add-toggle" class="btn btn-secondary invite-wide-btn" aria-expanded="false" aria-controls="invite-add-panel" disabled>
                <span class="material-symbols-outlined md-18" aria-hidden="true">add</span>
                <span>${t('invite.addAddress')}</span>
              </button>
              <form id="invite-add-panel" novalidate hidden>
                <div class="form-group invite-add-field">
                  <label for="input-custom-ip">${t('invite.addAddressLabel')}</label>
                  <div class="invite-add-row">
                    <input id="input-custom-ip" type="text" autocomplete="off" spellcheck="false" placeholder="${t('invite.customIpPlaceholder')}">
                    <button type="submit" class="btn btn-primary">${t('invite.addAddressButton')}</button>
                  </div>
                </div>
              </form>
            </div>
          </div>
        </div>
      </div>
    `,
      closeWithSession: true,
      onClose: () => this.teardown(shell),
    });
    this.shell = shell;
    this.attachEvents(shell);
    await this.loadAddresses(shell);
  }

  /** How this app reaches the server now: an address that is known to work. */
  private static currentConnection(): InviteSource['connection'] {
    const url = getActiveNetworkClient().getCurrentServerUrl();
    const address = parseServerUrl(url);
    return { host: address?.host ?? '127.0.0.1', port: address?.port ?? 3000, secure: url.startsWith('wss://') };
  }

  private async loadAddresses(shell: ModalShell): Promise<void> {
    this.requestAbort?.abort();
    if (this.pendingRequest) this.pendingRequest.client.cancelRequest(this.pendingRequest.id);
    const abort = new AbortController();
    this.requestAbort = abort;
    const client = getActiveNetworkClient();
    const connection = InviteModal.currentConnection();
    const httpBase = client.getHttpBaseUrl();
    const request = { client, id: uuidv4() };
    this.pendingRequest = request;
    const isCurrent = (): boolean => this.shell === shell && this.requestAbort === abort
      && !abort.signal.aborted && getActiveNetworkClient() === client;

    this.source = null;
    this.render(shell);
    let info: ServerInviteInfoPayload | null = null;
    try {
      try {
        info = parseInviteInfo(await client.sendRequest<unknown>(MessageType.SERVER_GET_INVITE_INFO, {}, request.id, 4000));
      } catch {
        if (!isCurrent()) return;
        if (httpBase) {
          const response = await fetch(`${httpBase}/invite-info`, {
            signal: AbortSignal.any([abort.signal, AbortSignal.timeout(4000)]),
          });
          if (!response.ok) throw new Error(`Invite information request failed: HTTP ${response.status}`);
          info = parseInviteInfo(await response.json());
        }
      }
    } catch (error: unknown) {
      if (!isCurrent()) return;
      console.warn('[InviteModal] Could not ask the server for its addresses; using the one of this connection', error);
    } finally {
      if (this.pendingRequest === request) this.pendingRequest = null;
    }
    if (!isCurrent()) return;

    if (info?.serverName) this.serverName = info.serverName;
    this.several = inviteTakesSeveralAddresses(info, this.serverKey);
    this.source = { info, connection };
    this.addresses = inviteAddresses(this.source, this.several);
    this.render(shell);
  }

  private render(shell: ModalShell): void {
    const root = shell.element;
    const source = this.source;
    const loading = root.querySelector<HTMLElement>('#invite-loading-tag');
    const failure = root.querySelector<HTMLElement>('#invite-network-error');
    const addToggle = root.querySelector<HTMLButtonElement>('#invite-add-toggle');
    if (loading) loading.hidden = source !== null;
    if (addToggle) addToggle.disabled = source === null;
    if (failure) {
      const failed = source !== null && source.info === null;
      failure.hidden = !failed;
      failure.innerHTML = failed ? renderLoadingError(t('invite.discoveryUnavailable')) : '';
    }
    this.renderAddresses(shell);
    this.renderAudience(shell);
  }

  private renderAddresses(shell: ModalShell): void {
    const list = shell.element.querySelector<HTMLElement>('#invite-addresses');
    if (!list) return;
    if (!this.source) {
      list.innerHTML = html`<p class="settings-group-desc">${t('invite.loadingAddresses')}</p>`.toString();
      return;
    }
    const hint = this.several ? 'invite.addressesHint'
      : this.source.info && !this.source.info.identityProof ? 'invite.addressHint' : 'invite.addressOnlyHint';
    const title = t(this.several ? 'invite.addressesTitle' : 'invite.addressTitle');
    list.innerHTML = html`
      <div class="invite-section-title">${title}</div>
      <p class="settings-group-desc">${t(hint)}</p>
      ${this.several ? this.addresses.map((address, index) => renderSettingsCard({
        item: true, icon: KIND_ICONS[address.kind], titleId: `invite-address-${index}`, title: address.label,
        description: html`<span class="invite-address" id="invite-address-${index}-host">${inviteAddressText(address)}</span>`,
        control: renderSwitch({
          labelledBy: `invite-address-${index}`, describedBy: `invite-address-${index}-host`,
          checked: address.included, attributes: html`data-invite-address="${address.id}"`,
        }),
      })) : renderChoiceCards({
        id: 'invite-address-choice', label: title, attribute: 'data-invite-address',
        choices: this.addresses.map(address => ({
          value: address.id, title: address.label, description: inviteAddressText(address), icon: KIND_ICONS[address.kind],
        })),
        selected: this.addresses.find(address => address.included)?.id ?? '',
      })}`.toString();
  }

  /** Who gets in with the addresses switched on, or what is missing to have an invitation at all. */
  private renderAudience(shell: ModalShell): void {
    const audience = shell.element.querySelector<HTMLElement>('#invite-audience');
    const copy = shell.element.querySelector<HTMLButtonElement>('#btn-copy-invite');
    if (!audience || !copy) return;
    audience.hidden = this.source === null;
    if (!this.source) {
      copy.disabled = true;
      return;
    }
    const draft = this.draft();
    // An invitation that cannot be written still answers the click, with the reason.
    copy.disabled = draft !== null && !draft.ok;
    audience.innerHTML = (draft && !draft.ok
      ? html`<p class="invite-audience-problem">${t(draft.reason === 'none' ? 'invite.addressNone' : 'invite.addressTooMany')}</p>`
      : html`<div class="invite-section-title">${t('invite.audienceTitle')}</div>
        <ul class="invite-audience-list">${inviteAudience(this.addresses).map(renderAudienceItem)}</ul>`).toString();
  }

  private draft(): InviteDraft | null {
    if (!this.source) return null;
    const password = this.shell?.element.querySelector<HTMLInputElement>('#chk-invite-password');
    try {
      return draftServerInvite({
        name: this.serverName, addresses: this.addresses, serverPort: inviteServerPort(this.source),
        password: password?.checked ? this.knownPassword : undefined, serverKey: this.serverKey,
      });
    } catch {
      return null;
    }
  }

  private attachEvents(shell: ModalShell): void {
    const root = shell.element;
    const options = { signal: shell.signal };
    const field = root.querySelector<HTMLInputElement>('#input-custom-ip');
    const addToggle = root.querySelector<HTMLButtonElement>('#invite-add-toggle');
    const addPanel = root.querySelector<HTMLFormElement>('#invite-add-panel');

    root.querySelector('#btn-copy-invite')?.addEventListener('click', () => {
      const draft = this.draft();
      if (!draft?.ok) {
        reportError(t('invite.copyFailed'), { log: 'APP' });
        return;
      }
      void copyText(createServerInviteLink(draft.invite, getLanguage()), { copied: t('invite.copied'), failed: t('invite.copyFailed') });
    }, options);

    root.addEventListener('click', (event) => {
      const target = event.target instanceof Element ? event.target : null;
      if (target?.closest('[data-loading-retry]')) void this.loadAddresses(shell);
      if (target?.closest('[data-invite-port-help]')) {
        const url = docsUrl('openPort');
        void openExternalUrl(url, t('settings.linkOpenFailed', { url }));
      }
      const choice = target?.closest<HTMLElement>('button[data-invite-address]');
      if (choice?.dataset.inviteAddress) {
        this.addresses = setInviteAddress(this.addresses, choice.dataset.inviteAddress, true, false);
        selectChoiceCard(root, 'data-invite-address', choice.dataset.inviteAddress);
        this.renderAudience(shell);
      }
    }, options);

    root.addEventListener('change', (event) => {
      const input = event.target;
      if (!(input instanceof HTMLInputElement) || !input.dataset.inviteAddress) return;
      this.addresses = setInviteAddress(this.addresses, input.dataset.inviteAddress, input.checked, this.several);
      this.renderAudience(shell);
    }, options);

    const toggle = root.querySelector<HTMLButtonElement>('#invite-advanced-toggle');
    const panel = root.querySelector<HTMLElement>('#invite-advanced-panel');
    toggle?.addEventListener('click', () => {
      if (panel) toggleDisclosure(toggle, panel);
    }, options);

    addToggle?.addEventListener('click', () => {
      if (addPanel && toggleDisclosure(addToggle, addPanel)) field?.focus({ preventScroll: true });
    }, options);

    addPanel?.addEventListener('submit', (event) => {
      event.preventDefault();
      if (!this.source || !field) return;
      const before = this.addresses;
      const added = addInviteAddress(before, field.value, inviteServerPort(this.source), this.several);
      if (!added) {
        reportError(t('invite.addressInvalid'), { field, focus: true });
        return;
      }
      clearFieldError(field);
      this.addresses = added;
      field.value = '';
      this.renderAddresses(shell);
      this.renderAudience(shell);
      if (addToggle) {
        toggleDisclosure(addToggle, addPanel);
        addToggle.focus({ preventScroll: true });
      }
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
    this.source = null;
    this.addresses = [];
    this.shell = null;
  }
}

function renderAudienceItem(audience: InviteAudience): SafeHtml {
  return html`<li class="invite-audience-item" data-invite-audience="${audience.kind}">
    <span class="material-symbols-outlined md-20" aria-hidden="true">${KIND_ICONS[audience.kind]}</span>
    <div>
      <div class="invite-audience-title">${audience.title}</div>
      <div class="invite-audience-hint">${audience.hint}${audience.needsOpenPort
        ? html` <button type="button" class="invite-help-link" data-invite-port-help>${t('invite.openPortHelp')}</button>` : null}</div>
    </div>
  </li>`;
}

/** Opens or closes a panel under its button; returns whether it is open now. */
function toggleDisclosure(button: HTMLButtonElement, panel: HTMLElement): boolean {
  const expanded = button.getAttribute('aria-expanded') !== 'true';
  button.setAttribute('aria-expanded', String(expanded));
  const icon = button.querySelector('[data-disclosure-icon]');
  if (icon) icon.textContent = expanded ? 'expand_less' : 'expand_more';
  setSurfaceVisible(panel, expanded);
  return expanded;
}

export const inviteModal = new InviteModal();
