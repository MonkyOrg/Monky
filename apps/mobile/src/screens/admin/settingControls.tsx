import { useEffect, useState } from 'react';
import { StyleSheet, Text, View, type TextInputProps } from 'react-native';
import { t } from '../../i18n';
import { colors, fontSize, fonts, radius, spacing, translucent } from '../../theme';
import { Field, Icon } from '../../components/ui';

/**
 * A text setting applied when the person finishes typing, as the desktop's
 * fields apply on blur or Enter. What they typed stays while the server applies
 * it; then the field shows the server's value again, the new one or, after a
 * refusal, the old one.
 */
export function SettingInput({ label, hint, persisted, pending, disabled = false, onCommit, ...input }: Omit<TextInputProps, 'value' | 'onChangeText'> & {
  label: string;
  hint?: string;
  persisted: string;
  pending: boolean;
  disabled?: boolean;
  onCommit: (value: string) => void;
}) {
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
  return (
    <Field
      {...input}
      label={label}
      hint={hint}
      value={draft?.value ?? persisted}
      editable={!disabled && !pending}
      onChangeText={value => setDraft({ value, submitted: false })}
      onEndEditing={commit}
      onSubmitEditing={commit}
      style={disabled ? styles.disabled : undefined}
    />
  );
}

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
  notice: {
    flexDirection: 'row', alignItems: 'center', gap: spacing.sm, padding: spacing.md, borderRadius: radius.md,
    borderWidth: 1, borderColor: colors.warning, backgroundColor: translucent(colors.warning, 10),
  },
  noticeText: { flex: 1, fontFamily: fonts.medium, fontSize: fontSize.md, color: colors.textPrimary },
  pending: { fontFamily: fonts.medium, fontSize: fontSize.sm, color: colors.textSecondary },
});
