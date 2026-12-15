import { useEffect, useLayoutEffect } from 'react';
import { FlatList, Pressable, StyleSheet, Text, View } from 'react-native';
import { MessageType } from '@monky/shared';
import { resolveImageUrl } from '@monky/client-core';
import { monky } from '../../app/monky';
import { useBus } from '../../app/useBus';
import { Avatar, Icon, StatusDot } from '../../components/ui';
import { t } from '../../i18n';
import type { ScreenProps } from '../../navigation';
import { colors, fontSize, fonts, radius, spacing } from '../../theme';

/** The bots of a server, as the desktop's bot settings list them: each one's state, and its settings a tap away. */
export function BotsScreen({ navigation, route }: ScreenProps<'Bots'>) {
  const { key } = route.params;
  const session = monky.session(key);
  useBus(session?.bus, ['chat.commands_updated']);
  useBus(session?.events, ['network.status']);

  useLayoutEffect(() => { navigation.setOptions({ title: t('botSettings.listTitle') }); });
  useEffect(() => {
    if (!session) {
      navigation.goBack();
      return;
    }
    // The list arrives at sign-in and with every change; asking again covers a list that never came.
    if (session.stores.chat.getCommandBots() === null && session.client.getStatus() === 'CONNECTED') {
      session.client.sendRequest(MessageType.BOT_SETTINGS_LIST, {}).catch(() => undefined);
    }
  }, [session, navigation]);
  if (!session) return null;

  const bots = session.stores.chat.getCommandBots();
  const baseUrl = session.client.getHttpBaseUrl();
  return (
    <FlatList
      style={styles.screen}
      contentContainerStyle={styles.content}
      data={bots ?? []}
      keyExtractor={bot => bot.botId}
      ListEmptyComponent={<Text style={styles.empty}>{t(bots === null ? 'botSettings.loading' : 'botSettings.empty')}</Text>}
      renderItem={({ item: bot }) => {
        const state = t(bot.online ? 'botSettings.online' : 'botSettings.offline');
        return (
          <Pressable accessibilityRole="button" accessibilityLabel={`${bot.name}, ${state}`} accessibilityHint={t('botSettings.title')}
            onPress={() => navigation.navigate('BotSettings', { key, botId: bot.botId })}
            style={({ pressed }) => [styles.row, pressed && styles.pressed]}>
            <View>
              <Avatar name={bot.name} uri={resolveImageUrl(bot.avatarUrl, baseUrl)} />
              <View style={styles.dot}><StatusDot tone={bot.online ? 'online' : 'offline'} /></View>
            </View>
            <View style={styles.text}>
              <View style={styles.nameRow}>
                <Text style={styles.name} numberOfLines={1}>{bot.name}</Text>
                <Text style={styles.badge}>{t('botChat.badge')}</Text>
              </View>
              <Text style={styles.state}>{state}</Text>
            </View>
            <Icon name="settings" size={20} color={colors.textMuted} />
          </Pressable>
        );
      }}
    />
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: colors.bgApp },
  content: { padding: spacing.md, gap: spacing.xs },
  empty: { fontFamily: fonts.regular, fontSize: fontSize.md, color: colors.textSecondary, textAlign: 'center', paddingVertical: spacing.xl },
  row: { flexDirection: 'row', alignItems: 'center', gap: spacing.md, paddingVertical: spacing.sm, paddingHorizontal: spacing.xs, borderRadius: radius.md },
  pressed: { backgroundColor: colors.bgCardHover },
  dot: { position: 'absolute', right: -2, bottom: -2, padding: 2, borderRadius: radius.full, backgroundColor: colors.bgApp },
  text: { flex: 1, gap: 2 },
  nameRow: { flexDirection: 'row', alignItems: 'center', gap: spacing.xs },
  name: { flexShrink: 1, fontFamily: fonts.medium, fontSize: fontSize.lg, color: colors.textPrimary },
  badge: {
    fontFamily: fonts.bold, fontSize: 9, color: colors.textPrimary, backgroundColor: colors.accentPrimary,
    paddingHorizontal: 4, borderRadius: radius.sm, overflow: 'hidden',
  },
  state: { fontFamily: fonts.regular, fontSize: fontSize.sm, color: colors.textSecondary },
});
