import { useEffect, useRef, useState } from 'react';
import { AccessibilityInfo, Animated, StyleSheet, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { EventBus } from '@monky/client-core';
import { colors, fontSize, fonts, radius, spacing } from '../theme';
import { Icon } from './ui';
import { haptic } from '../app/haptics';

type Tone = 'error' | 'success';
interface Toast { id: number; tone: Tone; message: string }

const toastEvents = new EventBus<{ show: Toast }>();
let nextId = 0;

/** A failure the person caused or must know about, in the shared balloon: never loose text in a screen. */
export function reportError(error: unknown, fallback: string): void {
  const message = error instanceof Error && error.message ? error.message : fallback;
  haptic('error');
  toastEvents.emit('show', { id: ++nextId, tone: 'error', message });
}

export function reportSuccess(message: string): void {
  toastEvents.emit('show', { id: ++nextId, tone: 'success', message });
}

const VISIBLE_MS = 4500;

/** The balloons, above every screen; each fades in, stays, and fades away. */
export function Toasts() {
  const [toast, setToast] = useState<Toast | null>(null);
  const opacity = useRef(new Animated.Value(0)).current;
  const insets = useSafeAreaInsets();

  useEffect(() => toastEvents.on('show', next => {
    setToast(next);
    AccessibilityInfo.announceForAccessibility(next.message);
  }), []);

  useEffect(() => {
    if (!toast) return undefined;
    opacity.setValue(0);
    const animation = Animated.sequence([
      Animated.timing(opacity, { toValue: 1, duration: 160, useNativeDriver: true }),
      Animated.delay(VISIBLE_MS),
      Animated.timing(opacity, { toValue: 0, duration: 200, useNativeDriver: true }),
    ]);
    animation.start(({ finished }) => { if (finished) setToast(current => current?.id === toast.id ? null : current); });
    return () => animation.stop();
  }, [toast, opacity]);

  if (!toast) return null;
  const error = toast.tone === 'error';
  return (
    <View pointerEvents="none" style={[styles.host, { bottom: insets.bottom + spacing.xl }]}>
      <Animated.View
        accessibilityRole="alert"
        accessibilityLiveRegion="assertive"
        style={[styles.toast, { opacity, borderColor: error ? colors.danger : colors.success }]}
      >
        <Icon name={error ? 'error-outline' : 'check-circle-outline'} color={error ? colors.dangerText : colors.success} />
        <Text style={styles.text}>{toast.message}</Text>
      </Animated.View>
    </View>
  );
}

const styles = StyleSheet.create({
  host: { position: 'absolute', left: spacing.lg, right: spacing.lg, alignItems: 'center' },
  toast: {
    flexDirection: 'row', alignItems: 'center', gap: spacing.sm, paddingHorizontal: spacing.md, paddingVertical: spacing.sm,
    borderRadius: radius.md, borderWidth: 1, maxWidth: 520, backgroundColor: colors.bgCard,
  },
  text: { flexShrink: 1, fontFamily: fonts.medium, fontSize: fontSize.md, color: colors.textPrimary },
});
