import type { ReactNode } from 'react';
import { ScrollView, StyleSheet, Text } from 'react-native';
import { t, type TranslationKey } from '../i18n';
import { colors, fontSize, fonts, spacing } from '../theme';
import { Card, Icon, groupedRow } from './ui';

/** The body of a settings page: its sections, one under the other, on the page's own tone. */
export function SettingsPage({ children }: { children: ReactNode }) {
  return (
    <ScrollView style={styles.screen} contentContainerStyle={styles.content} keyboardShouldPersistTaps="handled">
      {children}
    </ScrollView>
  );
}

/** What a block means, in the small text under it. */
export function SettingsHint({ children }: { children: ReactNode }) {
  return <Text style={styles.hint}>{children}</Text>;
}

/** An option the phone doesn't have, kept in its place with the reason, never hidden. */
export const LockedCard = groupedRow(function LockedCard({ title, reason = 'desktopOnly.tooltip' }: { title: TranslationKey; reason?: TranslationKey }) {
  return (
    <Card title={t(title)} description={t(reason)}>
      <Icon name="lock" color={colors.textMuted} />
    </Card>
  );
});

const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: colors.bgApp },
  content: { gap: spacing.xl, paddingHorizontal: spacing.lg, paddingTop: spacing.sm, paddingBottom: spacing.xl * 2 },
  hint: { paddingHorizontal: spacing.xs, fontFamily: fonts.regular, fontSize: fontSize.sm, lineHeight: 17, color: colors.textSecondary },
});
