import { useEffect, useState, type ReactNode } from 'react';
import { StyleSheet, Text, TextInput, View, type TextInputProps } from 'react-native';
import { t } from '../../i18n';
import { colors, fontSize, fonts, radius, spacing, translucent } from '../../theme';
import { Badge, Field, GroupRow, Icon, groupedRow } from '../../components/ui';

/**
 * A setting applied when the person finishes typing, as the desktop's fields
 * apply on blur or Enter. What they typed stays while the server applies it;
 * then the field shows the server's value again, the new one or, after a
 * refusal, the old one.
 */
function useSettingDraft({ persisted, pending, onCommit }: { persisted: string; pending: boolean; onCommit: (value: string) => void }) {
  const [draft, setDraft] = useState<{ value: string; submitted: boolean } | null>(null);
  useEffect(() => {
    if (!pending && draft?.submitted) setDraft(null);
  }, [pending, draft]);
  const commit = () => {
    if (!draft || draft.submitted) return;
    if (draft.value === persisted) {
      setDraft(null);
      return;
    }
    setDraft({ value: draft.value, submitted: true });
    onCommit(draft.value);
  };
  return { value: draft?.value ?? persisted, change: (value: string) => setDraft({ value, submitted: false }), commit };
}

/** A text setting of a page, in its own field. */
export function SettingInput({ label, hint, persisted, pending, disabled = false, onCommit, ...input }: Omit<TextInputProps, 'value' | 'onChangeText'> & {
  label: string;
  hint?: string;
  persisted: string;
  pending: boolean;
  disabled?: boolean;
  onCommit: (value: string) => void;
}) {
  const draft = useSettingDraft({ persisted, pending, onCommit });
  return (
    <Field
      {...input}
      label={label}
      hint={hint}
      value={draft.value}
      editable={!disabled && !pending}
      onChangeText={draft.change}
      onEndEditing={draft.commit}
      onSubmitEditing={draft.commit}
      style={disabled ? styles.disabled : undefined}
    />
  );
}

/** A number of a settings block: what it is on the left, its value on the right. */
export const SettingNumberRow = groupedRow(function SettingNumberRow({ title, description, persisted, pending, disabled = false, onCommit }: {
  title: string; description?: string; persisted: string; pending: boolean; disabled?: boolean; onCommit: (value: string) => void;
}) {
  const draft = useSettingDraft({ persisted, pending, onCommit });
  return (
    <GroupRow style={styles.numberRow}>
      <View style={styles.numberText}>
        <Text style={styles.rowTitle}>{title}</Text>
        {description ? <Text style={styles.rowDescription}>{description}</Text> : null}
      </View>
      <TextInput accessibilityLabel={title} keyboardType="number-pad" value={draft.value} editable={!disabled && !pending}
        onChangeText={draft.change} onEndEditing={draft.commit} onSubmitEditing={draft.commit}
        style={[styles.number, disabled && styles.disabled]} />
    </GroupRow>
  );
});

/** A row of a settings block whose content takes the whole width, one thing under the other. */
export const SettingStackRow = groupedRow(function SettingStackRow({ children }: { children: ReactNode }) {
  return <GroupRow style={styles.stackRow}>{children}</GroupRow>;
});

/** What a settings block that is a small form of its own is about, with a tag beside its name. */
export function SettingHeading({ title, badge, description }: { title: string; badge?: string; description?: string }) {
  return (
    <View style={styles.heading}>
      <View style={styles.headingTitle}>
        <Text style={styles.rowTitle} accessibilityRole="header">{title}</Text>
        {badge ? <Badge label={badge} /> : null}
      </View>
      {description ? <Text style={styles.rowDescription}>{description}</Text> : null}
    </View>
  );
}

/** A fact of a settings block: its name on the left, its value on the right. */
export const SettingFactRow = groupedRow(function SettingFactRow({ title, value }: { title: string; value: string }) {
  return (
    <GroupRow style={styles.numberRow}>
      <Text style={styles.rowTitle}>{title}</Text>
      <Text style={styles.fact} selectable>{value}</Text>
    </GroupRow>
  );
});

/** Shown on a settings page the person can read but not change. */
export function ReadOnlyNotice({ text }: { text: string }) {
  return (
    <View style={styles.notice} accessibilityRole="text">
      <Icon name="lock" size={18} color={colors.warning} />
      <Text style={styles.noticeText}>{text}</Text>
    </View>
  );
}

/** "Aplicando 2 alterações…" while edits are on their way, the desktop's footer status. */
export function PendingNotice({ count }: { count: number }) {
  if (!count) return null;
  return <Text style={styles.pending} accessibilityLiveRegion="polite">{t('serverSettings.applying', { count })}</Text>;
}

const styles = StyleSheet.create({
  disabled: { opacity: 0.5 },
  numberRow: { flexDirection: 'row', alignItems: 'center', gap: spacing.md },
  numberText: { flex: 1, minWidth: 0, gap: 2 },
  stackRow: { gap: spacing.md, paddingVertical: spacing.row },
  heading: { gap: 2 },
  headingTitle: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: spacing.sm },
  rowTitle: { fontFamily: fonts.medium, fontSize: fontSize.lg, color: colors.textPrimary },
  rowDescription: { fontFamily: fonts.regular, fontSize: fontSize.sm, lineHeight: 17, color: colors.textSecondary },
  number: {
    width: 108, height: 44, paddingHorizontal: spacing.md, paddingVertical: 0, borderRadius: radius.md, borderWidth: 1, borderColor: colors.borderColor,
    backgroundColor: colors.bgInput, fontFamily: fonts.regular, fontSize: fontSize.lg, color: colors.textPrimary,
  },
  fact: { flex: 1, textAlign: 'right', fontFamily: fonts.regular, fontSize: fontSize.md, color: colors.textSecondary },
  notice: {
    flexDirection: 'row', alignItems: 'center', gap: spacing.sm, padding: spacing.md, borderRadius: radius.md,
    borderWidth: 1, borderColor: colors.warning, backgroundColor: translucent(colors.warning, 10),
  },
  noticeText: { flex: 1, fontFamily: fonts.medium, fontSize: fontSize.md, color: colors.textPrimary },
  pending: { fontFamily: fonts.medium, fontSize: fontSize.sm, color: colors.textSecondary },
});
