import { useState } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import { VOICE_MODE_ROUTES } from '@monky/client-core';
import { GroupRow, Icon, groupedRow } from '../../components/ui';
import { t } from '../../i18n';
import { colors, fontSize, fonts, spacing } from '../../theme';

/** Where each kind of data goes in each voice mode, the desktop's "O que passa por onde?". */
export const VoiceRoutesCard = groupedRow(function VoiceRoutesCard() {
  const [open, setOpen] = useState(false);
  return (
    <GroupRow style={styles.block}>
      <Pressable accessibilityRole="button" accessibilityState={{ expanded: open }} onPress={() => setOpen(!open)}
        style={({ pressed }) => [styles.toggle, pressed && styles.pressed]}>
        <Text style={styles.title}>{t('serverSettings.whatPassesWhereTitle')}</Text>
        <Icon name={open ? 'expand-less' : 'expand-more'} />
      </Pressable>
      {open ? (
        <View style={styles.table}>
          <View style={styles.line}>
            <Text style={styles.head}>{t('voiceMode.tableDataCol')}</Text>
            <Text style={styles.head}>{t('voiceMode.tableP2pCol')}</Text>
            <Text style={styles.head}>{t('voiceMode.tableSfuCol')}</Text>
          </View>
          {VOICE_MODE_ROUTES.map(route => (
            <View key={route.data} style={[styles.line, styles.separated]} accessible
              accessibilityLabel={`${t(route.data)}. ${t('voiceMode.tableP2pCol')}: ${t(route.p2p)}. ${t('voiceMode.tableSfuCol')}: ${t(route.sfu)}`}>
              <Text style={[styles.cell, styles.data]}>{t(route.data)}</Text>
              <Text style={styles.cell}>{t(route.p2p)}</Text>
              <Text style={[styles.cell, route.p2p !== route.sfu && styles.different]}>{t(route.sfu)}</Text>
            </View>
          ))}
        </View>
      ) : null}
    </GroupRow>
  );
});

const styles = StyleSheet.create({
  block: { paddingVertical: 0 },
  toggle: { flexDirection: 'row', alignItems: 'center', gap: spacing.md, minHeight: 50 },
  pressed: { opacity: 0.7 },
  title: { flex: 1, fontFamily: fonts.medium, fontSize: fontSize.lg, color: colors.textPrimary },
  table: { paddingBottom: spacing.md },
  line: { flexDirection: 'row', gap: spacing.sm, paddingVertical: spacing.sm },
  separated: { borderTopWidth: 1, borderTopColor: colors.borderColor },
  head: { flex: 1, fontFamily: fonts.semibold, fontSize: fontSize.sm, color: colors.textPrimary },
  cell: { flex: 1, fontFamily: fonts.regular, fontSize: fontSize.sm, lineHeight: 17, color: colors.textSecondary },
  data: { fontFamily: fonts.medium, color: colors.textPrimary },
  different: { fontFamily: fonts.medium, color: colors.accentPrimary },
});
