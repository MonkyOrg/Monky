import { participantManager } from '../../core/ParticipantManager';
import { settingsStore } from '../../stores/settingsStore';
import { t } from '../../i18n';
import { html, type SafeHtml } from '../../utils/html';
import { setSurfaceVisible } from '../../utils/surfaceVisibility';
import { isParticipantSpeaking } from '../../utils/voiceConnection';
import { sidOf, type ParticipantStageTile } from './stageTiles';

/** The header button that keeps participants without video off the stage while somebody has video. */
export function renderHideWithoutVideoButton(): SafeHtml {
  const active = settingsStore.stageHideWithoutVideo;
  return html`<button id="stage-btn-hide-without-video" type="button"
    class="btn btn-icon stage-hide-without-video ${active ? 'active' : ''}" aria-pressed="${active}"
    aria-label="${t('stage.hideWithoutVideo')}" title="${t('stage.hideWithoutVideoHint')}">
    <span class="material-symbols-outlined" aria-hidden="true">person_off</span>
  </button>`;
}

/** Stands in for the hidden cards: how many they are, who of them is speaking, and the way back. */
export function renderHiddenParticipants(): SafeHtml {
  return html`<button id="stage-hidden-participants" type="button" class="btn btn-secondary stage-hidden-participants" hidden>
    <span class="material-symbols-outlined md-18" aria-hidden="true">groups</span>
    <span class="stage-hidden-participants-label"></span>
  </button>`;
}

/**
 * Drives both controls of one rendered stage. The preference belongs to the app, so a change made
 * anywhere reaches the stage through `settings.updated`; the stage calls `sync` with what it hid.
 */
export class HiddenParticipants {
  private hidden: readonly ParticipantStageTile[] = [];
  private readonly controller = new AbortController();
  private readonly toggle: HTMLButtonElement | null;
  private readonly summary: HTMLButtonElement | null;

  constructor(root: HTMLElement, private readonly isInCall: () => boolean) {
    this.toggle = root.querySelector('#stage-btn-hide-without-video');
    this.summary = root.querySelector('#stage-hidden-participants');
    const { signal } = this.controller;
    this.toggle?.addEventListener('click', () => this.setHiding(!settingsStore.stageHideWithoutVideo), { signal });
    this.summary?.addEventListener('click', () => {
      // The summary leaves with the click: the keyboard goes on from the button that brings it back.
      this.toggle?.focus();
      this.setHiding(false);
    }, { signal });
  }

  dispose(): void {
    this.controller.abort();
  }

  sync(hidden: readonly ParticipantStageTile[]): void {
    this.hidden = hidden;
    const active = settingsStore.stageHideWithoutVideo;
    this.toggle?.classList.toggle('active', active);
    this.toggle?.setAttribute('aria-pressed', String(active));
    this.refreshSpeaking();
    if (this.summary) setSurfaceVisible(this.summary, hidden.length > 0, 'notice');
  }

  /** Speech changes only the summary's text and glow; no card moves because of it. */
  refreshSpeaking(): void {
    // Leaving, the summary keeps its last text while it fades.
    if (!this.summary || this.hidden.length === 0) return;
    const speakers = this.isInCall()
      ? this.hidden.map(tile => participantManager.get(sidOf(tile.p)) ?? tile.p).filter(p => isParticipantSpeaking(p))
      : [];
    const count = t('stage.withoutVideo', { count: this.hidden.length });
    const text = speakers.length > 0
      ? t('stage.withoutVideoSpeaking', { names: speakers.map(p => participantManager.displayName(p)).join(', '), count })
      : count;
    const label = this.summary.querySelector('.stage-hidden-participants-label');
    if (label && label.textContent !== text) label.textContent = text;
    this.summary.title = `${text}. ${t('stage.showWithoutVideo')}`;
    this.summary.classList.toggle('speaking', speakers.length > 0);
  }

  private setHiding(hide: boolean): void {
    settingsStore.stageHideWithoutVideo = hide;
    settingsStore.save();
  }
}
