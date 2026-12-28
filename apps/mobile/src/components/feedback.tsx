import { useEffect, useRef, useState } from 'react';
import { AccessibilityInfo, Animated, Pressable, StyleSheet, Text, View, useWindowDimensions } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { EventBus } from '@monky/client-core';
import { colors, fontSize, fonts, radius, spacing } from '../theme';
import { Icon, type IconName } from './ui';
import { haptic } from '../app/haptics';

type Tone = 'error' | 'success' | 'info';
/** A button in a notice, such as "Turn the microphone on"; it is checked again when pressed. */
export interface NoticeAction { label: string; run: () => void }
interface Toast { id: number; tone: Tone; message: string; title?: string; icon?: IconName; actions: readonly NoticeAction[]; visibleMs?: number }

const toastEvents = new EventBus<{ show: Toast }>();
let nextId = 0;

/** A failure the person caused or must know about, in the shared balloon: never loose text in a screen. */
export function reportError(error: unknown, fallback: string): void {
  const message = error instanceof Error && error.message ? error.message : fallback;
  haptic('error');
  toastEvents.emit('show', { id: ++nextId, tone: 'error', message, actions: [] });
}

export function reportSuccess(message: string): void {
  toastEvents.emit('show', { id: ++nextId, tone: 'success', message, actions: [] });
}

/** News the app brings on its own (an event started, someone called): a neutral balloon, with its answers as buttons. */
export function reportNotice(notice: {
  message: string; title?: string; icon?: IconName; action?: NoticeAction; actions?: readonly NoticeAction[]; visibleMs?: number;
}): void {
  const { action, actions, ...rest } = notice;
  toastEvents.emit('show', { id: ++nextId, tone: 'info', ...rest, actions: [...(action ? [action] : []), ...(actions ?? [])] });
}

const VISIBLE_MS = 4500;
const MAX_WIDTH = 520;

/** The balloons, above every screen; each fades in, stays, and fades away. */
export function Toasts() {
  const [toast, setToast] = useState<Toast | null>(null);
  const opacity = useRef(new Animated.Value(0)).current;
  const insets = useSafeAreaInsets();
  const { width } = useWindowDimensions();

  useEffect(() => toastEvents.on('show', next => {
    setToast(next);
    AccessibilityInfo.announceForAccessibility(next.title ? `${next.title}. ${next.message}` : next.message);
  }), []);

  useEffect(() => {
    if (!toast) return undefined;
    opacity.setValue(0);
    const animation = Animated.sequence([
      Animated.timing(opacity, { toValue: 1, duration: 160, useNativeDriver: true }),
      Animated.delay(toast.visibleMs ?? (toast.actions.length ? 8000 : VISIBLE_MS)),
      Animated.timing(opacity, { toValue: 0, duration: 200, useNativeDriver: true }),
    ]);
    animation.start(({ finished }) => { if (finished) setToast(current => current?.id === toast.id ? null : current); });
    return () => animation.stop();
  }, [toast, opacity]);

  if (!toast) return null;
  const tone = TONES[toast.tone];
  const { actions } = toast;
  return (
    <View pointerEvents="box-none" style={[styles.host, { bottom: insets.bottom + spacing.xl }]}>
      <Animated.View
        pointerEvents={actions.length ? 'auto' : 'none'}
        accessibilityRole="alert"
        accessibilityLiveRegion="assertive"
        style={[styles.toast, actions.length > 1 && styles.toastStacked,
          // As the web's balloon: never closer than 16 pt to the screen's edges.
          { opacity, borderColor: tone.border, maxWidth: Math.min(MAX_WIDTH, width - spacing.lg * 2) }]}
      >
        <View style={styles.row}>
          <Icon name={toast.icon ?? tone.icon} color={tone.text} />
          <View style={styles.body}>
            {toast.title ? <Text style={styles.title}>{toast.title}</Text> : null}
            <Text style={styles.text}>{toast.message}</Text>
          </View>
          {actions.length === 1 ? <ToastAction action={actions[0]} onDone={() => setToast(null)} /> : null}
        </View>
        {actions.length > 1 ? (
          <View style={styles.actions}>
            {actions.map(action => <ToastAction key={action.label} action={action} onDone={() => setToast(null)} />)}
          </View>
        ) : null}
      </Animated.View>
    </View>
  );
}

function ToastAction({ action, onDone }: { action: NoticeAction; onDone: () => void }) {
  return (
    <Pressable accessibilityRole="button" accessibilityLabel={action.label} hitSlop={8}
      onPress={() => { onDone(); action.run(); }} style={({ pressed }) => [styles.action, pressed && styles.actionPressed]}>
      <Text style={styles.actionText}>{action.label}</Text>
    </Pressable>
  );
}

const TONES: Record<Tone, { border: string; text: string; icon: IconName }> = {
  error: { border: colors.danger, text: colors.dangerText, icon: 'error-outline' },
  success: { border: colors.success, text: colors.success, icon: 'check-circle-outline' },
  info: { border: colors.accentPrimary, text: colors.accentPrimary, icon: 'info-outline' },
};

const styles = StyleSheet.create({
  host: { position: 'absolute', left: 0, right: 0, alignItems: 'center' },
  toast: {
    gap: spacing.xs, paddingHorizontal: spacing.lg, paddingVertical: 10,
    borderRadius: radius.md, borderWidth: 1, backgroundColor: colors.bgCard,
    shadowColor: colors.bgApp, shadowOpacity: 0.3, shadowRadius: 16, shadowOffset: { width: 0, height: 4 }, elevation: 8,
  },
  toastStacked: { alignSelf: 'stretch' },
  row: { flexDirection: 'row', alignItems: 'center', gap: spacing.sm },
  actions: { flexDirection: 'row', flexWrap: 'wrap', justifyContent: 'flex-end', gap: spacing.xs },
  body: { flexShrink: 1, gap: 2 },
  title: { fontFamily: fonts.semibold, fontSize: fontSize.md, color: colors.textPrimary },
  text: { flexShrink: 1, fontFamily: fonts.medium, fontSize: fontSize.md, color: colors.textPrimary },
  action: { paddingHorizontal: spacing.sm, paddingVertical: spacing.xs, borderRadius: radius.md },
  actionPressed: { backgroundColor: colors.bgCardHover },
  actionText: { fontFamily: fonts.semibold, fontSize: fontSize.md, color: colors.accentPrimary },
});
