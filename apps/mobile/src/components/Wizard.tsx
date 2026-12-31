import { useFocusEffect } from '@react-navigation/native';
import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import { Animated, BackHandler, Keyboard, ScrollView, StyleSheet, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useReducedMotion } from '../app/motion';
import { t } from '../i18n';
import { colors, fontSize, fonts, radius, spacing } from '../theme';
import { Button, KeyboardScreen, useKeyboardVisible } from './ui';

export interface WizardStep {
  /** Its name in the stepper. */
  label: string;
  title?: string;
  hint?: string;
  /** Whether its button can be pressed now. */
  ready?: boolean;
  /** Runs when Next is pressed: false keeps the step, which has already said why. */
  leave?(): boolean;
  render(): ReactNode;
}

const SLIDE = 32;

/**
 * The page every community wizard shares, as the web's `mountWizard`: the stepper
 * and the footer stay put while the steps slide between them. The system's back
 * returns one step before it leaves the page.
 */
export function Wizard({ label, steps, submitLabel, pending, busy = false, onCancel, onSubmit }: {
  /** Accessible name of the stepper. */
  label: string;
  steps: readonly WizardStep[];
  submitLabel: string;
  pending: boolean;
  /** Something the draft needs is still on its way, such as an upload. */
  busy?: boolean;
  onCancel: () => void;
  onSubmit: () => void;
}) {
  const [index, setIndex] = useState(0);
  const insets = useSafeAreaInsets();
  const typing = useKeyboardVisible();
  const reduced = useReducedMotion();
  const slide = useRef(new Animated.Value(0)).current;
  const step = steps[index];
  const last = index === steps.length - 1;

  const go = useCallback((next: number) => {
    Keyboard.dismiss();
    slide.setValue(reduced ? 0 : next > index ? 1 : -1);
    setIndex(next);
  }, [index, reduced, slide]);
  useEffect(() => {
    const motion = Animated.timing(slide, { toValue: 0, duration: 200, useNativeDriver: true });
    motion.start();
    return () => motion.stop();
  }, [index, slide]);
  useFocusEffect(useCallback(() => {
    if (index === 0) return;
    const back = BackHandler.addEventListener('hardwareBackPress', () => {
      if (!pending) go(index - 1);
      return true;
    });
    return () => back.remove();
  }, [index, pending, go]));

  return (
    <KeyboardScreen style={styles.screen}>
      <View style={styles.stepper} accessibilityLabel={label}>
        {steps.map((item, at) => (
          <View key={item.label} style={styles.step} accessible accessibilityLabel={item.label} accessibilityState={{ selected: at === index }}>
            <View style={[styles.bar, at === index && styles.barCurrent]} />
            <Text style={[styles.stepText, at === index && styles.stepTextCurrent]}>{item.label}</Text>
          </View>
        ))}
      </View>
      <Animated.View style={[styles.viewport, {
        opacity: slide.interpolate({ inputRange: [-1, 0, 1], outputRange: [0, 1, 0] }),
        transform: [{ translateX: slide.interpolate({ inputRange: [-1, 1], outputRange: [-SLIDE, SLIDE] }) }],
      }]}>
        <ScrollView key={index} contentContainerStyle={styles.content} keyboardShouldPersistTaps="handled">
          {step.title ? (
            <View style={styles.heading}>
              <Text style={styles.title} accessibilityRole="header">{step.title}</Text>
              {step.hint ? <Text style={styles.hint}>{step.hint}</Text> : null}
            </View>
          ) : null}
          {step.render()}
        </ScrollView>
      </Animated.View>
      <View style={[styles.footer, { paddingBottom: spacing.md + (typing ? 0 : insets.bottom) }]}>
        <Button label={t(index === 0 ? 'common.cancel' : 'common.back')} variant="secondary" style={styles.button} disabled={pending}
          onPress={() => index === 0 ? onCancel() : go(index - 1)} />
        <Button label={last ? submitLabel : t('common.next')} style={styles.button} busy={pending}
          disabled={busy || step.ready === false}
          onPress={() => { if (last) onSubmit(); else if (step.leave?.() ?? true) go(index + 1); }} />
      </View>
    </KeyboardScreen>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: colors.bgApp },
  stepper: { flexDirection: 'row', gap: spacing.sm, paddingHorizontal: spacing.lg, paddingTop: spacing.lg },
  step: { flex: 1, gap: spacing.sm },
  bar: { height: 4, borderRadius: radius.full, backgroundColor: colors.bgActive },
  barCurrent: { backgroundColor: colors.accentPrimary },
  stepText: { fontFamily: fonts.regular, fontSize: fontSize.xs, color: colors.textMuted },
  stepTextCurrent: { color: colors.accentPrimary },
  viewport: { flex: 1 },
  content: { flexGrow: 1, gap: spacing.lg, padding: spacing.lg, paddingTop: spacing.xl },
  heading: { gap: spacing.xs },
  title: { fontFamily: fonts.bold, fontSize: fontSize.heading, color: colors.textPrimary },
  hint: { fontFamily: fonts.regular, fontSize: fontSize.md, lineHeight: 18, color: colors.textSecondary },
  footer: {
    flexDirection: 'row', gap: spacing.sm, paddingHorizontal: spacing.lg, paddingTop: spacing.md,
    borderTopWidth: 1, borderTopColor: colors.borderColor, backgroundColor: colors.bgApp,
  },
  button: { flex: 1 },
});
