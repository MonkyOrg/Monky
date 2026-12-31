import * as Clipboard from 'expo-clipboard';
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { ActivityIndicator, FlatList, Pressable, StyleSheet, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { LIMITS, MessageType, Permission, getMessageText, type ChatMessage, type MessageConcealRequest, type NativePoll } from '@monky/shared';
import {
  canUndoDeletion, channelSendBlocker, channelTypingText, commandDeniedReason, concealChannelMessage, concealedMessageText, dayOf, deleteChannelMessages, forwardItemOf, forwardSourceLabel, isForwardableMessage,
  isInvocationCardShown, messageActionRules, nativePollSelectionBlocker, nativePollVoterProfile, nextNativePollSelection, attachmentRemovalKey, resolveAttachmentUrl, splitStickers,
  removableAttachments, restoreDeletedMessage, serverMentionMatcher, submitNativePollVote, transmitChatMessage, type BotInvocation, type ForwardItem,
} from '@monky/client-core';
import { monky } from '../app/monky';
import { confirmServerFilesRemoval, removeServerFiles } from '../app/serverFiles';
import { useReducedMotion } from '../app/motion';
import { useBus } from '../app/useBus';
import { useDirectMessages } from '../app/useDirectMessages';
import { SelectorControls, useChannelSelectors } from '../components/chat/BotSelectors';
import { ChannelComposer, type ComposerHandle } from '../components/chat/ChannelComposer';
import { InvocationCard } from '../components/chat/InvocationCard';
import { HeaderButton, HeaderTitle } from '../components/CompactHeader';
import { CallStrip } from '../components/main/UserCard';
import { ChannelMessage, type ReactionView } from '../components/chat/ChannelMessage';
import { DayDivider } from '../components/chat/DayDivider';
import { ConcealReasonSheet, concealActions, useRevealedMessages } from '../components/chat/MessageConceal';
import { DeleteFilesSheet } from '../components/chat/DeleteFilesSheet';
import { ForwardSheet } from '../components/chat/ForwardSheet';
import { MessageActionsSheet, type MessageAction } from '../components/chat/MessageActionsSheet';
import { PollVotersSheet } from '../components/chat/PollCard';
import { EmojiPicker } from '../components/EmojiPicker';
import { StickerError, saveSticker } from '../app/stickers';
import { reportError, reportSuccess } from '../components/feedback';
import { MediaViewer, type MediaItem } from '../components/MediaViewer';
import { MemberSheet } from '../components/MemberSheet';
import { Sheet } from '../components/Sheet';
import { Icon, KeyboardScreen, useKeyboardVisible } from '../components/ui';
import { getLanguage, i18nEvents, t } from '../i18n';
import type { ScreenProps } from '../navigation';
import { colors, fontSize, fonts, radius, spacing } from '../theme';
import { confirmDialog } from '../components/Dialog';

const MAX_SELECTION = 100;

/** What was said: a message, or a command this person started, in time order. */
type FeedEntry = { kind: 'message'; message: ChatMessage } | { kind: 'invocation'; invocation: BotInvocation };
/** A row of the conversation: what was said, and where each day begins. */
type FeedItem = FeedEntry | { kind: 'day'; ts: number };

const entryTime = (entry: FeedEntry) => entry.kind === 'message' ? entry.message.createdAt : entry.invocation.createdAt;

function feedKey(item: FeedItem): string {
  if (item.kind === 'day') return `day:${dayOf(item.ts)}`;
  return item.kind === 'message' ? item.message.id : `invocation:${item.invocation.invocationId}`;
}
const tCount = (key: 'chat.selectionCount' | 'chat.deleteMessagesTitle' | 'chat.deleteMessagesConfirm', count: number) =>
  t(`${key}.${count === 1 ? 'one' : 'other'}`, { count });

export function ChatScreen({ navigation, route }: ScreenProps<'Chat'>) {
  const { key, channelId } = route.params;
  const session = monky.session(key);
  const insets = useSafeAreaInsets();
  const keyboard = useKeyboardVisible();
  const reduced = useReducedMotion();
  const dms = useDirectMessages(['changed', 'presence']);
  const [loading, setLoading] = useState(true);
  const [historical, setHistorical] = useState(false);
  const [highlight, setHighlight] = useState<string | null>(null);
  const [actionsFor, setActionsFor] = useState<ChatMessage | null>(null);
  const [reactFor, setReactFor] = useState<ChatMessage | null>(null);
  const [reactionDetails, setReactionDetails] = useState<ReactionView | null>(null);
  const [viewer, setViewer] = useState<{ items: MediaItem[]; index: number } | null>(null);
  const [voters, setVoters] = useState<{ poll: NativePoll; optionId?: string } | null>(null);
  const [forwarding, setForwarding] = useState<ForwardItem[] | null>(null);
  const [selection, setSelection] = useState<string[] | null>(null);
  const [pendingVotes, setPendingVotes] = useState<Record<string, readonly string[]>>({});
  const [profileOf, setProfileOf] = useState<string | null>(null);
  const [concealFor, setConcealFor] = useState<ChatMessage | null>(null);
  const [filesFor, setFilesFor] = useState<ChatMessage | null>(null);
  const list = useRef<FlatList<FeedItem>>(null);
  const composer = useRef<ComposerHandle>(null);
  const pendingJump = useRef<string | null>(null);
  useBus(session?.bus, ['chat.message_added', 'chat.message_updated', 'chat.reactions_updated', 'chat.history_loaded',
    'chat.cleared', 'server.updated', 'server.roles_updated', 'server.members_updated', 'chat.bot_interaction_updated',
    'chat.command_draft_updated', 'chat.typing_updated']);
  const [, setFormVersion] = useState(0);
  const selectors = useChannelSelectors(session, channelId);
  useBus(session?.events, ['network.status']);
  useBus(i18nEvents, ['language.changed']);
  useBus(monky.bus, ['call.changed']);

  const channel = session?.stores.server.getChannel(channelId);
  const connected = session?.client.getStatus() === 'CONNECTED';
  const selecting = selection !== null;

  useLayoutEffect(() => {
    navigation.setOptions({
      // As the web's compact header: the channel's icon and name; a forum post shows its title.
      headerTitle: () => selecting ? <HeaderTitle text={tCount('chat.selectionCount', selection.length)} />
        : <HeaderTitle icon={channel?.forumId ? 'article' : channel?.type === 'VOICE' ? 'volume-up' : 'tag'} text={channel?.name ?? ''} />,
      headerRight: () => selecting ? (
        <HeaderButton icon="close" label={t('chat.selectionCancel')} onPress={() => setSelection(null)} />
      ) : (
        <>
          <HeaderButton icon="search" label={t('messageSearch.title')} onPress={() => navigation.navigate('Search', { key, channelId })} />
          <HeaderButton icon="group" label={t('main.showMembersSidebar')} onPress={() => navigation.navigate('Members', { key })} />
        </>
      ),
    });
  });

  const loadLatest = useCallback(() => {
    if (!session) return;
    setLoading(true);
    setHistorical(false);
    session.client.send(MessageType.CHAT_LOAD_HISTORY, { channelId, limit: LIMITS.MAX_HISTORY_MESSAGES_INITIAL });
  }, [session, channelId]);

  useEffect(() => {
    if (!session || !connected) return undefined;
    const { chat, server } = session.stores;
    monky.setViewing(key, channelId);
    chat.clearUnread(channelId);
    if (chat.hasMention(channelId)) {
      chat.clearMention(channelId);
      session.client.send(MessageType.CHAT_MENTIONS_READ, { channelId });
    }
    if (server.hasPermission(Permission.READ_MESSAGES, channelId)) loadLatest();
    const stop = session.bus.on('chat.history_loaded', loaded => {
      if (loaded?.channelId !== channelId) return;
      setLoading(false);
      setHistorical(!!loaded.aroundMessageId);
    });
    return () => {
      stop();
      monky.setViewing(null, null);
    };
  }, [session, connected, key, channelId, loadLatest]);

  useEffect(() => {
    if (!session || !channel) navigation.goBack();
  }, [session, channel, navigation]);

  // A message asked for from a reply or a search: once it is in the list, the list goes to it.
  const messages = session ? [...session.stores.chat.getMessages(channelId)].reverse() : [];
  const revealed = useRevealedMessages(messages);
  const invocations = session ? session.stores.chat.getInvocations(channelId) : [];
  const entries: FeedEntry[] = [
    ...messages.map((message): FeedEntry => ({ kind: 'message', message })),
    ...invocations.filter(isInvocationCardShown).map((invocation): FeedEntry => ({ kind: 'invocation', invocation })),
  ].sort((a, b) => entryTime(b) - entryTime(a));
  // The list is upside down: a day's divider comes after its oldest row.
  const feed = entries.flatMap((entry, index): FeedItem[] => {
    const ts = entryTime(entry);
    const older = entries[index + 1];
    return older && dayOf(entryTime(older)) === dayOf(ts) ? [entry] : [entry, { kind: 'day', ts }];
  });
  useEffect(() => {
    const target = pendingJump.current ?? route.params.messageId;
    if (!target) return;
    const index = feed.findIndex(item => item.kind === 'message' && item.message.id === target);
    if (index < 0) return;
    pendingJump.current = null;
    if (route.params.messageId) navigation.setParams({ messageId: undefined });
    setHighlight(target);
    requestAnimationFrame(() => list.current?.scrollToIndex({ index, viewPosition: 0.5, animated: !reduced }));
  });
  useEffect(() => {
    if (!highlight) return undefined;
    const timer = setTimeout(() => setHighlight(null), 2200);
    return () => clearTimeout(timer);
  }, [highlight]);
  // A command left waiting expires on time even when nothing else arrives.
  const nextExpiry = invocations.filter(invocation => invocation.status === 'active')
    .reduce((soonest, invocation) => Math.min(soonest, invocation.expiresAt), Infinity);
  useEffect(() => {
    if (!session || !Number.isFinite(nextExpiry)) return undefined;
    const timer = setTimeout(() => session.stores.chat.expireInvocations(), Math.max(1, nextExpiry - Date.now()));
    return () => clearTimeout(timer);
  }, [session, nextExpiry]);

  if (!session || !channel) return null;
  const { server, chat } = session.stores;
  const canSend = connected && !channelSendBlocker(server, channelId);
  const baseUrl = session.client.getHttpBaseUrl();
  const mentions = serverMentionMatcher(server);
  const voterProfile = nativePollVoterProfile(server.knownMembers);
  const me = server.currentUser;
  const features = server.serverDetails?.protocol?.features ?? [];
  const member = (userId: string) => {
    const known = server.knownMembers.get(userId);
    return known ? { nickname: known.nickname, avatarUrl: known.avatarUrl ?? null, isBot: known.isBot === true } : undefined;
  };

  const jumpTo = (messageId: string) => {
    if (!messageId) return;
    pendingJump.current = messageId;
    if (!messages.some(message => message.id === messageId)) {
      setLoading(true);
      session.client.send(MessageType.CHAT_LOAD_HISTORY, { channelId, aroundMessageId: messageId, limit: LIMITS.MAX_HISTORY_MESSAGES_INITIAL });
    } else setHighlight(messageId);
  };

  const react = (message: ChatMessage, emoji: string, mine: boolean) => {
    if (!canSend) return;
    session.client.send(mine ? MessageType.CHAT_REACTION_REMOVE : MessageType.CHAT_REACTION_ADD, { channelId, messageId: message.id, emoji });
  };

  const vote = (poll: NativePoll, optionId: string) => {
    if (pendingVotes[poll.id]) return;
    const optionIds = nextNativePollSelection(poll, optionId);
    const blocker = nativePollSelectionBlocker(optionIds, features);
    if (blocker) {
      reportError(null, blocker);
      return;
    }
    setPendingVotes(current => ({ ...current, [poll.id]: optionIds }));
    submitNativePollVote(session.client, poll.id, optionIds)
      .then(updated => chat.updatePoll(updated), (error: unknown) => reportError(error, t('poll.voteFailed')))
      .finally(() => setPendingVotes(({ [poll.id]: _, ...rest }) => rest));
  };

  const copy = (text: string) => {
    void Clipboard.setStringAsync(text).then(() => reportSuccess(t('chat.messageCopied')), () => reportError(null, t('chat.copyFailed')));
  };

  /** Copying a covered message must not hand over what the reader has not opened. */
  const copiedText = (message: ChatMessage) => message.concealed && revealed.covers(message)
    ? concealedMessageText(message.concealed) : splitStickers(getMessageText(message, getLanguage()), message.attachments).text;

  const changeConceal = (message: ChatMessage, conceal: MessageConcealRequest | null) => {
    concealChannelMessage({ client: session.client, server, chat }, message, conceal)
      .catch((error: unknown) => reportError(error, t('chat.concealFailed')));
  };

  const forward = (selected: ChatMessage[]) => {
    const source = forwardSourceLabel(server, channelId);
    const items = selected.filter(isForwardableMessage).map(message => forwardItemOf(message, source, url => resolveAttachmentUrl(url, baseUrl) || null));
    if (!items.length) {
      reportError(null, t('chat.selectionForwardUnsupported'));
      return;
    }
    setForwarding(items);
  };

  const confirmDelete = async (ids: string[]) => {
    if (!await confirmDialog({
      title: tCount('chat.deleteMessagesTitle', ids.length), message: tCount('chat.deleteMessagesConfirm', ids.length),
      confirm: t('chat.deleteMessage'), destructive: true,
    })) return;
    const failed = await deleteChannelMessages({ client: session.client, server, chat }, channelId, ids);
    setSelection(null);
    if (failed > 0) reportError(null, ids.length === 1 ? t('chat.deleteFailed') : t('chat.deleteSomeFailed', { failed, total: ids.length }));
  };

  const deleteFiles = async (files: ReturnType<typeof removableAttachments>, confirmed = false) => {
    if (files.length && (confirmed || await confirmServerFilesRemoval(files))) await removeServerFiles(session, files, () => true);
  };

  const undo = (message: ChatMessage) => {
    void restoreDeletedMessage({ client: session.client, server, chat }, message).then(done => { if (!done) reportError(null, t('chat.undoDeleteFailed')); });
  };

  const toggleSelected = (message: ChatMessage) => {
    setSelection(current => {
      if (!current) return current;
      if (current.includes(message.id)) return current.filter(id => id !== message.id);
      if (current.length >= MAX_SELECTION) {
        reportError(null, t('chat.selectionLimit', { max: MAX_SELECTION }));
        return current;
      }
      return [...current, message.id];
    });
  };

  const keepSticker = async (url: string, name: string) => {
    try {
      reportSuccess(t('chat.stickerSaved', { name: await saveSticker(url, name) }));
    } catch (error) {
      reportError(error instanceof StickerError ? error : null, t('stickers.saveFailed'));
    }
  };

  const press = (message: ChatMessage) => {
    if (selecting) {
      if (!message.isSystem && !message.deletedAt) toggleSelected(message);
      return;
    }
    const again = chat.retryOutgoing(message.id);
    if (again) void transmitChatMessage({ client: session.client, server, chat }, again);
  };

  const actions = (message: ChatMessage): MessageAction[] => {
    const close = (run: () => void) => () => { setActionsFor(null); run(); };
    if (message.deletedAt) {
      return canUndoDeletion(message, server) ? [{ key: 'undo', icon: 'undo', label: t('chat.undoDelete'), onPress: close(() => undo(message)) }] : [];
    }
    const rules = messageActionRules(message, server, channelId, !!chat.getOutgoing(message.id));
    const text = copiedText(message);
    const noPermission = t('chat.sendPermissionDenied');
    return rules ? [
      { key: 'reply', icon: 'reply', label: t('chat.replyMessage'), onPress: close(() => composer.current?.startReply(message)),
        disabledReason: rules.reply ? undefined : noPermission },
      ...(text.trim() ? [{ key: 'copy', icon: 'content-copy' as const, label: t('chat.copyMessage'), onPress: close(() => copy(text)) }] : []),
      ...(!message.concealed || revealed.has(message.id) ? splitStickers(message.content, message.attachments).stickers.map(sticker => {
        const url = resolveAttachmentUrl(sticker.url, baseUrl);
        return { key: `sticker-${sticker.id}`, icon: 'bookmark-add' as const, label: t('stickers.save'), onPress: close(() => { if (url) void keepSticker(url, sticker.originalName); }),
          disabledReason: url ? undefined : t(attachmentRemovalKey(sticker)) };
      }) : []),
      { key: 'forward', icon: 'forward', label: t('chat.forwardMessage'), onPress: close(() => forward([message])),
        disabledReason: rules.forward ? undefined : t('chat.selectionForwardUnsupported') },
      { key: 'select', icon: 'checklist', label: t('chat.selectMessages'), onPress: close(() => setSelection([message.id])) },
      ...(message.userId === me?.id && !message.poll ? [{ key: 'edit', icon: 'edit' as const, label: t('chat.editMessage'),
        onPress: close(() => composer.current?.startEdit(message)), disabledReason: rules.edit ? undefined : t('chat.editPermissionDenied') }] : []),
      ...(message.poll && rules.editPoll ? [{ key: 'edit-poll', icon: 'edit' as const, label: t('poll.edit'),
        onPress: close(() => navigation.navigate('PollForm', { key, channelId, edit: message.poll })) }] : []),
      ...(rules.conceal ? concealActions(message.concealed, rules.concealBlocker, {
        ask: close(() => setConcealFor(message)), reveal: close(() => changeConceal(message, null)),
      }) : []),
      ...(rules.delete ? [{ key: 'delete', icon: 'delete' as const, label: t('chat.deleteMessage'), danger: true,
        onPress: close(() => confirmDelete([message.id])) }] : []),
      ...(rules.deleteFiles ? [{ key: 'delete-files', icon: 'folder-delete' as const, danger: true,
        label: t(removableAttachments(message).length > 1 ? 'chat.deleteFiles' : 'chat.deleteFile'),
        onPress: close(() => {
          const files = removableAttachments(message);
          if (files.length > 1) setFilesFor(message);
          else void deleteFiles(files);
        }) }] : []),
    ] : [];
  };

  const selected = selection ? messages.filter(message => selection.includes(message.id)) : [];
  // Over a conversation the call keeps only its strip, under the composer; the keyboard covers it while typing.
  const callStrip = !!monky.call && !keyboard && !selecting;
  const bottom = keyboard || callStrip ? spacing.sm : Math.max(insets.bottom, spacing.sm);

  return (
    <KeyboardScreen style={styles.screen}>
      {historical ? (
        <Pressable accessibilityRole="button" accessibilityLabel={t('chat.returnLatest')} onPress={loadLatest} style={styles.latest}>
          <Icon name="arrow-downward" size={16} color={colors.textPrimary} />
          <Text style={styles.latestText}>{t('chat.returnLatest')}</Text>
        </Pressable>
      ) : null}
      <FlatList
        keyboardShouldPersistTaps="handled"
        ref={list}
        inverted
        data={feed}
        keyExtractor={feedKey}
        contentContainerStyle={styles.list}
        onScrollToIndexFailed={info => list.current?.scrollToOffset({ offset: info.averageItemLength * info.index, animated: !reduced })}
        renderItem={({ item: row }) => row.kind === 'day' ? <DayDivider ts={row.ts} /> : row.kind === 'invocation' ? (
          <InvocationCard session={session} invocation={row.invocation} canSend={canSend && !commandDeniedReason(server, channelId)}
            onChanged={() => setFormVersion(value => value + 1)} />
        ) : (
          <ChannelMessage
            message={row.message}
            baseUrl={baseUrl}
            currentUserId={me?.id}
            currentNickname={me?.nickname?.trim()}
            mentions={mentions}
            member={member}
            outgoing={chat.getOutgoing(row.message.id)}
            canSend={canSend}
            canUndoDeletion={canUndoDeletion(row.message, server)}
            pendingVote={row.message.poll ? pendingVotes[row.message.poll.id] : undefined}
            voterProfile={voterProfile}
            highlighted={highlight === row.message.id}
            selected={!!selection?.includes(row.message.id)}
            selector={selectors.byMessage.get(row.message.id)}
            renderSelector={selector => (
              <SelectorControls session={session} channelId={channelId} selector={selector} pending={selectors.pending.has(selector.id)}
                onRespond={value => selectors.respond(selector, value)} />
            )}
            selecting={selecting}
            revealed={revealed.has(row.message.id)}
            onToggleConceal={message => revealed.toggle(message.id)}
            onLongPress={message => selecting ? toggleSelected(message) : setActionsFor(message)}
            onPress={press}
            onRetry={press}
            onReact={react}
            onAddReaction={setReactFor}
            onReactionDetails={setReactionDetails}
            onOpenMedia={(items, index) => setViewer({ items, index })}
            onVote={vote}
            onViewVoters={(poll, optionId) => setVoters({ poll, optionId })}
            onUndoDelete={undo}
            onJumpTo={jumpTo}
            onAuthor={setProfileOf}
          />
        )}
        ListEmptyComponent={loading && connected ? (
          <View style={styles.center}><ActivityIndicator color={colors.accentPrimary} /><Text style={styles.empty}>{t('chat.loading')}</Text></View>
        ) : <Text style={styles.empty}>{t('chat.empty')}</Text>}
      />
      {selecting ? (
        <View style={[styles.selectionBar, { paddingBottom: bottom }]}>
          <SelectionButton icon="reply" label={t('chat.replyMessage')} disabled={!selected.length || !canSend || (selected.length > 1 && !features.includes('chat-blocks'))}
            onPress={() => { selected.forEach(message => composer.current?.startReply(message)); setSelection(null); }} />
          <SelectionButton icon="content-copy" label={t('chat.copyMessage')} disabled={!selected.length}
            onPress={() => { copy(selected.map(copiedText).join('\n\n')); setSelection(null); }} />
          <SelectionButton icon="forward" label={t('chat.forwardMessage')} disabled={!selected.some(isForwardableMessage)}
            onPress={() => forward(selected)} />
          <SelectionButton icon="delete" label={t('chat.deleteMessage')} danger
            disabled={!selected.length || !selected.every(message => messageActionRules(message, server, channelId, false)?.delete)}
            onPress={() => confirmDelete(selected.map(message => message.id))} />
        </View>
      ) : (
        <>
        <Text style={styles.typing}
          numberOfLines={1} accessibilityLiveRegion="polite">
          {server.hasPermission(Permission.READ_MESSAGES, channelId) ? channelTypingText(chat.typing.users(channelId).flatMap(id => {
            const member = server.knownMembers.get(id);
            return member ? [member.nickname] : [];
          })) : ''}
        </Text>
        <ChannelComposer ref={composer} session={session} channelId={channelId} channelName={channel.name} bottomInset={bottom}
          onConfigureBot={botId => navigation.navigate('BotSettings', { key, botId })}
          onCreatePoll={() => navigation.navigate('PollForm', { key, channelId })} />
        </>
      )}
      {callStrip ? (
        <View style={[styles.callStrip, { paddingBottom: insets.bottom }]}><CallStrip onOpenCall={() => navigation.navigate('Call')} /></View>
      ) : null}

      <DeleteFilesSheet message={filesFor} onClose={() => setFilesFor(null)} onConfirm={files => { setFilesFor(null); void deleteFiles(files, true); }} />
      <MessageActionsSheet
        visible={!!actionsFor}
        title={actionsFor ? `${actionsFor.userNickname}` : ''}
        onClose={() => setActionsFor(null)}
        onReact={actionsFor && !actionsFor.deletedAt && canSend && messageActionRules(actionsFor, server, channelId, !!chat.getOutgoing(actionsFor.id))?.react
          ? emoji => {
            const mine = !!actionsFor.reactions?.some(reaction => reaction.emoji === emoji && reaction.users.some(user => user.userId === me?.id));
            react(actionsFor, emoji, mine);
            setActionsFor(null);
          } : null}
        onMoreReactions={() => { setReactFor(actionsFor); setActionsFor(null); }}
        actions={actionsFor ? actions(actionsFor) : []}
      />
      <EmojiPicker visible={!!reactFor} onClose={() => setReactFor(null)} onPick={emoji => {
        if (reactFor) {
          const mine = !!reactFor.reactions?.some(reaction => reaction.emoji === emoji && reaction.users.some(user => user.userId === me?.id));
          react(reactFor, emoji, mine);
        }
        setReactFor(null);
      }} />
      <Sheet visible={!!reactionDetails} onClose={() => setReactionDetails(null)} title={reactionDetails ? `${reactionDetails.emoji} ${reactionDetails.count}` : ''}>
        <View style={styles.details}>
          {reactionDetails?.names.map((name, index) => <Text key={`${name}-${index}`} style={styles.detailName}>{name}</Text>)}
        </View>
      </Sheet>
      <ConcealReasonSheet message={concealFor} onClose={() => setConcealFor(null)} onConfirm={(_, conceal) => {
        if (concealFor) changeConceal(concealFor, conceal);
        setConcealFor(null);
      }} />
      <MediaViewer items={viewer?.items ?? []} index={viewer?.index ?? null} onClose={() => setViewer(null)} />
      <MemberSheet session={session} member={profileOf ? server.getAllMembersInDisplayOrder().find(user => user.id === profileOf) ?? null : null}
        onClose={() => setProfileOf(null)} onMessage={peer => navigation.navigate('Dm', { peer })} onEditProfile={() => navigation.navigate('Profile')}
        onBotSettings={botId => navigation.navigate('BotSettings', { key, botId })} />
      <PollVotersSheet client={session.client} poll={voters?.poll ?? null} optionId={voters?.optionId} baseUrl={baseUrl}
        profile={voterProfile} onClose={() => setVoters(null)} />
      <ForwardSheet items={forwarding} session={session} dms={dms} source={{ kind: 'channel', channelId }}
        onClose={sent => { setForwarding(null); if (sent) setSelection(null); }} />
    </KeyboardScreen>
  );
}

function SelectionButton({ icon, label, onPress, disabled = false, danger = false }: {
  icon: 'reply' | 'content-copy' | 'forward' | 'delete'; label: string; onPress: () => void; disabled?: boolean; danger?: boolean;
}) {
  return (
    <Pressable accessibilityRole="button" accessibilityLabel={label} accessibilityState={{ disabled }} disabled={disabled} onPress={onPress}
      style={({ pressed }) => [styles.selectionButton, pressed && styles.pressed, disabled && styles.disabled]}>
      <Icon name={icon} size={22} color={danger ? colors.dangerText : colors.textPrimary} />
      <Text style={[styles.selectionLabel, danger && { color: colors.dangerText }]} numberOfLines={1}>{label}</Text>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: colors.bgApp },
  callStrip: { backgroundColor: colors.bgPanel },
  // Upside down: a short conversation starts at the top of the screen, as in the web app.
  list: { paddingVertical: spacing.sm, flexGrow: 1, justifyContent: 'flex-end' },
  center: { alignItems: 'center', gap: spacing.sm, marginTop: spacing.xl },
  // No transform of its own: the inverted list already turns its empty state right side up.
  empty: { fontFamily: fonts.regular, fontSize: fontSize.lg, color: colors.textSecondary, textAlign: 'center', margin: spacing.xl },
  latest: {
    position: 'absolute', zIndex: 1, top: spacing.sm, alignSelf: 'center', flexDirection: 'row', alignItems: 'center', gap: spacing.xs,
    paddingHorizontal: spacing.md, paddingVertical: spacing.xs, borderRadius: radius.full, backgroundColor: colors.accentPrimary,
  },
  latestText: { fontFamily: fonts.semibold, fontSize: fontSize.sm, color: colors.textPrimary },
  selectionBar: {
    flexDirection: 'row', justifyContent: 'space-around', paddingTop: spacing.sm,
    backgroundColor: colors.bgSidebar, borderTopWidth: 1, borderTopColor: colors.borderColor,
  },
  typing: { fontFamily: fonts.regular, fontSize: fontSize.xs, color: colors.textMuted, minHeight: spacing.lg, paddingHorizontal: spacing.md },
  selectionButton: { alignItems: 'center', gap: 2, minWidth: 64, paddingVertical: spacing.xs, borderRadius: radius.md },
  selectionLabel: { fontFamily: fonts.medium, fontSize: fontSize.xs, color: colors.textPrimary },
  pressed: { backgroundColor: colors.bgCardHover },
  disabled: { opacity: 0.4 },
  details: { paddingHorizontal: spacing.lg, paddingBottom: spacing.lg, gap: spacing.sm },
  detailName: { fontFamily: fonts.medium, fontSize: fontSize.lg, color: colors.textPrimary },
});
