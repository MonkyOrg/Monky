import { useState } from 'react';
import { StyleSheet, Text, View } from 'react-native';
import { colors, fontSize, fonts, radius, spacing } from '../theme';
import { Slider } from './Slider';

/** A setting with a value along a range. It follows the finger, and only the value the finger leaves is applied. */
export function SettingSlider({ label, hint, value, range, format, onDraft, onCommit }: {
  label: string; hint?: string; value: number; range: { readonly min: number; readonly max: number };
  format: (value: number) => string;
  /** Called while the finger moves, for a preview of the value. */
  onDraft?: (value: number) => void;
  onCommit: (value: number) => void;
}) {
  const [draft, setDraft] = useState<number | null>(null);
  const shown = draft ?? value;
  return (
    <View style={styles.box}>
      <View style={styles.header}>
        <Text style={styles.label}>{label}</Text>
        <Text style={styles.value}>{format(shown)}</Text>
      </View>
      <View style={styles.row}>
        <Slider value={shown} min={range.min} max={range.max} label={label} text={format(shown)}
          onChange={next => { setDraft(next); onDraft?.(next); }}
          onDone={next => { setDraft(null); onCommit(next); }} />
      </View>
      {hint ? <Text style={styles.hint}>{hint}</Text> : null}
    </View>
  );
}

const styles = StyleSheet.create({
  box: { gap: spacing.xs, padding: spacing.md, borderRadius: radius.md, borderWidth: 1, borderColor: colors.borderColor, backgroundColor: colors.bgCard },
  header: { flexDirection: 'row', justifyContent: 'space-between', gap: spacing.sm },
  label: { flexShrink: 1, fontFamily: fonts.semibold, fontSize: fontSize.md, color: colors.textPrimary },
  value: { fontFamily: fonts.medium, fontSize: fontSize.md, color: colors.textSecondary },
  row: { flexDirection: 'row', paddingHorizontal: spacing.sm },
  hint: { fontFamily: fonts.regular, fontSize: fontSize.sm, color: colors.textMuted },
});
