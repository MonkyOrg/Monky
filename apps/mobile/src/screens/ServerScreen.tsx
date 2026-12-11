import { useEffect, useLayoutEffect, useState } from 'react';
import { Pressable, SectionList, StyleSheet, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { Permission, type ChannelSummary } from '@monky/shared';
import { chatSoundChoices, resolveImageUrl, type ChatSoundMode } from '@monky/client-core';
import type { MobileSession } from '../app/monky';
import { monky } from '../app/monky';
import { ownAvatar, ownProfileEvents } from '../app/ownProfile';
import { chatSoundOverride, preferenceEvents, setChatSoundOverride } from '../app/preferences';
import { useBus } from '../app/useBus';
import { CallBar } from '../components/CallBar';
import { reportError } from '../components/feedback';
import { memberPresence, PresenceDot } from '../components/MemberPresence';
import { Sheet, SheetAction } from '../components/Sheet';
import { Avatar, Button, Icon, type IconName } from '../components/ui';
import { i18nEvents, t } from '../i18n';
import type { ScreenProps } from '../navigation';
import { colors, fontSize, fonts, radius, spacing, translucent } from '../theme';
import { sessionStatus } from './HomeScreen';

interface ChannelSection { key: string; title: string; data: ChannelSummary[] }

/** The channels this member can see, by category, in the order the desktop's sidebar shows them. */
function channelSections(session: MobileSession): ChannelSection[] {
  const { server } = session.stores;
  const details = server.serverDetails;
  if (!details) return [];
  const visible = (channel: ChannelSummary) => !channel.forumId && server.hasPermission(Permission.VIEW_CHANNEL, channel.id);
  const sections: ChannelSection[] = [];
  let loose: ChannelSection | null = null;
  for (const item of server.getChannelTreeRoot()) {
    if (item.kind === 'channel') {
      const channel = server.getChannel(item.id);
      if (!channel || !visible(channel)) continue;
      if (!loose) {
        loose = { key: `loose-${sections.length}`, title: '', data: [] };
        sections.push(loose);
      }
      loose.data.push(channel);
      continue;
    }
    loose = null;
    const category = details.categories?.find(entry => entry.id === item.id);
    const channels = details.channels.filter(channel => channel.categoryId === item.id && visible(channel));
    if (category && channels.length) sections.push({ key: category.id, title: category.name, data: channels });
  }
  return sections;
}

const CHANNEL_ICONS: Record<ChannelSummary['type'], IconName> = { TEXT: 'tag', VOICE: 'volume-up', FORUM: 'forum' };
const CHAT_SOUND_ICONS: Record<ChatSoundMode, IconName> = {
  inherit: 'settings-backup-restore', all: 'notifications-active', mentions: 'alternate-email', none: 'notifications-off',
};

export function ServerScreen({ navigation, route }: ScreenProps<'Server'>) {
  const session = monky.session(route.params.key);
  const [reconnecting, setReconnecting] = useState(false);
  const [serverMenu, setServerMenu] = useState(false);
  const [channelMenu, setChannelMenu] = useState<ChannelSummary | null>(null);
  const { bottom } = useSafeAreaInsets();
  useBus(preferenceEvents, ['changed']);
  useBus(monky.bus, ['sessions.changed', 'call.changed']);
  useBus(session?.bus, ['server.updated', 'server.roles_updated', 'participants.updated', 'participants.speaking_changed',
    'chat.unread_updated', 'chat.mentions_updated', 'user.updated']);
  useBus(session?.events, ['network.status']);
  useBus(i18nEvents, ['language.changed']);
  useBus(ownProfileEvents, ['changed']);

  useLayoutEffect(() => {
    navigation.setOptions({
      title: session?.stores.server.serverDetails?.name ?? '',
      headerRight: () => session ? (
        <View style={styles.headerActions}>
          <Pressable accessibilityRole="button" accessibilityLabel={t('server.members')} hitSlop={12}
            onPress={() => navigation.navigate('Members', { key: session.key })}>
            <Icon name="group" size={22} color={colors.textSecondary} />
          </Pressable>
          <Pressable accessibilityRole="button" accessibilityLabel={t('server.menu')} hitSlop={12} onPress={() => setServerMenu(true)}>
            <Icon name="more-vert" size={22} color={colors.textSecondary} />
          </Pressable>
        </View>
      ) : null,
    });
  });

  useEffect(() => {
    if (!session) navigation.goBack();
  }, [session, navigation]);
  if (!session) return null;

  const { server, chat, participants } = session.stores;
  const status = session.client.getStatus();
  const sections = channelSections(session);
  const inCallHere = monky.call?.session === session ? monky.call.channelId : null;
  const ownPresence = server.currentUser ? memberPresence(session, server.currentUser) : null;
  const serverId = server.serverDetails?.id;
  const joinVoice = (channelId: string) => {
    monky.joinVoice(session.key, channelId).catch((error: unknown) => reportError(error, t('call.joinFailed')));
  };
  const reconnect = () => {
    setReconnecting(true);
    // A failed attempt ends the session, and this screen goes back to the server list.
    monky.reconnect(session.address).catch((error: unknown) => reportError(error, t('server.offline'))).finally(() => setReconnecting(false));
  };

  return (
    <View style={styles.screen}>
      {status !== 'CONNECTED' ? (
        <View style={styles.banner}>
          <Text style={styles.bannerText}>{status === 'RECONNECTING' ? t('server.reconnecting') : sessionStatus(session).label}</Text>
          {status === 'DISCONNECTED' ? (
            <Button label={t('server.reconnect')} variant="secondary" busy={reconnecting} onPress={reconnect} />
          ) : null}
        </View>
      ) : null}
      <SectionList
        sections={sections}
        keyExtractor={channel => channel.id}
        contentContainerStyle={styles.list}
        stickySectionHeadersEnabled={false}
        ListEmptyComponent={<Text style={styles.empty}>{t('server.noChannels')}</Text>}
        renderSectionHeader={({ section }) => section.title ? <Text style={styles.category}>{section.title.toUpperCase()}</Text> : null}
        renderItem={({ item: channel }) => {
          const unread = chat.hasUnread(channel.id);
          const mention = chat.hasMention(channel.id);
          const inVoice = channel.type === 'VOICE' ? participants.getInVoiceChannel(channel.id) : [];
          return (
            <View>
              <Pressable
                accessibilityRole="button"
                accessibilityLabel={channel.name}
                accessibilityHint={channel.type === 'VOICE' && inCallHere !== channel.id ? t('server.joinVoiceHint') : t('server.channelMenuHint')}
                onLongPress={() => setChannelMenu(channel)}
                onPress={() => {
                  if (channel.type === 'TEXT') navigation.navigate('Chat', { key: session.key, channelId: channel.id });
                  else if (channel.type === 'FORUM') navigation.navigate('Forum', { key: session.key, channelId: channel.id });
                  else joinVoice(channel.id);
                }}
                style={({ pressed }) => [styles.channel, inCallHere === channel.id && styles.channelInCall, pressed && styles.channelPressed]}
              >
                <Icon name={CHANNEL_ICONS[channel.type]} size={20} color={unread || mention ? colors.textPrimary : colors.textMuted} />
                <View style={styles.channelText}>
                  <Text style={[styles.channelName, (unread || mention) && styles.channelUnread]} numberOfLines={1}>{channel.name}</Text>
                </View>
                {mention ? <View style={styles.mention}><Text style={styles.mentionText}>@</Text></View> : unread ? <View style={styles.unreadDot} /> : null}
                {channel.type === 'VOICE' ? (
                  <Pressable accessibilityRole="button" accessibilityLabel={t('server.voiceChat', { channel: channel.name })} hitSlop={8}
                    onPress={() => navigation.navigate('Chat', { key: session.key, channelId: channel.id })}
                    style={({ pressed }) => [styles.voiceChat, pressed && styles.channelPressed]}>
                    <Icon name="chat-bubble-outline" size={20} color={colors.textSecondary} />
                  </Pressable>
                ) : null}
              </Pressable>
              {inVoice.map(participant => (
                <View key={participant.user.sessionId ?? participant.user.id} style={styles.voiceMember}>
                  <Avatar name={participant.user.nickname} uri={resolveImageUrl(participant.user.avatarUrl, session.client.getHttpBaseUrl())} size={22} />
                  <Text style={[styles.voiceName, participant.isSpeaking && styles.voiceSpeaking]} numberOfLines={1}>
                    {participants.displayName(participant)}
                  </Text>
                  {participant.voiceState?.isMuted || participant.voiceState?.serverMuted ? <Icon name="mic-off" size={14} color={colors.textMuted} /> : null}
                  {participant.voiceState?.isDeafened || participant.voiceState?.serverDeafened ? <Icon name="headset-off" size={14} color={colors.textMuted} /> : null}
                </View>
              ))}
            </View>
          );
        }}
      />
      <CallBar onOpen={() => navigation.navigate('Call')} />
      <Sheet visible={serverMenu} onClose={() => setServerMenu(false)} title={server.serverDetails?.name}>
        <Text style={styles.sheetLabel}>{t('serverRail.notifications').toUpperCase()}</Text>
        {serverId ? chatSoundChoices('server').map(choice => (
          <SheetAction key={choice.mode} icon={CHAT_SOUND_ICONS[choice.mode]} label={choice.label}
            selected={chatSoundOverride('server', serverId) === choice.mode}
            onPress={() => setChatSoundOverride('server', serverId, choice.mode)} />
        )) : null}
      </Sheet>
      <Sheet visible={!!channelMenu} onClose={() => setChannelMenu(null)} title={channelMenu?.name}>
        <Text style={styles.sheetLabel}>{t('channelMenu.notifications').toUpperCase()}</Text>
        {channelMenu ? chatSoundChoices('channel').map(choice => (
          <SheetAction key={choice.mode} icon={CHAT_SOUND_ICONS[choice.mode]} label={choice.label}
            selected={chatSoundOverride('channel', channelMenu.id) === choice.mode}
            onPress={() => setChatSoundOverride('channel', channelMenu.id, choice.mode)} />
        )) : null}
      </Sheet>
      {server.currentUser && ownPresence ? (
        <View style={[styles.footer, { paddingBottom: spacing.md + bottom }]}>
          <Pressable accessibilityRole="button" accessibilityLabel={`${server.currentUser.nickname}, ${t('profile.edit')}`}
            onPress={() => navigation.navigate('Profile')} style={({ pressed }) => [styles.footerProfile, pressed && styles.channelPressed]}>
            <View>
              <Avatar name={server.currentUser.nickname} uri={resolveImageUrl(server.currentUser.avatarUrl, session.client.getHttpBaseUrl()) ?? ownAvatar()} size={32} />
              <View style={styles.footerDot}><PresenceDot presence={ownPresence} /></View>
            </View>
            <View style={styles.footerText}>
              <Text style={styles.footerName} numberOfLines={1}>{server.currentUser.nickname}</Text>
              <Text style={styles.footerStatus} numberOfLines={1}>{ownPresence.text}</Text>
            </View>
          </Pressable>
          <Pressable accessibilityRole="button" accessibilityLabel={t('server.leave')} hitSlop={10}
            onPress={() => { monky.disconnect(session.key); navigation.navigate('Home'); }}>
            <Icon name="logout" size={20} color={colors.textSecondary} />
          </Pressable>
        </View>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: colors.bgApp },
  banner: {
    flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: spacing.md, padding: spacing.md,
    backgroundColor: translucent(colors.warning, 15), borderBottomWidth: 1, borderBottomColor: colors.warning,
  },
  bannerText: { flex: 1, fontFamily: fonts.medium, fontSize: fontSize.md, color: colors.textPrimary },
  list: { paddingVertical: spacing.sm, paddingHorizontal: spacing.sm, flexGrow: 1 },
  empty: { fontFamily: fonts.regular, fontSize: fontSize.lg, color: colors.textSecondary, textAlign: 'center', marginTop: spacing.xl },
  category: {
    fontFamily: fonts.semibold, fontSize: fontSize.xs, color: colors.textMuted, letterSpacing: 0.5,
    paddingHorizontal: spacing.sm, paddingTop: spacing.lg, paddingBottom: spacing.xs,
  },
  channel: { flexDirection: 'row', alignItems: 'center', gap: spacing.sm, minHeight: 44, paddingHorizontal: spacing.sm, borderRadius: radius.md },
  channelPressed: { backgroundColor: colors.bgCardHover },
  channelInCall: { backgroundColor: translucent(colors.success, 15) },
  channelText: { flex: 1 },
  channelName: { fontFamily: fonts.medium, fontSize: fontSize.lg, color: colors.textSecondary },
  channelUnread: { fontFamily: fonts.semibold, color: colors.textPrimary },
  voiceChat: { width: 36, height: 36, borderRadius: radius.full, alignItems: 'center', justifyContent: 'center' },
  unreadDot: { width: 8, height: 8, borderRadius: radius.full, backgroundColor: colors.textPrimary },
  mention: { minWidth: 20, height: 20, borderRadius: radius.full, backgroundColor: colors.danger, alignItems: 'center', justifyContent: 'center' },
  mentionText: { fontFamily: fonts.bold, fontSize: fontSize.xs, color: colors.textPrimary },
  voiceMember: { flexDirection: 'row', alignItems: 'center', gap: spacing.sm, paddingLeft: 40, paddingRight: spacing.sm, minHeight: 32 },
  voiceName: { flex: 1, fontFamily: fonts.regular, fontSize: fontSize.md, color: colors.textSecondary },
  voiceSpeaking: { color: colors.success },
  headerActions: { flexDirection: 'row', alignItems: 'center', gap: spacing.lg },
  sheetLabel: {
    fontFamily: fonts.semibold, fontSize: fontSize.xs, color: colors.textMuted, letterSpacing: 0.5,
    paddingHorizontal: spacing.lg, paddingTop: spacing.sm, paddingBottom: spacing.xs,
  },
  footer: {
    flexDirection: 'row', alignItems: 'center', gap: spacing.sm, padding: spacing.md,
    backgroundColor: colors.bgSidebar, borderTopWidth: 1, borderTopColor: colors.borderColor,
  },
  footerProfile: { flex: 1, flexDirection: 'row', alignItems: 'center', gap: spacing.sm, borderRadius: radius.md, padding: 2 },
  footerDot: { position: 'absolute', right: -2, bottom: -2, padding: 2, borderRadius: radius.full, backgroundColor: colors.bgSidebar },
  footerText: { flex: 1 },
  footerName: { fontFamily: fonts.semibold, fontSize: fontSize.lg, color: colors.textPrimary },
  footerStatus: { fontFamily: fonts.regular, fontSize: fontSize.sm, color: colors.textSecondary },
});
