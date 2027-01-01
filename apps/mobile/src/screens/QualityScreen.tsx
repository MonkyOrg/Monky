import { FLOATING_BLOCKED, useFloatingSupport } from '../app/call/useFloatingScreen';
import { QUALITY_NAMES, isPhoneQuality, type NamedQuality } from '../app/call/phoneQuality';
import { preferenceEvents, preferences, updatePreferences, updateVoice } from '../app/preferences';
import { useBus } from '../app/useBus';
import { LockedCard, SettingsPage } from '../components/SettingsPage';
import { Card, ChoiceCards, Section, Toggle } from '../components/ui';
import { i18nEvents, t, type TranslationKey } from '../i18n';

const QUALITY_TEXT: Record<NamedQuality, TranslationKey> = {
  ECONOMIC: 'settings.presetEconomic', NORMAL: 'settings.presetNormal', HIGH: 'settings.presetHigh', GAMING: 'settings.presetGaming',
  QHD: 'settings.presetQhd', UHD: 'settings.presetUhd', UHD120: 'settings.presetUhd120',
};

/** How the camera and the screen are sent, and how a screen being watched behaves. */
export function QualityScreen() {
  useBus(i18nEvents, ['language.changed']);
  useBus(preferenceEvents, ['changed']);
  const floatingBlocked = FLOATING_BLOCKED[useFloatingSupport()];
  return (
    <SettingsPage>
      <Section title={t('settings.qualitySection')} description={t('quality.phoneDescription')}>
        <ChoiceCards<NamedQuality> value={preferences().voice.quality} onChange={quality => updateVoice({ quality })}
          options={QUALITY_NAMES.map(name => ({
            value: name, label: t(QUALITY_TEXT[name]), disabled: !isPhoneQuality(name),
            description: isPhoneQuality(name) ? undefined : t('quality.desktopOnly'),
          }))} />
      </Section>
      <Section title={t('floating.section')}>
        <Card title={t('settings.screenAutoPipLabel')} description={t(floatingBlocked ?? 'floating.automaticDesc')}>
          <Toggle value={!floatingBlocked && preferences().screenAutoPip} label={t('settings.screenAutoPipLabel')} disabled={!!floatingBlocked}
            onChange={screenAutoPip => updatePreferences({ screenAutoPip })} />
        </Card>
      </Section>
      <Section title={t('settings.groupDesktop')}>
        <LockedCard title="desktopOnly.feature.screenAudio" />
        <LockedCard title="desktopOnly.feature.screenEncoder" />
        <LockedCard title="desktopOnly.feature.screenReceiver" />
        <LockedCard title="desktopOnly.feature.overlay" />
      </Section>
    </SettingsPage>
  );
}
