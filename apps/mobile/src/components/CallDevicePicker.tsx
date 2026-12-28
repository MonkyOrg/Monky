import type { CallAudio, CallDevice, CallDeviceKind } from '../../modules/monky-call';
import {
  PHONE_MICROPHONE, SYSTEM_DEFAULT, deviceForMicrophone, microphoneChoice, microphoneDevices, type SavedCallDevice,
} from '../app/call/callAudio';
import { t, type TranslationKey } from '../i18n';
import { ChoiceCards, type IconName } from './ui';

const KINDS: Record<CallDeviceKind, { label: TranslationKey; icon: IconName }> = {
  speaker: { label: 'callAudio.speaker', icon: 'volume-up' },
  earpiece: { label: 'callAudio.earpiece', icon: 'phone-in-talk' },
  wired: { label: 'callAudio.wired', icon: 'headset-mic' },
  usb: { label: 'callAudio.usb', icon: 'usb' },
  bluetooth: { label: 'callAudio.bluetooth', icon: 'bluetooth-audio' },
  hearingAid: { label: 'callAudio.hearingAid', icon: 'hearing' },
  car: { label: 'callAudio.car', icon: 'directions-car' },
};

/** A saved choice that is not connected now; the call uses the system default meanwhile. */
const MISSING = 'missing';

/** A headset by its own name (the Bluetooth one's, the USB one's); the phone's speaker and earpiece by the app's. */
export function callDeviceLabel(device: Pick<CallDevice, 'kind' | 'name'>): string {
  const own = device.kind !== 'speaker' && device.kind !== 'earpiece' ? device.name : '';
  return own || t(KINDS[device.kind].label);
}

export function callDeviceIcon(device: CallDevice | null): IconName {
  return device ? KINDS[device.kind].icon : 'volume-up';
}

/** The microphone a device hears with: a headset's own, or the phone's. */
export function microphoneLabel(device: CallDevice | null): string {
  return device?.microphone ? callDeviceLabel(device) : t('callAudio.phoneMicrophone');
}

/** The selected device and what is in use, the same for the call's sheet and the Voice settings. */
export interface CallDeviceState {
  audio: CallAudio;
  /** The device picked; null follows the system default. */
  selected: CallDevice | null;
  /** A saved device that is not connected now. */
  missing: SavedCallDevice | null;
  /** Where the call sounds now; null outside a call. */
  inUse: CallDevice | null;
}

/** The choice as the Microphone and Output cards name it, as the desktop's selects show theirs. */
export function choiceSummary(kind: 'microphone' | 'output', state: CallDeviceState): string {
  if (state.missing) return `${callDeviceLabel(state.missing)} · ${t('callAudio.notConnectedShort')}`;
  if (state.selected) return kind === 'microphone' ? microphoneLabel(state.selected) : callDeviceLabel(state.selected);
  const now = state.inUse ? (kind === 'microphone' ? microphoneLabel(state.inUse) : callDeviceLabel(state.inUse)) : null;
  return now ? `${t('callAudio.systemDefault')} · ${now}` : t('callAudio.systemDefault');
}

function deviceDetails(device: CallDevice, inUse: CallDevice | null, label: string): string | undefined {
  const kind = t(KINDS[device.kind].label);
  return [label !== kind ? kind : null, device.id === inUse?.id ? t('callAudio.inUse') : null].filter(Boolean).join(' · ') || undefined;
}

/**
 * The desktop's microphone and output selects on a phone, where a call hears and plays on one device:
 * picking either one picks that device, and each list says what it changes.
 */
export function CallDevicePicker({ kind, state, onSelect }: {
  kind: 'microphone' | 'output';
  state: CallDeviceState;
  onSelect: (device: CallDevice | null) => void;
}) {
  const { audio, selected, missing, inUse } = state;
  const inUseNow = inUse && !selected ? t('callAudio.inUseNow', {
    device: kind === 'microphone' ? microphoneLabel(inUse) : callDeviceLabel(inUse),
  }) : null;
  const systemDefault = {
    value: SYSTEM_DEFAULT, icon: 'auto-mode' as const, label: t('callAudio.systemDefault'),
    description: inUseNow ?? t(kind === 'microphone' ? 'callAudio.systemDefaultMicrophone' : 'callAudio.systemDefaultOutput'),
  };
  const missingOption = missing ? [{
    value: MISSING, icon: KINDS[missing.kind].icon, label: callDeviceLabel(missing), description: t('callAudio.notConnected'),
  }] : [];
  const deviceOption = (device: CallDevice) => {
    const label = callDeviceLabel(device);
    return { value: device.id, icon: KINDS[device.kind].icon, label, description: deviceDetails(device, inUse, label) };
  };
  const pick = (value: string) => {
    if (value === MISSING) return;
    if (value === SYSTEM_DEFAULT) return onSelect(null);
    if (kind === 'microphone') return onSelect(deviceForMicrophone(audio, value, inUse));
    onSelect(audio.devices.find(device => device.id === value) ?? null);
  };

  if (kind === 'output') {
    return (
      <ChoiceCards<string>
        value={missing ? MISSING : selected?.id ?? SYSTEM_DEFAULT}
        onChange={pick}
        options={[systemDefault, ...missingOption, ...audio.devices.map(deviceOption)]}
      />
    );
  }
  const phoneInUse = !!inUse && !inUse.microphone;
  const headsetInUse = !!inUse && inUse.microphone;
  return (
    <ChoiceCards<string>
      value={missing ? MISSING : selected ? microphoneChoice(selected) : SYSTEM_DEFAULT}
      onChange={pick}
      options={[
        systemDefault,
        ...missingOption,
        {
          value: PHONE_MICROPHONE, icon: 'smartphone', label: t('callAudio.phoneMicrophone'),
          description: phoneInUse ? t('callAudio.inUse') : headsetInUse || !inUse ? t('callAudio.phoneMicrophoneMoves') : undefined,
        },
        ...microphoneDevices(audio).map(deviceOption),
      ]}
    />
  );
}
