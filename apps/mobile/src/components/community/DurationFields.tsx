import { StyleSheet, View } from 'react-native';
import { DURATION_UNITS, longestDuration, type DurationUnit } from '@monky/client-core';
import { t } from '../../i18n';
import { spacing } from '../../theme';
import { Dropdown } from '../bots/BotFields';
import { Field, FieldLabel } from '../ui';

/** How long a poll or live form stays open: the amount and its unit, as the desktop's durationField. */
export function DurationFields({ label, value, onValue, unit, onUnit, placeholder, disabled }: {
  label: string;
  value: string;
  onValue: (value: string) => void;
  unit: DurationUnit;
  onUnit: (unit: DurationUnit) => void;
  placeholder?: string;
  disabled: boolean;
}) {
  return (
    <>
      <Field label={label} value={value} keyboardType="number-pad" maxLength={5} editable={!disabled}
        placeholder={placeholder ?? String(longestDuration(unit))} onChangeText={text => onValue(text.replace(/\D/g, ''))} />
      <View style={styles.unit}>
        <FieldLabel text={t('poll.durationUnit')} />
        <Dropdown label={t('poll.durationUnit')} placeholder={t('poll.durationUnit')} value={unit} required invalid={false} disabled={disabled}
          choices={DURATION_UNITS.map(entry => ({ value: entry, label: t(`poll.${entry}`) }))}
          onValue={next => { const chosen = DURATION_UNITS.find(entry => entry === next); if (chosen) onUnit(chosen); }} />
      </View>
    </>
  );
}

const styles = StyleSheet.create({
  unit: { gap: spacing.xs },
});
