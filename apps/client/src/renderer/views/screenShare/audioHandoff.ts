import { appEvents } from '../../core/EventBus';
import { captureScreenShareCall, stopLocalScreenShares, type ScreenShareCall } from '../../core/screenShareControls';
import { videoService } from '../../core/VideoService';
import { webRtcManager } from '../../core/WebRtcManager';
import { t } from '../../i18n';
import { platformSupports } from '../../platform/capabilities';
import { settingsStore } from '../../stores/settingsStore';
import { voiceStore } from '../../stores/voiceStore';
import { reportError } from '../../utils/feedback';
import { renderChoiceCards, renderSwitch, selectChoiceCard } from '../../utils/formControls';
import { html } from '../../utils/html';
import { openModal } from '../../utils/modalShell';
import { screenShareFailureMessage } from '../../utils/screenShareFailure';
import { showConfirmWithOption } from '../Dialog';
import { renderSettingsCard } from '../settings/settingsLayout';
import {
  carriesSystemAudio, hasUnownedAudio, isMacPlatform, planAudioHandoff, type AudioHandoff,
} from './captureRules';
import { liveScreens } from './liveScreens';

/**
 * Stops one share. When it is a whole screen carrying the sound, the sound may move to what stays on air, as
 * Settings say: asked, always or never. The stop never waits for that question.
 */
export async function stopShareHandingOffAudio(shareId: string): Promise<void> {
  // A browser's capture cannot gain sound after it started (#858).
  const handoff = platformSupports('nativeScreenAudio') ? planAudioHandoff(shareId, liveScreens()) : null;
  const call = captureScreenShareCall();
  await stopLocalScreenShares({ shareIds: [shareId] });
  if (handoff && settingsStore.screenAudioHandoff !== 'never' && call.isCurrent()) void handOffAudio(handoff, call);
}

async function handOffAudio(handoff: AudioHandoff, call: ScreenShareCall): Promise<void> {
  const candidates = handoff.kind === 'screen' ? [handoff.shareId] : handoff.shareIds;
  const watch = watchCandidates(candidates);
  try {
    const chosen = handoff.kind === 'screen'
      ? await confirmScreen(handoff.shareId, watch.signal)
      : await chooseApps(candidates, watch);
    for (const shareId of chosen) {
      // The call, the shares or their sound may have changed while the person decided.
      if (!call.isCurrent() || !canTakeAudio(shareId)) continue;
      try {
        await webRtcManager.grantScreenAudio(shareId);
      } catch (error) {
        if (error instanceof Error && error.name === 'AbortError') return;
        reportError(screenShareFailureMessage(error, 'audio-handoff'));
      }
    }
  } finally {
    watch.dispose();
  }
}

/** A silent share still on air, beside no whole screen's sound and no sound still being set up. */
function canTakeAudio(shareId: string): boolean {
  const live = liveScreens();
  return !voiceStore.permissionMuted && live.shareIds.includes(shareId) && live.capture(shareId) !== null
    && !live.audioShareIds.includes(shareId) && !hasUnownedAudio(live) && !carriesSystemAudio(live, isMacPlatform());
}

interface CandidateWatch {
  /** Aborts once no candidate is on air any more: the question has nothing left to offer. */
  readonly signal: AbortSignal;
  /** Called with each candidate that stops while the question is open. */
  onStopped: (shareId: string) => void;
  dispose(): void;
}

function watchCandidates(shareIds: readonly string[]): CandidateWatch {
  const controller = new AbortController();
  const remaining = new Set(shareIds);
  const watch: CandidateWatch = {
    signal: controller.signal,
    onStopped: () => {},
    dispose: () => off(),
  };
  const off = appEvents.on('local.screen_stopped', (shareId: string) => {
    if (!remaining.delete(shareId)) return;
    if (remaining.size === 0) controller.abort();
    else watch.onStopped(shareId);
  });
  return watch;
}

function shareName(shareId: string, fallback: 'screenShare.audioHandoffUnnamedScreen' | 'screenShare.audioHandoffUnnamedApp'): string {
  return videoService.getScreenShareLabel(shareId) ?? t(fallback);
}

/** The next screen takes the sound as Settings say; "don't ask again" saves the answer there. */
async function confirmScreen(shareId: string, signal: AbortSignal): Promise<string[]> {
  if (settingsStore.screenAudioHandoff === 'always') return [shareId];
  const { confirmed, checked } = await showConfirmWithOption({
    title: t('screenShare.audioHandoffTitle'),
    message: t('screenShare.audioHandoffScreenMessage', { screen: shareName(shareId, 'screenShare.audioHandoffUnnamedScreen') }),
    confirmLabel: t('screenShare.audioHandoffConfirm'),
    cancelLabel: t('screenShare.audioHandoffDecline'),
    variant: 'info',
    checkboxLabel: t('screenShare.audioHandoffDontAsk'),
    checkboxHint: t('screenShare.audioHandoffSettingsHint'),
    signal,
  });
  if (signal.aborted) return [];
  if (checked) {
    settingsStore.screenAudioHandoff = confirmed ? 'always' : 'never';
    settingsStore.save();
  }
  return confirmed ? [shareId] : [];
}

/**
 * Without another screen, the person picks which applications on air take the sound: each its own on Windows,
 * a single one on macOS, where a window's sound is the whole computer's (#298).
 */
function chooseApps(shareIds: readonly string[], watch: CandidateWatch): Promise<string[]> {
  const exclusive = isMacPlatform();
  const chosen = new Set<string>(exclusive ? shareIds.slice(0, 1) : []);
  let confirmed = false;
  return new Promise(resolve => {
    const shell = openModal({
      signal: watch.signal,
      card: html`<div class="modal-card dialog-card audio-handoff-dialog" aria-labelledby="audio-handoff-title"
        aria-describedby="audio-handoff-intro">
        <div class="modal-header">
          <div class="modal-title" id="audio-handoff-title">
            <span class="material-symbols-outlined" aria-hidden="true">volume_up</span>
            <span>${t('screenShare.audioHandoffTitle')}</span>
          </div>
          <button type="button" class="modal-close-btn" data-modal-close aria-label="${t('common.close')}">&times;</button>
        </div>
        <p id="audio-handoff-intro" class="audio-handoff-intro">${t(exclusive ? 'screenShare.audioHandoffAppMac' : 'screenShare.audioHandoffApps')}</p>
        <div class="audio-handoff-apps">
          ${exclusive ? renderChoiceCards({
            id: 'audio-handoff-app-choice', label: t('screenShare.audioHandoffTitle'), attribute: 'data-audio-handoff-app',
            selected: shareIds[0], choices: shareIds.map(shareId => ({
              value: shareId, icon: 'web_asset', title: shareName(shareId, 'screenShare.audioHandoffUnnamedApp'),
            })),
          }) : shareIds.map((shareId, index) => renderSettingsCard({
            icon: 'web_asset', item: true, title: shareName(shareId, 'screenShare.audioHandoffUnnamedApp'),
            titleId: `audio-handoff-app-${index}`, attributes: html`data-audio-handoff-row`,
            control: renderSwitch({ labelledBy: `audio-handoff-app-${index}`, checked: false,
              attributes: html`data-audio-handoff-app="${shareId}"` }),
          }))}
        </div>
        <div class="modal-footer">
          <button type="button" class="btn btn-secondary" data-modal-close>${t('screenShare.audioHandoffDecline')}</button>
          <button type="button" class="btn btn-primary" data-action="confirm">${t('screenShare.audioHandoffConfirm')}</button>
        </div>
      </div>`,
      onClose: () => resolve(confirmed && !watch.signal.aborted ? shareIds.filter(shareId => chosen.has(shareId)) : []),
    });
    const card = shell.card;
    const confirm = card.querySelector<HTMLButtonElement>('[data-action="confirm"]');
    const controls = (): HTMLElement[] => [...card.querySelectorAll<HTMLElement>('[data-audio-handoff-app]')];
    const sync = (): void => { if (confirm) confirm.disabled = chosen.size === 0; };
    if (exclusive) {
      card.querySelector('#audio-handoff-app-choice')?.addEventListener('click', event => {
        const choice = event.target instanceof Element ? event.target.closest<HTMLElement>('[data-audio-handoff-app]') : null;
        const shareId = choice?.dataset.audioHandoffApp;
        if (!shareId) return;
        chosen.clear();
        chosen.add(shareId);
        selectChoiceCard(card, 'data-audio-handoff-app', shareId);
        sync();
      }, { signal: shell.signal });
    } else {
      for (const input of controls()) {
        if (!(input instanceof HTMLInputElement)) continue;
        input.addEventListener('change', () => {
          const shareId = input.dataset.audioHandoffApp;
          if (!shareId) return;
          if (input.checked) chosen.add(shareId); else chosen.delete(shareId);
          sync();
        }, { signal: shell.signal });
      }
    }
    // An application that stops leaves the list at once; the last one closes it through the signal.
    watch.onStopped = shareId => {
      chosen.delete(shareId);
      const control = controls().find(element => element.dataset.audioHandoffApp === shareId);
      const row = control?.closest<HTMLElement>('[data-audio-handoff-row]') ?? control;
      const hadFocus = !!row?.contains(document.activeElement);
      row?.remove();
      const first = controls()[0];
      if (exclusive && chosen.size === 0 && first?.dataset.audioHandoffApp) {
        chosen.add(first.dataset.audioHandoffApp);
        selectChoiceCard(card, 'data-audio-handoff-app', first.dataset.audioHandoffApp);
      }
      if (hadFocus) (first ?? card.querySelector<HTMLElement>('[data-modal-close]'))?.focus();
      sync();
    };
    confirm?.addEventListener('click', () => {
      if (chosen.size === 0) return;
      confirmed = true;
      shell.close('button');
    }, { signal: shell.signal });
    sync();
  });
}
