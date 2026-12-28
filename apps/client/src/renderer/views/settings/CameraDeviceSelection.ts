import { videoService } from '../../core/VideoService';
import { settingsStore } from '../../stores/settingsStore';
import { t } from '../../i18n';
import { cameraEffectErrorMessage } from '../../utils/cameraEffectErrors';

export class CameraPreferenceError extends Error {
  public constructor(cause: unknown) {
    super('Camera device preference could not be saved', { cause });
  }
}

export function cameraDeviceSelectionError(error: unknown): string {
  return error instanceof CameraPreferenceError ? t('cameraEffects.deviceSaveFailed') : cameraEffectErrorMessage(error);
}

export interface CameraDeviceChoice {
  readonly deviceId: string;
  readonly label: string;
  readonly selected: boolean;
  readonly disabled: boolean;
}

/** The cameras a person can pick, the system default first and a saved camera that is gone last. */
export function cameraDeviceChoices(devices: readonly MediaDeviceInfo[], selected = settingsStore.selectedCameraId): {
  choices: CameraDeviceChoice[]; status: string;
} {
  const cameras = devices.filter((device) => device.kind === 'videoinput');
  const choices: CameraDeviceChoice[] = [{ deviceId: '', label: t('audioDevices.systemDefault'), selected: selected === '', disabled: false }];
  for (const [index, device] of cameras.entries()) {
    if (device.deviceId && device.deviceId !== 'default') {
      choices.push({
        deviceId: device.deviceId, label: device.label || `${t('settings.camera')} ${index + 1}`,
        selected: device.deviceId === selected, disabled: false,
      });
    }
  }
  const missing = selected !== '' && !choices.some((choice) => choice.deviceId === selected);
  if (missing) choices.push({ deviceId: selected, label: t('audioDevices.unavailableDevice'), selected: true, disabled: true });
  return { choices, status: missing ? t('audioDevices.unavailableDevice') : cameras.length ? '' : t('settings.noCameraDetected') };
}

export function populateCameraDeviceSelect(select: HTMLSelectElement, devices: readonly MediaDeviceInfo[]): string {
  const { choices, status } = cameraDeviceChoices(devices);
  select.replaceChildren(...choices.map((choice) => {
    const option = new Option(choice.label, choice.deviceId);
    option.disabled = choice.disabled;
    return option;
  }));
  select.value = settingsStore.selectedCameraId;
  return status;
}

export async function selectCameraDevice(deviceId: string): Promise<void> {
  const previous = settingsStore.selectedCameraId;
  settingsStore.selectedCameraId = deviceId;
  try {
    settingsStore.save();
  } catch (error) {
    settingsStore.selectedCameraId = previous;
    throw new CameraPreferenceError(error);
  }
  await videoService.setCameraDevice(deviceId);
}
