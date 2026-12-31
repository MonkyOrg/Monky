import { StyleSheet, Text, View } from 'react-native';
import { dayLabel } from '@monky/client-core';
import { colors, fontSize, fonts, spacing } from '../../theme';

/** Where a conversation enters another day. */
export function DayDivider({ ts }: { ts: number }) {
  return (
    <View style={styles.divider}>
      <View style={styles.line} />
      <Text style={styles.label}>{dayLabel(ts)}</Text>
      <View style={styles.line} />
    </View>
  );
}

const styles = StyleSheet.create({
  divider: { flexDirection: 'row', alignItems: 'center', gap: spacing.md, marginTop: 18, marginBottom: 10, marginHorizontal: 10 },
  line: { flex: 1, height: 1, backgroundColor: colors.borderColor },
  label: { fontFamily: fonts.semibold, fontSize: fontSize.xs, letterSpacing: 0.3, color: colors.textMuted },
});
