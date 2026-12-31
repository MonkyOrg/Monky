import { useState } from 'react';
import { Platform, ScrollView, StyleSheet, Text } from 'react-native';
import { NOISE_SUPPRESSION_MODES, type NoiseSuppressionMode } from '@monky/client-core';
import { callDeviceState } from '../app/call/callDeviceState';
import { FLOATING_BLOCKED, useFloatingSupport } from '../app/call/useFloatingScreen';
import { monky } from '../app/monky';
import { preferenceEvents, preferences, updatePreferences, updateVoice } from '../app/preferences';
import { useBus } from '../app/useBus';
import { PHONE_NOISE_MODES, PTT_RELEASE_DELAYS, type PhoneNoiseMode, type VoiceInputMode } from '../app/voicePreferences';
import { QUALITY_NAMES, isPhoneQuality, type NamedQuality } from '../app/call/phoneQuality';
import { CallDeviceSheet } from '../components/CallDeviceSheet';
import { choiceSummary } from '../components/CallDevicePicker';
import { Card, ChoiceCards, Icon, PillChoices, Section, Toggle, type IconName } from '../components/ui';
import { VolumeControl } from '../components/VolumeControl';
import { i18nEvents, t, type TranslationKey } from '../i18n';
import type { ScreenProps } from '../navigation';
import { colors, fontSize, fonts, spacing } from '../theme';

const NOISE_TEXT: Record<NoiseSuppressionMode, { label: TranslationKey; description: TranslationKey }> = {
  rnnoise: { label: 'audioNoise.rnnoise', description: 'audioNoise.rnnoiseDescription' },
  speex: { label: 'audioNoise.speex', description: 'audioNoise.speexDescription' },
  gtcrn: { label: 'audioNoise.gtcrn', description: 'audioNoise.gtcrnDescription' },
  browser: { label: 'audioNoise.browser', description: 'audioNoise.browserDescription' },
  off: { label: 'audioNoise.off', description: 'audioNoise.offDescription' },
};

const QUALITY_TEXT: Record<NamedQuality, TranslationKey> = {
  ECONOMIC: 'settings.presetEconomic', NORMAL: 'settings.presetNormal', HIGH: 'settings.presetHigh', GAMING: 'settings.presetGaming',
  QHD: 'settings.presetQhd', UHD: 'settings.presetUhd', UHD120: 'settings.presetUhd120',
};

const isPhoneNoiseMode = (mode: NoiseSuppressionMode): mode is PhoneNoiseMode => PHONE_NOISE_MODES.some(own => own === mode);

/** The desktop's Voice tab, on the phone: the microphone and output, how the microphone sends and cleans the voice, and what only the desktop does. */
export function VoiceSettingsScreen({ navigation }: ScreenProps<'VoiceSettings'>) {
  useBus(i18nEvents, ['language.changed']);
  useBus(preferenceEvents, ['changed']);
  useBus(monky.bus, ['call.changed']);
  const [picking, setPicking] = useState<'microphone' | 'output' | null>(null);
  const floatingBlocked = FLOATING_BLOCKED[useFloatingSupport()];
  const voice = preferences().voice;
  const call = monky.call;
  const devices = callDeviceState(call);
  const android = Platform.OS === 'android';
  const pushToTalk = voice.inputMode === 'push_to_talk';
  const desktopOnly = (title: TranslationKey, icon: IconName, reason: TranslationKey = 'voice.desktopAudio') => (
    <Card title={t(title)} description={t(reason)}>
      <Icon name={icon} color={colors.textMuted} />
    </Card>
  );

  return (
    <ScrollView style={styles.screen} contentContainerStyle={styles.content}>
      <Section icon="settings-voice" title={t('settings.devicesSection')}>
        <Card title={t('settings.microphone')} description={choiceSummary('microphone', devices)} onPress={() => setPicking('microphone')}
          leading={<Icon name="mic" color={colors.accentPrimary} />}>
          <Icon name="chevron-right" />
        </Card>
        {desktopOnly('settings.inputVolume', 'tune', 'voice.inputVolumePhone')}
        {desktopOnly('settings.microphoneTestStart', 'graphic-eq')}
        <Card title={t('callAudio.outputDevice')} description={choiceSummary('output', devices)} onPress={() => setPicking('output')}
          leading={<Icon name="headphones" color={colors.accentPrimary} />}>
          <Icon name="chevron-right" />
        </Card>
        <Text style={styles.hint}>{t('callAudio.coupled')}</Text>
        <VolumeControl label={t('settings.outputVolume')} hint={t('settings.outputVolumeHint')} value={preferences().outputVolume}
          onChange={outputVolume => updatePreferences({ outputVolume })} />
      </Section>

      <Section icon="record-voice-over" title={t('settings.inputMode')}>
        <ChoiceCards<VoiceInputMode> value={voice.inputMode} onChange={inputMode => updateVoice({ inputMode })} options={[
          { value: 'voice_activity', icon: 'mic', label: t('settings.inputModeVad'), description: t('voice.openMicDesc') },
          { value: 'push_to_talk', icon: 'touch-app', label: t('settings.inputModePtt'), description: t('voice.pushToTalkDesc') },
        ]} />
        <Text style={styles.label}>{t('settings.pttReleaseDelay')}</Text>
        <Text style={styles.hint}>{pushToTalk ? t('settings.pttReleaseDelayDesc') : t('voice.pushToTalkOnly')}</Text>
        <PillChoices label={t('settings.pttReleaseDelay')} value={String(voice.pttReleaseDelay)} disabled={!pushToTalk}
          onChange={value => updateVoice({ pttReleaseDelay: Number(value) })}
          options={PTT_RELEASE_DELAYS.map(delay => ({ value: String(delay), label: `${delay} ms` }))} />
        <Card title={t('settings.pttSoundCue')} description={pushToTalk ? t('settings.pttSoundCueDesc') : t('voice.pushToTalkOnly')}>
          <Toggle value={voice.pttSoundCue} label={t('settings.pttSoundCue')} disabled={!pushToTalk}
            onChange={pttSoundCue => updateVoice({ pttSoundCue })} />
        </Card>
      </Section>

      <Section icon="noise-control-off" title={t('audioNoise.title')} description={t('voice.noiseNextCall')}>
        <ChoiceCards<NoiseSuppressionMode> value={voice.noiseSuppression}
          onChange={mode => { if (isPhoneNoiseMode(mode)) updateVoice({ noiseSuppression: mode }); }}
          options={NOISE_SUPPRESSION_MODES.map(mode => ({
            value: mode,
            label: t(NOISE_TEXT[mode].label),
            description: isPhoneNoiseMode(mode) ? t(NOISE_TEXT[mode].description) : t('voice.desktopAudio'),
            disabled: !isPhoneNoiseMode(mode),
          }))} />
      </Section>

      <Section icon="hearing" title={t('settings.speechDetectionSection')}>
        {desktopOnly('settings.speechDetection', 'hearing')}
      </Section>

      <Section icon="high-quality" title={t('settings.qualitySection')} description={t('quality.phoneDescription')}>
        <ChoiceCards<NamedQuality> value={voice.quality} onChange={quality => updateVoice({ quality })}
          options={QUALITY_NAMES.map(name => ({
            value: name, label: t(QUALITY_TEXT[name]), disabled: !isPhoneQuality(name),
            description: isPhoneQuality(name) ? undefined : t('quality.desktopOnly'),
          }))} />
      </Section>

      <Section icon="screen-share" title={t('floating.section')}>
        <Card title={t('settings.screenAutoPipLabel')} description={t(floatingBlocked ?? 'floating.automaticDesc')}>
          <Toggle value={!floatingBlocked && preferences().screenAutoPip} label={t('settings.screenAutoPipLabel')} disabled={!!floatingBlocked}
            onChange={screenAutoPip => updatePreferences({ screenAutoPip })} />
        </Card>
      </Section>

      <Section icon="videocam" title={t('settings.camera')}>
        <Card title={t('cameraEffects.title')} description={t('cameraEffects.settingsDescription')} onPress={() => navigation.navigate('CameraEffects')}
          leading={<Icon name="auto-awesome" color={colors.accentPrimary} />}>
          <Icon name="chevron-right" />
        </Card>
        <Card title={t('voice.cameraInBackground')} description={t(android ? 'voice.cameraInBackgroundDesc' : 'voice.cameraInBackgroundIos')}>
          <Toggle value={android && voice.cameraInBackground} label={t('voice.cameraInBackground')} disabled={!android}
            onChange={cameraInBackground => updateVoice({ cameraInBackground })} />
        </Card>
      </Section>
      <CallDeviceSheet kind={picking} call={call} onClose={() => setPicking(null)} />
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: colors.bgApp },
  content: { gap: spacing.xl, padding: spacing.lg, paddingBottom: spacing.xl * 2 },
  label: { fontFamily: fonts.semibold, fontSize: fontSize.sm, color: colors.textSecondary },
  hint: { fontFamily: fonts.regular, fontSize: fontSize.sm, color: colors.textMuted },
});
