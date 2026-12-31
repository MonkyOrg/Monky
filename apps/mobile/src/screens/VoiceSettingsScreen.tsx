import { useState } from 'react';
import { Platform } from 'react-native';
import { NOISE_SUPPRESSION_MODES, type NoiseSuppressionMode } from '@monky/client-core';
import { callDeviceState } from '../app/call/callDeviceState';
import { monky } from '../app/monky';
import { preferenceEvents, preferences, updatePreferences, updateVoice } from '../app/preferences';
import { useBus } from '../app/useBus';
import { PHONE_NOISE_MODES, PTT_RELEASE_DELAYS, type PhoneNoiseMode, type VoiceInputMode } from '../app/voicePreferences';
import { CallDeviceSheet } from '../components/CallDeviceSheet';
import { choiceSummary } from '../components/CallDevicePicker';
import { LockedCard, SettingsPage } from '../components/SettingsPage';
import { Card, ChoiceCards, Icon, PillChoices, Section, Toggle } from '../components/ui';
import { VolumeControl } from '../components/VolumeControl';
import { i18nEvents, t, type TranslationKey } from '../i18n';
import type { ScreenProps } from '../navigation';
import { colors } from '../theme';

const NOISE_TEXT: Record<NoiseSuppressionMode, { label: TranslationKey; description: TranslationKey }> = {
  rnnoise: { label: 'audioNoise.rnnoise', description: 'audioNoise.rnnoiseDescription' },
  speex: { label: 'audioNoise.speex', description: 'audioNoise.speexDescription' },
  gtcrn: { label: 'audioNoise.gtcrn', description: 'audioNoise.gtcrnDescription' },
  browser: { label: 'audioNoise.browser', description: 'audioNoise.browserDescription' },
  off: { label: 'audioNoise.off', description: 'audioNoise.offDescription' },
};

const isPhoneNoiseMode = (mode: NoiseSuppressionMode): mode is PhoneNoiseMode => PHONE_NOISE_MODES.some(own => own === mode);

/** The desktop's Voice tab, on the phone: the microphone and output, how the microphone sends and cleans the voice, and what only the desktop does. */
export function VoiceSettingsScreen({ navigation }: ScreenProps<'VoiceSettings'>) {
  useBus(i18nEvents, ['language.changed']);
  useBus(preferenceEvents, ['changed']);
  useBus(monky.bus, ['call.changed']);
  const [picking, setPicking] = useState<'microphone' | 'output' | null>(null);
  const voice = preferences().voice;
  const call = monky.call;
  const devices = callDeviceState(call);
  const android = Platform.OS === 'android';
  const pushToTalk = voice.inputMode === 'push_to_talk';
  const more = <Icon name="chevron-right" color={colors.textMuted} />;

  return (
    <SettingsPage>
      <Section title={t('settings.devicesSection')} description={t('callAudio.coupled')}>
        <Card title={t('settings.microphone')} description={choiceSummary('microphone', devices)} onPress={() => setPicking('microphone')}>{more}</Card>
        <LockedCard title="settings.inputVolume" reason="voice.inputVolumePhone" />
        <LockedCard title="settings.microphoneTestStart" reason="voice.desktopAudio" />
        <Card title={t('callAudio.outputDevice')} description={choiceSummary('output', devices)} onPress={() => setPicking('output')}>{more}</Card>
        <VolumeControl label={t('settings.outputVolume')} hint={t('settings.outputVolumeHint')} value={preferences().outputVolume}
          onChange={outputVolume => updatePreferences({ outputVolume })} />
      </Section>

      <Section title={t('settings.inputMode')}>
        <ChoiceCards<VoiceInputMode> value={voice.inputMode} onChange={inputMode => updateVoice({ inputMode })} options={[
          { value: 'voice_activity', label: t('settings.inputModeVad'), description: t('voice.openMicDesc') },
          { value: 'push_to_talk', label: t('settings.inputModePtt'), description: t('voice.pushToTalkDesc') },
        ]} />
        <Card title={t('settings.pttSoundCue')} description={pushToTalk ? t('settings.pttSoundCueDesc') : t('voice.pushToTalkOnly')}>
          <Toggle value={voice.pttSoundCue} label={t('settings.pttSoundCue')} disabled={!pushToTalk}
            onChange={pttSoundCue => updateVoice({ pttSoundCue })} />
        </Card>
      </Section>

      <Section title={t('settings.pttReleaseDelay')} description={t(pushToTalk ? 'settings.pttReleaseDelayDesc' : 'voice.pushToTalkOnly')}>
        <PillChoices label={t('settings.pttReleaseDelay')} value={String(voice.pttReleaseDelay)} disabled={!pushToTalk}
          onChange={value => updateVoice({ pttReleaseDelay: Number(value) })}
          options={PTT_RELEASE_DELAYS.map(delay => ({ value: String(delay), label: `${delay} ms` }))} />
      </Section>

      <Section title={t('settings.speechDetectionSection')}>
        <LockedCard title="settings.speechDetection" reason="voice.desktopAudio" />
        <LockedCard title="settings.vadLabel" reason="voice.vadPhone" />
      </Section>

      <Section title={t('audioNoise.title')} description={t('voice.noiseNextCall')}>
        <ChoiceCards<NoiseSuppressionMode> value={voice.noiseSuppression}
          onChange={mode => { if (isPhoneNoiseMode(mode)) updateVoice({ noiseSuppression: mode }); }}
          options={NOISE_SUPPRESSION_MODES.map(mode => ({
            value: mode,
            label: t(NOISE_TEXT[mode].label),
            description: isPhoneNoiseMode(mode) ? t(NOISE_TEXT[mode].description) : t('voice.desktopAudio'),
            disabled: !isPhoneNoiseMode(mode),
          }))} />
      </Section>

      <Section title={t('settings.camera')}>
        <Card title={t('cameraEffects.title')} description={t('cameraEffects.settingsDescription')} onPress={() => navigation.navigate('CameraEffects')}>{more}</Card>
        <Card title={t('voice.cameraInBackground')} description={t(android ? 'voice.cameraInBackgroundDesc' : 'voice.cameraInBackgroundIos')}>
          <Toggle value={android && voice.cameraInBackground} label={t('voice.cameraInBackground')} disabled={!android}
            onChange={cameraInBackground => updateVoice({ cameraInBackground })} />
        </Card>
      </Section>
      <CallDeviceSheet kind={picking} call={call} onClose={() => setPicking(null)} />
    </SettingsPage>
  );
}
