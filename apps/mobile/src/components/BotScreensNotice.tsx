import { useEffect, useState } from 'react';
import { StyleSheet, Text, View } from 'react-native';
import { MessageType, botScreenListResultSchema, botScreenRemovedSchema, botScreenSchema, type BotScreen } from '@monky/shared';
import type { MobileSession } from '../app/monky';
import { t } from '../i18n';
import { colors, fontSize, fonts, radius, spacing } from '../theme';
import { Icon } from './ui';

/**
 * The screens and miniapps bots opened in a voice room, as the server lists
 * them: each new or changed one replaces the one with its id, and a removed
 * instance leaves. A list asked for another room or connection is dropped.
 */
function useBotScreens(session: MobileSession, channelId: string): BotScreen[] {
  const [screens, setScreens] = useState<BotScreen[]>([]);
  useEffect(() => {
    let alive = true;
    let generation = 0;
    const load = async () => {
      const asked = ++generation;
      try {
        const result = botScreenListResultSchema.parse(await session.client.sendRequest<unknown>(MessageType.BOT_SCREEN_LIST, { channelId }));
        if (alive && asked === generation && result.channelId === channelId) setScreens(result.screens);
      } catch {
        // Older servers and rooms without screens answer nothing worth showing.
        if (alive && asked === generation) setScreens([]);
      }
    };
    const stops = [
      session.events.on(`message.${MessageType.BOT_SCREEN_SNAPSHOT}`, (payload: unknown) => {
        const parsed = botScreenSchema.safeParse(payload);
        if (!alive || !parsed.success || parsed.data.channelId !== channelId) return;
        const screen = parsed.data;
        setScreens(current => [...current.filter(entry => entry.id !== screen.id), screen]);
      }),
      session.events.on(`message.${MessageType.BOT_SCREEN_REMOVED}`, (payload: unknown) => {
        const parsed = botScreenRemovedSchema.safeParse(payload);
        if (!alive || !parsed.success || parsed.data.channelId !== channelId) return;
        const { id, instanceId } = parsed.data;
        setScreens(current => current.filter(entry => entry.id !== id || entry.instanceId !== instanceId));
      }),
      session.events.on('network.connected', () => void load()),
    ];
    void load();
    return () => {
      alive = false;
      stops.forEach(stop => stop());
    };
  }, [session, channelId]);
  return screens;
}

/** Bot screens in the call, shown with why the phone cannot open them, rather than hidden. */
export function BotScreensNotice({ session, channelId }: { session: MobileSession; channelId: string }) {
  const screens = useBotScreens(session, channelId);
  if (!screens.length) return null;
  const { server } = session.stores;
  return (
    <View style={styles.box} accessibilityRole="summary">
      <Text style={styles.heading}>{t('call.botScreens')}</Text>
      {screens.map(screen => (
        <View key={screen.instanceId} style={styles.row} accessibilityState={{ disabled: true }}
          accessibilityLabel={`${screen.title}. ${t('call.botScreenDesktopOnly')}`}>
          <Icon name="web" size={22} color={colors.textMuted} />
          <View style={styles.text}>
            <Text style={styles.title} numberOfLines={1}>{screen.title}</Text>
            {server.knownMembers.get(screen.botId) ? (
              <Text style={styles.note} numberOfLines={1}>{t('call.botScreenBy', { bot: server.knownMembers.get(screen.botId)?.nickname ?? '' })}</Text>
            ) : null}
          </View>
        </View>
      ))}
      <View style={styles.reason}>
        <Icon name="desktop-windows" size={16} color={colors.textMuted} />
        <Text style={styles.note}>{t('call.botScreenDesktopOnly')}</Text>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  box: {
    gap: spacing.sm, padding: spacing.md, borderRadius: radius.lg, backgroundColor: colors.bgCard, borderWidth: 1, borderColor: colors.borderColor,
  },
  heading: { fontFamily: fonts.semibold, fontSize: fontSize.sm, color: colors.textSecondary, textTransform: 'uppercase' },
  row: { flexDirection: 'row', alignItems: 'center', gap: spacing.sm, opacity: 0.6 },
  text: { flex: 1 },
  title: { fontFamily: fonts.semibold, fontSize: fontSize.md, color: colors.textPrimary },
  note: { flexShrink: 1, fontFamily: fonts.regular, fontSize: fontSize.sm, color: colors.textMuted },
  reason: { flexDirection: 'row', alignItems: 'center', gap: spacing.xs },
});
