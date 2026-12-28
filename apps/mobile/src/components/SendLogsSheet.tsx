import { useState } from 'react';
import { ScrollView, StyleSheet, Text, View } from 'react-native';
import { Permission } from '@monky/shared';
import { channelPostBlocker, resolveImageUrl } from '@monky/client-core';
import { monky, type MobileSession } from '../app/monky';
import { sendLogsToChannel, serverName } from '../app/sendLogs';
import { useBus } from '../app/useBus';
import { t } from '../i18n';
import { colors, fontSize, fonts, spacing } from '../theme';
import { reportError, reportSuccess } from './feedback';
import { Sheet } from './Sheet';
import { Button, ChoiceCards } from './ui';

function connectedSessions(): MobileSession[] {
  return monky.allSessions().filter(session => session.client.getStatus() === 'CONNECTED' && session.stores.server.serverDetails);
}

/**
 * Picks a text channel of any connected server and posts the logs there as a text file, as the desktop's
 * "Send to a channel". Channels that refuse files stay listed, disabled, with the reason.
 */
export function SendLogsSheet({ visible, onClose }: { visible: boolean; onClose: () => void }) {
  useBus(monky.bus, ['sessions.changed']);
  const [serverKey, setServerKey] = useState<string | null>(null);
  const [channelId, setChannelId] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const sessions = connectedSessions();
  const session = sessions.find(entry => entry.key === serverKey)
    ?? sessions.find(entry => entry.key === monky.viewingServerKey()) ?? sessions[0];
  const server = session?.stores.server;
  const channels = (server?.serverDetails?.channels ?? [])
    .filter(channel => channel.type === 'TEXT' && !channel.forumId && server?.hasPermission(Permission.READ_MESSAGES, channel.id))
    .map(channel => ({ channel, blocker: server ? channelPostBlocker(server, channel.id, true) : null }));
  const chosen = channels.find(entry => entry.channel.id === channelId && !entry.blocker)?.channel.id ?? null;

  const close = () => {
    if (busy) return;
    setChannelId(null);
    onClose();
  };

  const send = async () => {
    if (!session || !chosen || busy) return;
    setBusy(true);
    try {
      await sendLogsToChannel(session, chosen);
      const channel = server?.serverDetails?.channels.find(entry => entry.id === chosen)?.name ?? '';
      reportSuccess(t('settings.logsSendSuccess', { channel, server: serverName(session) }));
      setChannelId(null);
      onClose();
    } catch (error) {
      reportError(error, t('settings.logsSendFailed'));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Sheet visible={visible} onClose={close} title={t('settings.logsSendTitle')} fill>
      <ScrollView contentContainerStyle={styles.content} keyboardShouldPersistTaps="handled">
        <Text style={styles.description}>{t('settings.logsSendDesc')}</Text>
        {!session ? <Text style={styles.empty}>{t('settings.logsSendNoServers')}</Text> : (
          <>
            <Text style={styles.label}>{t('settings.logsSendServer')}</Text>
            <ChoiceCards
              value={session.key}
              options={sessions.map(entry => {
                const details = entry.stores.server.serverDetails;
                const icon = details?.iconUrl ? resolveImageUrl(details.iconUrl, entry.client.getHttpBaseUrl()) : null;
                return { value: entry.key, label: serverName(entry), avatar: { name: serverName(entry), uri: icon }, disabled: busy };
              })}
              onChange={key => { setServerKey(key); setChannelId(null); }}
            />
            <Text style={styles.label}>{t('settings.logsSendChannel')}</Text>
            {channels.length ? (
              <ChoiceCards
                value={chosen ?? ''}
                options={channels.map(({ channel, blocker }) => ({
                  value: channel.id, label: `#${channel.name}`, icon: 'tag', disabled: busy || !!blocker, description: blocker ?? undefined,
                }))}
                onChange={setChannelId}
              />
            ) : <Text style={styles.empty}>{t('settings.logsSendNoChannels')}</Text>}
          </>
        )}
      </ScrollView>
      <View style={styles.footer}>
        <Button label={t('settings.logsSendAction')} icon="send" busy={busy} disabled={!chosen} onPress={() => void send()} />
      </View>
    </Sheet>
  );
}

const styles = StyleSheet.create({
  content: { paddingHorizontal: spacing.lg, paddingBottom: spacing.md, gap: spacing.sm },
  description: { fontFamily: fonts.regular, fontSize: fontSize.md, color: colors.textSecondary },
  label: { fontFamily: fonts.semibold, fontSize: fontSize.sm, color: colors.textSecondary, marginTop: spacing.sm },
  empty: { fontFamily: fonts.regular, fontSize: fontSize.md, color: colors.textMuted },
  footer: { paddingHorizontal: spacing.lg, paddingTop: spacing.sm },
});
