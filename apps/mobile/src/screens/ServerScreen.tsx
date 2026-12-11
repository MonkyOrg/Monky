import { useEffect, useLayoutEffect, useState } from 'react';
import { Pressable, SectionList, StyleSheet, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { MessageType, Permission, type ChannelCategory, type ChannelSummary, type ClientMessageArgs } from '@monky/shared';
import {
  afkChannelIdOf, canOpenServerAudit, canOpenServerSettings, categoryOrderRequest, categorySiblings, channelOrderRequests, channelSiblings,
  chatSoundChoices, deleteChannelPrompt, resolveImageUrl, showsRecentSounds, type ChatSoundMode,
} from '@monky/client-core';
import type { MobileSession } from '../app/monky';
import { monky } from '../app/monky';
import { ownAvatar, ownProfileEvents } from '../app/ownProfile';
import { chatSoundOverride, preferenceEvents, setChatSoundOverride } from '../app/preferences';
import { bindSession, confirmAction } from '../app/serverAdmin';
import { useBus } from '../app/useBus';
import { CallBar } from '../components/CallBar';
import { CommunityStrip } from '../components/community/CommunityStrip';
import { reportError } from '../components/feedback';
import { memberPresence, PresenceDot } from '../components/MemberPresence';
import { MemberSheet } from '../components/MemberSheet';
import { Sheet, SheetAction } from '../components/Sheet';
import { Avatar, Button, Icon, type IconName } from '../components/ui';
import { i18nEvents, t } from '../i18n';
import type { ScreenProps } from '../navigation';
import { colors, fontSize, fonts, radius, spacing, translucent } from '../theme';
import { sessionStatus } from './HomeScreen';

interface ChannelSection { key: string; title: string; category: ChannelCategory | null; data: ChannelSummary[] }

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
        loose = { key: `loose-${sections.length}`, title: '', category: null, data: [] };
        sections.push(loose);
      }
      loose.data.push(channel);
      continue;
    }
    loose = null;
    const category = details.categories?.find(entry => entry.id === item.id);
    const channels = details.channels.filter(channel => channel.categoryId === item.id && visible(channel));
    // Whoever arranges the channels also sees the empty categories, to fill them.
    if (category && (channels.length || server.hasPermission(Permission.MANAGE_CHANNELS))) {
      sections.push({ key: category.id, title: category.name, category, data: channels });
    }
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
  const [movingChannel, setMovingChannel] = useState(false);
  const [categoryMenu, setCategoryMenu] = useState<ChannelCategory | null>(null);
  const [memberCard, setMemberCard] = useState<string | null>(null);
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
  const managesChannels = server.hasPermission(Permission.MANAGE_CHANNELS);
  const closeChannelMenu = () => {
    setChannelMenu(null);
    setMovingChannel(false);
  };
  /** Sends the steps of a move one after the other, as the desktop's menu does; a refusal is explained. */
  const runOrder = (requests: ClientMessageArgs[] | null, failure: string) => {
    if (!requests) return;
    const binding = bindSession(session);
    void (async () => {
      for (const request of requests) await session.client.sendRequest(...request);
    })().catch((error: unknown) => { if (!binding.failure()) reportError(error, failure); });
  };
  const moveChannel = (channel: ChannelSummary, delta: -1 | 1) => {
    const { categoryId, siblings, index } = channelSiblings(server, channel.id);
    runOrder(channelOrderRequests(server, categoryId, channel.id, siblings[index + delta] ?? null, delta > 0), t('main.channelReorderFailed'));
    closeChannelMenu();
  };
  const moveCategory = (category: ChannelCategory, delta: -1 | 1) => {
    const { siblings, index } = categorySiblings(server, category.id);
    const neighbor = siblings[index + delta];
    if (neighbor) {
      const request = categoryOrderRequest(server, category.id, neighbor, delta > 0);
      runOrder(request ? [request] : null, t('categories.error'));
    }
    setCategoryMenu(null);
  };
  const deleteChannel = async (channel: ChannelSummary) => {
    closeChannelMenu();
    const prompt = deleteChannelPrompt(channel);
    const confirmed = await confirmAction({
      title: t(prompt.title), message: t(prompt.message, { name: channel.name }), confirm: t('main.delete'), destructive: true,
    });
    // The question may outlive the server it was about.
    if (confirmed && monky.session(session.key) === session) runOrder([[MessageType.CHANNEL_DELETE, { channelId: channel.id }]], t('main.deleteChannelFailed'));
  };
  const deleteCategory = async (category: ChannelCategory) => {
    setCategoryMenu(null);
    const confirmed = await confirmAction({
      title: t('categories.delete'), message: t('categories.deleteConfirm'), confirm: t('categories.delete'), destructive: true,
    });
    if (confirmed && monky.session(session.key) === session) runOrder([[MessageType.CATEGORY_DELETE, { categoryId: category.id }]], t('categories.error'));
  };
  const openFromMenu = (open: () => void) => {
    setServerMenu(false);
    closeChannelMenu();
    setCategoryMenu(null);
    open();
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
        ListHeaderComponent={<CommunityStrip session={session} onOpenList={tab => navigation.navigate('Community', { key: session.key, tab })}
          onOpenItem={item => {
            if (item.event) navigation.navigate('Event', { key: session.key, eventId: item.event.id });
            else {
              const live = item.action ? { kind: 'action' as const, id: item.action.id } : item.poll ? { kind: 'poll' as const, id: item.poll.id }
                : item.form ? { kind: 'form' as const, id: item.form.id } : null;
              if (live) navigation.navigate('LiveItem', { key: session.key, ...live });
            }
          }} />}
        renderSectionHeader={({ section }) => {
          const category = section.category;
          if (!category) return null;
          return (
            <Pressable disabled={!managesChannels} accessibilityRole={managesChannels ? 'button' : 'header'} accessibilityLabel={category.name}
              accessibilityHint={managesChannels ? t('server.categoryMenuHint') : undefined} onLongPress={() => setCategoryMenu(category)}
              style={({ pressed }) => [styles.categoryRow, pressed && styles.channelPressed]}>
              <Text style={styles.category}>{category.name.toUpperCase()}</Text>
              {managesChannels && !section.data.length ? <Text style={styles.categoryEmpty}>{t('server.emptyCategory')}</Text> : null}
            </Pressable>
          );
        }}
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
                <Pressable key={participant.user.sessionId ?? participant.user.id} accessibilityRole="button"
                  accessibilityLabel={participants.displayName(participant)} accessibilityHint={t('members.actionsHint')}
                  onPress={() => setMemberCard(participant.user.id)}
                  style={({ pressed }) => [styles.voiceMember, pressed && styles.channelPressed]}>
                  <Avatar name={participant.user.nickname} uri={resolveImageUrl(participant.user.avatarUrl, session.client.getHttpBaseUrl())} size={22} />
                  <Text style={[styles.voiceName, participant.isSpeaking && styles.voiceSpeaking]} numberOfLines={1}>
                    {participants.displayName(participant)}
                  </Text>
                  {participant.voiceState?.isMuted || participant.voiceState?.serverMuted ? <Icon name="mic-off" size={14} color={colors.textMuted} /> : null}
                  {participant.voiceState?.isDeafened || participant.voiceState?.serverDeafened ? <Icon name="headset-off" size={14} color={colors.textMuted} /> : null}
                </Pressable>
              ))}
            </View>
          );
        }}
      />
      <CallBar onOpen={() => navigation.navigate('Call')} onSoundboard={key => navigation.navigate('Soundboard', { key })} />
      <Sheet visible={serverMenu} onClose={() => setServerMenu(false)} title={server.serverDetails?.name}>
        <SheetAction icon="person-add" label={t('invite.title')} onPress={() => openFromMenu(() => navigation.navigate('Invite', { key: session.key }))} />
        <SheetAction icon="event" label={t('community.eventsAndLiveActions')}
          onPress={() => openFromMenu(() => navigation.navigate('Community', { key: session.key }))} />
        <SheetAction icon="smart-toy" label={t('server.bots')} onPress={() => openFromMenu(() => navigation.navigate('Bots', { key: session.key }))} />
        <SheetAction icon="library-music" label={t('main.openSoundboard')}
          onPress={() => openFromMenu(() => navigation.navigate('Soundboard', { key: session.key }))} />
        {showsRecentSounds(server.serverDetails) ? (
          <SheetAction icon="history" label={t('recentSounds.title')}
            onPress={() => openFromMenu(() => navigation.navigate('RecentSounds', { key: session.key }))} />
        ) : null}
        {canOpenServerSettings(server) ? (
          <SheetAction icon="settings" label={t('serverSettings.title')}
            onPress={() => openFromMenu(() => navigation.navigate('ServerSettings', { key: session.key }))} />
        ) : null}
        {canOpenServerAudit(server, status === 'CONNECTED') ? (
          <SheetAction icon="policy" label={t('serverAudit.title')} onPress={() => openFromMenu(() => navigation.navigate('ServerAudit', { key: session.key }))} />
        ) : null}
        {managesChannels ? (
          <>
            <SheetAction icon="add" label={t('channelModal.title')}
              onPress={() => openFromMenu(() => navigation.navigate('ChannelForm', { key: session.key, kind: 'channel' }))} />
            <SheetAction icon="create-new-folder" label={t('categories.create')}
              onPress={() => openFromMenu(() => navigation.navigate('ChannelForm', { key: session.key, kind: 'category' }))} />
          </>
        ) : null}
        <Text style={styles.sheetLabel}>{t('serverRail.notifications').toUpperCase()}</Text>
        {serverId ? chatSoundChoices('server').map(choice => (
          <SheetAction key={choice.mode} icon={CHAT_SOUND_ICONS[choice.mode]} label={choice.label}
            selected={chatSoundOverride('server', serverId) === choice.mode}
            onPress={() => setChatSoundOverride('server', serverId, choice.mode)} />
        )) : null}
      </Sheet>
      <Sheet visible={!!channelMenu} onClose={closeChannelMenu} title={movingChannel ? t('categories.moveTo') : channelMenu?.name}>
        {channelMenu && movingChannel ? (
          <>
            <SheetAction icon="arrow-back" label={t('common.back')} onPress={() => setMovingChannel(false)} />
            {[{ id: null, name: t('categories.uncategorized') }, ...(server.serverDetails?.categories ?? [])].map(category => (
              <SheetAction key={category.id ?? 'none'} icon="folder" label={category.name}
                selected={(channelMenu.categoryId ?? null) === category.id}
                onPress={() => {
                  if ((channelMenu.categoryId ?? null) !== category.id) {
                    runOrder(channelOrderRequests(server, category.id, channelMenu.id, null, true), t('main.channelReorderFailed'));
                  }
                  closeChannelMenu();
                }} />
            ))}
          </>
        ) : channelMenu ? (
          <>
            {channelMenu.type !== 'FORUM' ? (
              <>
                <Text style={styles.sheetLabel}>{t('channelMenu.notifications').toUpperCase()}</Text>
                {chatSoundChoices('channel').map(choice => (
                  <SheetAction key={choice.mode} icon={CHAT_SOUND_ICONS[choice.mode]} label={choice.label}
                    selected={chatSoundOverride('channel', channelMenu.id) === choice.mode}
                    onPress={() => setChatSoundOverride('channel', channelMenu.id, choice.mode)} />
                ))}
              </>
            ) : null}
            {managesChannels ? (() => {
              const { siblings, index } = channelSiblings(server, channelMenu.id);
              return (
                <>
                  <Text style={styles.sheetLabel}>{t('server.manageChannel').toUpperCase()}</Text>
                  <SheetAction icon="settings" label={t('main.editChannel')}
                    onPress={() => openFromMenu(() => navigation.navigate('ChannelForm', { key: session.key, kind: 'channel', id: channelMenu.id }))} />
                  <SheetAction icon="drive-file-move" label={t('categories.moveTo')} onPress={() => setMovingChannel(true)} />
                  <SheetAction icon="arrow-upward" label={t('categories.moveUp')} disabledReason={index <= 0 ? t('server.alreadyFirst') : undefined}
                    onPress={() => moveChannel(channelMenu, -1)} />
                  <SheetAction icon="arrow-downward" label={t('categories.moveDown')}
                    disabledReason={index < 0 || index >= siblings.length - 1 ? t('server.alreadyLast') : undefined}
                    onPress={() => moveChannel(channelMenu, 1)} />
                  {channelMenu.id === afkChannelIdOf(server.serverDetails) ? (
                    <SheetAction icon="delete" label={t('main.deleteChannel')} disabledReason={t('afk.deleteDisabled')} onPress={() => undefined} />
                  ) : (
                    <SheetAction icon="delete" danger label={t('main.deleteChannel')} onPress={() => void deleteChannel(channelMenu)} />
                  )}
                </>
              );
            })() : null}
          </>
        ) : null}
      </Sheet>
      <Sheet visible={!!categoryMenu} onClose={() => setCategoryMenu(null)} title={categoryMenu?.name}>
        {categoryMenu ? (() => {
          const { siblings, index } = categorySiblings(server, categoryMenu.id);
          return (
            <>
              <SheetAction icon="add" label={t('categories.addChannel')}
                onPress={() => openFromMenu(() => navigation.navigate('ChannelForm', { key: session.key, kind: 'channel', categoryId: categoryMenu.id }))} />
              <SheetAction icon="settings" label={t('categories.edit')}
                onPress={() => openFromMenu(() => navigation.navigate('ChannelForm', { key: session.key, kind: 'category', id: categoryMenu.id }))} />
              <SheetAction icon="arrow-upward" label={t('categories.moveUp')} disabledReason={index <= 0 ? t('server.alreadyFirst') : undefined}
                onPress={() => moveCategory(categoryMenu, -1)} />
              <SheetAction icon="arrow-downward" label={t('categories.moveDown')}
                disabledReason={index < 0 || index === siblings.length - 1 ? t('server.alreadyLast') : undefined}
                onPress={() => moveCategory(categoryMenu, 1)} />
              <SheetAction icon="delete" danger label={t('categories.delete')} onPress={() => void deleteCategory(categoryMenu)} />
            </>
          );
        })() : null}
      </Sheet>
      <MemberSheet session={session}
        member={memberCard ? server.getAllMembersInDisplayOrder().find(member => member.id === memberCard) ?? null : null}
        onClose={() => setMemberCard(null)} onMessage={peer => navigation.navigate('Dm', { peer })}
        onEditProfile={() => navigation.navigate('Profile')}
        onBotSettings={botId => navigation.navigate('BotSettings', { key: session.key, botId })} />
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
  categoryRow: { paddingHorizontal: spacing.sm, paddingTop: spacing.lg, paddingBottom: spacing.xs, borderRadius: radius.md },
  category: { fontFamily: fonts.semibold, fontSize: fontSize.xs, color: colors.textMuted, letterSpacing: 0.5 },
  categoryEmpty: { fontFamily: fonts.regular, fontSize: fontSize.sm, color: colors.textMuted, paddingTop: spacing.xs },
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
  voiceMember: { flexDirection: 'row', alignItems: 'center', gap: spacing.sm, paddingLeft: 40, paddingRight: spacing.sm, minHeight: 32, borderRadius: radius.md },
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
