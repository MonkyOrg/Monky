import { useEffect, useState } from 'react';
import { AccessibilityInfo } from 'react-native';
import { MOTION_PREFERENCES, type AccessibilityPreferences } from '@monky/client-core';
import { preferenceEvents, preferences, updateAccessibility } from '../app/preferences';
import { appliedContrast } from '../app/startupContrast';
import { useBus } from '../app/useBus';
import { LockedCard, SettingsPage } from '../components/SettingsPage';
import { Card, ChoiceCards, Icon, Section, Toggle } from '../components/ui';
import { i18nEvents, t, type TranslationKey } from '../i18n';
import type { ScreenProps } from '../navigation';
import { colors } from '../theme';

type Switch = 'underlineLinks' | 'statusShapes' | 'announceMessages' | 'announceCalls';

const SWITCHES: Record<Switch, { title: TranslationKey; description: TranslationKey }> = {
  underlineLinks: { title: 'a11y.underlineLinks', description: 'a11y.underlineLinksDesc' },
  statusShapes: { title: 'a11y.statusShapes', description: 'a11y.statusShapesDesc' },
  announceMessages: { title: 'a11y.announceMessages', description: 'a11y.announceMessagesDesc' },
  announceCalls: { title: 'a11y.announceCalls', description: 'a11y.announceCallsDesc' },
};

/** Whether TalkBack or VoiceOver is reading the app, followed while the screen is open. */
function useScreenReader(): boolean | null {
  const [active, setActive] = useState<boolean | null>(null);
  useEffect(() => {
    let open = true;
    void AccessibilityInfo.isScreenReaderEnabled().then(value => { if (open) setActive(value); });
    const subscription = AccessibilityInfo.addEventListener('screenReaderChanged', setActive);
    return () => {
      open = false;
      subscription.remove();
    };
  }, []);
  return active;
}

/** Contrast, status shapes, links, motion and what a screen reader is told: the desktop's Accessibility tab. */
export function AccessibilityScreen(_props: ScreenProps<'Accessibility'>) {
  useBus(i18nEvents, ['language.changed']);
  useBus(preferenceEvents, ['changed']);
  const screenReader = useScreenReader();
  const prefs: AccessibilityPreferences = preferences().accessibility;
  const toggle = (key: Switch) => (
    <Card title={t(SWITCHES[key].title)} description={t(SWITCHES[key].description)}>
      <Toggle value={prefs[key]} label={t(SWITCHES[key].title)} onChange={value => updateAccessibility({ [key]: value })} />
    </Card>
  );
  const contrastPending = (prefs.contrast === 'high') !== appliedContrast;

  return (
    <SettingsPage>
      <Section title={t('a11y.sectionReading')} description={t('a11y.sectionReadingDesc')}>
        <LockedCard title="a11y.interfaceSize" reason="a11y.interfaceSizePhone" />
        <Card title={t('a11y.highContrast')}
          description={contrastPending ? `${t('a11y.highContrastDesc')} ${t('a11y.reopenToApply')}` : t('a11y.highContrastDesc')}>
          <Toggle value={prefs.contrast === 'high'} label={t('a11y.highContrast')}
            onChange={on => updateAccessibility({ contrast: on ? 'high' : 'standard' })} />
        </Card>
        {toggle('underlineLinks')}
        {toggle('statusShapes')}
      </Section>

      <Section title={t('a11y.motion')} description={t('a11y.sectionMotionDesc')}>
        <ChoiceCards value={prefs.motion} onChange={motion => updateAccessibility({ motion })}
          options={MOTION_PREFERENCES.map(value => ({
            value,
            label: t(value === 'system' ? 'a11y.motionSystem' : 'a11y.motionReduce'),
            description: t(value === 'system' ? 'a11y.motionSystemDesc' : 'a11y.motionReduceDesc'),
          }))} />
      </Section>

      <Section title={t('a11y.animatedImages')}>
        <ChoiceCards value="play" onChange={() => undefined} options={[
          { value: 'play', label: t('a11y.imagesPlay'), description: t('a11y.imagesPlayDesc') },
          { value: 'hover', label: t('a11y.imagesHover'), description: t('a11y.imagesPhone'), disabled: true },
        ]} />
      </Section>

      <Section title={t('a11y.sectionScreenReader')} description={t('a11y.sectionScreenReaderPhone')}>
        <Card title={t('a11y.screenReaderStatus')}
          description={screenReader === null ? t('a11y.screenReaderChecking') : screenReader ? t('a11y.screenReaderOn') : t('a11y.screenReaderOffPhone')}>
          <Icon name="hearing" color={screenReader ? colors.success : colors.textMuted} />
        </Card>
        {toggle('announceMessages')}
        {toggle('announceCalls')}
      </Section>

      <Section title={t('a11y.sectionKeyboard')}>
        <LockedCard title="desktopOnly.feature.globalShortcuts" />
      </Section>
    </SettingsPage>
  );
}
