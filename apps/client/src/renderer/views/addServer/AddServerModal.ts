import { LIMITS, MAX_SERVER_INVITE_LENGTH, normalizeNickname, parseServerInviteLink, type VoiceMode } from '@monky/shared';
import { parseJoinInput } from '@monky/client-core';
import { connectionStore, type CreatedServer, type SavedServer } from '../../stores/connectionStore';
import { settingsStore } from '../../stores/settingsStore';
import { t, tTouch } from '../../i18n';
import { escapeHtml } from '../../utils/html';
import { nicknameError } from '../../utils/nickname';
import { openModal, type ModalShell } from '../../utils/modalShell';
import { cancelModalStep, replaceModalStep } from '../../utils/modalSteps';
import { setSurfaceVisible } from '../../utils/surfaceVisibility';
import { errorMessage, reportError, useAppValidation } from '../../utils/feedback';
import {
  attachCapacityEstimatorEvents, renderCapacityEstimatorHtml, renderVoiceModeCards, renderWhatPassesWhereTableHtml, setCapacityEstimatorMode,
} from '../../utils/voiceModeInfo';
import { isDisclosureOpen, renderDisclosureCard, setDisclosureOpen } from '../../utils/disclosure';
import { selectChoiceCard } from '../../utils/formControls';
import { clientLog } from '../../core/ClientLogService';
import { assertServerBrowseAvailable, captureServerBrowseIntent, getServerSessionForAddress, openServerSession, updateSessionAvatar } from '../../core/serverConnection';
import { ensureHostedServerStarted, findOwnedServer } from '../../core/hostedServerStart';
import { confirmHostedServerReach, prepareHostedServerJoin } from '../../utils/hostedServer';
import { showSecureServerHelp } from '../../utils/secureServerHelp';
import { parseServerHostInput, setServerTransport } from '../../utils/serverAddress';
import { joinInviteModal } from '../JoinInviteModal';
import { onboardingWizard, type WizardExit } from '../OnboardingWizard';
import { platformSupports } from '../../platform/capabilities';
import { desktopFeatureName, lockedAttributes, lockedBadge } from '../../utils/desktopOnly';
import { PHONE_PAGE_QUERY } from '../../utils/viewport';

/** What a new server starts with; everything here can be changed later in the server settings. */
const DEFAULT_VOICE_MODE: VoiceMode = 'sfu';
const FIRST_CHANNELS = { textChannel: 'geral', voiceChannel: 'Geral' } as const;

type AddServerScreen = 'choice' | 'join' | 'create';

/** The guide or the hosting tutorials are borrowing this modal's card. */
interface GuideVisit {
  /** Screen to show when the guide hands the card back; `null` closes the modal. */
  returnTo: AddServerScreen | null;
  /** Form kept aside so whatever the user typed is still there on return. */
  parked: { className: string; nodes: ChildNode[] } | null;
  onClosed?: () => void;
}

interface DiscoveredServer {
  host: string;
  port: number;
  serverName: string;
  version: string;
}

/** Only where the options the phone leaves out are locked anyway: hosting and finding servers on the network. */
function usesPhonePage(): boolean {
  return !platformSupports('hostServer') && window.matchMedia(PHONE_PAGE_QUERY).matches;
}

class AddServerModal {
  private shell: ModalShell | null = null;
  private modalEl: HTMLElement | null = null;
  private screen: AddServerScreen = 'choice';
  private connectionPending = false;
  private isScanningLan = false;
  private lanScanTimeout: ReturnType<typeof setTimeout> | null = null;
  private readonly discoveredServers = new Map<string, DiscoveredServer>();
  private readonly unbindLanListeners: Array<() => void> = [];
  private guide: GuideVisit | null = null;

  public open(screen: AddServerScreen = 'choice'): void {
    this.close(true);
    this.screen = screen === 'choice' && usesPhonePage() ? 'join' : screen;
    const shell = this.openShell(this.cardMarkup());
    this.bindCard(shell.card);
  }

  /**
   * Opens the getting-started guide and continues in the path the user picks.
   * The guide uses this modal's card, so joining or creating continues in the
   * same dialog instead of closing one and opening another.
   */
  public openGuide(onClosed?: () => void): void {
    if (this.guide) return;
    const opening = !this.modalEl;
    const modal = this.modalEl ?? this.openShell('<section class="modal-card onboarding-card" aria-labelledby="onboarding-title"></section>').element;
    this.stopLanDiscovery();
    this.guide = { returnTo: opening ? null : this.screen, parked: null, onClosed };
    onboardingWizard.start(modal, 'guide', (result) => this.leaveGuide(result), opening ? 0 : 1);
    if (opening) modal.querySelector<HTMLElement>(':scope > .modal-card button')?.focus({ preventScroll: true });
  }

  public close(immediate = false): void {
    this.shell?.close('api', immediate);
  }

  /** The guide and the forms take turns in this one card; the shell owns its lifecycle. */
  private openShell(card: string): ModalShell {
    this.setupLanDiscoveryListeners();
    const shell = openModal({
      card,
      initialFocus: false,
      onClose: () => {
        if (this.shell !== shell) return;
        const guide = this.guide;
        this.shell = null;
        this.modalEl = null;
        this.guide = null;
        if (guide) onboardingWizard.stop();
        this.stopLanDiscovery();
        for (const off of this.unbindLanListeners.splice(0)) off();
        guide?.onClosed?.();
      },
    });
    shell.element.id = 'add-server-modal';
    this.shell = shell;
    this.modalEl = shell.element;
    return shell;
  }

  private cardMarkup(): string {
    return `
      <section class="modal-card add-server-card" aria-labelledby="add-server-title">
        <header class="modal-header">
          <div class="modal-title" id="add-server-title">
            <span class="material-symbols-outlined" aria-hidden="true">add_circle</span>
            <span>${t('addServer.title')}</span>
          </div>
          <button type="button" class="btn btn-secondary" id="add-server-close" data-modal-close aria-label="${t('common.close')}">×</button>
        </header>
        <div id="add-server-content">
          ${this.renderContent()}
        </div>
      </section>
    `;
  }

  /** `content` holds the card's new children, which sit in a transition panel while a step animates. */
  private bindCard(content: HTMLElement): void {
    this.attachEvents();
    this.setConnectionPending(this.connectionPending);
    content.querySelector<HTMLElement>('button, input')?.focus({ preventScroll: true });
  }

  /** The guide hands the card back: slide to the chosen form, back to where it was opened, or close. */
  private leaveGuide(result: WizardExit): void {
    const guide = this.guide;
    const modal = this.modalEl;
    if (!guide || !modal) return;
    this.guide = null;
    onboardingWizard.stop();
    if (result === 'join' || result === 'host') {
      this.screen = result === 'join' ? 'join' : 'create';
      this.showCard(modal, 1);
    } else if (result === 'leave' && guide.returnTo) {
      this.screen = guide.returnTo;
      if (guide.parked) this.restoreCard(modal, guide.parked);
      else this.showCard(modal, -1);
    } else {
      this.close();
    }
    guide.onClosed?.();
  }

  private showCard(modal: HTMLElement, direction: number): void {
    const holder = document.createElement('div');
    holder.innerHTML = this.cardMarkup();
    const content = replaceModalStep(modal, holder.firstElementChild as HTMLElement, direction);
    modal.querySelector(':scope > .modal-card')?.setAttribute('aria-labelledby', 'add-server-title');
    this.bindCard(content);
  }

  /** Puts the parked form back as it was; its listeners stayed attached to the same nodes. */
  private restoreCard(modal: HTMLElement, parked: NonNullable<GuideVisit['parked']>): void {
    const card = document.createElement('section');
    card.className = parked.className;
    card.append(...parked.nodes);
    const content = replaceModalStep(modal, card, -1);
    modal.querySelector(':scope > .modal-card')?.setAttribute('aria-labelledby', 'add-server-title');
    this.setConnectionPending(this.connectionPending);
    content.querySelector<HTMLElement>('#add-server-open-tutorials')?.focus({ preventScroll: true });
  }

  private openHostTutorials(): void {
    const modal = this.modalEl;
    if (!modal || this.guide) return;
    // Settle any running step so the card holds the real form nodes, not transition panels.
    cancelModalStep(modal);
    const card = modal.querySelector<HTMLElement>(':scope > .modal-card');
    if (!card) return;
    this.guide = { returnTo: this.screen, parked: { className: card.className, nodes: [...card.childNodes] } };
    onboardingWizard.start(modal, 'host-tutorials', (result) => this.leaveGuide(result));
  }

  private renderContent(): string {
    if (this.screen === 'join') return this.renderJoin();
    if (this.screen === 'create') return this.renderCreate();
    return `
      <div class="add-server-choice-grid">
        <button type="button" class="add-server-option" id="add-server-option-create"${lockedAttributes('hostServer', 'hostServer')}>
          <span class="material-symbols-outlined" aria-hidden="true">dns</span>
          <strong>${t('addServer.createTitle')}${lockedBadge('hostServer')}</strong>
          <small>${t('addServer.createDesc')}</small>
        </button>
        <button type="button" class="add-server-option" id="add-server-option-join">
          <span class="material-symbols-outlined" aria-hidden="true">login</span>
          <strong>${t('addServer.joinTitle')}</strong>
          <small>${t('addServer.joinDesc')}</small>
        </button>
      </div>
      <div class="add-server-guide-row">
        <button type="button" class="btn btn-secondary" id="add-server-open-guide">${t('onboarding.helpButton')}</button>
      </div>
    `;
  }

  /** The phone's page, the same as the mobile app's: one field for the address or the invitation. */
  private renderPhoneJoin(): string {
    const locked = (['hostServer', 'lanServers'] as const).map(feature => `
          <div class="add-server-locked">
            <div><strong>${escapeHtml(desktopFeatureName(feature))}</strong><small>${t('desktopOnly.tooltip')}</small></div>
            <span class="material-symbols-outlined" aria-hidden="true">lock</span>
          </div>`).join('');
    return `
      <form id="add-server-join-form" class="add-server-form add-server-phone">
        <div class="form-group">
          <label for="add-server-address">${t('addServer.address')}</label>
          <input id="add-server-address" type="text" inputmode="url" autocapitalize="none" autocomplete="off" spellcheck="false"
            maxlength="${MAX_SERVER_INVITE_LENGTH}" aria-describedby="add-server-address-hint" required>
          <small id="add-server-address-hint">${t('addServer.addressHint')}</small>
        </div>
        <div class="form-group" id="add-server-password-group">
          <label for="add-server-password">${t('addServer.password')}</label>
          <input id="add-server-password" type="password" aria-describedby="add-server-password-hint">
          <small id="add-server-password-hint">${t('addServer.passwordHint')}</small>
        </div>
        <button type="submit" id="add-server-submit-join" class="btn btn-primary" disabled>
          <span class="material-symbols-outlined md-18" aria-hidden="true">login</span>
          ${t('connection.join')}
        </button>
        <div class="add-server-locked-group">${locked}</div>
        <button type="button" class="btn btn-secondary" id="add-server-open-guide">${t('onboarding.helpButton')}</button>
      </form>
    `;
  }

  private renderJoin(): string {
    if (usesPhonePage()) return this.renderPhoneJoin();
    const hosting = platformSupports('hostServer');
    return `
      <form id="add-server-join-form" class="add-server-form">
        <button type="button" class="btn btn-secondary add-server-back" id="add-server-join-back">
          <span class="material-symbols-outlined md-16" aria-hidden="true">arrow_back</span>
          ${t('common.back')}
        </button>
        <div class="form-group">
          <label for="add-server-invite">${t('invite.pasteLabel')}</label>
          <div class="add-server-inline-row">
            <input id="add-server-invite" type="text" maxlength="${MAX_SERVER_INVITE_LENGTH}" autocomplete="off" spellcheck="false"
              placeholder="${t('invite.pastePlaceholder')}">
            <button id="add-server-review-invite" type="button" class="btn btn-secondary">${t('invite.reviewButton')}</button>
          </div>
          <small>${t('invite.pasteHint')}</small>
        </div>
        <div id="add-server-lan-section">${this.renderLanSection()}</div>
        <div class="form-row">
          <div class="form-group" style="flex: 2;">
            <label for="add-server-host">${t('connection.hostLabel')}</label>
            <input id="add-server-host" type="text" placeholder="${t(hosting ? 'connection.hostPlaceholder' : 'connection.hostPlaceholderWeb')}" value="${hosting ? '127.0.0.1' : ''}" required>
          </div>
          <div class="form-group small-col">
            <label for="add-server-port">${t('connection.portLabel')}</label>
            <input id="add-server-port" type="number" placeholder="3000" value="3000" required min="1" max="65535">
          </div>
        </div>
        <div class="form-group">
          <label for="add-server-password">${t('connection.passwordLabel')}</label>
          <input id="add-server-password" type="password" placeholder="••••••••">
        </div>
        <div class="modal-footer">
          <button type="submit" id="add-server-submit-join" class="btn btn-primary">
            <span class="material-symbols-outlined md-18" aria-hidden="true">login</span>
            ${t('connection.join')}
          </button>
        </div>
      </form>
    `;
  }

  private renderCreate(): string {
    return `
      <form id="add-server-create-form" class="add-server-form">
        <div class="add-server-form-top">
          <button type="button" class="btn btn-secondary add-server-back" id="add-server-create-back">
            <span class="material-symbols-outlined md-16" aria-hidden="true">arrow_back</span>
            ${t('common.back')}
          </button>
          <button type="button" class="btn btn-secondary add-server-back" id="add-server-open-tutorials">
            <span class="material-symbols-outlined md-16" aria-hidden="true">menu_book</span>
            ${t('hostedServer.reachDocs')}
          </button>
        </div>
        <div class="form-group">
          <label for="add-server-name">${t('connection.serverNameLabel')}</label>
          <input id="add-server-name" type="text" placeholder="${t('connection.serverNamePlaceholder')}" value="${t('connection.serverNameDefault')}" required minlength="2" maxlength="50">
        </div>
        <div class="form-group">
          <label for="add-server-access-password">${t('connection.passwordLabel')}</label>
          <input id="add-server-access-password" type="password" placeholder="${t('addServer.passwordPlaceholder')}">
        </div>
        ${renderDisclosureCard({
          id: 'add-server-advanced-toggle', controls: 'add-server-advanced', icon: 'tune',
          title: t('addServer.advancedTitle'), description: t('addServer.advancedDesc'),
        })}
        <div id="add-server-advanced" class="add-server-advanced" role="group" aria-labelledby="add-server-advanced-toggle" hidden>
          <div class="form-group">
            <label for="add-server-local-port">${t('connection.localPortLabel')}</label>
            <input id="add-server-local-port" type="number" value="${connectionStore.nextFreeLocalPort()}" required min="1024" max="65535">
          </div>
          <div class="channel-privacy-row add-server-switch-row">
            <div class="channel-privacy-info">
              <span class="channel-privacy-title">${t('connection.memberLimitLabel')}</span>
              <span class="channel-privacy-desc">${t('connection.memberLimitDesc')}</span>
            </div>
            <label class="toggle-switch" aria-label="${t('connection.memberLimitLabel')}">
              <input id="add-server-limit-members" type="checkbox" role="switch">
              <span class="toggle-slider"></span>
            </label>
          </div>
          <div class="form-group" id="add-server-max-users-group" hidden>
            <label for="add-server-max-users">${t('connection.memberLimitValueLabel')}</label>
            <input id="add-server-max-users" type="number" min="1" step="1" value="20" disabled>
          </div>
          <div class="add-server-voice-mode">
            <div class="channel-privacy-info">
              <span class="channel-privacy-title">${t('serverSettings.voiceModeLabel')}</span>
              <span class="channel-privacy-desc">${t('serverSettings.voiceModeDesc')}</span>
            </div>
            ${renderVoiceModeCards('add-server-voice-mode-cards', DEFAULT_VOICE_MODE)}
            <input type="hidden" id="add-server-voice-mode" value="${DEFAULT_VOICE_MODE}">
            ${renderWhatPassesWhereTableHtml()}
            ${renderCapacityEstimatorHtml('add-server', DEFAULT_VOICE_MODE)}
          </div>
        </div>
        <div class="modal-footer">
          <button type="submit" id="add-server-submit-create" class="btn btn-primary">
            <span class="material-symbols-outlined md-18" aria-hidden="true">add_circle</span>
            ${t('connection.createAndStart')}
          </button>
        </div>
      </form>
    `;
  }

  private renderLanSection(): string {
    const servers = Array.from(this.discoveredServers.values()).sort((a, b) =>
      a.serverName.localeCompare(b.serverName) || a.host.localeCompare(b.host) || a.port - b.port);
    return `
      <section class="add-server-lan-list" aria-labelledby="add-server-lan-heading">
        <div class="add-server-section-heading">
          <span id="add-server-lan-heading">${t('connection.lanServersCount', { count: servers.length })}${lockedBadge('lanDiscovery')}</span>
          <button type="button" id="add-server-scan-lan" class="btn btn-secondary" ${this.isScanningLan ? 'disabled' : ''}${lockedAttributes('lanDiscovery', 'lanServers')}>
            <span class="material-symbols-outlined md-14" aria-hidden="true">radar</span>
            ${this.isScanningLan ? t('connection.scanning') : t('connection.scan')}
          </button>
        </div>
        ${servers.length ? servers.map(server => `
          <div class="add-server-lan-item">
            <div>
              <strong>${escapeHtml(server.serverName)}</strong>
              <span>${escapeHtml(server.host)}:${server.port} • v${escapeHtml(server.version)}</span>
            </div>
            <button type="button" class="btn btn-primary add-server-use-lan" data-host="${escapeHtml(server.host)}" data-port="${server.port}">
              ${t('connection.join')}
            </button>
          </div>
        `).join('') : `
          <div class="add-server-lan-empty">${tTouch('connection.scanHint', { button: t('connection.scan') })}</div>
        `}
      </section>
    `;
  }

  private attachEvents(): void {
    if (!this.modalEl) return;
    this.modalEl.querySelector('#add-server-option-create')?.addEventListener('click', () => this.switchScreen('create', 1));
    this.modalEl.querySelector('#add-server-option-join')?.addEventListener('click', () => this.switchScreen('join', 1));
    this.modalEl.querySelector('#add-server-join-back')?.addEventListener('click', () => this.switchScreen('choice', -1));
    this.modalEl.querySelector('#add-server-create-back')?.addEventListener('click', () => this.switchScreen('choice', -1));
    this.modalEl.querySelector('#add-server-open-tutorials')?.addEventListener('click', () => this.openHostTutorials());
    this.modalEl.querySelector('#add-server-open-guide')?.addEventListener('click', () => this.openGuide());
    this.attachJoinEvents();
    this.attachCreateEvents();
  }

  private attachJoinEvents(): void {
    if (!this.modalEl || this.screen !== 'join') return;
    const invitation = this.modalEl.querySelector<HTMLInputElement>('#add-server-invite');
    const reviewInvite = () => { if (invitation) void this.reviewInviteLink(invitation.value); };
    this.modalEl.querySelector('#add-server-review-invite')?.addEventListener('click', reviewInvite);
    invitation?.addEventListener('keydown', (event) => {
      if (event.key !== 'Enter' || event.isComposing) return;
      event.preventDefault();
      reviewInvite();
    });
    const form = this.modalEl.querySelector<HTMLFormElement>('#add-server-join-form');
    if (form && this.shell) useAppValidation(form, this.shell.signal);
    form?.addEventListener('submit', async (event) => {
      event.preventDefault();
      await this.submitJoin();
    });
    this.modalEl.querySelector('#add-server-address')?.addEventListener('input', () => this.syncPhoneForm());
    this.attachLanEvents();
  }

  /** An invitation carries its own password, reviewed on the next page. */
  private syncPhoneForm(): void {
    const address = this.modalEl?.querySelector<HTMLInputElement>('#add-server-address');
    const submit = this.modalEl?.querySelector<HTMLButtonElement>('#add-server-submit-join');
    const password = this.modalEl?.querySelector<HTMLElement>('#add-server-password-group');
    if (!address || !submit || !password) return;
    const value = address.value.trim();
    submit.disabled = this.connectionPending || !value;
    setSurfaceVisible(password, !value || parseJoinInput(value).kind !== 'invite');
  }

  private attachCreateEvents(): void {
    if (!this.modalEl || this.screen !== 'create') return;
    const limitToggle = this.modalEl.querySelector<HTMLInputElement>('#add-server-limit-members');
    const limitGroup = this.modalEl.querySelector<HTMLElement>('#add-server-max-users-group');
    const limitInput = this.modalEl.querySelector<HTMLInputElement>('#add-server-max-users');
    limitToggle?.addEventListener('change', () => {
      if (limitGroup) setSurfaceVisible(limitGroup, limitToggle.checked);
      // A value left in the hidden field must not refuse the form.
      if (limitInput) limitInput.disabled = !limitToggle.checked;
    });
    const advancedToggle = this.modalEl.querySelector<HTMLButtonElement>('#add-server-advanced-toggle');
    advancedToggle?.addEventListener('click', () => this.setAdvancedOpen(!isDisclosureOpen(advancedToggle)));
    const modeInput = this.modalEl.querySelector<HTMLInputElement>('#add-server-voice-mode');
    const modeCards = this.modalEl.querySelector<HTMLElement>('#add-server-voice-mode-cards');
    modeCards?.addEventListener('click', (event) => {
      const mode = event.target instanceof Element ? event.target.closest<HTMLElement>('[data-mode]')?.dataset.mode : undefined;
      if (mode !== 'p2p' && mode !== 'sfu') return;
      if (modeInput) modeInput.value = mode;
      selectChoiceCard(modeCards, 'data-mode', mode);
      if (this.modalEl) setCapacityEstimatorMode(this.modalEl, 'add-server', mode);
    });
    attachCapacityEstimatorEvents(this.modalEl, 'add-server');
    const form = this.modalEl.querySelector<HTMLFormElement>('#add-server-create-form');
    if (form && this.shell) {
      // Runs before the validation below, which can only point at a field that is on screen.
      form.addEventListener('submit', () => {
        if (form.querySelector('#add-server-advanced input:invalid')) this.setAdvancedOpen(true);
      }, { capture: true, signal: this.shell.signal });
      useAppValidation(form, this.shell.signal);
    }
    form?.addEventListener('submit', async (event) => {
      event.preventDefault();
      await this.submitCreate();
    });
  }

  private setAdvancedOpen(open: boolean): void {
    const toggle = this.modalEl?.querySelector<HTMLButtonElement>('#add-server-advanced-toggle');
    const panel = this.modalEl?.querySelector<HTMLElement>('#add-server-advanced');
    if (toggle && panel) setDisclosureOpen(toggle, panel, open);
  }

  private attachLanEvents(): void {
    if (!this.modalEl) return;
    this.modalEl.querySelector('#add-server-scan-lan')?.addEventListener('click', async () => {
      if (this.isScanningLan) return;
      this.isScanningLan = true;
      this.discoveredServers.clear();
      this.renderLanSectionIntoDom();
      await window.api?.startLanDiscovery?.();
      this.lanScanTimeout = setTimeout(() => {
        this.isScanningLan = false;
        this.lanScanTimeout = null;
        void window.api?.stopLanDiscovery?.();
        this.renderLanSectionIntoDom();
      }, 5000);
    });
    this.modalEl.querySelectorAll<HTMLButtonElement>('.add-server-use-lan').forEach((button) => {
      button.addEventListener('click', () => {
        const host = button.dataset.host;
        const port = button.dataset.port;
        const hostInput = this.modalEl?.querySelector<HTMLInputElement>('#add-server-host');
        const portInput = this.modalEl?.querySelector<HTMLInputElement>('#add-server-port');
        if (!host || !port || !hostInput || !portInput) return;
        hostInput.value = host;
        portInput.value = port;
        this.modalEl?.querySelector<HTMLFormElement>('#add-server-join-form')?.requestSubmit();
      });
    });
  }

  /** Forward to a form or back to the choice: the card slides the way the person is going. */
  private switchScreen(screen: AddServerScreen, direction: number): void {
    this.screen = screen;
    if (screen !== 'join') this.stopLanDiscovery();
    if (this.modalEl) this.showCard(this.modalEl, direction);
  }

  private async submitJoin(): Promise<void> {
    if (!this.modalEl || this.connectionPending) return;
    const phoneAddress = this.modalEl.querySelector<HTMLInputElement>('#add-server-address');
    if (phoneAddress) {
      await this.submitPhoneJoin(phoneAddress);
      return;
    }
    const invitation = this.modalEl.querySelector<HTMLInputElement>('#add-server-invite')?.value.trim();
    if (invitation) {
      await this.reviewInviteLink(invitation);
      return;
    }
    // `wss://` or `https://` before the host connects over TLS; without a scheme it stays plain.
    const { host, secure } = parseServerHostInput(this.modalEl.querySelector<HTMLInputElement>('#add-server-host')?.value ?? '');
    const port = Number(this.modalEl.querySelector<HTMLInputElement>('#add-server-port')?.value ?? 0);
    const password = this.modalEl.querySelector<HTMLInputElement>('#add-server-password')?.value || undefined;
    await this.openAndSaveServer(host, port, password, secure ?? false);
  }

  private async submitPhoneJoin(field: HTMLInputElement): Promise<void> {
    const target = parseJoinInput(field.value);
    if (target.kind === 'invalid') {
      reportError(t(target.reason === 'invite' ? 'addServer.invalidInvite' : 'addServer.invalidAddress'), { field });
      return;
    }
    if (target.kind === 'invite') {
      await this.reviewInviteLink(field.value);
      return;
    }
    const password = this.modalEl?.querySelector<HTMLInputElement>('#add-server-password')?.value || undefined;
    await this.openAndSaveServer(target.address.host, target.address.port, password, target.address.secure ?? false);
  }

  private async submitCreate(): Promise<void> {
    if (!this.modalEl || this.connectionPending) return;
    const serverName = this.modalEl.querySelector<HTMLInputElement>('#add-server-name')?.value.trim() ?? '';
    const portInput = this.modalEl.querySelector<HTMLInputElement>('#add-server-local-port');
    const port = Number(portInput?.value ?? 0);
    const password = this.modalEl.querySelector<HTMLInputElement>('#add-server-access-password')?.value || undefined;
    const wantsLimit = this.modalEl.querySelector<HTMLInputElement>('#add-server-limit-members')?.checked ?? false;
    const limitInput = this.modalEl.querySelector<HTMLInputElement>('#add-server-max-users');
    const rawLimit = Number(limitInput?.value ?? 0);
    if (!serverName || !port) {
      this.showError(t('connection.createServerError'));
      return;
    }
    if (wantsLimit && (!Number.isFinite(rawLimit) || rawLimit < 1)) {
      this.showAdvancedError(t('connection.memberLimitInvalid'), limitInput);
      return;
    }
    const now = Date.now();
    const existing = connectionStore.createdServers.find((server) =>
      server.name === serverName && server.port === port && (server.password || '') === (password || ''));
    const portOwner = connectionStore.createdServerOnPort(port, existing?.id);
    if (portOwner) {
      this.showAdvancedError(t('connection.localPortTaken', { port: String(port), name: portOwner.name }), portInput);
      return;
    }
    const createdServer: CreatedServer = {
      id: existing?.id || `created-${now}-${Math.random().toString(36).slice(2, 8)}`,
      name: serverName,
      port,
      password,
      textChannel: existing?.textChannel ?? FIRST_CHANNELS.textChannel,
      voiceChannel: existing?.voiceChannel ?? FIRST_CHANNELS.voiceChannel,
      createdAt: existing?.createdAt || now,
      lastStarted: now,
      maxUsers: wantsLimit ? rawLimit : LIMITS.MAX_USERS_UNLIMITED,
      voiceMode: (this.modalEl.querySelector<HTMLInputElement>('#add-server-voice-mode')?.value as VoiceMode | undefined) ?? DEFAULT_VOICE_MODE,
    };
    this.setConnectionPending(true);
    const answer = await confirmHostedServerReach();
    if (answer !== 'create' || !this.modalEl) {
      this.setConnectionPending(false);
      if (answer === 'tutorials') this.openHostTutorials();
      return;
    }
    try {
      await ensureHostedServerStarted(createdServer);
      await this.openAndSaveServer('127.0.0.1', port, password);
    } catch (error: unknown) {
      clientLog.warn('SERVER_HOST', 'Could not create the local server from the add-server modal', {
        error: error instanceof Error ? error.message : String(error),
      });
      this.showError(errorMessage(error, t('connection.createServerError')));
      // The port may be what failed (another program holds it), and it is changed there.
      this.setAdvancedOpen(true);
    } finally {
      this.setConnectionPending(false);
    }
  }

  private async openAndSaveServer(host: string, port: number, password?: string, secure = false): Promise<void> {
    if (!this.modalEl || this.connectionPending && this.screen === 'join') return;
    const nickname = normalizeNickname(connectionStore.savedNickname);
    const nicknameProblem = nicknameError(nickname);
    if (nicknameProblem) {
      this.showError(nicknameProblem);
      return;
    }
    this.setConnectionPending(true);
    const isCurrent = captureServerBrowseIntent();
    try {
      assertServerBrowseAvailable(host, port);
      const owned = findOwnedServer(host, port);
      const connected = getServerSessionForAddress(host, port)?.client.getStatus() === 'CONNECTED';
      if (owned && !connected && !(await prepareHostedServerJoin(owned, isCurrent))) return;
      const identity = connectionStore.hasIdentity && connectionStore.clientId && connectionStore.publicKey
        ? { clientId: connectionStore.clientId, publicKey: connectionStore.publicKey }
        : await window.api.getIdentity();
      if (!isCurrent()) return;
      connectionStore.setIdentity(identity);
      setServerTransport({ host, port }, secure);
      const result = await openServerSession(host, port, identity, nickname, password);
      const savedServer: SavedServer = {
        host,
        port,
        name: result.server.name,
        serverId: result.server.id,
        password: password || undefined,
        lastConnected: Date.now(),
        secure,
      };
      connectionStore.addSavedServer(savedServer);
      const avatar = connectionStore.savedAvatarBase64;
      if (avatar) await updateSessionAvatar(host, port, avatar);
      await window.api?.maximize?.();
      this.close();
    } catch (error: unknown) {
      clientLog.warn('CONNECTION', 'Could not join the server from the add-server modal', {
        error: error instanceof Error ? error.message : String(error),
      });
      if (!this.modalEl || showSecureServerHelp(error)) return;
      this.showError(errorMessage(error, t('connection.connectError')));
    } finally {
      this.setConnectionPending(false);
      await window.api?.stopLanDiscovery?.();
    }
  }

  private async reviewInviteLink(value: string): Promise<void> {
    const parsed = parseServerInviteLink(value.trim());
    if (!parsed.ok) {
      this.showError(t('invite.invalidLink'));
      return;
    }
    try {
      await joinInviteModal.open(parsed.invite);
      this.close();
    } catch (error: unknown) {
      clientLog.warn('CONNECTION', 'Could not open the pasted invitation from the add-server modal', {
        error: error instanceof Error ? error.message : String(error),
      });
      this.showError(t('invite.readFailed'));
    }
  }

  private setupLanDiscoveryListeners(): void {
    for (const off of this.unbindLanListeners.splice(0)) off();
    const found = window.api?.onLanDiscoveryFound?.((server) => {
      this.discoveredServers.set(`${server.host}:${server.port}`, server);
      this.renderLanSectionIntoDom();
    });
    const lost = window.api?.onLanDiscoveryLost?.((server) => {
      this.discoveredServers.delete(`${server.host}:${server.port}`);
      this.renderLanSectionIntoDom();
    });
    if (found) this.unbindLanListeners.push(found);
    if (lost) this.unbindLanListeners.push(lost);
  }

  private renderLanSectionIntoDom(): void {
    const section = this.modalEl?.querySelector<HTMLElement>('#add-server-lan-section');
    if (!section) return;
    section.innerHTML = this.renderLanSection();
    this.attachLanEvents();
  }

  private stopLanDiscovery(): void {
    if (this.lanScanTimeout) clearTimeout(this.lanScanTimeout);
    this.lanScanTimeout = null;
    this.isScanningLan = false;
    this.discoveredServers.clear();
    void window.api?.stopLanDiscovery?.();
  }

  private setConnectionPending(pending: boolean): void {
    this.connectionPending = pending;
    this.modalEl?.querySelectorAll<HTMLButtonElement>('button').forEach(button => {
      if (button.id !== 'add-server-close') button.disabled = pending;
    });
    this.syncPhoneForm();
  }

  private showAdvancedError(message: string, field: HTMLElement | null): void {
    this.setAdvancedOpen(true);
    reportError(message, field ? { field, focus: true } : {});
  }

  private showError(message: string): void {
    if (this.modalEl) reportError(message);
  }
}

export const addServerModal = new AddServerModal();
