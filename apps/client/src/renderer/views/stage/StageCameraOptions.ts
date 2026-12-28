import { reportCameraError } from '../../core/CameraPublication';
import { clientLog } from '../../core/ClientLogService';
import { videoService } from '../../core/VideoService';
import { cameraEffectsStore } from '../../stores/cameraEffectsStore';
import { settingsStore } from '../../stores/settingsStore';
import { t } from '../../i18n';
import { html, type SafeHtml } from '../../utils/html';
import { reportError } from '../../utils/feedback';
import { isCameraOperationCancelled } from '../../utils/cameraEffects';
import { recoverSavedMediaDevices } from '../../core/mediaDeviceRecovery';
import { settingsModal } from '../SettingsModal';
import { CameraPreferenceError, cameraDeviceChoices, cameraDeviceSelectionError, selectCameraDevice } from '../settings/CameraDeviceSelection';
import { closeStageSubmenuOf, renderStageSubmenu, stageMenuItem, stageMenuSwitch, stageSubmenuChoice } from './StageCardMenu';

const DEVICE_LIST = '.stage-camera-device-menu';
const MIRROR_TOGGLE = '.stage-camera-mirror-toggle';

/**
 * The options only this person's own camera has, in its card's gear: which camera, mirrored or
 * not, and a way to its effects. They change what everyone in the call sees. The camera list and
 * the switch's state are filled in place, so the card's markup stays the same when they change.
 */
export function renderOwnCameraMenuItems(idSuffix: string): SafeHtml[] {
  return [
    renderStageSubmenu({
      icon: 'videocam', label: t('stage.cameraDevice'), value: '',
      toggleClass: 'stage-camera-device-button', listClass: 'stage-camera-device-menu',
    }),
    stageMenuSwitch('flip', t('cameraEffects.mirror'), {
      id: `stage-camera-mirror-${idSuffix}`, checked: false, className: 'stage-camera-mirror-toggle', title: t('cameraEffects.mirrorHelp'),
    }),
    stageMenuItem('auto_awesome', t('cameraEffects.title'), html`data-camera-effects`),
  ];
}

function reportCameraChoiceError(error: unknown): void {
  if (isCameraOperationCancelled(error)) return;
  if (error instanceof CameraPreferenceError) reportError(cameraDeviceSelectionError(error));
  else reportCameraError(error);
}

/**
 * Drives the own camera's options `root` holds, including those its cards render later; `sync`
 * fills the cards rendered since.
 */
export function bindOwnCameraOptions(root: HTMLElement): { sync: () => void; dispose: () => void } {
  const controller = new AbortController();
  const { signal } = controller;
  let busy = false;
  let listing = 0;

  const syncMirror = (): void => {
    const mirror = cameraEffectsStore.snapshot.settings.mirror;
    // Not disabled while busy: a focused switch that turns disabled drops the focus and closes the options.
    for (const toggle of root.querySelectorAll<HTMLInputElement>(MIRROR_TOGGLE)) toggle.checked = mirror;
  };

  const syncDevices = async (): Promise<void> => {
    if (!root.querySelector(DEVICE_LIST)) return;
    const version = ++listing;
    let devices: MediaDeviceInfo[];
    try {
      devices = await navigator.mediaDevices.enumerateDevices();
      recoverSavedMediaDevices(devices);
    } catch (error) {
      // A list that failed must not mark the saved camera unavailable; the next change lists again.
      clientLog.warn('VIDEO', 'Could not list the cameras for the stage options', { error: String(error) });
      return;
    }
    if (signal.aborted || version !== listing) return;
    const { choices } = cameraDeviceChoices(devices);
    const current = choices.find(choice => choice.selected) ?? choices[0];
    const listed = JSON.stringify(choices.map(choice => [choice.deviceId, choice.label]));
    for (const list of root.querySelectorAll<HTMLElement>(DEVICE_LIST)) {
      const value = list.parentElement?.querySelector('.stage-camera-device-button .stage-card-menu-value');
      if (value && value.textContent !== current.label) value.textContent = current.label;
      // Rebuilt only when the cameras change: removing a focused row would close the options.
      if (list.dataset.listed !== listed) {
        list.dataset.listed = listed;
        list.innerHTML = html`${choices.map(choice => stageSubmenuChoice(
          html`data-camera-device="${choice.deviceId}"`, choice.selected, choice.label))}`.toString();
      }
      for (const button of list.querySelectorAll<HTMLButtonElement>('[data-camera-device]')) {
        const choice = choices.find(entry => entry.deviceId === button.dataset.cameraDevice);
        button.setAttribute('aria-pressed', String(!!choice?.selected));
        // Not disabled while busy: a focused row that turns disabled drops the focus; run() ignores a second choice.
        button.disabled = !choice || choice.disabled;
      }
    }
  };

  const run = async (action: () => Promise<void>): Promise<void> => {
    if (busy) return;
    busy = true;
    try {
      await action();
    } catch (error) {
      reportCameraChoiceError(error);
    } finally {
      busy = false;
      if (!signal.aborted) {
        syncMirror();
        void syncDevices();
      }
    }
  };

  root.addEventListener('click', event => {
    const target = event.target instanceof Element ? event.target : null;
    const choice = target?.closest<HTMLButtonElement>('[data-camera-device]');
    if (choice) {
      event.stopPropagation();
      if (choice.disabled) return;
      const deviceId = choice.dataset.cameraDevice ?? '';
      closeStageSubmenuOf(choice);
      if (deviceId !== settingsStore.selectedCameraId) void run(() => selectCameraDevice(deviceId));
      return;
    }
    if (target?.closest('[data-camera-effects]')) {
      event.stopPropagation();
      // The settings open over the app, which a card in fullscreen would cover.
      if (document.fullscreenElement) void document.exitFullscreen().catch(() => {});
      void settingsModal.open('voice_video', 'camera');
    }
  }, { signal });

  root.addEventListener('change', event => {
    if (!(event.target instanceof HTMLInputElement) || !event.target.matches(MIRROR_TOGGLE)) return;
    const mirror = event.target.checked;
    void run(() => videoService.setCameraEffects({ mirror }));
  }, { signal });

  navigator.mediaDevices?.addEventListener?.('devicechange', () => void syncDevices(), { signal });
  // Also hears the camera settle after a change made elsewhere (Settings, the footer's options).
  const unsubscribe = videoService.subscribeCameraState(() => {
    syncMirror();
    void syncDevices();
  });
  return {
    sync: () => {
      syncMirror();
      // Only a card rendered since the last listing has its camera row still unnamed.
      const unnamed = [...root.querySelectorAll('.stage-camera-device-button .stage-card-menu-value')].some(value => !value.textContent);
      if (unnamed) void syncDevices();
    },
    dispose: () => {
      controller.abort();
      unsubscribe();
    },
  };
}
