import { Pressable, StyleSheet, View } from 'react-native';
import { colors, radius, spacing } from '../theme';
import { Icon } from './ui';

/** A set of colors to choose one from. */
export function ColorSwatches({ label, options, value, onChange, disabled = false, describe = color => color }: {
  label: string;
  options: readonly string[];
  value: string;
  onChange: (color: string) => void;
  disabled?: boolean;
  /** What a screen reader calls each color. */
  describe?: (color: string) => string;
}) {
  return (
    <View accessibilityRole="radiogroup" accessibilityLabel={label} style={styles.swatches}>
      {options.map(color => {
        const selected = color.toLowerCase() === value.toLowerCase();
        return (
          <Pressable key={color} accessibilityRole="radio" accessibilityLabel={describe(color)} accessibilityState={{ selected, disabled }}
            disabled={disabled} onPress={() => onChange(color)}
            style={[styles.swatch, { backgroundColor: color }, selected && styles.selected]}>
            {selected ? <Icon name="check" size={18} color={colors.textPrimary} /> : null}
          </Pressable>
        );
      })}
    </View>
  );
}

const styles = StyleSheet.create({
  swatches: { flexDirection: 'row', flexWrap: 'wrap', gap: spacing.sm },
  swatch: { width: 40, height: 40, borderRadius: radius.full, alignItems: 'center', justifyContent: 'center', borderWidth: 2, borderColor: 'transparent' },
  selected: { borderColor: colors.textPrimary },
});