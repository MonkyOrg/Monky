import type { NativeStackHeaderProps } from '@react-navigation/native-stack';
import { forwardRef } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { t } from '../i18n';
import { colors, fontSize, fonts, radius, spacing } from '../theme';
import { reportError } from './feedback';
import type { ViewHandle } from './Menu';
import { Icon, type IconName } from './ui';

/**
 * A 44 pt icon button of a header or a toolbar, as the web's compact header draws them: the icon alone, no card.
 * One that cannot be used now stays in place, faded, and says why when pressed (`unavailable`).
 */
export const HeaderButton = forwardRef<ViewHandle, {
  icon: IconName; label: string; onPress: () => void; active?: boolean; disabled?: boolean; unavailable?: string; badge?: number; filled?: boolean;
}>(function HeaderButton({ icon, label, onPress, active = false, disabled = false, unavailable, badge, filled }, ref) {
  return (
    <Pressable ref={ref} accessibilityRole="button" accessibilityLabel={label} accessibilityHint={unavailable}
      accessibilityState={{ disabled: disabled || !!unavailable, selected: active }} disabled={disabled}
      onPress={unavailable ? () => reportError(null, unavailable) : onPress}
      style={({ pressed }) => [styles.button, (pressed || active) && styles.buttonPressed, (disabled || !!unavailable) && styles.disabled]}>
      <Icon name={icon} filled={filled} size={24} color={active ? colors.textPrimary : colors.textSecondary} />
      {badge ? <View style={styles.badge}><Text style={styles.badgeText}>{badge > 99 ? '99+' : badge}</Text></View> : null}
    </Pressable>
  );
});

/** A header's title with the icon of what it names, as the web shows "# geral". */
export function HeaderTitle({ icon, iconColor = colors.textMuted, text, detail }: { icon?: IconName; iconColor?: string; text: string; detail?: string }) {
  return (
    <View style={styles.titleRow}>
      {icon ? <Icon name={icon} size={20} color={iconColor} /> : null}
      <View style={styles.titleText}>
        <Text style={styles.title} numberOfLines={1} accessibilityRole="header">{text}</Text>
        {detail ? <Text style={styles.detail} numberOfLines={1}>{detail}</Text> : null}
      </View>
    </View>
  );
}

/**
 * The header of every screen, the web's compact header: a bar on the panel tone with the back
 * arrow, the title and the screen's tools at its end. Replaces the system header so both apps match.
 */
export function CompactHeader({ navigation, options, back, page = false }: NativeStackHeaderProps & {
  /** A settings page: a lower bar, on the page's own tone. */
  page?: boolean;
}) {
  const insets = useSafeAreaInsets();
  const { headerTitle, title, headerRight, headerLeft } = options;
  const tint = colors.textPrimary;
  const left = headerLeft?.({ tintColor: tint, canGoBack: !!back });
  return (
    <View style={[styles.header, page && styles.headerFlat, { paddingTop: insets.top, paddingLeft: insets.left, paddingRight: insets.right }]}>
      <View style={[styles.row, page && styles.rowPage]}>
        {left ?? (back ? <HeaderButton icon="arrow-back" label={t('common.back')} onPress={() => navigation.goBack()} /> : <View style={styles.start} />)}
        <View style={styles.center}>
          {typeof headerTitle === 'function'
            ? headerTitle({ children: title ?? '', tintColor: tint })
            : <HeaderTitle text={headerTitle ?? title ?? ''} />}
        </View>
        <View style={styles.end}>{headerRight?.({ tintColor: tint, canGoBack: !!back })}</View>
      </View>
    </View>
  );
}

/** The header every settings page shares. */
export function SettingsHeader(props: NativeStackHeaderProps) {
  return <CompactHeader {...props} page />;
}

const styles = StyleSheet.create({
  header: { backgroundColor: colors.bgPanel, borderBottomWidth: 1, borderBottomColor: colors.borderColor },
  headerFlat: { backgroundColor: colors.bgApp, borderBottomColor: colors.bgApp },
  row: { height: 64, flexDirection: 'row', alignItems: 'center', paddingHorizontal: spacing.xs, gap: spacing.xs },
  rowPage: { height: 52 },
  start: { width: spacing.md },
  center: { flex: 1, minWidth: 0 },
  end: { flexDirection: 'row', alignItems: 'center' },
  button: { width: 44, height: 44, borderRadius: radius.lg, alignItems: 'center', justifyContent: 'center' },
  buttonPressed: { backgroundColor: colors.bgCard },
  disabled: { opacity: 0.45 },
  badge: {
    position: 'absolute', top: 4, right: 2, minWidth: 18, height: 18, paddingHorizontal: 4, borderRadius: radius.full,
    backgroundColor: colors.danger, borderWidth: 2, borderColor: colors.bgPanel, alignItems: 'center', justifyContent: 'center',
  },
  badgeText: { fontFamily: fonts.bold, fontSize: fontSize.tiny, color: colors.textPrimary },
  titleRow: { flexDirection: 'row', alignItems: 'center', gap: spacing.xs },
  titleText: { flexShrink: 1 },
  title: { fontFamily: fonts.bold, fontSize: fontSize.heading, color: colors.textPrimary },
  detail: { fontFamily: fonts.regular, fontSize: fontSize.sm, color: colors.textMuted },
});
