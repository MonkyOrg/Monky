import type { ReactNode } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import { colors, fontSize, fonts, radius, spacing, translucent } from '../../theme';
import { Icon, type IconName } from '../ui';

/** A line above the text box about what is being written: the message it answers, the edit in progress or its first link. */
export function ComposerBanner({ icon, title, detail, children, onCancel, cancelLabel, busy = false }: {
  icon: IconName; title: string; detail?: string; children?: ReactNode; onCancel: () => void; cancelLabel: string; busy?: boolean;
}) {
  return (
    <View style={styles.banner}>
      <Icon name={icon} size={18} color={colors.accentPrimary} />
      <View style={styles.text}>
        <Text style={styles.title} numberOfLines={1}>{title}</Text>
        {detail ? <Text style={styles.detail} numberOfLines={1}>{detail}</Text> : null}
      </View>
      {children}
      <Pressable accessibilityRole="button" accessibilityLabel={cancelLabel} disabled={busy} onPress={onCancel} hitSlop={8}>
        <Icon name="close" size={20} />
      </Pressable>
    </View>
  );
}

const styles = StyleSheet.create({
  banner: {
    flexDirection: 'row', alignItems: 'center', gap: spacing.sm, paddingHorizontal: spacing.sm, paddingVertical: spacing.xs,
    borderRadius: radius.md, backgroundColor: translucent(colors.accentPrimary, 15),
  },
  text: { flex: 1 },
  title: { fontFamily: fonts.semibold, fontSize: fontSize.sm, color: colors.textPrimary },
  detail: { fontFamily: fonts.regular, fontSize: fontSize.sm, color: colors.textSecondary },
});
