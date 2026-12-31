import { StyleSheet, Text, View } from 'react-native';
import { colors, fontSize, fonts, radius, spacing } from '../theme';

/** How much of a limit, or of a task, is done: what it measures, the percentage and the bar. */
export function UsageBar({ label, percent, tone = colors.accentPrimary }: { label: string; percent: number; tone?: string }) {
  return (
    <View style={styles.root} accessible accessibilityRole="progressbar" accessibilityLabel={label}
      accessibilityValue={{ min: 0, max: 100, now: percent }}>
      <View style={styles.header}>
        <Text style={styles.label}>{label}</Text>
        <Text style={[styles.percent, { color: tone }]}>{percent}%</Text>
      </View>
      <View style={styles.track}><View style={[styles.fill, { width: `${percent}%`, backgroundColor: tone }]} /></View>
    </View>
  );
}

const styles = StyleSheet.create({
  root: { gap: spacing.xs },
  header: { flexDirection: 'row', justifyContent: 'space-between', gap: spacing.sm },
  label: { flex: 1, fontFamily: fonts.regular, fontSize: fontSize.sm, color: colors.textSecondary },
  percent: { fontFamily: fonts.semibold, fontSize: fontSize.sm },
  track: { height: 8, borderRadius: radius.full, backgroundColor: colors.bgInput, overflow: 'hidden' },
  fill: { height: '100%', borderRadius: radius.full },
});
