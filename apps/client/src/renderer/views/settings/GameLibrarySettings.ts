import type { AddCustomGameResult, CustomGameSummary, GameCandidate } from '@monky/shared';
import { t } from '../../i18n';
import { reportError } from '../../utils/feedback';
import { html, trustedHtml, type SafeHtml } from '../../utils/html';
import { withButtonLoading } from '../../utils/buttonLoading';
import { renderLoadingIndicator } from '../../utils/loadingIndicator';
import { cancelVisibilityMotion, setSurfaceVisible } from '../../utils/surfaceVisibility';
import { renderSettingsCard } from './settingsLayout';
import './gameLibrary.css';

const PANEL_ID = 'game-library-panel';
const NAME_ID = 'game-library-name';

/**
 * "Jogos adicionados" (#675): games Monky does not recognise by itself, picked
 * among the programs with an open window and named by the person. The panel to
 * add one unfolds under the button, inside the Settings card, rather than as a
 * second modal.
 */
export class GameLibrarySettings {
  private root: HTMLElement | null = null;
  private lifetime = new AbortController();
  /** The open panel: its own listeners, and which listing its candidates came from. */
  private panel: { controller: AbortController; request: number; selected: string | null } | null = null;
  private request = 0;

  public renderHtml(): SafeHtml {
    // Drawn like the switches above it in the same section: title and hint, no icon.
    return html`<div class="game-library" data-game-library>
      <div class="settings-card settings-card-item">
        <div class="settings-card-info">
          <span class="settings-card-title" id="game-library-title">${t('gameLibrary.title')}</span>
          <div class="settings-card-desc">${t('gameLibrary.hint')}</div>
        </div>
        <div class="settings-card-control"><button type="button" class="btn btn-secondary" data-game-library-add
          aria-expanded="false" aria-controls="${PANEL_ID}"><span class="material-symbols-outlined md-16"
          aria-hidden="true">add</span>${t('gameLibrary.add')}</button></div>
      </div>
      <div class="game-library-panel" id="${PANEL_ID}" data-game-library-panel hidden></div>
      <div class="game-library-list" data-game-library-list></div>
    </div>`;
  }

  public mount(container: ParentNode): void {
    this.root = container.querySelector<HTMLElement>('[data-game-library]');
    if (!this.root) return;
    const signal = this.lifetime.signal;
    this.root.querySelector('[data-game-library-add]')?.addEventListener('click', () => {
      if (this.panel) this.closePanel();
      else void this.openPanel();
    }, { signal });
    this.root.querySelector('[data-game-library-list]')?.addEventListener('click', (event) => {
      const id = event.target instanceof Element ? event.target.closest<HTMLElement>('[data-game-remove]')?.dataset.gameRemove : undefined;
      if (id) void this.remove(id);
    }, { signal });
    void window.api.listCustomGames().then((games) => {
      if (!signal.aborted) this.renderList(games);
    }).catch(() => undefined);
  }

  public destroy(): void {
    this.lifetime.abort();
    this.panel?.controller.abort();
    this.panel = null;
    this.root = null;
  }

  private renderList(games: CustomGameSummary[]): void {
    const list = this.root?.querySelector<HTMLElement>('[data-game-library-list]');
    if (!list) return;
    list.innerHTML = html`${games.map(game => renderSettingsCard({
      icon: 'sports_esports', title: game.name, item: true, description: game.executable,
      attributes: html`data-game-id="${game.id}"`,
      control: html`<button type="button" class="btn btn-secondary" data-game-remove="${game.id}"
        aria-label="${t('gameLibrary.remove', { name: game.name })}" title="${t('gameLibrary.remove', { name: game.name })}">
        <span class="material-symbols-outlined md-16" aria-hidden="true">delete</span></button>`,
    }))}`.toString();
  }

  private async remove(id: string): Promise<void> {
    const button = this.root?.querySelector<HTMLElement>(`[data-game-remove="${CSS.escape(id)}"]`) ?? null;
    try {
      const games = await withButtonLoading(button, () => window.api.removeCustomGame(id));
      if (!games || this.lifetime.signal.aborted) return;
      this.renderList(games);
      this.root?.querySelector<HTMLElement>('[data-game-library-add]')?.focus({ preventScroll: true });
    } catch (error) {
      reportError(t('gameLibrary.removeFailed'), { error });
    }
  }

  private async openPanel(): Promise<void> {
    const host = this.root?.querySelector<HTMLElement>('[data-game-library-panel]');
    if (!host) return;
    const controller = new AbortController();
    this.lifetime.signal.addEventListener('abort', () => controller.abort(), { once: true, signal: controller.signal });
    this.panel = { controller, request: this.request, selected: null };
    this.root?.querySelector('[data-game-library-add]')?.setAttribute('aria-expanded', 'true');
    host.innerHTML = html`<div class="game-library-panel-body">${this.renderPanelHeader()}
      <div class="game-library-loading" aria-busy="true">${trustedHtml(renderLoadingIndicator(t('common.loading')))}</div></div>`.toString();
    setSurfaceVisible(host, true, 'panel');
    await this.loadCandidates(host, controller.signal);
  }

  private renderPanelHeader(): SafeHtml {
    return html`<div class="settings-card-title" id="game-library-panel-title">
        <span class="material-symbols-outlined md-16" aria-hidden="true">sports_esports</span>${t('gameLibrary.pickTitle')}</div>
      <p class="settings-group-desc">${t('gameLibrary.pickHint')}</p>`;
  }

  /** Lists the programs again; a listing that a newer one or closing the panel overtook is dropped. */
  private async loadCandidates(host: HTMLElement, signal: AbortSignal): Promise<void> {
    const request = ++this.request;
    if (this.panel) this.panel.request = request;
    let candidates: GameCandidate[];
    try {
      candidates = await window.api.listGameCandidates();
    } catch (error) {
      if (!signal.aborted && this.panel?.request === request) {
        reportError(t('gameLibrary.loadFailed'), { error });
        this.closePanel();
      }
      return;
    }
    if (signal.aborted || this.panel?.request !== request) return;
    this.panel.selected = null;
    host.innerHTML = this.renderPanel(candidates).toString();
    this.bindPanel(host, candidates, signal);
  }

  private renderPanel(candidates: GameCandidate[]): SafeHtml {
    const programs = candidates.length === 0
      ? html`<p class="settings-group-desc game-library-empty">${t('gameLibrary.noPrograms')}</p>`
      : html`<div class="input-mode-cards game-library-programs" role="group" aria-label="${t('gameLibrary.pickTitle')}">
        ${candidates.map(candidate => html`<button type="button" class="input-mode-card game-library-program"
          data-game-candidate="${candidate.id}" aria-pressed="false">
          <span class="input-mode-card-title">${candidate.iconDataUrl
            ? html`<img class="game-library-program-icon" src="${candidate.iconDataUrl}" alt="">`
            : html`<span class="material-symbols-outlined md-18" aria-hidden="true">web_asset</span>`}<span
            class="game-library-program-name">${candidate.title || candidate.executable}</span></span>
          <span class="input-mode-card-description">${candidate.detectedName
            ? t('gameLibrary.detectedAs', { name: candidate.detectedName }) : candidate.executable}</span>
        </button>`)}</div>`;
    return html`<form class="game-library-panel-body" role="group" aria-labelledby="game-library-panel-title" novalidate>
      ${this.renderPanelHeader()}
      ${programs}
      <div class="form-group">
        <label for="${NAME_ID}">${t('gameLibrary.nameLabel')}</label>
        <input id="${NAME_ID}" type="text" maxlength="128" autocomplete="off" ${candidates.length === 0 ? html`disabled` : null}>
      </div>
      <div class="game-library-actions">
        <button type="button" class="btn btn-secondary" data-game-library-refresh>
          <span class="material-symbols-outlined md-16" aria-hidden="true">refresh</span>${t('common.refresh')}</button>
        <span class="game-library-actions-spacer"></span>
        <button type="button" class="btn btn-secondary" data-game-library-cancel>${t('common.cancel')}</button>
        <button type="submit" class="btn btn-primary" ${candidates.length === 0 ? html`disabled` : null}>${t('gameLibrary.confirm')}</button>
      </div>
    </form>`;
  }

  private bindPanel(host: HTMLElement, candidates: GameCandidate[], signal: AbortSignal): void {
    const name = host.querySelector<HTMLInputElement>(`#${NAME_ID}`);
    host.querySelector('.game-library-programs')?.addEventListener('click', (event) => {
      const card = event.target instanceof Element ? event.target.closest<HTMLElement>('[data-game-candidate]') : null;
      const candidate = candidates.find(entry => entry.id === card?.dataset.gameCandidate);
      if (!card || !candidate || !this.panel) return;
      this.panel.selected = candidate.id;
      host.querySelectorAll('[data-game-candidate]').forEach(other => other.setAttribute('aria-pressed', String(other === card)));
      // Suggests a name only while the person has not typed one of their own.
      if (name && (!name.value.trim() || name.dataset.suggested === 'true')) {
        name.value = candidate.detectedName ?? candidate.title;
        name.dataset.suggested = 'true';
      }
    }, { signal });
    name?.addEventListener('input', () => { name.dataset.suggested = 'false'; }, { signal });
    host.querySelector('[data-game-library-refresh]')?.addEventListener('click', () => void this.loadCandidates(host, signal), { signal });
    host.querySelector('[data-game-library-cancel]')?.addEventListener('click', () => this.closePanel(), { signal });
    host.querySelector('form')?.addEventListener('submit', (event) => {
      event.preventDefault();
      void this.submit(host, signal);
    }, { signal });
  }

  private async submit(host: HTMLElement, signal: AbortSignal): Promise<void> {
    const selected = this.panel?.selected;
    if (!selected) {
      const first = host.querySelector<HTMLElement>('[data-game-candidate]');
      reportError(t('gameLibrary.chooseProgram'), { field: first ?? undefined, focus: true });
      return;
    }
    const name = host.querySelector<HTMLInputElement>(`#${NAME_ID}`);
    if (!name?.value.trim()) {
      reportError(t('gameLibrary.nameRequired'), { field: name ?? undefined, focus: true });
      return;
    }
    const submitButton = host.querySelector<HTMLElement>('button[type="submit"]');
    let result: AddCustomGameResult | undefined;
    try {
      result = await withButtonLoading(submitButton, () => window.api.addCustomGame(selected, name.value));
    } catch (error) {
      if (!signal.aborted) reportError(t('gameLibrary.addFailed'), { error });
      return;
    }
    if (!result || signal.aborted) return;
    if (!result.ok) {
      if (result.reason === 'expired') {
        reportError(t('gameLibrary.expired'));
        void this.loadCandidates(host, signal);
      } else reportError(t(result.reason === 'full' ? 'gameLibrary.full' : 'gameLibrary.nameRequired'), { field: name, focus: true });
      return;
    }
    this.renderList(result.games);
    this.closePanel();
  }

  /** Folds the panel and gives the focus back to the button that opened it. */
  private closePanel(): void {
    const panel = this.panel;
    const host = this.root?.querySelector<HTMLElement>('[data-game-library-panel]');
    if (!panel || !host) return;
    this.panel = null;
    panel.controller.abort();
    const add = this.root?.querySelector<HTMLElement>('[data-game-library-add]');
    add?.setAttribute('aria-expanded', 'false');
    if (!this.root?.isConnected) {
      cancelVisibilityMotion(host);
      host.hidden = true;
      host.innerHTML = '';
      return;
    }
    setSurfaceVisible(host, false, 'panel', undefined, () => { if (!this.panel) host.innerHTML = ''; });
    add?.focus({ preventScroll: true });
  }
}

