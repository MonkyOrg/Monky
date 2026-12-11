import { ScrollView, StyleSheet, Text } from 'react-native';
import { NOISE_SUPPRESSION_MODES, type NoiseSuppressionMode } from '@monky/client-core';
import { preferenceEvents, preferences, updateVoice } from '../app/preferences';
import { useBus } from '../app/useBus';
import { PHONE_NOISE_MODES, PTT_RELEASE_DELAYS, type PhoneNoiseMode, type VoiceInputMode } from '../app/voicePreferences';
import { Card, ChoiceCards, Icon, PillChoices, Section, Toggle, type IconName } from '../components/ui';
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

const isPhoneNoiseMode = (mode: NoiseSuppressionMode): mode is PhoneNoiseMode => PHONE_NOISE_MODES.some(own => own === mode);

/** The desktop's Voice tab, on the phone: how the microphone sends and cleans the voice, and what only the desktop does. */
export function VoiceSettingsScreen(_props: ScreenProps<'VoiceSettings'>) {
  useBus(i18nEvents, ['language.changed']);
  useBus(preferenceEvents, ['changed']);
  const voice = preferences().voice;
  const pushToTalk = voice.inputMode === 'push_to_talk';
  const desktopOnly = (title: TranslationKey, icon: IconName, reason: TranslationKey = 'voice.desktopAudio') => (
    <Card title={t(title)} description={t(reason)}>
      <Icon name={icon} color={colors.textMuted} />
    </Card>
  );

  return (
    <ScrollView style={styles.screen} contentContainerStyle={styles.content}>
      <Section icon="settings-voice" title={t('settings.devicesSection')}>
        {desktopOnly('settings.microphone', 'mic', 'voice.devicesPhone')}
        {desktopOnly('settings.inputVolume', 'tune')}
        {desktopOnly('settings.microphoneTestStart', 'graphic-eq')}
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
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: colors.bgApp },
  content: { gap: spacing.xl, padding: spacing.lg, paddingBottom: spacing.xl * 2 },
  label: { fontFamily: fonts.semibold, fontSize: fontSize.sm, color: colors.textSecondary },
  hint: { fontFamily: fonts.regular, fontSize: fontSize.sm, color: colors.textMuted },
});
