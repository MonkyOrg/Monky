import { StyleSheet, Text, View } from 'react-native';
import { botScreenPlatformSupport, type BotScreen } from '@monky/shared';
import { botScreenPlatformReason } from '@monky/client-core';
import { miniapps } from '../app/miniapps';
import type { MobileSession } from '../app/monky';
import { useBus } from '../app/useBus';
import { t } from '../i18n';
import { colors, fontSize, fonts, radius, spacing } from '../theme';
import { Button, Icon } from './ui';

/** The miniapps of the call: what each one is, whether it opens on a phone and the way in or back to it. */
export function BotScreensNotice({ session, channelId }: { session: MobileSession; channelId: string }) {
  useBus(miniapps.bus, ['changed']);
  const screens = miniapps.screens().filter(screen => screen.channelId === channelId);
  if (!screens.length && !miniapps.loadFailed) return null;
  return (
    <View style={styles.box} accessibilityRole="summary">
      <Text style={styles.heading}>{t('call.botScreens')}</Text>
      {miniapps.loadFailed ? (
        <View style={styles.row}>
          <Text style={[styles.note, styles.text]}>{t('botScreen.loadFailedList')}</Text>
          <Button variant="secondary" label={t('common.retry')} onPress={() => miniapps.retry()} />
        </View>
      ) : null}
      {screens.map(screen => (
        <MiniappRow key={screen.instanceId} screen={screen} bot={session.stores.server.knownMembers.get(screen.botId)?.nickname} />
      ))}
    </View>
  );
}

function miniappNote(screen: BotScreen, open: boolean): string | null {
  if (open) return t('botScreen.keepsRunning');
  if (miniapps.declined === screen.instanceId) return t('botScreen.permissionDenied');
  if (screen.kind === 'browser') return t('botScreen.browserHint');
  return botScreenPlatformSupport(screen, 'mobile') === 'undeclared' ? t('botScreen.platformUndeclared') : null;
}

function MiniappRow({ screen, bot }: { screen: BotScreen; bot: string | undefined }) {
  const unavailable = botScreenPlatformReason(screen, 'mobile');
  const open = miniapps.viewOf(screen) !== undefined;
  const note = unavailable ?? miniappNote(screen, open);
  return (
    <View style={styles.row}>
      <Icon name={screen.kind === 'browser' ? 'public' : 'web'} size={22} color={unavailable ? colors.textMuted : colors.textSecondary} />
      <View style={styles.text}>
        <Text style={styles.title} numberOfLines={1}>{screen.title}</Text>
        {bot ? <Text style={styles.note} numberOfLines={1}>{t('call.botScreenBy', { bot })}</Text> : null}
        {note ? <Text style={styles.note}>{note}</Text> : null}
      </View>
      <Button variant={open ? 'primary' : 'secondary'} label={t(open ? 'common.back' : 'botScreen.watch')}
        accessibilityLabel={[t(open ? 'botScreen.returnTo' : 'botScreen.open', { title: screen.title }), unavailable].filter(Boolean).join('. ')}
        disabled={unavailable !== null} busy={miniapps.preparing === screen.instanceId}
        onPress={() => void miniapps.open(screen)} />
    </View>
  );
}

const styles = StyleSheet.create({
  box: {
    gap: spacing.sm, padding: spacing.md, borderRadius: radius.lg, backgroundColor: colors.bgCard, borderWidth: 1, borderColor: colors.borderColor,
  },
  heading: { fontFamily: fonts.semibold, fontSize: fontSize.sm, color: colors.textSecondary, textTransform: 'uppercase' },
  row: { flexDirection: 'row', alignItems: 'center', gap: spacing.sm },
  text: { flex: 1, gap: 2 },
  title: { fontFamily: fonts.semibold, fontSize: fontSize.md, color: colors.textPrimary },
  note: { fontFamily: fonts.regular, fontSize: fontSize.sm, color: colors.textMuted },
});
