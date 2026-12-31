import { useEffect, useState } from 'react';
import { AccessibilityInfo, ScrollView, StyleSheet, Text } from 'react-native';
import { MOTION_PREFERENCES, type AccessibilityPreferences } from '@monky/client-core';
import { preferenceEvents, preferences, updateAccessibility } from '../app/preferences';
import { appliedContrast } from '../app/startupContrast';
import { useBus } from '../app/useBus';
import { Card, ChoiceCards, Icon, Section, Toggle, type IconName } from '../components/ui';
import { i18nEvents, t, type TranslationKey } from '../i18n';
import type { ScreenProps } from '../navigation';
import { colors, fontSize, fonts, spacing } from '../theme';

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
    <ScrollView style={styles.screen} contentContainerStyle={styles.content}>
      <Section icon="visibility" title={t('a11y.sectionReading')} description={t('a11y.sectionReadingDesc')}>
        <Card title={t('a11y.interfaceSize')} description={t('a11y.interfaceSizePhone')}>
          <Icon name="format-size" color={colors.textMuted} />
        </Card>
        <Card title={t('a11y.highContrast')}
          description={contrastPending ? `${t('a11y.highContrastDesc')} ${t('a11y.reopenToApply')}` : t('a11y.highContrastDesc')}>
          <Toggle value={prefs.contrast === 'high'} label={t('a11y.highContrast')}
            onChange={on => updateAccessibility({ contrast: on ? 'high' : 'standard' })} />
        </Card>
        {toggle('underlineLinks')}
        {toggle('statusShapes')}
      </Section>

      <Section icon="animation" title={t('a11y.sectionMotion')} description={t('a11y.sectionMotionDesc')}>
        <Text style={styles.label}>{t('a11y.motion')}</Text>
        <ChoiceCards value={prefs.motion} onChange={motion => updateAccessibility({ motion })}
          options={MOTION_PREFERENCES.map(value => ({
            value,
            icon: value === 'system' ? 'smartphone' : 'motion-photos-paused' as IconName,
            label: t(value === 'system' ? 'a11y.motionSystem' : 'a11y.motionReduce'),
            description: t(value === 'system' ? 'a11y.motionSystemDesc' : 'a11y.motionReduceDesc'),
          }))} />
        <Text style={styles.label}>{t('a11y.animatedImages')}</Text>
        <ChoiceCards value="play" onChange={() => undefined} options={[
          { value: 'play', icon: 'gif-box', label: t('a11y.imagesPlay'), description: t('a11y.imagesPlayDesc') },
          { value: 'hover', icon: 'pause-circle-outline', label: t('a11y.imagesHover'), description: t('a11y.imagesPhone'), disabled: true },
        ]} />
      </Section>

      <Section icon="record-voice-over" title={t('a11y.sectionScreenReader')} description={t('a11y.sectionScreenReaderPhone')}>
        <Card title={t('a11y.screenReaderStatus')}
          description={screenReader === null ? t('a11y.screenReaderChecking') : screenReader ? t('a11y.screenReaderOn') : t('a11y.screenReaderOffPhone')}>
          <Icon name="hearing" color={screenReader ? colors.success : colors.textMuted} />
        </Card>
        {toggle('announceMessages')}
        {toggle('announceCalls')}
      </Section>

      <Section icon="keyboard" title={t('a11y.sectionKeyboard')}>
        <Card title={t('desktopOnly.feature.globalShortcuts')} description={t('desktopOnly.tooltip')}>
          <Icon name="desktop-windows" color={colors.textMuted} />
        </Card>
      </Section>
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: colors.bgApp },
  content: { gap: spacing.xl, padding: spacing.lg, paddingBottom: spacing.xl * 2 },
  label: { fontFamily: fonts.semibold, fontSize: fontSize.sm, color: colors.textSecondary },
});
