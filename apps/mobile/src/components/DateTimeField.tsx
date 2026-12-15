import { useState } from 'react';
import { Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { calendarDate, calendarValue, formatCalendarValue, quarterHourOptions, shiftCalendarMonth } from '@monky/client-core';
import { haptic } from '../app/haptics';
import { getLanguage, t } from '../i18n';
import { colors, fontSize, fonts, radius, spacing, translucent } from '../theme';
import { Icon } from './ui';

function Trigger({ label, value, open, disabled, onPress }: { label: string; value: string; open: boolean; disabled: boolean; onPress: () => void }) {
  return (
    <View style={styles.field}>
      <Text style={styles.label}>{label}</Text>
      <Pressable accessibilityRole="button" accessibilityLabel={`${label}: ${value}`} accessibilityState={{ expanded: open, disabled }}
        disabled={disabled} onPress={onPress} style={({ pressed }) => [styles.input, pressed && styles.pressed, disabled && styles.disabled]}>
        <Text style={styles.value}>{value}</Text>
        <Icon name={open ? 'expand-less' : 'expand-more'} size={20} />
      </Pressable>
    </View>
  );
}

/** A day picked on a month's calendar that opens below its field, as the desktop's date picker. */
export function DateField({ label, value, onChange, disabled = false }: {
  label: string; value: string; onChange: (value: string) => void; disabled?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const selected = calendarDate(value);
  const [month, setMonth] = useState(() => selected ?? new Date());
  const first = new Date(Date.UTC(month.getUTCFullYear(), month.getUTCMonth(), 1, 12));
  const days = new Date(Date.UTC(month.getUTCFullYear(), month.getUTCMonth() + 1, 0, 12)).getUTCDate();
  const cells: Array<Date | null> = [...Array.from({ length: first.getUTCDay() }, () => null),
    ...Array.from({ length: days }, (_, index) => new Date(Date.UTC(month.getUTCFullYear(), month.getUTCMonth(), index + 1, 12)))];
  const weekdays = Array.from({ length: 7 }, (_, day) => new Intl.DateTimeFormat(getLanguage(), { weekday: 'narrow', timeZone: 'UTC' })
    .format(new Date(Date.UTC(2024, 0, 7 + day, 12))));
  const monthName = new Intl.DateTimeFormat(getLanguage(), { month: 'long', year: 'numeric', timeZone: 'UTC' }).format(first);
  const title = monthName.charAt(0).toLocaleUpperCase(getLanguage()) + monthName.slice(1);
  return (
    <View>
      <Trigger label={label} value={formatCalendarValue(value, getLanguage())} open={open} disabled={disabled}
        onPress={() => { setMonth(selected ?? new Date()); setOpen(current => !current); }} />
      {open ? (
        <View style={styles.panel}>
          <View style={styles.monthRow}>
            <Pressable accessibilityRole="button" accessibilityLabel={t('community.previous')} hitSlop={8} onPress={() => setMonth(shiftCalendarMonth(month, -1))}>
              <Icon name="chevron-left" size={24} />
            </Pressable>
            <Text style={styles.month}>{title}</Text>
            <Pressable accessibilityRole="button" accessibilityLabel={t('community.next')} hitSlop={8} onPress={() => setMonth(shiftCalendarMonth(month, 1))}>
              <Icon name="chevron-right" size={24} />
            </Pressable>
          </View>
          <View style={styles.grid}>
            {weekdays.map((day, index) => <Text key={`w${index}`} style={styles.weekday}>{day}</Text>)}
            {cells.map((day, index) => {
              if (!day) return <View key={`e${index}`} style={styles.cell} />;
              const valueOf = calendarValue(day);
              const chosen = valueOf === value;
              return (
                <Pressable key={valueOf} accessibilityRole="button" accessibilityLabel={formatCalendarValue(valueOf, getLanguage())}
                  accessibilityState={{ selected: chosen }}
                  onPress={() => { haptic('selection'); onChange(valueOf); setOpen(false); }}
                  style={({ pressed }) => [styles.cell, styles.day, chosen && styles.dayChosen, pressed && styles.pressed]}>
                  <Text style={[styles.dayText, chosen && styles.dayTextChosen]}>{day.getUTCDate()}</Text>
                </Pressable>
              );
            })}
          </View>
        </View>
      ) : null}
    </View>
  );
}

/** A time picked among the quarter hours, as the desktop's time picker. */
export function TimeField({ label, value, onChange, disabled = false }: {
  label: string; value: string; onChange: (value: string) => void; disabled?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const options = quarterHourOptions();
  const shown = options.includes(value) || !value ? options : [...options, value].sort();
  return (
    <View>
      <Trigger label={label} value={value} open={open} disabled={disabled} onPress={() => setOpen(current => !current)} />
      {open ? (
        <ScrollView style={styles.times} nestedScrollEnabled contentOffset={{ x: 0, y: Math.max(0, shown.indexOf(value) - 2) * 44 }}>
          {shown.map(option => (
            <Pressable key={option} accessibilityRole="menuitem" accessibilityLabel={option} accessibilityState={{ selected: option === value }}
              onPress={() => { haptic('selection'); onChange(option); setOpen(false); }}
              style={({ pressed }) => [styles.time, option === value && styles.dayChosen, pressed && styles.pressed]}>
              <Text style={styles.value}>{option}</Text>
            </Pressable>
          ))}
        </ScrollView>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  field: { gap: spacing.xs },
  label: { fontFamily: fonts.semibold, fontSize: fontSize.sm, color: colors.textSecondary, textTransform: 'uppercase' },
  input: {
    minHeight: 44, flexDirection: 'row', alignItems: 'center', paddingHorizontal: spacing.md, borderRadius: radius.md,
    borderWidth: 1, borderColor: colors.borderColor, backgroundColor: colors.bgInput,
  },
  value: { flex: 1, fontFamily: fonts.regular, fontSize: fontSize.lg, color: colors.textPrimary },
  pressed: { backgroundColor: colors.bgCardHover },
  disabled: { opacity: 0.5 },
  panel: {
    marginTop: spacing.xs, padding: spacing.sm, borderRadius: radius.md, borderWidth: 1, borderColor: colors.borderColor,
    backgroundColor: colors.bgPanel, gap: spacing.sm,
  },
  monthRow: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' },
  month: { fontFamily: fonts.semibold, fontSize: fontSize.lg, color: colors.textPrimary },
  grid: { flexDirection: 'row', flexWrap: 'wrap' },
  weekday: { width: `${100 / 7}%`, textAlign: 'center', fontFamily: fonts.semibold, fontSize: fontSize.xs, color: colors.textMuted, paddingVertical: 4 },
  cell: { width: `${100 / 7}%`, height: 40 },
  day: { alignItems: 'center', justifyContent: 'center', borderRadius: radius.full },
  dayChosen: { backgroundColor: translucent(colors.accentPrimary, 25) },
  dayText: { fontFamily: fonts.medium, fontSize: fontSize.md, color: colors.textPrimary },
  dayTextChosen: { color: colors.textPrimary, fontFamily: fonts.bold },
  times: {
    maxHeight: 220, marginTop: spacing.xs, borderRadius: radius.md, borderWidth: 1, borderColor: colors.borderColor, backgroundColor: colors.bgPanel,
  },
  time: { height: 44, justifyContent: 'center', paddingHorizontal: spacing.md },
});
