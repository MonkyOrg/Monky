import {
  MessageType,
  Permission,
  botInstallPreviewSchema,
  botStorageInfoSchema,
  type BotInfo,
  type BotCreatedPayload,
  type BotListResponsePayload,
} from '@monky/shared';
import type { NetworkClient } from '../../../core/NetworkClient';
import { appEvents } from '../../../core/EventBus';
import { escapeHtml } from '../../../utils/html';
import { cancelVisibilityMotion, setSurfaceVisible } from '../../../utils/surfaceVisibility';
import { getAvatarUrl } from '../../../utils/avatar';
import { formatBytes } from '../../../utils/attachment';
import { getLanguage, t } from '../../../i18n';
import { serverStore } from '../../../stores/serverStore';
import { showConfirm } from '../../Dialog';
import { showSuccessToast } from '../../CopyToast';
import { reportError } from '../../../utils/feedback';
import { botSettingsModal } from '../../BotSettingsModal';
import { BotStorageSettings } from '../../BotStorageSettings';
import { showBotPermissionReview } from '../../BotPermissionReview';
import { botRequestError } from '../../../utils/botInputs';
import type { ServerSettingsContext } from '../ServerSettingsContext';
import { renderLoadingError, renderLoadingSkeleton } from '../../../utils/loadingSkeleton';

/**
 * Bots tab inside Server Settings (#569).
 *
 * Lets admins with `MANAGE_BOTS` link and unlink bots, while bot-owned profile
 * identity stays read-only in the client.
 */
export class ServerBotsTab {
  private bots: BotInfo[] = [];
  private pendingToken: string | null = null;
  private unbind: Array<() => void> = [];
  private root: HTMLElement | null = null;
  private client: NetworkClient | null = null;
  private context: ServerSettingsContext | null = null;
  private generation = 0;
  private listRequest = 0;
  private creating = false;
  private hadPermission = false;
  private manualLinkExpanded = false;
  private hasLoadedList = false;
  private reviewAbort = new AbortController();

  public renderHtml(): string {
    return `
      <div id="server-bots-tab" style="display: flex; flex-direction: column; gap: 16px; width: 100%;">
        <div data-settings-section="install-bot" data-settings-label="${escapeHtml(t('bots.installTitle'))}" style="background: var(--bg-card); border: 1px solid var(--border-color); border-radius: var(--radius-md); padding: 14px;">
          <div style="display: flex; align-items: center; gap: 8px; flex-wrap: wrap; margin-bottom: 8px;">
            <div style="font-size: 13px; font-weight: 700; display: flex; align-items: center; gap: 6px;">
              <span class="material-symbols-outlined md-16" aria-hidden="true">add_circle</span>
              ${t('bots.installTitle')}
            </div>
            <span style="display: inline-flex; align-items: center; padding: 2px 8px; border-radius: var(--radius-full); background: color-mix(in srgb, var(--accent-primary) 16%, transparent); color: var(--accent-primary); font-size: 10px; font-weight: 700; text-transform: uppercase; letter-spacing: 0.04em;">${t('bots.recommended')}</span>
          </div>
          <div style="font-size: 11px; color: var(--text-muted); margin-bottom: 8px;">${t('bots.installDescription')}</div>
          <div class="bot-install-controls">
            <div style="flex: 1;">
              <label style="font-size: 11px; color: var(--text-muted); display: block; margin-bottom: 4px;">${t('bots.manifestUrlLabel')}</label>
              <input id="bot-manifest-url" type="url" class="input-field" placeholder="${t('bots.manifestUrlPlaceholder')}" style="width: 100%;">
            </div>
            <button id="btn-install-bot" type="button" class="btn btn-primary" style="white-space: nowrap;">
              <span class="material-symbols-outlined md-16" aria-hidden="true">add_circle</span>
              ${t('bots.installBtn')}
            </button>
          </div>
          <div id="bot-install-status" role="status" hidden style="margin-top: 8px; font-size: 12px; padding: 8px; border-radius: var(--radius-sm); background: var(--bg-tertiary); color: var(--text-muted);"></div>
        </div>

        <div data-settings-section="manual-link-bot" data-settings-label="${escapeHtml(t('bots.createTitle'))}" style="background: var(--bg-card); border: 1px solid var(--border-color); border-radius: var(--radius-md); padding: 14px;">
          <div class="bot-link-heading">
            <div style="min-width: 0;">
              <div style="display: flex; align-items: center; gap: 8px; flex-wrap: wrap;">
                <div style="font-size: 13px; font-weight: 700;">${t('bots.createTitle')}</div>
                <span style="display: inline-flex; align-items: center; padding: 2px 8px; border-radius: var(--radius-full); background: color-mix(in srgb, var(--warning) 16%, transparent); color: var(--warning); font-size: 10px; font-weight: 700; text-transform: uppercase; letter-spacing: 0.04em;">${t('bots.advanced')}</span>
              </div>
              <div style="font-size: 11px; color: var(--text-muted); margin-top: 6px;">${t('bots.createDescription')}</div>
            </div>
            <button id="btn-toggle-manual-link" type="button" class="btn btn-secondary" aria-expanded="false" aria-controls="manual-bot-link-panel" style="white-space: nowrap;">
              <span class="material-symbols-outlined md-16" data-manual-link-icon aria-hidden="true">expand_more</span>
              <span data-manual-link-label>${t('bots.showAdvanced')}</span>
            </button>
          </div>
          <div id="manual-bot-link-panel" hidden style="margin-top: 12px; padding-top: 12px; border-top: 1px solid var(--border-color);">
            <div style="font-size: 11px; color: var(--text-muted); margin-bottom: 10px;">${t('bots.createHint')}</div>
            <button id="btn-create-bot" type="button" class="btn btn-secondary" style="white-space: nowrap;">
              <span class="material-symbols-outlined md-16" aria-hidden="true">vpn_key</span>
              ${t('bots.createBtn')}
            </button>
          </div>
        </div>

        <div id="bot-token-reveal" hidden style="background: var(--bg-card); border: 1px solid var(--warning); border-radius: var(--radius-md); padding: 14px;">
          <div style="font-size: 12px; font-weight: 700; color: var(--warning); margin-bottom: 6px;">
            <span class="material-symbols-outlined md-14" style="vertical-align: middle;" aria-hidden="true">warning</span>
            ${t('bots.tokenWarning')}
          </div>
          <code id="bot-token-value" style="display: block; background: var(--bg-tertiary); padding: 8px 10px; border-radius: var(--radius-sm); font-size: 12px; word-break: break-all; color: var(--text-primary); user-select: all; -webkit-user-select: all;"></code>
          <button id="btn-copy-token" type="button" class="btn btn-secondary" style="margin-top: 8px; font-size: 11px;">
            <span class="material-symbols-outlined md-14" aria-hidden="true">content_copy</span>
            ${t('bots.copyToken')}
          </button>
        </div>

        <div data-settings-section="bots" data-settings-label="${escapeHtml(t('bots.listTitle'))}" style="background: var(--bg-card); border: 1px solid var(--border-color); border-radius: var(--radius-md); padding: 14px;">
          <div style="font-size: 13px; font-weight: 700; margin-bottom: 10px;">${t('bots.listTitle')}</div>
          <div id="bot-list-container" aria-busy="true" style="display: flex; flex-direction: column; gap: 6px;">
            ${renderLoadingSkeleton('lines', 4)}
          </div>
        </div>
      </div>
    `;
  }

  public attachEvents(container: HTMLElement, context: ServerSettingsContext): void {
    this.detachEvents();
    this.reviewAbort = new AbortController();
    const root = container.querySelector<HTMLElement>('#server-bots-tab');
    if (!root) return;
    this.root = root;
    this.context = context;
    this.client = context.client;
    const onClick = (event: MouseEvent) => {
      if (!(event.target instanceof HTMLElement) || !this.isAttached()) return;
      const button = event.target.closest<HTMLButtonElement>('button');
      if (!button || button.matches(':disabled')) return;
      if (button.id === 'btn-create-bot') void this.handleCreate();
      else if (button.hasAttribute('data-loading-retry')) void this.refreshList();
      else if (button.id === 'btn-install-bot') void this.handleInstall();
      else if (button.id === 'btn-toggle-manual-link') this.setManualLinkExpanded(!this.manualLinkExpanded);
      else if (button.id === 'btn-copy-token' && this.pendingToken) {
        void navigator.clipboard.writeText(this.pendingToken).catch(() => {
          if (this.isAttached()) context.operations.reportError('bot-token', t('bots.copyToken'), t('chat.copyFailed'));
        });
      } else if (button.dataset.botConfigure) void botSettingsModal.open(button.dataset.botConfigure);
      else if (button.dataset.botRevoke) void this.revokeBot(button.dataset.botRevoke);
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Enter' || !(event.target instanceof HTMLInputElement) || !this.isAttached()) return;
      if (event.target.id === 'bot-manifest-url') { event.preventDefault(); void this.handleInstall(); }
    };
    root.addEventListener('click', onClick);
    root.addEventListener('keydown', onKeyDown);
    this.unbind.push(
      () => root.removeEventListener('click', onClick),
      () => root.removeEventListener('keydown', onKeyDown),
      appEvents.on('server.members_updated', () => {
        if (this.isAttached()) void this.refreshList();
      }),
      appEvents.on('user.updated', () => {
        if (this.isAttached()) void this.refreshList();
      }),
      appEvents.on('message.BOT_SETTINGS_LIST_RESPONSE', () => {
        if (this.isAttached()) void this.refreshList();
      }),
    );
    this.setManualLinkExpanded(this.manualLinkExpanded);
    this.refreshPermissions();
  }

  public detachEvents(): void {
    this.generation++;
    this.reviewAbort.abort();
    for (const fn of this.unbind) fn();
    this.unbind = [];
    this.pendingToken = null;
    this.creating = false;
    this.hadPermission = false;
    this.manualLinkExpanded = false;
    this.root = null;
    this.client = null;
    this.context = null;
    this.bots = [];
    this.hasLoadedList = false;
  }

  private isAttached(generation = this.generation, client = this.client): boolean {
    return generation === this.generation && !!this.root?.isConnected && client !== null &&
      client === this.client && this.context?.isCurrent() === true &&
      this.context.store.hasPermission(Permission.MANAGE_BOTS);
  }

  public refreshPermissions(): void {
    const context = this.context;
    if (!context || !this.root || !context.isCurrent()) return;
    const allowed = context.store.hasPermission(Permission.MANAGE_BOTS);
    if (allowed && !this.hadPermission) {
      this.hadPermission = true;
      void this.refreshList();
    } else if (!allowed && this.hadPermission) {
      this.reviewAbort.abort();
      this.reviewAbort = new AbortController();
      this.hadPermission = false;
      this.pendingToken = null;
      this.bots = [];
      this.renderBotList();
      // A revoked token disappears at once, without an exit animation.
      const reveal = this.root.querySelector<HTMLElement>('#bot-token-reveal');
      if (reveal) {
        cancelVisibilityMotion(reveal);
        reveal.hidden = true;
      }
      const token = this.root.querySelector('#bot-token-value');
      if (token) token.textContent = '';
    }
  }

  private setManualLinkExpanded(expanded: boolean): void {
    this.manualLinkExpanded = expanded;
    const button = this.root?.querySelector<HTMLButtonElement>('#btn-toggle-manual-link');
    const panel = this.root?.querySelector<HTMLElement>('#manual-bot-link-panel');
    const icon = this.root?.querySelector<HTMLElement>('[data-manual-link-icon]');
    const label = this.root?.querySelector<HTMLElement>('[data-manual-link-label]');
    if (button) button.setAttribute('aria-expanded', String(expanded));
    if (panel) setSurfaceVisible(panel, expanded);
    if (icon) icon.textContent = expanded ? 'expand_less' : 'expand_more';
    if (label) label.textContent = t(expanded ? 'bots.hideAdvanced' : 'bots.showAdvanced');
  }

  private async handleInstall(): Promise<void> {
    const client = this.client;
    const context = this.context;
    const generation = this.generation;
    const urlInput = this.root?.querySelector<HTMLInputElement>('#bot-manifest-url');
    const button = this.root?.querySelector<HTMLButtonElement>('#btn-install-bot');
    if (!client || !context || button?.disabled || context.operations.isPending('bot-install')) return;
    const url = urlInput?.value.trim();
    if (!url) {
      reportError(t('bots.manifestUrlRequired'), { field: urlInput, focus: true });
      return;
    }

    try {
      const parsed = new URL(url);
      if (!['http:', 'https:'].includes(parsed.protocol)) throw new Error();
    } catch {
      reportError(t('bots.manifestUrlInvalid'), { field: urlInput, focus: true });
      return;
    }

    this.setInstallStatus(t('botPermissions.loadingPreview'));
    if (button) button.disabled = true;

    try {
      const result = await context.operations.run('bot-install', t('bots.installTitle'), Permission.MANAGE_BOTS, async () => {
        const response = await context.request<unknown>([MessageType.BOT_INSTALL_PREVIEW, { manifestUrl: url }], Permission.MANAGE_BOTS, 15000);
        if (!this.isAttached(generation, client)) return false;
        const preview = botInstallPreviewSchema.parse(response);
        this.setInstallStatus(t('botPermissions.reviewHint'));
        const grantedCapabilities = await showBotPermissionReview(preview, this.reviewAbort.signal);
        if (!grantedCapabilities || !this.isAttached(generation, client)) return false;
        this.setInstallStatus(t('bots.installing'));
        await context.request<unknown>([MessageType.BOT_INSTALL, { previewId: preview.previewId, grantedCapabilities }], Permission.MANAGE_BOTS, 30000);
        return true;
      });
      if (!result.ok) throw new Error(result.message);
      if (!this.isAttached(generation, client)) return;
      this.setInstallStatus(null);
      if (!result.value) return;
      if (urlInput) urlInput.value = '';
      showSuccessToast(t('bots.installSuccess'));
      void this.refreshList();
    } catch (error) {
      if (!this.isAttached(generation, client)) return;
      this.setInstallStatus(null);
      const raw = error instanceof Error ? error.message : '';
      reportError(raw.includes('Timeout') ? t('bots.installTimeout') : raw || t('bots.installError'));
    } finally {
      if (button && generation === this.generation) button.disabled = false;
    }
  }

  /** What an installation in progress is doing; how it ended is told by a toast. */
  private setInstallStatus(message: string | null): void {
    const el = this.root?.querySelector<HTMLElement>('#bot-install-status');
    if (!el) return;
    if (message) el.textContent = message;
    setSurfaceVisible(el, !!message);
  }

  private async handleCreate(): Promise<void> {
    const client = this.client;
    const context = this.context;
    const generation = this.generation;
    const button = this.root?.querySelector<HTMLButtonElement>('#btn-create-bot');
    if (!client || !context || this.creating || button?.disabled || context.operations.isPending('bot-create')) return;
    this.creating = true;
    if (button) button.disabled = true;
    try {
      const confirmed = await showConfirm({
        title: t('bots.createTitle'), message: t('botPermissions.manualPending'),
        confirmLabel: t('bots.createBtn'), signal: this.reviewAbort.signal,
      });
      if (!confirmed || !this.isAttached(generation, client)) return;
      const result = await context.operations.run('bot-create', t('bots.createTitle'), Permission.MANAGE_BOTS,
        () => context.request<BotCreatedPayload>([MessageType.BOT_CREATE, {}], Permission.MANAGE_BOTS));
      if (!result.ok) throw new Error(result.message);
      const response = result.value;
      if (!this.isAttached(generation, client)) return;
      this.pendingToken = response.token;
      const reveal = this.root?.querySelector<HTMLElement>('#bot-token-reveal');
      const token = this.root?.querySelector<HTMLElement>('#bot-token-value');
      if (reveal && token) {
        token.textContent = response.token;
        setSurfaceVisible(reveal, true);
      }
      this.bots = [...this.bots.filter((bot) => bot.id !== response.bot.id), response.bot];
      this.renderBotList();
      void this.refreshList();
    } catch (error) {
      if (this.isAttached(generation, client)) reportError(botRequestError(error));
    } finally {
      if (generation === this.generation) {
        this.creating = false;
        if (button) button.disabled = false;
      }
    }
  }

  private async refreshList(): Promise<void> {
    const client = this.client;
    const generation = this.generation;
    const request = ++this.listRequest;
    if (!client || !this.isAttached()) return;
    const container = this.root?.querySelector<HTMLElement>('#bot-list-container');
    if (!this.hasLoadedList && container) {
      container.setAttribute('aria-busy', 'true');
      container.innerHTML = renderLoadingSkeleton('lines', 4);
    }
    try {
      const response = await client.sendRequest<BotListResponsePayload>(MessageType.BOT_LIST, {});
      if (!this.isAttached(generation, client) || request !== this.listRequest) return;
      this.bots = response.bots;
      this.hasLoadedList = true;
      this.renderBotList();
    } catch (error) {
      if (!this.isAttached(generation, client) || request !== this.listRequest) return;
      const container = this.root?.querySelector<HTMLElement>('#bot-list-container');
      if (container) {
        container.setAttribute('aria-busy', 'false');
        // The list already shown stays; only a first load that failed takes its place.
        if (!this.hasLoadedList) container.innerHTML = renderLoadingError(botRequestError(error));
        else reportError(botRequestError(error));
      }
    }
  }

  private renderBotList(): void {
    const container = this.root?.querySelector<HTMLElement>('#bot-list-container');
    if (!container) return;
    container.setAttribute('aria-busy', 'false');

    if (this.bots.length === 0) {
      container.innerHTML = `<div style="font-size: 12px; color: var(--text-muted);">${t('bots.noBots')}</div>`;
      return;
    }

    container.innerHTML = this.bots.map((bot) => {
      const pending = bot.profilePending;
      const name = escapeHtml(pending ? t('bots.pendingIdentity') : bot.name);
      const avatarUrl = escapeHtml(getAvatarUrl(pending ? null : bot.avatarUrl));
      const meta = [
        pending ? t('bots.pendingIdentity') : t(bot.online ? 'botSettings.online' : 'botSettings.offline'),
        bot.bound ? t('bots.tofuBound') : null,
        bot.permissions?.reviewRequired !== false ? t('botPermissions.reviewPending') : null,
        `${t('bots.createdAt')}: ${new Date(bot.createdAt).toLocaleDateString(getLanguage())}`,
      ].filter((value): value is string => !!value).map(escapeHtml).join(' • ');
      const configureTitle = pending ? t('bots.configurePending') : t('bots.configure');
      const compatibilityWarning = bot.bound && bot.requiredProtocolVersion !== undefined
        ? bot.lastProtocolVersion == null
          ? t('bots.compatibilityUnchecked', { protocol: bot.requiredProtocolVersion })
          : (bot.protocolCompatible ?? (bot.lastProtocolVersion === bot.requiredProtocolVersion)) === false
            ? t('bots.compatibilityMismatch', {
              previous: bot.lastProtocolVersion, protocol: bot.requiredProtocolVersion,
            })
            : null
        : null;
      return `
        <div class="bot-list-item" data-bot-id="${escapeHtml(bot.id)}" style="display: flex; align-items: center; gap: 10px; padding: 10px; border-radius: var(--radius-sm); background: var(--bg-tertiary);">
          <img src="${avatarUrl}" alt="" data-fallback="avatar" style="width: 32px; height: 32px; border-radius: 50%; object-fit: cover;">
          <div style="flex: 1; min-width: 0;">
            <div style="display: flex; align-items: center; gap: 6px; flex-wrap: wrap;">
              <span style="font-size: 13px; font-weight: 600; color: var(--text-primary);">${name}</span>
              <span class="member-badge-bot">${t('botChat.badge')}</span>
              ${bot.online ? `<span style="width: 8px; height: 8px; border-radius: 50%; background: var(--success);" title="${escapeHtml(t('botSettings.online'))}"></span>` : ''}
            </div>
            <div style="font-size: 11px; color: var(--text-muted);">${meta}</div>
            ${compatibilityWarning ? `<div class="bot-compatibility-warning" role="status">${escapeHtml(compatibilityWarning)}</div>` : ''}
          </div>
          <div style="display: flex; gap: 8px; flex-wrap: wrap; justify-content: flex-end;">
            <button type="button" class="btn btn-secondary" data-bot-configure="${escapeHtml(bot.id)}" title="${escapeHtml(configureTitle)}" ${pending ? 'disabled' : ''}>
              <span class="material-symbols-outlined md-16" aria-hidden="true">settings</span>
              ${t('bots.configure')}
            </button>
            <button type="button" class="btn-revoke-bot btn btn-secondary" data-bot-revoke="${escapeHtml(bot.id)}" style="font-size: 11px; padding: 4px 10px; color: var(--danger);">
              <span class="material-symbols-outlined md-14" aria-hidden="true">delete</span>
              ${t('bots.revoke')}
            </button>
          </div>
        </div>
      `;
    }).join('');
  }

  private async revokeBot(botId: string): Promise<void> {
    const client = this.client;
    const context = this.context;
    const generation = this.generation;
    const bot = this.bots.find((entry) => entry.id === botId);
    if (!client || !context || !bot || context.operations.isPending(`bot-revoke:${botId}`)) return;
    await context.operations.run(`bot-revoke:${botId}`, t('bots.revoke'), Permission.MANAGE_BOTS, async () => {
      const stored = await this.storedBytes(botId);
      const confirmed = await showConfirm({
        message: t('bots.revokeConfirm', { name: this.displayName(bot) }),
        note: stored ? t('bots.revokeStorageWarning', { size: formatBytes(stored) }) : undefined,
        confirmLabel: t('bots.revoke'),
        variant: 'danger',
      });
      if (!confirmed) return;
      await context.request<unknown>([MessageType.BOT_REVOKE, { botId }], Permission.MANAGE_BOTS);
      if (this.isAttached(generation, client)) {
        this.bots = this.bots.filter((entry) => entry.id !== botId);
        this.renderBotList();
        void this.refreshList();
      }
    });
  }

  /** What removing the bot would delete from this server; unknown sizes never block the removal. */
  private async storedBytes(botId: string): Promise<number> {
    const context = this.context;
    if (!context || !this.client || !BotStorageSettings.supported(serverStore)) return 0;
    try {
      const info = botStorageInfoSchema.parse(await context.request<unknown>([MessageType.BOT_STORAGE_INFO_GET, { botId }], Permission.MANAGE_BOTS));
      return info.botId === botId ? info.server?.usage.usedBytes ?? 0 : 0;
    } catch (error: unknown) {
      console.warn('[Bots] Could not read the bot storage before removal.', error);
      return 0;
    }
  }

  private displayName(bot: BotInfo): string {
    return bot.profilePending ? t('bots.pendingIdentity') : bot.name;
  }
}
