import { useCallback, useEffect, useRef, useState, type ComponentRef, type ReactNode } from 'react';
import {
  Animated, Modal, Pressable, ScrollView, StyleSheet, Text, View, useWindowDimensions, type LayoutChangeEvent,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { haptic } from '../app/haptics';
import { useReducedMotion } from '../app/motion';
import { t } from '../i18n';
import { colors, fontSize, fonts, radius, spacing } from '../theme';
import { Icon, type IconName } from './ui';

const OPEN_MS = 140;
const CLOSE_MS = 110;
/** Room kept between the menu and the screen's edges, and between the menu and its control. */
const EDGE = 8;
const GAP = 4;
const MIN_WIDTH = 190;

/** A mounted view, as a ref holds it, that can say where it is on screen. */
export type ViewHandle = ComponentRef<typeof View>;

/** Where a control is on screen, as `measureInWindow` gives it. */
export interface AnchorRect { x: number; y: number; width: number; height: number }

/** Measures where a control is on screen, for a menu to open next to it. */
export function measureAnchor(view: ViewHandle | null | undefined, then: (anchor: AnchorRect) => void): void {
  view?.measureInWindow((x, y, width, height) => then({ x, y, width, height }));
}

/**
 * The control a menu opens from: `ref` goes on it, `open()` measures it and shows the menu next to it,
 * as the web opens its floating menus under the button that was pressed.
 */
export function useMenuAnchor() {
  const ref = useRef<ViewHandle>(null);
  const [anchor, setAnchor] = useState<AnchorRect | null>(null);
  const open = useCallback(() => measureAnchor(ref.current, setAnchor), []);
  const close = useCallback(() => setAnchor(null), []);
  return { ref, anchor, open, close };
}

/**
 * A floating menu beside the control that opened it: the web's context menu on the phone. It opens
 * below the control, or above it when there is no room, never past the screen's edges; a tap outside
 * or the back gesture closes it. A submenu replaces its content instead of opening a second menu.
 */
export function Menu({ anchor, onClose, children, align = 'start', fill = false }: {
  anchor: AnchorRect | null;
  onClose: () => void;
  children: ReactNode;
  /** Which edge of the control the menu lines up with. */
  align?: 'start' | 'end';
  /** As wide as the control at least, as the web's server menu drops from the whole header. */
  fill?: boolean;
}) {
  const { width: screenWidth, height: screenHeight } = useWindowDimensions();
  const insets = useSafeAreaInsets();
  const reduced = useReducedMotion();
  const progress = useRef(new Animated.Value(0)).current;
  // The menu keeps its place while it fades away after closing.
  const [shown, setShown] = useState<AnchorRect | null>(anchor);
  const [size, setSize] = useState<{ width: number; height: number } | null>(null);
  if (anchor && anchor !== shown) {
    setShown(anchor);
    setSize(null);
  }

  useEffect(() => {
    if (!anchor || !size) {
      if (anchor) return undefined;
      const animation = Animated.timing(progress, { toValue: 0, duration: reduced ? 0 : CLOSE_MS, useNativeDriver: true });
      animation.start(({ finished }) => { if (finished) setShown(null); });
      return () => animation.stop();
    }
    const animation = Animated.timing(progress, { toValue: 1, duration: reduced ? 0 : OPEN_MS, useNativeDriver: true });
    animation.start();
    return () => animation.stop();
  }, [anchor, size, reduced, progress]);

  if (!shown) return null;
  const top = insets.top + EDGE;
  const bottom = screenHeight - insets.bottom - EDGE;
  const maxHeight = bottom - top;
  let position: { left: number; top: number } | { right: number; top: number } | null = null;
  if (size) {
    const below = shown.y + shown.height + GAP;
    const above = shown.y - GAP - size.height;
    const y = below + size.height <= bottom ? below : above >= top ? above : Math.max(top, bottom - size.height);
    const x = Math.max(EDGE, align === 'end' ? shown.x + shown.width - size.width : shown.x);
    // Held by its right edge near the screen's end, so it keeps its width instead of wrapping its labels.
    position = x + size.width > screenWidth - EDGE ? { right: EDGE, top: y } : { left: x, top: y };
  }
  const measure = (event: LayoutChangeEvent) => {
    const { width, height } = event.nativeEvent.layout;
    if (!size || size.width !== width || size.height !== height) setSize({ width, height });
  };
  const scale = reduced ? 1 : progress.interpolate({ inputRange: [0, 1], outputRange: [0.96, 1] });

  return (
    <Modal transparent visible animationType="none" statusBarTranslucent navigationBarTranslucent onRequestClose={onClose}>
      <Pressable style={StyleSheet.absoluteFill} onPress={onClose} accessibilityRole="button" accessibilityLabel={t('common.close')} />
      <Animated.View
        accessibilityViewIsModal
        onLayout={measure}
        style={[styles.menu, { maxWidth: screenWidth - EDGE * 2, maxHeight }, fill && { minWidth: shown.width },
          position ?? styles.measuring, { opacity: position ? progress : 0, transform: [{ scale }] }]}
      >
        <ScrollView bounces={false} contentContainerStyle={styles.content}>{children}</ScrollView>
      </Animated.View>
    </Modal>
  );
}

/** One entry of a menu: icon and label, the reason it cannot be used when it can't, a check or a submenu arrow. */
export function MenuItem({ icon, label, onPress, danger = false, disabledReason, selected, submenu = false, trailing }: {
  icon: IconName;
  label: string;
  onPress: () => void;
  danger?: boolean;
  /** Shown under the label when the entry exists but cannot be used here; the entry stays visible. */
  disabledReason?: string;
  selected?: boolean;
  /** Opens a list of choices in place of this menu. */
  submenu?: boolean;
  trailing?: string;
}) {
  const disabled = !!disabledReason;
  return (
    <Pressable
      accessibilityRole={selected === undefined ? 'menuitem' : 'radio'}
      accessibilityLabel={disabledReason ? `${label}, ${disabledReason}` : label}
      accessibilityState={{ disabled, selected }}
      disabled={disabled}
      onPress={() => { haptic('selection'); onPress(); }}
      style={({ pressed }) => [styles.item, pressed && (danger ? styles.itemDangerPressed : styles.itemPressed), disabled && styles.itemDisabled]}
    >
      {({ pressed }) => {
        const tone = pressed ? colors.textPrimary : danger ? colors.danger : colors.textPrimary;
        return (
          <>
            <Icon name={icon} size={20} color={pressed ? colors.textPrimary : danger ? colors.danger : colors.textSecondary} />
            <View style={styles.itemText}>
              <Text style={[styles.itemLabel, { color: tone }]}>{label}</Text>
              {disabledReason ? <Text style={styles.itemReason}>{disabledReason}</Text> : null}
            </View>
            {trailing ? <Text style={styles.trailing}>{trailing}</Text> : null}
            {selected ? <Icon name="check" size={20} color={pressed ? colors.textPrimary : colors.accentPrimary} /> : null}
            {submenu ? <Icon name="chevron-right" size={20} color={pressed ? colors.textPrimary : colors.textSecondary} /> : null}
          </>
        );
      }}
    </Pressable>
  );
}

/** A group's name inside a menu. */
export function MenuLabel({ text }: { text: string }) {
  return <Text style={styles.label} accessibilityRole="header">{text.toUpperCase()}</Text>;
}

export function MenuDivider() {
  return <View style={styles.divider} />;
}

const styles = StyleSheet.create({
  menu: {
    position: 'absolute', minWidth: MIN_WIDTH, borderRadius: radius.lg, borderWidth: 1,
    borderColor: colors.borderColor, backgroundColor: colors.bgPanel, overflow: 'hidden',
    shadowColor: colors.bgApp, shadowOpacity: 0.6, shadowRadius: 16, shadowOffset: { width: 0, height: 8 }, elevation: 12,
  },
  measuring: { left: 0, top: 0 },
  content: { padding: 6, gap: 2 },
  item: {
    flexDirection: 'row', alignItems: 'center', gap: spacing.md, minHeight: 44, paddingVertical: 10, paddingHorizontal: spacing.md,
    borderRadius: radius.md,
  },
  itemPressed: { backgroundColor: colors.accentPrimary },
  itemDangerPressed: { backgroundColor: colors.danger },
  itemDisabled: { opacity: 0.45 },
  // Grows from its natural width (not from zero), so the menu is as wide as its longest label.
  itemText: { flexGrow: 1, flexShrink: 1, gap: 2 },
  itemLabel: { fontFamily: fonts.medium, fontSize: fontSize.lg },
  itemReason: { fontFamily: fonts.regular, fontSize: fontSize.xs, color: colors.textMuted },
  trailing: { fontFamily: fonts.regular, fontSize: fontSize.xs, color: colors.textMuted },
  label: {
    fontFamily: fonts.bold, fontSize: fontSize.xs, color: colors.textMuted, letterSpacing: 0.5,
    paddingHorizontal: spacing.md, paddingTop: spacing.sm, paddingBottom: spacing.xs,
  },
  divider: { height: 1, marginVertical: spacing.xs, marginHorizontal: spacing.xs, backgroundColor: colors.borderColor },
});
