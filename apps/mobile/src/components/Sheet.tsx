import { useEffect, useRef, useState, type ReactNode } from 'react';
import {
  Animated, KeyboardAvoidingView, Modal, Platform, Pressable, StyleSheet, Text, View, useWindowDimensions,
} from 'react-native';
import { FullWindowOverlay } from 'react-native-screens';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useReducedMotion } from '../app/motion';
import { t } from '../i18n';
import { colors, fontSize, fonts, radius, spacing, translucent } from '../theme';
import { Icon, OnPanel, type IconName } from './ui';

const OPEN_MS = 220;
const CLOSE_MS = 180;

/**
 * A panel that rises from the bottom over a dimmed screen: the phone's modal. It slides in and out
 * (or only fades, with reduced motion), closes on the back gesture or a tap outside, and stays above the
 * keyboard. Content swaps inside one sheet instead of stacking a second one.
 */
export function Sheet({ visible, onClose, title, children, fill = false, above = false, onClosed }: {
  visible: boolean;
  onClose: () => void;
  title?: string;
  children: ReactNode;
  /** Takes most of the screen even before its content grows, as pickers and forms do. */
  fill?: boolean;
  /** A short question that may come over an open sheet: iOS shows one modal at a time, so there it floats in its own window. */
  above?: boolean;
  /** After it slid away: where a sheet opened from this one waits, as iOS shows one modal at a time. */
  onClosed?: () => void;
}) {
  const insets = useSafeAreaInsets();
  const { height } = useWindowDimensions();
  const reduced = useReducedMotion();
  const [mounted, setMounted] = useState(visible);
  const progress = useRef(new Animated.Value(0)).current;
  const closed = useRef(onClosed);
  closed.current = onClosed;

  useEffect(() => {
    if (visible) setMounted(true);
    const animation = Animated.timing(progress, {
      toValue: visible ? 1 : 0, duration: visible ? OPEN_MS : CLOSE_MS, useNativeDriver: true,
    });
    animation.start(({ finished }) => {
      if (!finished || visible) return;
      setMounted(false);
      closed.current?.();
    });
    return () => animation.stop();
  }, [visible, progress]);

  if (!mounted) return null;
  const translateY = reduced ? 0 : progress.interpolate({ inputRange: [0, 1], outputRange: [height * 0.4, 0] });
  const panel = (
    <KeyboardAvoidingView style={styles.root} behavior={Platform.OS === 'ios' ? 'padding' : 'height'}>
      <Animated.View style={[StyleSheet.absoluteFill, styles.backdrop, { opacity: progress }]}>
        <Pressable style={StyleSheet.absoluteFill} onPress={onClose} accessibilityRole="button" accessibilityLabel={t('common.close')} />
      </Animated.View>
      <Animated.View
        accessibilityViewIsModal
        style={[styles.sheet, { maxHeight: height * 0.88, paddingBottom: Math.max(insets.bottom, spacing.md) },
          fill && { height: height * 0.75 }, { opacity: reduced ? progress : 1, transform: [{ translateY }] }]}
      >
        <View style={styles.handle} />
        {title ? (
          <View style={styles.header}>
            <Text style={styles.title} accessibilityRole="header" numberOfLines={2}>{title}</Text>
            <Pressable accessibilityRole="button" accessibilityLabel={t('common.close')} onPress={onClose} hitSlop={8}
              style={({ pressed }) => [styles.close, pressed && styles.closePressed]}>
              <Icon name="close" size={20} />
            </Pressable>
          </View>
        ) : null}
        <OnPanel.Provider value>{children}</OnPanel.Provider>
      </Animated.View>
    </KeyboardAvoidingView>
  );
  if (above && Platform.OS === 'ios') return <FullWindowOverlay>{panel}</FullWindowOverlay>;
  return (
    <Modal transparent visible animationType="none" statusBarTranslucent navigationBarTranslucent onRequestClose={onClose}>
      {panel}
    </Modal>
  );
}

/** One row of a sheet's action list: icon, label, an optional reason it cannot be used. */
export function SheetAction({ icon, label, onPress, danger = false, disabledReason, selected }: {
  icon: IconName;
  label: string;
  onPress: () => void;
  danger?: boolean;
  /** Shown under the label when the action exists but cannot be used here; the row stays visible. */
  disabledReason?: string;
  /** For toggles in a list: whether this entry is on. */
  selected?: boolean;
}) {
  const disabled = !!disabledReason;
  const tone = danger ? colors.dangerText : colors.textPrimary;
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={disabledReason ? `${label}, ${disabledReason}` : label}
      accessibilityState={{ disabled, selected }}
      disabled={disabled}
      onPress={onPress}
      style={({ pressed }) => [styles.action, pressed && styles.actionPressed]}
    >
      {/* Only the icon and the name fade: the reason that explains the lock stays readable. */}
      <View style={disabled && styles.actionDisabled}><Icon name={icon} size={24} color={danger ? colors.dangerText : colors.textSecondary} /></View>
      <View style={styles.actionText}>
        <Text style={[styles.actionLabel, { color: tone }, disabled && styles.actionDisabled]}>{label}</Text>
        {disabledReason ? <Text style={styles.actionReason}>{disabledReason}</Text> : null}
      </View>
      {selected ? <Icon name="check-circle" size={20} color={colors.accentPrimary} /> : null}
    </Pressable>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, justifyContent: 'flex-end' },
  backdrop: { backgroundColor: translucent(colors.bgApp, 80) },
  sheet: {
    backgroundColor: colors.bgPanel, borderTopLeftRadius: radius.sheet, borderTopRightRadius: radius.sheet,
    borderWidth: 1, borderBottomWidth: 0, borderColor: colors.borderColor, paddingTop: spacing.sm,
  },
  handle: { alignSelf: 'center', width: 36, height: 4, borderRadius: radius.full, backgroundColor: colors.bgActive, marginBottom: spacing.sm },
  header: { flexDirection: 'row', alignItems: 'center', gap: spacing.sm, paddingHorizontal: spacing.lg, paddingBottom: spacing.sm },
  title: { flex: 1, fontFamily: fonts.semibold, fontSize: fontSize.heading, color: colors.textPrimary },
  close: { width: 36, height: 36, borderRadius: radius.full, alignItems: 'center', justifyContent: 'center' },
  closePressed: { backgroundColor: colors.bgCardHover },
  action: { flexDirection: 'row', alignItems: 'center', gap: spacing.lg, minHeight: 52, paddingHorizontal: spacing.lg, paddingVertical: spacing.sm },
  actionPressed: { backgroundColor: colors.bgCardHover },
  actionDisabled: { opacity: 0.55 },
  actionText: { flex: 1, gap: 2 },
  actionLabel: { fontFamily: fonts.medium, fontSize: fontSize.lg },
  actionReason: { fontFamily: fonts.regular, fontSize: fontSize.sm, color: colors.textSecondary },
});
