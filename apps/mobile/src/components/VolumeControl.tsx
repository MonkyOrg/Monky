import { StyleSheet, Text, View } from 'react-native';
import { MAX_VOLUME, NORMAL_VOLUME } from '../app/call/volumes';
import { t } from '../i18n';
import { colors, fontSize, fonts, radius, spacing } from '../theme';
import { Slider } from './Slider';
import { IconButton } from './ui';

/** One volume of the call, from silent to twice as loud, with a button to silence it and one back to normal. */
export function VolumeControl({ label, hint, value, onChange }: {
  label: string; hint?: string; value: number; onChange: (value: number) => void;
}) {
  const text = value === 0 ? t('userMenu.volumeMuted') : `${value}%`;
  return (
    <View style={styles.box}>
      <View style={styles.header}>
        <Text style={styles.label}>{label}</Text>
        <Text style={[styles.value, value > NORMAL_VOLUME && styles.loud]}>{text}</Text>
      </View>
      <View style={styles.row}>
        <IconButton icon={value === 0 ? 'volume-off' : 'volume-up'} active={value === 0}
          label={value === 0 ? t('userMenu.restoreVolume') : t('volume.silence')} onPress={() => onChange(value === 0 ? NORMAL_VOLUME : 0)} />
        <View style={styles.slider}><Slider value={value} max={MAX_VOLUME} step={5} label={label} text={text} onChange={onChange} /></View>
        <IconButton icon="restart-alt" label={t('userMenu.restoreVolume')} disabled={value === NORMAL_VOLUME} onPress={() => onChange(NORMAL_VOLUME)} />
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
  loud: { color: colors.warning },
  row: { flexDirection: 'row', alignItems: 'center', gap: spacing.md },
  slider: { flex: 1, paddingHorizontal: spacing.xs },
  hint: { fontFamily: fonts.regular, fontSize: fontSize.sm, color: colors.textMuted },
});
