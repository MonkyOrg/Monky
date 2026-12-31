import * as Clipboard from 'expo-clipboard';
import { useRef, useState } from 'react';
import { ActivityIndicator, Image, ImageBackground, Pressable, SectionList, StyleSheet, Text, View } from 'react-native';
import { MessageType, Permission, type ChannelCategory, type ChannelSummary, type ClientMessageArgs } from '@monky/shared';
import {
  activityIconSrc, afkChannelIdOf, canOpenServerAudit, canOpenServerMonitor, canOpenServerSettings, categoryOrderRequest, categorySiblings, channelOrderRequests, channelSiblings,
  chatSoundChoices, deleteChannelPrompt, markChannelsRead, participantConnectionIndicators, resolveImageUrl, showsRecentSounds, voiceUserLimitOf, type ChatSoundMode, type ParticipantViewModel,
} from '@monky/client-core';
import { serverLink, useCommunity } from '../../app/community';
import type { MobileSession } from '../../app/monky';
import { monky } from '../../app/monky';
import { chatSoundOverride, preferenceEvents, setChatSoundOverride } from '../../app/preferences';
import { bindSession, confirmAction } from '../../app/serverAdmin';
import { useBus } from '../../app/useBus';
import { i18nEvents, t } from '../../i18n';
import type { ScreenProps } from '../../navigation';
import { colors, fontSize, fonts, radius, spacing, translucent } from '../../theme';
import { CommunityStrip } from '../community/CommunityStrip';
import { sessionStatus } from './sessionStatus';
import { reportError, reportSuccess } from '../feedback';
import { CallClock } from '../CallClock';
import { AudioMuteIcons, StateIcon } from '../AudioState';
import { memberPresence, PresenceTag } from '../MemberPresence';
import { MemberSheet } from '../MemberSheet';
import { Menu, MenuDivider, MenuItem, measureAnchor, type AnchorRect, type ViewHandle } from '../Menu';
import { Avatar, Button, Icon, ServerIcon, type IconName } from '../ui';

/** What the web shows beside someone in a room: their link to the call, mute, screen, camera and game. */
function VoiceState({ participant, sfu, own, afkChannelId }: {
  participant: ParticipantViewModel; sfu: boolean; own: boolean; afkChannelId: string | null;
}) {
  const { voiceState: voice, user } = participant;
  const link = participantConnectionIndicators(participant, sfu, own);
  const playing = user.activity ? t('main.playingGame', { game: user.activity.name }) : '';
  const art = user.activity ? activityIconSrc(user.activity.iconBase64) : null;
  return (
    <>
      {link.isPeerFailed ? <StateIcon name="link-off" label={t(sfu ? 'main.sfuConnectionFailed' : 'main.peerConnectionFailed')} color={colors.danger} /> : null}
      {link.isConnecting ? <StateIcon name="sync" label={t(sfu ? 'main.sfuConnecting' : 'main.peerConnecting')} color={colors.textMuted} /> : null}
      {link.isRelayed ? <StateIcon name="swap-horiz" label={t('main.peerRelayed')} color={colors.accentPrimary} /> : null}
      {voice ? <AudioMuteIcons state={voice} afkChannelId={afkChannelId} /> : null}
      {voice?.isScreenSharing ? <Text style={styles.live} accessibilityLabel={t('main.sharingScreen')}>{t('main.liveBadge')}</Text> : null}
      {voice?.isCameraOn ? <StateIcon name="videocam" label={t('main.cameraOn')} color={colors.accentPrimary} /> : null}
      {!playing ? null : art ? <Image source={{ uri: art }} style={styles.activityArt} accessibilityLabel={playing} />
        : <StateIcon name="sports-esports" size={18} label={playing} color={colors.accentPrimary} />}
    </>
  );
}

interface ChannelSection { key: string; category: ChannelCategory | null; data: ChannelSummary[] }

/** The channels this member can see, by category, in the order the web's sidebar shows them. */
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
        loose = { key: `loose-${sections.length}`, category: null, data: [] };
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
      sections.push({ key: category.id, category, data: channels });
    }
  }
  return sections;
}

const CHANNEL_ICONS: Record<ChannelSummary['type'], IconName> = { TEXT: 'tag', VOICE: 'volume-up', FORUM: 'forum' };
const CHAT_SOUND_ICONS: Record<ChatSoundMode, IconName> = {
  inherit: 'settings-backup-restore', all: 'notifications-active', mentions: 'alternate-email', none: 'notifications-off',
};

type MenuTarget =
  | { kind: 'server'; sub?: 'notifications' }
  | { kind: 'channel'; channel: ChannelSummary; sub?: 'notifications' | 'move' }
  | { kind: 'category'; category: ChannelCategory };

/** How many are in a voice room against its limit, as the web writes it: "02 | 05". */
function UserLimit({ count, limit }: { count: number; limit: number }) {
  const pad = (value: number) => String(value).padStart(2, '0');
  const over = count > limit;
  return (
    <View style={styles.limit} accessible accessibilityRole="image"
      accessibilityLabel={t(over ? 'main.voiceUserLimitExceeded' : 'main.voiceUserLimit', { count, limit })}>
      <Text style={[styles.limitCount, over && styles.limitOver]}>{pad(count)}</Text>
      <Text style={styles.limitMax}>{pad(limit)}</Text>
    </View>
  );
}

/**
 * A server's column, as the web draws it on a phone: the server's name opening its menu, events and
 * live actions, the categories (folded with a tap) and their channels, each with its ⋮ menu, and who
 * is in each voice room.
 */
export function ServerPanel({ session, navigation, bottomInset }: {
  session: MobileSession;
  navigation: ScreenProps<'Home'>['navigation'];
  /** What the floating card covers at the end of the list. */
  bottomInset: number;
}) {
  const [menu, setMenu] = useState<{ target: MenuTarget; anchor: AnchorRect | null } | null>(null);
  const [memberCard, setMemberCard] = useState<string | null>(null);
  const [reconnecting, setReconnecting] = useState(false);
  /** The voice room being joined: its row spins until the call is in or failed. */
  const [joining, setJoining] = useState<string | null>(null);
  const [, setFolds] = useState(0);
  const header = useRef<ViewHandle>(null);
  const menuButtons = useRef(new Map<string, ViewHandle>());
  useBus(preferenceEvents, ['changed']);
  useBus(monky.bus, ['sessions.changed', 'call.changed']);
  useBus(session.bus, ['server.updated', 'server.roles_updated', 'participants.updated', 'participants.speaking_changed',
    'chat.unread_updated', 'chat.mentions_updated', 'user.updated', 'channel.selected']);
  const community = useCommunity(session);
  useBus(session.events, ['network.status']);
  useBus(i18nEvents, ['language.changed']);

  const { server, chat, participants } = session.stores;
  const status = session.client.getStatus();
  const details = server.serverDetails;
  const sections = channelSections(session);
  const inCallHere = monky.call?.session === session ? monky.call.channelId : null;
  const managesChannels = server.hasPermission(Permission.MANAGE_CHANNELS);
  const icon = details?.iconUrl ? resolveImageUrl(details.iconUrl, session.client.getHttpBaseUrl()) : null;
  const name = details?.name ?? '';
  const bannerUrl = resolveImageUrl(community?.settings.bannerUrl, session.client.getHttpBaseUrl());

  const openMenu = (target: MenuTarget, from: ViewHandle | null | undefined) => measureAnchor(from, anchor => setMenu({ target, anchor }));
  const closeMenu = () => setMenu(current => current && { ...current, anchor: null });
  const showSub = (target: MenuTarget) => setMenu(current => current && { target, anchor: current.anchor });
  const fromMenu = (open: () => void) => {
    closeMenu();
    open();
  };
  /** Sends the steps of a move one after the other, as the web's menu does; a refusal is explained. */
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
    closeMenu();
  };
  const moveCategory = (category: ChannelCategory, delta: -1 | 1) => {
    const { siblings, index } = categorySiblings(server, category.id);
    const neighbor = siblings[index + delta];
    if (neighbor) {
      const request = categoryOrderRequest(server, category.id, neighbor, delta > 0);
      runOrder(request ? [request] : null, t('categories.error'));
    }
    closeMenu();
  };
  const deleteChannel = async (channel: ChannelSummary) => {
    closeMenu();
    const prompt = deleteChannelPrompt(channel);
    const confirmed = await confirmAction({
      title: t(prompt.title), message: t(prompt.message, { name: channel.name }), confirm: t('main.delete'), destructive: true,
    });
    // The question may outlive the server it was about.
    if (confirmed && monky.session(session.key) === session) runOrder([[MessageType.CHANNEL_DELETE, { channelId: channel.id }]], t('main.deleteChannelFailed'));
  };
  const deleteCategory = async (category: ChannelCategory) => {
    closeMenu();
    const confirmed = await confirmAction({
      title: t('categories.delete'), message: t('categories.deleteConfirm'), confirm: t('categories.delete'), destructive: true,
    });
    if (confirmed && monky.session(session.key) === session) runOrder([[MessageType.CATEGORY_DELETE, { categoryId: category.id }]], t('categories.error'));
  };
  const markRead = (channelIds: readonly string[]) => {
    markChannelsRead({ chat, client: session.client }, channelIds);
    closeMenu();
  };
  const copyLink = (channel: ChannelSummary) => {
    closeMenu();
    Clipboard.setStringAsync(serverLink(session, { channelId: channel.id }))
      .then(() => reportSuccess(t('channelMenu.linkCopied')), (error: unknown) => reportError(error, t('channelMenu.linkCopyFailed')));
  };
  /**
   * A tap on a voice room joins it and opens the call, as the desktop shows its stage; the room
   * shows a spinner while the join happens (#48). A tap on the room of the call opens it again.
   */
  const joinVoice = (channelId: string) => {
    const call = monky.call;
    if (call?.session === session && call.channelId === channelId && !call.isEnded) {
      navigation.navigate('Call');
      return;
    }
    if (joining) return;
    setJoining(channelId);
    monky.joinVoice(session.key, channelId).then(() => {
      const joined = monky.call;
      if (joined?.session === session && joined.channelId === channelId && !joined.isEnded && navigation.isFocused()) navigation.navigate('Call');
    }, (error: unknown) => reportError(error, t('call.joinFailed'))).finally(() => setJoining(current => current === channelId ? null : current));
  };
  const openChannel = (channel: ChannelSummary) => {
    if (channel.type === 'TEXT') navigation.navigate('Chat', { key: session.key, channelId: channel.id });
    else if (channel.type === 'FORUM') navigation.navigate('Forum', { key: session.key, channelId: channel.id });
    else joinVoice(channel.id);
  };
  const reconnect = () => {
    setReconnecting(true);
    monky.reconnect(session.address).catch((error: unknown) => reportError(error, t('server.offline'))).finally(() => setReconnecting(false));
  };
  const unreadIn = (channels: readonly ChannelSummary[]) => channels.filter(channel => chat.hasUnread(channel.id) || chat.hasMention(channel.id))
    .map(channel => channel.id);

  const renderMenu = (target: MenuTarget) => {
    if (target.kind === 'server') {
      const serverId = details?.id;
      if (target.sub === 'notifications' && serverId) {
        return (
          <>
            <MenuItem icon="arrow-back" label={t('serverRail.notifications')} onPress={() => showSub({ kind: 'server' })} />
            <MenuDivider />
            {chatSoundChoices('server').map(choice => (
              <MenuItem key={choice.mode} icon={CHAT_SOUND_ICONS[choice.mode]} label={choice.label}
                selected={chatSoundOverride('server', serverId) === choice.mode}
                onPress={() => { setChatSoundOverride('server', serverId, choice.mode); closeMenu(); }} />
            ))}
          </>
        );
      }
      return (
        <>
          {canOpenServerSettings(server) ? (
            <MenuItem icon="settings" label={t('serverSettings.title')} onPress={() => fromMenu(() => navigation.navigate('ServerSettings', { key: session.key }))} />
          ) : null}
          {canOpenServerMonitor(server, status === 'CONNECTED') ? (
            <MenuItem icon="monitor-heart" label={t('serverMonitor.title')} onPress={() => fromMenu(() => navigation.navigate('ServerMonitor', { key: session.key }))} />
          ) : null}
          {canOpenServerAudit(server, status === 'CONNECTED') ? (
            <MenuItem icon="policy" label={t('serverAudit.title')} onPress={() => fromMenu(() => navigation.navigate('ServerAudit', { key: session.key }))} />
          ) : null}
          {showsRecentSounds(details) ? (
            <MenuItem icon="history" label={t('recentSounds.title')} onPress={() => fromMenu(() => navigation.navigate('RecentSounds', { key: session.key }))} />
          ) : null}
          {serverId ? <MenuItem icon="notifications" label={t('serverRail.notifications')} submenu onPress={() => showSub({ kind: 'server', sub: 'notifications' })} /> : null}
          <MenuItem icon="person-add" label={t('invite.title')} onPress={() => fromMenu(() => navigation.navigate('Invite', { key: session.key }))} />
          <MenuItem icon="group" label={t('server.members')} onPress={() => fromMenu(() => navigation.navigate('Members', { key: session.key }))} />
          <MenuDivider />
          <MenuItem icon="event" label={t('community.events')}
            onPress={() => fromMenu(() => navigation.navigate('Community', { key: session.key }))} />
          <MenuItem icon="smart-toy" label={t('server.bots')} onPress={() => fromMenu(() => navigation.navigate('Bots', { key: session.key }))} />
          <MenuItem icon="library-music" label={t('main.openSoundboard')} onPress={() => fromMenu(() => navigation.navigate('Soundboard', { key: session.key }))} />
          {managesChannels ? (
            <>
              <MenuItem icon="add" label={t('channelModal.title')}
                onPress={() => fromMenu(() => navigation.navigate('ChannelForm', { key: session.key, kind: 'channel' }))} />
              <MenuItem icon="create-new-folder" label={t('categories.create')}
                onPress={() => fromMenu(() => navigation.navigate('ChannelForm', { key: session.key, kind: 'category' }))} />
            </>
          ) : null}
        </>
      );
    }
    if (target.kind === 'category') {
      const { category } = target;
      const { siblings, index } = categorySiblings(server, category.id);
      const inCategory = (details?.channels ?? []).filter(channel => channel.categoryId === category.id);
      const unread = unreadIn(inCategory);
      return (
        <>
          <MenuItem icon="mark-chat-read" label={t('categories.markAsRead')} disabledReason={unread.length ? undefined : t('server.allRead')}
            onPress={() => markRead(unread)} />
          {managesChannels ? (
            <>
              <MenuItem icon="add" label={t('categories.addChannel')}
                onPress={() => fromMenu(() => navigation.navigate('ChannelForm', { key: session.key, kind: 'channel', categoryId: category.id }))} />
              <MenuItem icon="settings" label={t('categories.edit')}
                onPress={() => fromMenu(() => navigation.navigate('ChannelForm', { key: session.key, kind: 'category', id: category.id }))} />
              <MenuItem icon="arrow-upward" label={t('categories.moveUp')} disabledReason={index <= 0 ? t('server.alreadyFirst') : undefined}
                onPress={() => moveCategory(category, -1)} />
              <MenuItem icon="arrow-downward" label={t('categories.moveDown')}
                disabledReason={index < 0 || index === siblings.length - 1 ? t('server.alreadyLast') : undefined}
                onPress={() => moveCategory(category, 1)} />
              <MenuItem icon="delete" danger label={t('categories.delete')} onPress={() => void deleteCategory(category)} />
            </>
          ) : null}
        </>
      );
    }
    const { channel } = target;
    if (target.sub === 'notifications') {
      return (
        <>
          <MenuItem icon="arrow-back" label={t('channelMenu.notifications')} onPress={() => showSub({ kind: 'channel', channel })} />
          <MenuDivider />
          {chatSoundChoices('channel').map(choice => (
            <MenuItem key={choice.mode} icon={CHAT_SOUND_ICONS[choice.mode]} label={choice.label}
              selected={chatSoundOverride('channel', channel.id) === choice.mode}
              onPress={() => { setChatSoundOverride('channel', channel.id, choice.mode); closeMenu(); }} />
          ))}
        </>
      );
    }
    if (target.sub === 'move') {
      return (
        <>
          <MenuItem icon="arrow-back" label={t('categories.moveTo')} onPress={() => showSub({ kind: 'channel', channel })} />
          <MenuDivider />
          {[{ id: null, name: t('categories.uncategorized') }, ...(details?.categories ?? [])].map(category => (
            <MenuItem key={category.id ?? 'none'} icon="folder" label={category.name} selected={(channel.categoryId ?? null) === category.id}
              onPress={() => {
                if ((channel.categoryId ?? null) !== category.id) {
                  runOrder(channelOrderRequests(server, category.id, channel.id, null, true), t('main.channelReorderFailed'));
                }
                closeMenu();
              }} />
          ))}
        </>
      );
    }
    const { siblings, index } = channelSiblings(server, channel.id);
    const unread = chat.hasUnread(channel.id) || chat.hasMention(channel.id);
    return (
      <>
        <MenuItem icon="mark-chat-read" label={t('channelMenu.markAsRead')} disabledReason={unread ? undefined : t('server.allRead')}
          onPress={() => markRead([channel.id])} />
        {channel.type !== 'FORUM' ? (
          <MenuItem icon="notifications" label={t('channelMenu.notifications')} submenu onPress={() => showSub({ kind: 'channel', channel, sub: 'notifications' })} />
        ) : null}
        <MenuItem icon="link" label={t('channelMenu.copyLink')} onPress={() => copyLink(channel)} />
        {managesChannels ? (
          <>
            <MenuItem icon="drive-file-move" label={t('categories.moveTo')} submenu onPress={() => showSub({ kind: 'channel', channel, sub: 'move' })} />
            <MenuItem icon="arrow-upward" label={t('categories.moveUp')} disabledReason={index <= 0 ? t('server.alreadyFirst') : undefined}
              onPress={() => moveChannel(channel, -1)} />
            <MenuItem icon="arrow-downward" label={t('categories.moveDown')}
              disabledReason={index < 0 || index >= siblings.length - 1 ? t('server.alreadyLast') : undefined}
              onPress={() => moveChannel(channel, 1)} />
            <MenuItem icon="settings" label={t('main.editChannel')}
              onPress={() => fromMenu(() => navigation.navigate('ChannelForm', { key: session.key, kind: 'channel', id: channel.id }))} />
            {channel.id === afkChannelIdOf(details) ? (
              <MenuItem icon="delete" label={t('main.deleteChannel')} disabledReason={t('afk.deleteDisabled')} onPress={() => undefined} />
            ) : (
              <MenuItem icon="delete" danger label={t('main.deleteChannel')} onPress={() => void deleteChannel(channel)} />
            )}
          </>
        ) : null}
      </>
    );
  };

  const toggleTone = bannerUrl ? styles.onBanner : null;

  return (
    <View style={styles.panel}>
      <ImageBackground source={bannerUrl ? { uri: bannerUrl } : undefined} resizeMode="cover" style={styles.header}>
        {bannerUrl ? <View pointerEvents="none" style={styles.bannerShade} /> : null}
        <Pressable ref={header} accessibilityRole="button" accessibilityLabel={`${name}, ${t('server.menu')}`}
          onPress={() => openMenu({ kind: 'server' }, header.current)} style={({ pressed }) => [styles.serverToggle, pressed && styles.pressed]}>
          <ServerIcon uri={icon} size={22} />
          <Text style={[styles.serverName, toggleTone]} numberOfLines={1}>{name}</Text>
          <Icon name={menu?.anchor && menu.target.kind === 'server' ? 'expand-less' : 'expand-more'} size={22}
            color={bannerUrl ? colors.white : colors.textMuted} />
        </Pressable>
      </ImageBackground>
      {status !== 'CONNECTED' ? (
        <View style={styles.banner}>
          <Text style={styles.bannerText}>{status === 'RECONNECTING' ? t('server.reconnecting') : sessionStatus(session).label}</Text>
          {status === 'DISCONNECTED' ? <Button label={t('server.reconnect')} variant="secondary" busy={reconnecting} onPress={reconnect} /> : null}
        </View>
      ) : null}
      <SectionList
        sections={sections.map(section => ({
          ...section,
          // A folded category keeps only the room of the call going on, as the web keeps it in view.
          data: section.category && server.isCategoryCollapsed(section.category.id)
            ? section.data.filter(channel => channel.id === inCallHere) : section.data,
        }))}
        keyExtractor={channel => channel.id}
        contentContainerStyle={[styles.list, { paddingBottom: bottomInset + spacing.sm }]}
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
          const { category } = section;
          if (!category) return <View style={styles.looseGap} />;
          const folded = server.isCategoryCollapsed(category.id);
          return (
            <View style={styles.category}>
              <Pressable ref={view => { if (view) menuButtons.current.set(`category:${category.id}`, view); }}
                accessibilityRole="button" accessibilityLabel={category.name} accessibilityState={{ expanded: !folded }}
                accessibilityHint={t('server.categoryMenuHint')}
                onPress={() => { server.toggleCategoryCollapsed(category.id); setFolds(count => count + 1); }}
                onLongPress={() => openMenu({ kind: 'category', category }, menuButtons.current.get(`category:${category.id}`))}
                style={({ pressed }) => [styles.categoryToggle, pressed && styles.pressed]}>
                <Icon name={folded ? 'chevron-right' : 'expand-more'} size={16} color={colors.textMuted} />
                <Text style={styles.categoryName} numberOfLines={1}>{category.name.toUpperCase()}</Text>
              </Pressable>
              {managesChannels ? (
                <Pressable accessibilityRole="button" accessibilityLabel={t('categories.addChannel')} hitSlop={4}
                  onPress={() => navigation.navigate('ChannelForm', { key: session.key, kind: 'channel', categoryId: category.id })}
                  style={({ pressed }) => [styles.categoryAdd, pressed && styles.pressed]}>
                  <Icon name="add" size={18} color={colors.textMuted} />
                </Pressable>
              ) : null}
            </View>
          );
        }}
        renderSectionFooter={({ section }) => managesChannels && section.category && !section.data.length && !server.isCategoryCollapsed(section.category.id)
          ? <Text style={styles.categoryEmpty}>{t('server.emptyCategory')}</Text> : null}
        renderItem={({ item: channel }) => {
          const unread = chat.hasUnread(channel.id);
          const mention = chat.hasMention(channel.id);
          const inVoice = channel.type === 'VOICE' ? participants.getInVoiceChannel(channel.id) : [];
          const active = channel.id === server.activeTextChannelId;
          const menuKey = `channel:${channel.id}`;
          const limit = voiceUserLimitOf(details, channel);
          return (
            <View>
              <Pressable
                accessibilityRole="button"
                accessibilityLabel={channel.name}
                accessibilityState={{ selected: active, busy: joining === channel.id }}
                accessibilityHint={channel.type === 'VOICE' && inCallHere !== channel.id ? t('server.joinVoiceHint')
                  : channel.type === 'VOICE' ? t('server.openCallHint') : t('server.channelMenuHint')}
                onLongPress={() => openMenu({ kind: 'channel', channel }, menuButtons.current.get(menuKey))}
                onPress={() => openChannel(channel)}
                style={({ pressed }) => [styles.channel, active && styles.channelActive, pressed && styles.pressed]}
              >
                {joining === channel.id ? <ActivityIndicator size="small" color={colors.textMuted} style={styles.channelSpinner} /> : (
                  <Icon name={CHANNEL_ICONS[channel.type]} size={20}
                    color={channel.id === inCallHere ? colors.success : unread || mention ? colors.textPrimary : colors.textMuted} />
                )}
                <Text style={[styles.channelName, (unread || mention || active) && styles.channelUnread]} numberOfLines={1}>{channel.name}</Text>
                {mention ? <View style={styles.mention}><Text style={styles.mentionText}>@</Text></View> : unread ? <View style={styles.unreadDot} /> : null}
                {inVoice.length ? <CallClock session={session} channelId={channel.id} /> : null}
                {limit ? <UserLimit count={inVoice.length} limit={limit} /> : null}
                <View style={styles.rowButtons}>
                  {channel.type === 'VOICE' ? (
                    <Pressable accessibilityRole="button" accessibilityLabel={t('server.voiceChat', { channel: channel.name })}
                      onPress={() => navigation.navigate('Chat', { key: session.key, channelId: channel.id })}
                      style={({ pressed }) => [styles.rowButton, pressed && styles.pressed]}>
                      <Icon name="chat-bubble" filled size={18} color={colors.textMuted} />
                    </Pressable>
                  ) : null}
                  <Pressable ref={view => { if (view) menuButtons.current.set(menuKey, view); }}
                    accessibilityRole="button" accessibilityLabel={`${t('server.channelOptions')}: ${channel.name}`}
                    onPress={() => openMenu({ kind: 'channel', channel }, menuButtons.current.get(menuKey))}
                    style={({ pressed }) => [styles.rowButton, pressed && styles.pressed]}>
                    <Icon name="more-vert" size={18} color={colors.textMuted} />
                  </Pressable>
                </View>
              </Pressable>
              {inVoice.map(participant => (
                <Pressable key={participant.user.sessionId ?? participant.user.id} accessibilityRole="button"
                  accessibilityLabel={participants.displayName(participant)} accessibilityHint={t('members.actionsHint')}
                  onPress={() => setMemberCard(participant.user.id)}
                  style={({ pressed }) => [styles.voiceMember, pressed && styles.pressed]}>
                  <View style={[styles.voiceAvatar, participant.isSpeaking && styles.voiceAvatarSpeaking]}>
                    <Avatar uri={resolveImageUrl(participant.user.avatarUrl, session.client.getHttpBaseUrl())} size={22} />
                  </View>
                  <Text style={[styles.voiceName, participant.isSpeaking && styles.voiceSpeaking]} numberOfLines={1}>
                    {participants.displayName(participant)}
                  </Text>
                  <PresenceTag member={participant.user} presence={memberPresence(session, participant.user)} />
                  <VoiceState participant={participant} sfu={details?.voiceMode === 'sfu'} afkChannelId={afkChannelIdOf(details)}
                    own={server.isMySession(participant.user.sessionId)} />
                </Pressable>
              ))}
            </View>
          );
        }}
      />
      <Menu anchor={menu?.anchor ?? null} onClose={closeMenu} align={menu?.target.kind === 'server' ? 'start' : 'end'}
        fill={menu?.target.kind === 'server'}>
        {menu ? renderMenu(menu.target) : null}
      </Menu>
      <MemberSheet session={session}
        member={memberCard ? server.getAllMembersInDisplayOrder().find(member => member.id === memberCard) ?? null : null}
        onClose={() => setMemberCard(null)} onMessage={peer => navigation.navigate('Dm', { peer })}
        onEditProfile={() => navigation.navigate('Profile')}
        onBotSettings={botId => navigation.navigate('BotSettings', { key: session.key, botId })} />
    </View>
  );
}

const styles = StyleSheet.create({
  panel: { flex: 1 },
  header: {
    minHeight: 52, paddingHorizontal: spacing.sm, paddingVertical: spacing.xs, justifyContent: 'center',
    borderBottomWidth: 1, borderBottomColor: colors.borderColor,
  },
  serverToggle: { flexDirection: 'row', alignItems: 'center', gap: spacing.sm, minHeight: 44, paddingHorizontal: spacing.sm, borderRadius: radius.md },
  /** The web's `linear-gradient(#0008, transparent 65%)`, which keeps the name readable on any picture. */
  bannerShade: {
    ...StyleSheet.absoluteFill,
    experimental_backgroundImage: `linear-gradient(${translucent(colors.black, 53)}, ${translucent(colors.black, 0)} 65%)`,
  },
  onBanner: { color: colors.white, textShadowColor: translucent(colors.black, 67), textShadowOffset: { width: 0, height: 1 }, textShadowRadius: 4 },
  serverName: { flex: 1, fontFamily: fonts.bold, fontSize: fontSize.title, color: colors.textPrimary },
  pressed: { backgroundColor: colors.bgCardHover },
  banner: {
    flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: spacing.md, padding: spacing.md,
    backgroundColor: translucent(colors.warning, 15), borderBottomWidth: 1, borderBottomColor: colors.warning,
  },
  bannerText: { flex: 1, fontFamily: fonts.medium, fontSize: fontSize.md, color: colors.textPrimary },
  list: { paddingTop: spacing.xs, paddingHorizontal: spacing.sm, flexGrow: 1 },
  empty: { fontFamily: fonts.regular, fontSize: fontSize.lg, color: colors.textSecondary, textAlign: 'center', marginTop: spacing.xl },
  looseGap: { height: spacing.xs },
  category: { flexDirection: 'row', alignItems: 'center', marginTop: 6 },
  categoryToggle: { flex: 1, flexDirection: 'row', alignItems: 'center', gap: spacing.xs, minHeight: 36, paddingHorizontal: spacing.xs, borderRadius: radius.md },
  categoryName: { flex: 1, fontFamily: fonts.bold, fontSize: fontSize.xs, color: colors.textMuted, letterSpacing: 0.5 },
  categoryAdd: { width: 36, height: 36, borderRadius: radius.md, alignItems: 'center', justifyContent: 'center' },
  categoryEmpty: { fontFamily: fonts.regular, fontSize: fontSize.sm, color: colors.textMuted, paddingHorizontal: spacing.md, paddingBottom: spacing.xs },
  channel: { flexDirection: 'row', alignItems: 'center', gap: spacing.sm, minHeight: 44, paddingLeft: 10, borderRadius: radius.lg },
  channelSpinner: { width: 20, height: 20 },
  channelActive: { backgroundColor: colors.bgCard },
  channelName: { flex: 1, fontFamily: fonts.medium, fontSize: fontSize.lg, color: colors.textSecondary },
  channelUnread: { color: colors.textPrimary },
  rowButtons: { flexDirection: 'row' },
  /** The row's whole height, but narrow: side by side, the two stay together. */
  rowButton: { width: 32, height: 44, borderRadius: radius.lg, alignItems: 'center', justifyContent: 'center' },
  unreadDot: { width: 8, height: 8, borderRadius: radius.full, backgroundColor: colors.textPrimary },
  mention: { minWidth: 20, height: 20, borderRadius: radius.full, backgroundColor: colors.danger, alignItems: 'center', justifyContent: 'center' },
  mentionText: { fontFamily: fonts.bold, fontSize: fontSize.xs, color: colors.textPrimary },
  limit: { flexDirection: 'row', borderRadius: radius.sm, overflow: 'hidden' },
  limitCount: {
    fontFamily: fonts.semibold, fontSize: fontSize.xs, color: colors.textSecondary, paddingHorizontal: 5, lineHeight: 16,
    backgroundColor: colors.bgInput,
  },
  limitOver: { color: colors.dangerText },
  limitMax: {
    fontFamily: fonts.semibold, fontSize: fontSize.xs, color: colors.textSecondary, paddingHorizontal: 5, lineHeight: 16,
    backgroundColor: colors.bgCardHover,
  },
  voiceMember: { flexDirection: 'row', alignItems: 'center', gap: spacing.sm, minHeight: 34, paddingLeft: 32, paddingRight: spacing.sm, borderRadius: radius.md },
  voiceAvatar: { borderRadius: radius.full, borderWidth: 2, borderColor: 'transparent' },
  voiceAvatarSpeaking: { borderColor: colors.success },
  activityArt: { width: 18, height: 18, borderRadius: radius.sm },
  voiceName: { flex: 1, fontFamily: fonts.medium, fontSize: fontSize.md, color: colors.textSecondary },
  voiceSpeaking: { color: colors.success },
  live: {
    fontFamily: fonts.bold, fontSize: fontSize.tiny, color: colors.textPrimary, backgroundColor: colors.danger,
    paddingHorizontal: 5, paddingVertical: 1, borderRadius: radius.sm, overflow: 'hidden',
  },
});
