import * as Clipboard from 'expo-clipboard';
import * as DocumentPicker from 'expo-document-picker';
import { File } from 'expo-file-system';
import * as ImagePicker from 'expo-image-picker';
import { useEffect, useLayoutEffect, useRef, useState, type ComponentRef } from 'react';
import { ActivityIndicator, Alert, FlatList, Pressable, StyleSheet, Text, TextInput, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { concealRequestOf, concealedMessageText, formatBytes, isAudioFile, replyPreviewText, resolveImageUrl, type ForwardItem } from '@monky/client-core';
import { DM_MAX_MESSAGE_LENGTH, type DmAttachmentView, type DmMessageView, type MessageConcealRequest, type MessageReply } from '@monky/shared';
import { openDmFile, type MobileDmStore, type MobileDraftFile } from '../app/directMessages';
import { monky } from '../app/monky';
import { ownAvatar, ownProfileEvents } from '../app/ownProfile';
import { useBus } from '../app/useBus';
import { useDirectMessages } from '../app/useDirectMessages';
import { ForwardedBadge, Reactions, ReplyQuote, formatTime, type ReactionView } from '../components/chat/ChannelMessage';
import { composerPill } from '../components/chat/composerPill';
import { ConcealCollapse, ConcealCover, ConcealPanel, ConcealReasonSheet, concealActions, useRevealedMessages } from '../components/chat/MessageConceal';
import { FormatBar } from '../components/chat/FormatBar';
import { ForwardSheet } from '../components/chat/ForwardSheet';
import { HeaderButton, HeaderTitle } from '../components/CompactHeader';
import { MessageActionsSheet, type MessageAction } from '../components/chat/MessageActionsSheet';
import { useTextSelection } from '../components/chat/useTextSelection';
import { EmojiPicker } from '../components/EmojiPicker';
import { reportError, reportSuccess } from '../components/feedback';
import { peerName, runDm } from '../components/friendActions';
import { Markdown } from '../components/Markdown';
import { MediaViewer, type MediaItem } from '../components/MediaViewer';
import { Sheet, SheetAction } from '../components/Sheet';
import { Avatar, Icon, KeyboardScreen, useKeyboardVisible } from '../components/ui';
import { getLanguage, i18nEvents, t } from '../i18n';
import type { ScreenProps } from '../navigation';
import { colors, fontSize, fonts, radius, spacing, translucent } from '../theme';

const MAX_SELECTION = 100;
const selectionCount = (count: number) => t(`chat.selectionCount.${count === 1 ? 'one' : 'other'}`, { count });

/** A file of a conversation, by how far it got: ready ones open (photos and videos in the viewer, the rest in the share sheet). */
function AttachmentChip({ attachment, onOpen }: { attachment: DmAttachmentView; onOpen: () => void }) {
  const ready = attachment.state === 'ready' || attachment.state === 'local';
  const media = attachment.mime.startsWith('image/') || attachment.mime.startsWith('video/');
  const status = attachment.state === 'downloading' || attachment.state === 'pending'
    ? t('dm.fileReceiving', { percent: attachment.size ? Math.round((attachment.receivedBytes / attachment.size) * 100) : 0 })
    : ready ? formatBytes(attachment.size)
      : attachment.state === 'too-large' ? t('dm.fileTooLarge') : t('dm.fileUnavailable');
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={`${attachment.name}, ${status}`}
      accessibilityState={{ disabled: !ready }}
      disabled={!ready}
      onPress={onOpen}
      style={({ pressed }) => [styles.file, pressed && styles.pressed]}
    >
      <Icon name={!ready ? 'downloading' : attachment.mime.startsWith('image/') ? 'image' : attachment.mime.startsWith('video/') ? 'movie'
        : isAudioFile(attachment.mime, attachment.name) ? 'audiotrack' : 'insert-drive-file'} size={20} color={colors.accentPrimary} />
      <View style={styles.fileText}>
        <Text style={styles.fileName} numberOfLines={1}>{attachment.name}</Text>
        <Text style={styles.fileMeta}>{status}</Text>
      </View>
      {ready ? <Icon name={media ? 'open-in-full' : 'file-download'} size={18} /> : null}
    </Pressable>
  );
}

function deliveryText(message: DmMessageView): string | null {
  switch (message.delivery) {
    case 'pending': return t('dm.sending');
    case 'delivered': return t('dm.delivered');
    case 'read': return t('dm.read');
    case 'failed': return t('dm.failed');
    default: return null;
  }
}

/** The original a DM reply quotes, in the shape the quote draws. */
function replyOf(original: DmMessageView | undefined, author: (key: string) => string, id: string): MessageReply {
  return original ? {
    messageId: original.id, userNickname: author(original.author), deleted: original.deleted, createdAt: original.createdAt,
    // A quote never gives away what a hidden message holds.
    ...(original.concealed ? { content: '', hasAttachments: false, concealed: true as const }
      : { content: original.content, hasAttachments: original.attachments.length > 0 }),
  } : { messageId: id, userNickname: '', content: '', deleted: true, hasAttachments: false };
}

/** One end-to-end encrypted conversation with a friend (#743), with what a channel chat has. */
export function DmScreen({ navigation, route }: ScreenProps<'Dm'>) {
  const { peer } = route.params;
  const dms = useDirectMessages(['changed', 'messages', 'typing', 'presence', 'attachment-progress']);
  useBus(i18nEvents, ['language.changed']);
  useBus(monky.bus, ['sessions.changed']);
  useBus(ownProfileEvents, ['changed']);
  const insets = useSafeAreaInsets();
  const keyboard = useKeyboardVisible();
  const saved = dms?.draft(peer);
  const [text, setText] = useState(saved?.text ?? '');
  const { selection: caret, select, inputProps } = useTextSelection();
  const [formatting, setFormatting] = useState(false);
  const [files, setFiles] = useState<MobileDraftFile[]>(saved?.files ?? []);
  const [replyTo, setReplyTo] = useState<string | null>(saved?.replyTo ?? null);
  const [editing, setEditing] = useState<{ messageId: string; content: string } | null>(saved?.editing ?? null);
  /** Set while the next message goes out hidden. */
  const [concealing, setConcealing] = useState<MessageConcealRequest | undefined>(saved?.conceal);
  const [concealFor, setConcealFor] = useState<DmMessageView | null>(null);
  const [sending, setSending] = useState(false);
  const [actionsFor, setActionsFor] = useState<DmMessageView | null>(null);
  const [reactFor, setReactFor] = useState<DmMessageView | null>(null);
  const [emoji, setEmoji] = useState(false);
  const [attachMenu, setAttachMenu] = useState(false);
  const [reactionDetails, setReactionDetails] = useState<ReactionView | null>(null);
  const [viewer, setViewer] = useState<{ items: MediaItem[]; discard: () => void } | null>(null);
  const [forwarding, setForwarding] = useState<ForwardItem[] | null>(null);
  const [selection, setSelection] = useState<string[] | null>(null);
  const [highlight, setHighlight] = useState<string | null>(null);
  const input = useRef<ComponentRef<typeof TextInput>>(null);
  const list = useRef<FlatList<DmMessageView>>(null);
  const draft = useRef({ text, files, replyTo, editing, conceal: concealing });
  draft.current = { text, files, replyTo, editing, conceal: concealing };

  const name = dms ? peerName(dms, peer) : '';
  const online = dms?.isOnline(peer) ?? false;
  const typing = dms?.isTyping(peer) ?? false;
  const selecting = selection !== null;
  const revealed = useRevealedMessages(dms?.conversation(peer)?.messages ?? []);
  useLayoutEffect(() => {
    navigation.setOptions({
      headerTitle: () => selecting ? <HeaderTitle text={selectionCount(selection.length)} />
        : <HeaderTitle text={name} detail={typing ? t('dm.typing') : online ? t('dm.online') : t('dm.offline')} />,
      headerRight: selecting ? () => (
        <HeaderButton icon="close" label={t('chat.selectionCancel')} onPress={() => setSelection(null)} />
      ) : undefined,
    });
  });

  useEffect(() => {
    if (!dms) return undefined;
    void dms.open(peer);
    return () => {
      dms.setDraft(peer, draft.current);
      dms.leave(peer);
    };
  }, [dms, peer]);

  useEffect(() => {
    if (!highlight) return undefined;
    const timer = setTimeout(() => setHighlight(null), 2200);
    return () => clearTimeout(timer);
  }, [highlight]);

  if (!dms) return <View style={[styles.screen, styles.center]}><ActivityIndicator color={colors.accentPrimary} /></View>;
  const store: MobileDmStore = dms;
  const me = store.snapshot.me?.publicKey;
  const view = store.peer(peer);
  const state = store.conversation(peer);
  const summary = store.snapshot.conversations.find(conversation => conversation.peer === peer);
  const canSend = view?.relation === 'friend' && !view.blocked && !summary?.readOnly;
  const history = state?.messages ?? [];
  const messages = [...history].reverse();
  const myName = monky.nickname || t('call.you');
  const author = (key: string) => key === me ? myName : name;
  const reply = replyTo ? replyOf(history.find(message => message.id === replyTo), author, replyTo) : null;
  const myAvatar = ownAvatar();

  const reactions = (message: DmMessageView): ReactionView[] => message.reactions.map(reaction => ({
    emoji: reaction.emoji, count: reaction.users.length, mine: !!me && reaction.users.includes(me), names: reaction.users.map(author),
  }));
  const react = (message: DmMessageView, value: string, mine: boolean) => void runDm(store.react(peer, message.id, value, !mine), name);

  const openAttachment = async (message: DmMessageView, attachment: DmAttachmentView) => {
    const media = attachment.mime.startsWith('image/') || attachment.mime.startsWith('video/');
    if (!media) {
      const failure = await store.saveAttachment(peer, message.id, attachment.fileId);
      if (failure) reportError(null, t('dm.fileUnavailable'));
      return;
    }
    const opened = await openDmFile(peer, message.id, attachment.fileId);
    if (!opened) {
      reportError(null, t('dm.fileUnavailable'));
      return;
    }
    setViewer({
      items: [{ key: attachment.fileId, kind: attachment.mime.startsWith('image/') ? 'image' : 'video', url: opened.uri, name: opened.name,
        mime: opened.mime, caption: `${author(message.author)} · ${formatTime(message.createdAt)}` }],
      discard: opened.discard,
    });
  };

  const forwardItems = (selected: DmMessageView[]): ForwardItem[] => selected.filter(message => !message.deleted).map(message => ({
    content: message.content,
    attachments: message.attachments.filter(file => file.state === 'ready' || file.state === 'local').map(file => ({
      name: file.name, mime: file.mime, size: file.size,
      load: async () => {
        const opened = await openDmFile(peer, message.id, file.fileId);
        if (!opened) throw new Error(t('chat.forwardReadFailed'));
        try {
          return await (await fetch(opened.uri)).blob();
        } finally {
          opened.discard();
        }
      },
    })),
    // A private conversation is never named in the badge.
    sourceLabel: null,
    createdAt: message.createdAt,
    conceal: concealRequestOf(message.concealed),
  }));

  /** Copying a covered message must not hand over what the reader has not opened. */
  const copiedText = (message: DmMessageView) => message.concealed && revealed.covers(message)
    ? concealedMessageText(message.concealed) : message.content;

  const copy = (value: string) => {
    void Clipboard.setStringAsync(value).then(() => reportSuccess(t('chat.messageCopied')), () => reportError(null, t('chat.copyFailed')));
  };

  const confirmDelete = (ids: string[]) => {
    Alert.alert(t(`chat.deleteMessagesTitle.${ids.length === 1 ? 'one' : 'other'}`, { count: ids.length }), t('dm.deleteConfirm'), [
      { text: t('common.cancel'), style: 'cancel' },
      { text: t('chat.deleteMessage'), style: 'destructive', onPress: () => {
        void (async () => {
          for (const id of ids) await runDm(store.deleteMessage(peer, id), name);
          setSelection(null);
        })();
      } },
    ]);
  };

  const startEdit = (message: DmMessageView) => {
    setReplyTo(null);
    setEditing({ messageId: message.id, content: message.content });
    input.current?.focus();
  };

  const actions = (message: DmMessageView): MessageAction[] => {
    const close = (run: () => void) => () => { setActionsFor(null); run(); };
    const mine = message.author === me;
    return [
      { key: 'reply', icon: 'reply', label: t('chat.replyMessage'), onPress: close(() => { setEditing(null); setReplyTo(message.id); input.current?.focus(); }),
        disabledReason: canSend ? undefined : t('dm.notFriends') },
      ...(copiedText(message).trim() ? [{ key: 'copy', icon: 'content-copy' as const, label: t('chat.copyMessage'), onPress: close(() => copy(copiedText(message))) }] : []),
      { key: 'forward', icon: 'forward', label: t('chat.forwardMessage'), onPress: close(() => setForwarding(forwardItems([message]))) },
      ...(mine ? [{ key: 'edit', icon: 'edit' as const, label: t('chat.editMessage'), onPress: close(() => startEdit(message)),
        disabledReason: canSend ? undefined : t('dm.notFriends') }] : []),
      { key: 'select', icon: 'checklist', label: t('chat.selectMessages'), onPress: close(() => setSelection([message.id])) },
      ...(mine ? concealActions(message.concealed, canSend ? null : t('dm.notFriends'), {
        ask: close(() => setConcealFor(message)),
        reveal: close(() => void runDm(store.concealMessage(peer, message.id, null), name)),
      }) : []),
      ...(mine ? [{ key: 'delete', icon: 'delete' as const, label: t('chat.deleteMessage'), danger: true, onPress: close(() => confirmDelete([message.id])) }] : []),
    ];
  };

  const send = async () => {
    if (sending) return;
    if (editing) {
      const content = editing.content.trim();
      const original = history.find(message => message.id === editing.messageId);
      if (!content && !original?.attachments.length) {
        reportError(null, t('chat.editEmpty'));
        return;
      }
      if (original && content === original.content) {
        setEditing(null);
        return;
      }
      setSending(true);
      if (await runDm(store.editMessage(peer, editing.messageId, content), name)) setEditing(null);
      setSending(false);
      return;
    }
    const content = text.trim();
    if (!content && files.length === 0) return;
    setSending(true);
    try {
      const outgoing = await Promise.all(files.map(async file => ({ name: file.name, mime: file.mime, data: await new File(file.uri).bytes() })));
      if (await runDm(store.sendMessage(peer, content, outgoing, replyTo, null, concealing), name)) {
        setText('');
        setFiles([]);
        setReplyTo(null);
        setConcealing(undefined);
      }
    } catch (error) {
      reportError(error, t('dm.fileUnreadable'));
    } finally {
      setSending(false);
    }
  };

  const pickFiles = async () => {
    setAttachMenu(false);
    const picked = await DocumentPicker.getDocumentAsync({ copyToCacheDirectory: true, multiple: true });
    if (picked.canceled) return;
    setFiles(current => [...current, ...picked.assets.map(asset => ({
      uri: asset.uri, name: asset.name, mime: asset.mimeType ?? 'application/octet-stream', size: asset.size ?? 0,
    }))]);
  };

  const pickMedia = async (camera: boolean) => {
    setAttachMenu(false);
    const permission = camera ? await ImagePicker.requestCameraPermissionsAsync() : await ImagePicker.requestMediaLibraryPermissionsAsync();
    if (!permission.granted) {
      reportError(null, t(camera ? 'media.cameraDenied' : 'media.photosDenied'));
      return;
    }
    const options: ImagePicker.ImagePickerOptions = { mediaTypes: camera ? ['images'] : ['images', 'videos'], quality: 0.9, allowsMultipleSelection: !camera };
    const picked = camera ? await ImagePicker.launchCameraAsync(options) : await ImagePicker.launchImageLibraryAsync(options);
    if (picked.canceled) return;
    setFiles(current => [...current, ...picked.assets.map((asset, index) => ({
      uri: asset.uri,
      name: asset.fileName ?? `${asset.type === 'video' ? 'video' : 'foto'}-${Date.now()}-${index}.${asset.type === 'video' ? 'mp4' : 'jpg'}`,
      mime: asset.mimeType ?? (asset.type === 'video' ? 'video/mp4' : 'image/jpeg'),
      size: asset.fileSize ?? 0,
    }))]);
  };

  const jumpTo = (id: string) => {
    const index = messages.findIndex(message => message.id === id);
    if (index < 0) return;
    setHighlight(id);
    list.current?.scrollToIndex({ index, viewPosition: 0.5, animated: true });
  };

  const toggleSelected = (message: DmMessageView) => setSelection(current => {
    if (!current) return current;
    if (current.includes(message.id)) return current.filter(id => id !== message.id);
    if (current.length >= MAX_SELECTION) {
      reportError(null, t('chat.selectionLimit', { max: MAX_SELECTION }));
      return current;
    }
    return [...current, message.id];
  });

  const selected = selection ? history.filter(message => selection.includes(message.id)) : [];
  const bottom = keyboard ? spacing.sm : Math.max(insets.bottom, spacing.sm);
  const shown = editing ? editing.content : text;
  const change = (value: string) => {
    if (editing) setEditing({ ...editing, content: value });
    else setText(value);
  };
  const canSendNow = !!(shown.trim() || (!editing && files.length)) && !sending;

  return (
    <KeyboardScreen style={styles.screen}>
      <FlatList
        ref={list}
        inverted
        data={messages}
        keyExtractor={message => message.id}
        contentContainerStyle={styles.list}
        onEndReached={() => void store.loadOlder(peer)}
        onScrollToIndexFailed={info => list.current?.scrollToOffset({ offset: info.averageItemLength * info.index, animated: true })}
        renderItem={({ item }) => {
          const mine = item.author === me;
          const delivery = mine ? deliveryText(item) : null;
          const openMenu = () => selecting ? toggleSelected(item) : !item.deleted && setActionsFor(item);
          const isSelected = !!selection?.includes(item.id);
          return (
            <Pressable
              onLongPress={openMenu}
              onPress={selecting ? () => !item.deleted && toggleSelected(item)
                : item.delivery === 'failed' ? () => void runDm(store.resendMessage(item.peer, item.id), name) : undefined}
              accessibilityState={selecting ? { selected: isSelected } : undefined}
              style={({ pressed }) => [styles.message, highlight === item.id && styles.highlighted, isSelected && styles.selected, pressed && styles.pressed]}
            >
              {selecting ? <Icon name={isSelected ? 'check-circle' : 'radio-button-unchecked'} size={22}
                color={isSelected ? colors.accentPrimary : colors.textMuted} /> : null}
              <Avatar name={author(item.author)} uri={resolveImageUrl(mine ? myAvatar : view?.avatar, '')} />
              <View style={styles.messageBody}>
                <View style={styles.messageHeader}>
                  <Text style={styles.author} numberOfLines={1}>{author(item.author)}</Text>
                  <Text style={styles.time}>{formatTime(item.createdAt)}</Text>
                  {item.editedAt && !item.deleted ? <Text style={styles.time}>{t('chat.messageEdited')}</Text> : null}
                </View>
                {item.deleted ? <Text style={styles.deleted}>{t('chat.messageDeleted')}</Text> : (
                  <>
                    {item.concealed && revealed.covers(item) ? (
                      <ConcealCover conceal={item.concealed} content={{ text: item.content, cards: item.attachments.length }} disabled={selecting} onPress={() => revealed.toggle(item.id)} onLongPress={openMenu} />
                    ) : (
                    <>
                    {item.forwarded ? <ForwardedBadge forwarded={item.forwarded} /> : null}
                    {item.replyTo ? <ReplyQuote reply={replyOf(history.find(message => message.id === item.replyTo), author, item.replyTo)}
                      onPress={() => item.replyTo && jumpTo(item.replyTo)} /> : null}
                    {item.content.trim() ? <Markdown text={item.content} /> : null}
                    {item.attachments.map(attachment => (
                      <AttachmentChip key={attachment.fileId} attachment={attachment} onOpen={() => void openAttachment(item, attachment)} />
                    ))}
                    {item.concealed ? (
                      <ConcealCollapse conceal={item.concealed} disabled={selecting} onPress={() => revealed.toggle(item.id)} onLongPress={openMenu} />
                    ) : null}
                    </>
                    )}
                    {item.reactions.length ? (
                      <Reactions reactions={reactions(item)} disabled={!canSend} onToggle={(value, own) => react(item, value, own)}
                        onDetails={setReactionDetails} onAdd={() => setReactFor(item)} />
                    ) : null}
                  </>
                )}
                {delivery ? (
                  <Text style={[styles.delivery, item.delivery === 'failed' && styles.deliveryFailed]}>
                    {item.delivery === 'failed' ? `${delivery} · ${t('chat.failedRetry')}` : delivery}
                  </Text>
                ) : null}
              </View>
            </Pressable>
          );
        }}
        ListEmptyComponent={state ? <Text style={styles.empty}>{t('dm.noMessages', { nickname: name })}</Text>
          : <View style={styles.emptyLoading}><ActivityIndicator color={colors.accentPrimary} /></View>}
      />
      {selecting ? (
        <View style={[styles.selectionBar, { paddingBottom: bottom }]}>
          <SelectionButton icon="content-copy" label={t('chat.copyMessage')} disabled={!selected.length}
            onPress={() => { copy(selected.map(copiedText).join('\n\n')); setSelection(null); }} />
          <SelectionButton icon="forward" label={t('chat.forwardMessage')} disabled={!selected.some(message => !message.deleted)}
            onPress={() => setForwarding(forwardItems(selected))} />
          <SelectionButton icon="delete" label={t('chat.deleteMessage')} danger
            disabled={!selected.length || !selected.every(message => message.author === me && !message.deleted)}
            onPress={() => confirmDelete(selected.map(message => message.id))} />
        </View>
      ) : (
        <View style={[styles.composer, { paddingBottom: bottom }]}>
          {canSend ? (
            <>
              {editing ? (
                <Banner icon="edit" title={t('chat.editingMessage')} onCancel={() => setEditing(null)} cancelLabel={t('common.cancel')} />
              ) : reply ? (
                <Banner icon="reply" title={t('chat.replyingTo', { user: reply.userNickname })} detail={replyPreviewText(reply, getLanguage())}
                  onCancel={() => setReplyTo(null)} cancelLabel={t('chat.cancelReply')} />
              ) : null}
              {!editing && concealing ? <ConcealPanel value={concealing} onChange={setConcealing} onCancel={() => setConcealing(undefined)} /> : null}
              {!editing && files.length ? (
                <View style={styles.tray}>
                  {files.map((file, index) => (
                    <View key={`${file.uri}:${index}`} style={styles.trayFile}>
                      <Icon name="insert-drive-file" size={16} />
                      <Text style={styles.trayName} numberOfLines={1}>{file.name}</Text>
                      <Pressable accessibilityRole="button" accessibilityLabel={t('dm.removeFile', { name: file.name })} hitSlop={8}
                        onPress={() => setFiles(current => current.filter((_, at) => at !== index))}>
                        <Icon name="close" size={16} />
                      </Pressable>
                    </View>
                  ))}
                </View>
              ) : null}
              {formatting || caret.start !== caret.end ? (
                <FormatBar value={shown} selection={caret} maxLength={DM_MAX_MESSAGE_LENGTH} onEdit={(value, next) => { change(value); select(next); }}
                  onHide={formatting ? () => setFormatting(false) : undefined} />
              ) : null}
              <View style={styles.row}>
                {!editing ? (
                  <Pressable accessibilityRole="button" accessibilityLabel={t('chat.attach')} onPress={() => setAttachMenu(true)}
                    style={({ pressed }) => [styles.round, pressed && styles.pressed]}>
                    <Icon name="add" size={24} color={colors.textSecondary} />
                  </Pressable>
                ) : (
                  <Pressable accessibilityRole="button" accessibilityLabel={t('chat.formatting')} accessibilityState={{ expanded: formatting }}
                    onPress={() => setFormatting(open => !open)} style={({ pressed }) => [styles.round, pressed && styles.pressed]}>
                    <Icon name="text-format" size={24} color={colors.textSecondary} />
                  </Pressable>
                )}
                <TextInput
                  ref={input}
                  style={styles.input}
                  value={shown}
                  onChangeText={value => {
                    change(value);
                    if (!editing && value.trim()) store.typing(peer);
                  }}
                  {...inputProps}
                  placeholder={t('chat.compactInputPlaceholder')}
                  placeholderTextColor={colors.textMuted}
                  selectionColor={colors.accentPrimary}
                  multiline
                  accessibilityLabel={editing ? t('chat.editingMessage') : t('dm.placeholder', { nickname: name })}
                />
                <Pressable accessibilityRole="button" accessibilityLabel={t('chat.emojiAction')} onPress={() => setEmoji(true)}
                  style={({ pressed }) => [styles.round, pressed && styles.pressed]}>
                  <Icon name="mood" size={24} color={colors.textSecondary} />
                </Pressable>
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel={editing ? t('common.save') : t('chat.send')}
                  accessibilityState={{ disabled: !canSendNow, busy: sending }}
                  disabled={!canSendNow}
                  onPress={() => void send()}
                  style={({ pressed }) => [styles.send, !canSendNow && styles.disabled, pressed && styles.pressed]}
                >
                  {sending ? <ActivityIndicator size="small" color={colors.textPrimary} /> : <Icon name={editing ? 'check' : 'send'} size={20} color={colors.textPrimary} />}
                </Pressable>
              </View>
            </>
          ) : <Text style={styles.readOnly}>{view?.blocked ? t('dm.blockedHint') : t('dm.notFriends')}</Text>}
        </View>
      )}

      <MessageActionsSheet
        visible={!!actionsFor}
        title={actionsFor ? author(actionsFor.author) : ''}
        onClose={() => setActionsFor(null)}
        onReact={actionsFor && canSend ? value => {
          react(actionsFor, value, !!me && actionsFor.reactions.some(reaction => reaction.emoji === value && reaction.users.includes(me)));
          setActionsFor(null);
        } : null}
        onMoreReactions={() => { setReactFor(actionsFor); setActionsFor(null); }}
        actions={actionsFor ? actions(actionsFor) : []}
      />
      <EmojiPicker visible={!!reactFor} onClose={() => setReactFor(null)} onPick={value => {
        if (reactFor) react(reactFor, value, !!me && reactFor.reactions.some(reaction => reaction.emoji === value && reaction.users.includes(me)));
        setReactFor(null);
      }} />
      <EmojiPicker visible={emoji} title={t('chat.emojiAction')} onClose={() => setEmoji(false)} onPick={value => {
        const at = Math.min(caret.start, shown.length);
        change(`${shown.slice(0, at)}${value}${shown.slice(caret.end)}`);
        select({ start: at + value.length, end: at + value.length });
        setEmoji(false);
      }} />
      <Sheet visible={attachMenu} onClose={() => setAttachMenu(false)} title={t('chat.attach')}>
        <SheetAction icon="photo-library" label={t('chat.attachGallery')} onPress={() => void pickMedia(false)} />
        <SheetAction icon="photo-camera" label={t('chat.attachCamera')} onPress={() => void pickMedia(true)} />
        <SheetAction icon="attach-file" label={t('chat.attachFile')} onPress={() => void pickFiles()} />
        <SheetAction icon="text-format" label={t('chat.formatting')} selected={formatting}
          onPress={() => { setAttachMenu(false); setFormatting(!formatting); }} />
        <SheetAction icon="visibility-off" label={t('chat.concealToggle')} selected={!!concealing}
          onPress={() => { setAttachMenu(false); setConcealing(concealing ? undefined : {}); }} />
      </Sheet>
      <ConcealReasonSheet message={concealFor} onClose={() => setConcealFor(null)} onConfirm={(messageId, conceal) => {
        setConcealFor(null);
        void runDm(store.concealMessage(peer, messageId, conceal), name);
      }} />
      <Sheet visible={!!reactionDetails} onClose={() => setReactionDetails(null)} title={reactionDetails ? `${reactionDetails.emoji} ${reactionDetails.count}` : ''}>
        <View style={styles.details}>
          {reactionDetails?.names.map((who, index) => <Text key={`${who}-${index}`} style={styles.detailName}>{who}</Text>)}
        </View>
      </Sheet>
      <MediaViewer items={viewer?.items ?? []} index={viewer ? 0 : null} onClose={() => { viewer?.discard(); setViewer(null); }} />
      <ForwardSheet items={forwarding} session={monky.allSessions().find(session => session.client.getStatus() === 'CONNECTED')} dms={store}
        source={{ kind: 'dm', peer }} onClose={sent => { setForwarding(null); if (sent) setSelection(null); }} />
    </KeyboardScreen>
  );
}

function Banner({ icon, title, detail, onCancel, cancelLabel }: { icon: 'edit' | 'reply'; title: string; detail?: string; onCancel: () => void; cancelLabel: string }) {
  return (
    <View style={styles.banner}>
      <Icon name={icon} size={18} color={colors.accentPrimary} />
      <View style={styles.bannerText}>
        <Text style={styles.bannerTitle} numberOfLines={1}>{title}</Text>
        {detail ? <Text style={styles.bannerDetail} numberOfLines={1}>{detail}</Text> : null}
      </View>
      <Pressable accessibilityRole="button" accessibilityLabel={cancelLabel} onPress={onCancel} hitSlop={8}><Icon name="close" size={20} /></Pressable>
    </View>
  );
}

function SelectionButton({ icon, label, onPress, disabled = false, danger = false }: {
  icon: 'content-copy' | 'forward' | 'delete'; label: string; onPress: () => void; disabled?: boolean; danger?: boolean;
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
  center: { alignItems: 'center', justifyContent: 'center' },
  list: { paddingVertical: spacing.sm, flexGrow: 1 },
  // No transform of its own: the inverted list already turns its empty state right side up.
  empty: { fontFamily: fonts.regular, fontSize: fontSize.lg, color: colors.textSecondary, textAlign: 'center', margin: spacing.xl },
  emptyLoading: { marginTop: spacing.xl, alignItems: 'center' },
  message: { flexDirection: 'row', gap: spacing.md, paddingHorizontal: spacing.lg, paddingVertical: spacing.sm },
  highlighted: { backgroundColor: translucent(colors.accentPrimary, 15) },
  selected: { backgroundColor: translucent(colors.accentPrimary, 20) },
  pressed: { backgroundColor: colors.bgCardHover },
  messageBody: { flex: 1, gap: 2 },
  messageHeader: { flexDirection: 'row', alignItems: 'baseline', flexWrap: 'wrap', columnGap: spacing.sm },
  author: { flexShrink: 1, fontFamily: fonts.semibold, fontSize: fontSize.lg, color: colors.textPrimary },
  time: { fontFamily: fonts.regular, fontSize: fontSize.xs, color: colors.textMuted },
  deleted: { fontFamily: fonts.regular, fontSize: fontSize.md, color: colors.textMuted, fontStyle: 'italic' },
  delivery: { fontFamily: fonts.regular, fontSize: fontSize.xs, color: colors.textMuted },
  deliveryFailed: { color: colors.dangerText },
  file: {
    flexDirection: 'row', alignItems: 'center', gap: spacing.sm, padding: spacing.sm, marginTop: spacing.xs, borderRadius: radius.md,
    backgroundColor: colors.bgCard, borderWidth: 1, borderColor: colors.borderColor, maxWidth: 320,
  },
  fileText: { flex: 1 },
  fileName: { fontFamily: fonts.medium, fontSize: fontSize.md, color: colors.textPrimary },
  fileMeta: { fontFamily: fonts.regular, fontSize: fontSize.xs, color: colors.textSecondary },
  tray: { flexDirection: 'row', flexWrap: 'wrap', gap: spacing.sm },
  trayFile: {
    flexDirection: 'row', alignItems: 'center', gap: spacing.xs, paddingHorizontal: spacing.sm, paddingVertical: spacing.xs, maxWidth: 220,
    borderRadius: radius.md, backgroundColor: colors.bgCard, borderWidth: 1, borderColor: colors.borderColor,
  },
  trayName: { flexShrink: 1, fontFamily: fonts.regular, fontSize: fontSize.sm, color: colors.textPrimary },
  ...composerPill,
  disabled: { opacity: 0.4 },
  readOnly: { fontFamily: fonts.regular, fontSize: fontSize.md, color: colors.textSecondary, textAlign: 'center', paddingVertical: spacing.md },
  banner: {
    flexDirection: 'row', alignItems: 'center', gap: spacing.sm, paddingHorizontal: spacing.sm, paddingVertical: spacing.xs,
    borderRadius: radius.md, backgroundColor: translucent(colors.accentPrimary, 15),
  },
  bannerText: { flex: 1 },
  bannerTitle: { fontFamily: fonts.semibold, fontSize: fontSize.sm, color: colors.textPrimary },
  bannerDetail: { fontFamily: fonts.regular, fontSize: fontSize.sm, color: colors.textSecondary },
  selectionBar: { flexDirection: 'row', justifyContent: 'space-around', paddingTop: spacing.sm, backgroundColor: colors.bgSidebar, borderTopWidth: 1, borderTopColor: colors.borderColor },
  selectionButton: { alignItems: 'center', gap: 2, minWidth: 64, paddingVertical: spacing.xs, borderRadius: radius.md },
  selectionLabel: { fontFamily: fonts.medium, fontSize: fontSize.xs, color: colors.textPrimary },
  details: { paddingHorizontal: spacing.lg, paddingBottom: spacing.lg, gap: spacing.sm },
  detailName: { fontFamily: fonts.medium, fontSize: fontSize.lg, color: colors.textPrimary },
});
