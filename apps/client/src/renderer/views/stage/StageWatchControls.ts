import { appEvents } from '../../core/EventBus';
import { sessionManager } from '../../core/SessionManager';
import { webRtcManager } from '../../core/WebRtcManager';
import { t } from '../../i18n';
import { voiceStore } from '../../stores/voiceStore';
import { html, type SafeHtml } from '../../utils/html';
import { screenShareChooser, type ScreenChoice } from '../ScreenShareChooser';
import { screenShareIds, sidOf, stageTileKey } from './stageTiles';

export interface WatchedScreen {
  readonly sessionId: string;
  readonly shareId: string;
}

export type WatchedScreenSelection = { readonly all: true } | WatchedScreen;

/** A screen tile's label, numbered when the same person shares several so they stay tellable apart (#253). */
export function screenShareLabel(shareIds: readonly string[], shareId: string): string {
  const index = shareIds.indexOf(shareId);
  return shareIds.length > 1 && index >= 0
    ? t('stage.screenLabelNumbered', { index: String(index + 1) })
    : t('stage.screenLabel');
}

function callSession() {
  return voiceStore.voiceSessionKey ? sessionManager.get(voiceStore.voiceSessionKey) : undefined;
}

/** Other people's screens this call is watching, in the order the stage shows them. */
export function watchedScreens(): WatchedScreen[] {
  const channelId = voiceStore.currentVoiceChannelId;
  const session = callSession();
  if (!channelId || !session) return [];
  return session.participants.getInVoiceChannel(channelId).flatMap(participant => {
    if (session.serverStore.isMySession(participant.user.sessionId)) return [];
    const sessionId = sidOf(participant);
    return screenShareIds(participant)
      .filter(shareId => voiceStore.isWatchingScreen(sessionId, shareId))
      .map(shareId => ({ sessionId, shareId }));
  });
}

function watchedScreenChoices(screens: readonly WatchedScreen[]): ScreenChoice[] {
  const session = callSession();
  if (!session) return [];
  return screens.flatMap(({ sessionId, shareId }) => {
    const participant = session.participants.get(sessionId);
    if (!participant) return [];
    const label = screenShareLabel(screenShareIds(participant), shareId);
    const source = participant.voiceState?.nativeScreenShares?.find(share => share.shareId === shareId);
    return [{
      sessionId, shareId,
      name: `${session.participants.displayName(participant)} · ${label}`,
      audio: source?.audio === true,
      stream: participant.remoteScreenStreams.get(shareId) ?? null,
      icon: 'screen_share',
    }];
  });
}

/**
 * A "stop watching" control. One broadcast stops at once; with several, the
 * person picks one (or all) in the same dropdown that stops their own screens.
 * A stop control must never be a no-op, so anything short of two listed
 * broadcasts stops them all. Pressing it again with its dropdown open closes it.
 */
export function stopWatchingFrom(anchor: HTMLElement, stop: (selection: WatchedScreenSelection) => void): void {
  if (screenShareChooser.isOpenFor(anchor)) {
    screenShareChooser.close();
    return;
  }
  const choices = watchedScreenChoices(watchedScreens());
  if (choices.length < 2) {
    stop({ all: true });
    return;
  }
  void screenShareChooser.chooseFrom(anchor, {
    purpose: 'stop',
    title: t('screenShare.chooseUnwatchTitle'),
    choices,
    itemLabel: name => t('screenShare.chooseUnwatchItem', { name }),
    actionIcon: 'visibility_off',
    all: { label: t('screenShare.stopWatchingAll'), icon: 'visibility_off' },
    watchStale: dismiss => [appEvents.on('voice.screen_watch_changed', dismiss)],
  }).then(choice => {
    if (choice === 'all') stop({ all: true });
    else if (choice?.sessionId !== undefined) stop({ sessionId: choice.sessionId, shareId: choice.shareId });
  });
}

/** The stage tiles a selection stops watching, so they can leave the focus together. */
export function watchedTileKeys(selection: WatchedScreenSelection): string[] {
  return ('all' in selection ? watchedScreens() : [selection])
    .map(screen => stageTileKey.screen(screen.sessionId, screen.shareId));
}

export function stopWatchingScreens(selection: WatchedScreenSelection): void {
  const screens = 'all' in selection
    ? voiceStore.getScreenWatchers().flatMap(([sessionId, shareIds]) => shareIds.map(shareId => ({ sessionId, shareId })))
    : [selection];
  for (const { sessionId, shareId } of screens) webRtcManager.setRemoteScreenWatching(sessionId, shareId, false);
}

export function renderWatchOverlay(sessionId: string, shareId: string | undefined, name: string, mini: boolean): SafeHtml {
  const camera = shareId === undefined;
  const label = t(camera ? 'stage.watchCamera' : 'stage.watchBroadcast');
  return html`
    <div class="stage-watch-overlay${mini ? ' stage-watch-overlay--mini' : ''}">
      <button type="button" class="stage-watch-btn" data-watch-session="${sessionId}" data-watch-share="${shareId ?? ''}"
        data-watch-kind="${camera ? 'camera' : 'screen'}" title="${label}" aria-label="${label}">
        <span class="material-symbols-outlined" aria-hidden="true">${camera ? 'videocam' : 'smart_display'}</span>
        ${mini ? '' : html`<span>${label}</span>`}
      </button>
      ${mini ? '' : html`<div class="stage-watch-caption">${t(camera ? 'stage.watchCameraCaption' : 'stage.watchCaption', { name })}</div>`}
    </div>
  `;
}

/** Always in sight beside the volume: leaving a broadcast is one click, not an option to look for. */
export function renderStopWatchingButton(sessionId: string, shareId?: string): SafeHtml {
  return html`
    <button type="button" class="stage-stopwatch-btn" data-stopwatch-session="${sessionId}" data-stopwatch-share="${shareId ?? ''}"
      data-watch-kind="${shareId === undefined ? 'camera' : 'screen'}" title="${t('stage.stopWatching')}" aria-label="${t('stage.stopWatching')}">
      <span class="material-symbols-outlined md-18" aria-hidden="true">visibility_off</span>
    </button>
  `;
}

export function bindWatchControls(
  card: HTMLElement,
  isCurrent: () => boolean,
  changeFocus: (tileKey: string, watching: boolean, apply: () => void, afterRender: () => void) => void,
): () => void {
  const controller = new AbortController();
  for (const button of card.querySelectorAll<HTMLButtonElement>('.stage-watch-btn, .stage-stopwatch-btn')) {
    button.addEventListener('click', event => {
      event.stopPropagation();
      if (!isCurrent()) return;
      const watching = button.classList.contains('stage-watch-btn');
      const sessionId = watching ? button.dataset.watchSession : button.dataset.stopwatchSession;
      const shareId = watching ? button.dataset.watchShare : button.dataset.stopwatchShare;
      if (!sessionId) return;
      const focused = document.activeElement === button;
      const stage = card.closest('.voice-stage-container');
      const tileKey = button.dataset.watchKind === 'camera' ? stageTileKey.camera(sessionId)
        : shareId ? stageTileKey.screen(sessionId, shareId) : null;
      if (!tileKey) return;
      const afterRender = () => {
        if (focused && stage?.isConnected) stage.querySelector<HTMLButtonElement>(
          `[data-tile-key="${CSS.escape(tileKey)}"] ${watching ? '.stage-stopwatch-btn' : '.stage-watch-btn'}`,
        )?.focus({ preventScroll: true });
      };
      if (button.dataset.watchKind === 'camera') {
        changeFocus(tileKey, watching, () => webRtcManager.setRemoteCameraWatching(sessionId, watching), afterRender);
      } else if (shareId) {
        changeFocus(tileKey, watching, () => webRtcManager.setRemoteScreenWatching(sessionId, shareId, watching), afterRender);
      }
    }, { signal: controller.signal });
  }
  return () => controller.abort();
}
