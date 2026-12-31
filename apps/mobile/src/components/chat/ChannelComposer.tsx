import * as DocumentPicker from 'expo-document-picker';
import * as ImagePicker from 'expo-image-picker';
import { useEffect, useImperativeHandle, useMemo, useRef, useState, type ComponentRef, type Ref } from 'react';
import { ActivityIndicator, Pressable, ScrollView, StyleSheet, Text, TextInput, View } from 'react-native';
import { MessageType, Permission, messageLengthLimitFor, type ChatMessage, type MessageConcealRequest, type ResolvedMessageBlock, type SlashCommand } from '@monky/shared';
import {
  ChannelTypingSender, applyMention, channelSendBlocker, commandDeniedReason, composeChatMessage, concealBlocker, mentionCandidates, mentionQueryAt, messageEditErrorText,
  parseTypedCommand, queueChatMessage, replyPreviewText, resolveImageUrl, saveMessageEdit, stickerToken, uploadAttachment, type MentionCandidate, type MentionQuery,
} from '@monky/client-core';
import { useAttachmentTray } from '../../app/attachmentTray';
import { botLocaleFor } from '../../app/bots';
import { selectCommand } from '../../app/commandInvocation';
import type { MobileSession } from '../../app/monky';
import type { PhoneSticker } from '../../app/stickers';
import { TrayFiles, type PickedFile } from '../../app/trayFiles';
import { useBus } from '../../app/useBus';
import { getLanguage, t } from '../../i18n';
import { colors, fontSize, fonts, radius, spacing, translucent } from '../../theme';
import { composerPill } from './composerPill';
import { EmojiPicker } from '../EmojiPicker';
import { reportError } from '../feedback';
import { Sheet, SheetAction } from '../Sheet';
import { Avatar, Icon, StatusDot } from '../ui';
import { CommandComposer } from './CommandComposer';
import { CommandPicker } from './CommandPicker';
import { ComposeLinkPreview } from './ComposeLinkPreview';
import { ComposerBanner } from './ComposerBanner';
import { FormatBar } from './FormatBar';
import { ConcealPanel } from './MessageConceal';
import { useTextSelection } from './useTextSelection';

export interface ComposerHandle {
  /** Quotes `message` in the next message: one quote per block where the server has blocks. */
  startReply(message: ChatMessage): void;
  startEdit(message: ChatMessage): void;
}

/**
 * A channel's composer, with what the desktop's has: replies, editing, @-mentions, emoji, files, photos,
 * camera and polls. Sending follows the same composition rule (`composeChatMessage`).
 */
export function ChannelComposer({ session, channelId, channelName, onCreatePoll, onConfigureBot, bottomInset, ref }: {
  session: MobileSession;
  channelId: string;
  channelName: string;
  onCreatePoll: () => void;
  /** Opens a bot's settings, from the commands list of a bot that offers none. */
  onConfigureBot: (botId: string) => void;
  bottomInset: number;
  ref?: Ref<ComposerHandle>;
}) {
  const { client, stores: { server, chat } } = session;
  useBus(session.bus, ['chat.message_edit_updated', 'server.updated', 'server.roles_updated', 'chat.command_draft_updated',
    'chat.commands_updated']);
  /** Typed text that names several bots' commands: the list asks which one. */
  const [ambiguous, setAmbiguous] = useState<SlashCommand[] | null>(null);
  const [text, setText] = useState(() => chat.getDraft(channelId));
  const { selection, select, inputProps } = useTextSelection();
  const [formatting, setFormatting] = useState(false);
  const [, setVersion] = useState(0);
  const [emoji, setEmoji] = useState(false);
  const [attachMenu, setAttachMenu] = useState(false);
  const input = useRef<ComponentRef<typeof TextInput>>(null);
  const tray = useAttachmentTray(session, channelId, chat.unsentFilesOf(channelId, TrayFiles));
  const edit = chat.getMessageEdit(channelId);
  const connected = client.getStatus() === 'CONNECTED';
  const blocker = connected ? channelSendBlocker(server, channelId) : t('server.offline');
  const canSend = !blocker;
  const canAttach = canSend && server.hasPermission(Permission.ATTACH_FILES, channelId);
  const features = server.serverDetails?.protocol?.features ?? [];
  const blocks = chat.getBlockDraft(channelId);
  const reply = chat.getReplyDraft(channelId);
  const conceal = chat.getConcealDraft(channelId);
  const shown = edit ? edit.content : text;
  const typing = useMemo(() => new ChannelTypingSender(client, channelId, () =>
    client.getStatus() === 'CONNECTED' && !!server.serverDetails?.protocol?.features.includes('channel-typing') &&
    !channelSendBlocker(server, channelId)), [client, server, channelId]);

  useEffect(() => () => typing.stop(), [typing]);
  useEffect(() => { if (!canSend || edit) typing.stop(); }, [typing, canSend, edit]);
  useEffect(() => () => { chat.setDraft(channelId, text); }, [chat, channelId, text]);

  useImperativeHandle(ref, () => ({
    startReply(message) {
      if (edit || !canSend || message.deletedAt || message.isSystem || message.isEphemeral || chat.getOutgoing(message.id)) return;
      if (features.includes('chat-blocks')) {
        chat.setBlockDraft(channelId, [...chat.getBlockDraft(channelId), { type: 'reply', messageId: message.id, reply: chat.messageReply(message) }]);
      } else chat.setReplyDraft(channelId, message);
      setVersion(value => value + 1);
      input.current?.focus();
    },
    startEdit(message) {
      const previous = chat.getMessageEdit(channelId);
      if (previous) {
        if (previous.message.id !== message.id && !previous.pending) chat.setMessageEditPending(channelId, previous, false, 'in-progress');
        reportError(null, t('chat.editInProgress'));
        return;
      }
      chat.setDraft(channelId, text);
      chat.beginMessageEdit(message);
      input.current?.focus();
    },
  }), [edit, canSend, chat, channelId, features, text]);

  const mention: MentionQuery | null = !edit && selection.start === selection.end ? mentionQueryAt(shown, selection.start) : null;
  const suggestions: MentionCandidate[] = mention ? mentionCandidates(server, channelId, mention.query, t('chat.everyoneMentionToken')) : [];

  const moveCaret = (caret: number) => select({ start: caret, end: caret });

  const change = (value: string) => {
    typing.input(!edit && !!value.trim());
    if (edit) chat.setMessageEditContent(channelId, value);
    else setText(value);
    setAmbiguous(null);
  };

  const pickCommand = (command: SlashCommand) => {
    const typed = parseTypedCommand(text, chat.getCommands(), entry => botLocaleFor(session, entry.botId));
    setAmbiguous(null);
    if (selectCommand(session, channelId, command, typed.kind === 'command' || typed.kind === 'ambiguous' ? typed.text : '')) {
      setText('');
      moveCaret(0);
    }
  };

  const pickMention = (candidate: MentionCandidate) => {
    if (!mention) return;
    const applied = applyMention(shown, selection.start, mention, candidate);
    change(applied.text);
    moveCaret(applied.caret);
  };

  const insert = (value: string) => {
    const at = Math.min(selection.start, shown.length);
    change(`${shown.slice(0, at)}${value}${shown.slice(selection.end)}`);
    moveCaret(at + value.length);
  };

  const removeBlock = (index: number) => {
    chat.setBlockDraft(channelId, blocks.filter((_, at) => at !== index));
    setVersion(value => value + 1);
  };

  const cancelReply = () => {
    chat.setReplyDraft(channelId);
    setVersion(value => value + 1);
  };

  const setConceal = (next?: MessageConcealRequest) => {
    chat.setConcealDraft(channelId, next);
    setVersion(value => value + 1);
  };

  const cancelEdit = () => {
    if (edit && !edit.pending) chat.finishMessageEdit(channelId, edit);
  };

  const deliver = async ({ payload, preview }: Extract<ReturnType<typeof composeChatMessage>, { payload: unknown }>) => {
    if (payload.clientMessageId) queueChatMessage({ client, server, chat }, payload, preview);
    else if (payload.blocks) await client.sendRequest<ChatMessage>(MessageType.CHAT_SEND, payload);
    else client.send(MessageType.CHAT_SEND, payload);
  };

  const send = async () => {
    if (edit) {
      const result = await saveMessageEdit({ client, server, chat }, channelId);
      if (result.kind === 'denied') reportError(null, result.reason);
      else if (result.kind === 'refused') reportError(null, messageEditErrorText(result.error, server));
      return;
    }
    if (!canSend) return;
    // A message that starts with a command's name runs the command instead; nothing goes to the chat.
    const typed = parseTypedCommand(blocks.length ? '' : text, chat.getCommands(), command => botLocaleFor(session, command.botId));
    if (typed.kind !== 'chat') {
      const denied = commandDeniedReason(server, channelId);
      if (denied) reportError(null, denied);
      else if (typed.kind === 'command') pickCommand(typed.command);
      else if (typed.kind === 'ambiguous') {
        setAmbiguous(typed.commands);
        reportError(null, t('botChat.commandAmbiguous'));
      } else reportError(null, t('botChat.commandUnavailable'));
      return;
    }
    if (tray.uploading) return;
    const outcome = composeChatMessage({ channelId, typed: text, blockDraft: blocks, reply, attachments: tray.uploaded, server, conceal });
    if (outcome.kind === 'empty') return;
    if (outcome.kind === 'refused') {
      reportError(null, outcome.error);
      return;
    }
    try {
      typing.stop();
      await deliver(outcome);
    } catch (error) {
      reportError(error, t('chat.deliveryFailed'));
      return;
    }
    chat.setBlockDraft(channelId, []);
    chat.setReplyDraft(channelId);
    chat.setConcealDraft(channelId);
    chat.clearDraft(channelId);
    tray.clear();
    setText('');
    moveCaret(0);
  };

  /** A sticker goes on its own, at once, taking the reply and the cover that were being written. */
  const sendSticker = async (sticker: PhoneSticker) => {
    setEmoji(false);
    if (reply?.deleted) {
      reportError(null, t('chat.replyUnavailable'));
      return;
    }
    const refused = conceal && concealBlocker(server);
    if (refused) {
      reportError(null, refused);
      return;
    }
    const connection = client.getConnectionId();
    try {
      const body = await (await fetch(sticker.uri)).blob();
      const meta = await uploadAttachment(client, channelId, { body, name: sticker.name }).promise;
      // The connection that got the file may be gone, and with it the file.
      if (client.getConnectionId() !== connection) throw new Error(t('chat.stickerSendFailed'));
      const outcome = composeChatMessage({ channelId, typed: stickerToken(meta.id), blockDraft: [], reply, attachments: [meta], server, conceal });
      if (outcome.kind === 'empty') return;
      if (outcome.kind === 'refused') {
        reportError(null, outcome.error);
        return;
      }
      await deliver(outcome);
      if (chat.getReplyDraft(channelId) === reply) chat.setReplyDraft(channelId);
      if (chat.getConcealDraft(channelId) === conceal) chat.setConcealDraft(channelId);
      setVersion(value => value + 1);
    } catch (error) {
      reportError(error, t('chat.stickerSendFailed'));
    }
  };

  const pickFiles = async () => {
    setAttachMenu(false);
    const picked = await DocumentPicker.getDocumentAsync({ copyToCacheDirectory: true, multiple: true });
    if (!picked.canceled) void tray.add(picked.assets.map((asset): PickedFile => ({ uri: asset.uri, name: asset.name, size: asset.size })));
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
    void tray.add(picked.assets.map((asset, index): PickedFile => ({
      uri: asset.uri,
      name: asset.fileName ?? `${asset.type === 'video' ? 'video' : 'foto'}-${Date.now()}-${index}.${asset.type === 'video' ? 'mp4' : 'jpg'}`,
      size: asset.fileSize,
    })));
  };

  if (!canSend) {
    return (
      <View style={[styles.composer, { paddingBottom: bottomInset }]}>
        <Text style={styles.readOnly}>{blocker}</Text>
      </View>
    );
  }
  if (!edit && chat.getCommandDraft(channelId)) return <CommandComposer session={session} channelId={channelId} bottomInset={bottomInset} />;
  // A "/" at the very start, then the command's name so far, opens the bots' commands.
  const commandQuery = !edit && !blocks.length ? /^\/([a-z0-9_-]*)$/i.exec(shown.slice(0, selection.start))?.[1]?.toLowerCase() : undefined;

  const quotes = blocks.flatMap((block, index): Array<{ index: number; block: Extract<ResolvedMessageBlock, { type: 'reply' }> }> =>
    block.type === 'reply' ? [{ index, block }] : []);
  const canSendNow = !!(shown.trim() || tray.uploaded.length || quotes.length) && !tray.uploading && !edit?.pending;

  return (
    <View style={[styles.composer, { paddingBottom: bottomInset }]}>
      {commandQuery !== undefined || ambiguous ? (
        <CommandPicker session={session} channelId={channelId} query={commandQuery ?? ''} only={ambiguous ?? undefined}
          onPick={pickCommand} onConfigureBot={onConfigureBot} />
      ) : null}
      {suggestions.length ? (
        <ScrollView style={styles.suggestions} keyboardShouldPersistTaps="always">
          {suggestions.map(candidate => (
            <Pressable key={candidate.kind === 'user' ? candidate.user.id : candidate.token} accessibilityRole="button"
              accessibilityLabel={candidate.kind === 'user' ? candidate.user.nickname : `@${candidate.token}`}
              onPress={() => pickMention(candidate)} style={({ pressed }) => [styles.suggestion, pressed && styles.pressed]}>
              {candidate.kind === 'user' ? (
                <>
                  <Avatar name={candidate.user.nickname} uri={resolveImageUrl(candidate.user.avatarUrl, client.getHttpBaseUrl())} size={24} />
                  <Text style={styles.suggestionName} numberOfLines={1}>{candidate.user.nickname}</Text>
                  <StatusDot tone={candidate.user.status === 'DISCONNECTED' ? 'offline' : 'online'} />
                </>
              ) : (
                <>
                  <Icon name="campaign" size={20} color={colors.accentPrimary} />
                  <Text style={styles.suggestionName}>@{candidate.token}</Text>
                  <Text style={styles.suggestionHint} numberOfLines={1}>{t('chat.everyoneMentionHint')}</Text>
                </>
              )}
            </Pressable>
          ))}
        </ScrollView>
      ) : null}
      {edit ? (
        <ComposerBanner icon="edit" title={t('chat.editingMessage')} onCancel={cancelEdit} cancelLabel={t('common.cancel')} busy={edit.pending} />
      ) : null}
      {!edit && reply ? (
        <ComposerBanner icon="reply" title={t('chat.replyingTo', { user: reply.userNickname })} detail={replyPreviewText(reply, getLanguage())}
          onCancel={cancelReply} cancelLabel={t('chat.cancelReply')} />
      ) : null}
      {!edit ? quotes.map(({ index, block }) => (
        <ComposerBanner key={`${block.messageId}-${index}`} icon="reply" title={t('chat.replyingTo', { user: block.reply.userNickname })}
          detail={replyPreviewText(block.reply, getLanguage())} onCancel={() => removeBlock(index)} cancelLabel={t('chat.cancelReply')} />
      )) : null}
      {!edit && blocks.some(block => block.type !== 'reply') ? (
        <Text style={styles.blocksNote}>{t('chat.composerBlocksKept', { count: blocks.filter(block => block.type !== 'reply').length })}</Text>
      ) : null}
      {!edit && conceal ? <ConcealPanel key={channelId} value={conceal} onChange={setConceal} onCancel={() => setConceal()} /> : null}
      {!edit && tray.items.length ? (
        <ScrollView horizontal contentContainerStyle={styles.tray} keyboardShouldPersistTaps="always">
          {tray.items.map(item => (
            <View key={item.key} style={styles.chip}>
              {item.meta ? <Icon name="check-circle" size={16} color={colors.success} />
                : <Text style={styles.chipProgress}>{Math.round(item.progress * 100)}%</Text>}
              <Text style={styles.chipName} numberOfLines={1}>{item.name}</Text>
              <Pressable accessibilityRole="button" accessibilityLabel={t('dm.removeFile', { name: item.name })} onPress={() => tray.remove(item.key)} hitSlop={8}>
                <Icon name="close" size={16} />
              </Pressable>
            </View>
          ))}
        </ScrollView>
      ) : null}
      <ComposeLinkPreview key={edit?.message.id ?? ''} text={shown} />
      <View style={styles.row}>
        {!edit ? (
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
          onBlur={() => typing.stop()}
          ref={input}
          style={styles.input}
          value={shown}
          onChangeText={change}
          {...inputProps}
          placeholder={t('chat.compactInputPlaceholder')}
          placeholderTextColor={colors.textMuted}
          selectionColor={colors.accentPrimary}
          multiline
          editable={!edit?.pending}
          accessibilityLabel={edit ? t('chat.editingMessage') : t('chat.placeholder', { channel: channelName })}
        />
        <Pressable accessibilityRole="button" accessibilityLabel={t('chat.emojiAction')} onPress={() => setEmoji(true)}
          style={({ pressed }) => [styles.round, pressed && styles.pressed]}>
          <Icon name="mood" size={24} color={colors.textSecondary} />
        </Pressable>
        <Pressable accessibilityRole="button" accessibilityLabel={edit ? t('common.save') : t('chat.send')}
          accessibilityState={{ disabled: !canSendNow, busy: edit?.pending }} disabled={!canSendNow} onPress={() => void send()}
          style={({ pressed }) => [styles.send, !canSendNow && styles.disabled, pressed && styles.sendPressed]}>
          {edit?.pending ? <ActivityIndicator color={colors.textPrimary} /> : <Icon name={edit ? 'check' : 'send'} size={20} color={colors.textPrimary} />}
        </Pressable>
      </View>
      {/* Under the field: with text selected, the phone's own cut and copy menu covers what is above it. */}
      <FormatBar visible={(formatting || selection.start !== selection.end) && !edit?.pending}
        value={shown} selection={selection} maxLength={messageLengthLimitFor(server.serverDetails)}
        onEdit={(value, next) => { change(value); select(next); }} onHide={formatting ? () => setFormatting(false) : undefined} />
      <EmojiPicker visible={emoji} title={t('chat.emojiAction')} onClose={() => setEmoji(false)} onPick={value => { insert(value); setEmoji(false); }}
        stickers={edit ? undefined : { onPick: sticker => void sendSticker(sticker), disabledReason: canAttach ? undefined : t('chat.stickerPermissionDenied') }} />
      <Sheet visible={attachMenu} onClose={() => setAttachMenu(false)} title={t('chat.attach')}>
        <SheetAction icon="photo-library" label={t('chat.attachGallery')} onPress={() => void pickMedia(false)}
          disabledReason={canAttach ? undefined : t('chat.attachDenied')} />
        <SheetAction icon="photo-camera" label={t('chat.attachCamera')} onPress={() => void pickMedia(true)}
          disabledReason={canAttach ? undefined : t('chat.attachDenied')} />
        <SheetAction icon="attach-file" label={t('chat.attachFile')} onPress={() => void pickFiles()}
          disabledReason={canAttach ? undefined : t('chat.attachDenied')} />
        <SheetAction icon="poll" label={t('poll.create')} onPress={() => { setAttachMenu(false); onCreatePoll(); }}
          disabledReason={features.includes('native-polls') ? undefined : t('chat.featureUpdateRequired')} />
        <SheetAction icon="text-format" label={t('chat.formatting')} selected={formatting}
          onPress={() => { setAttachMenu(false); setFormatting(!formatting); }} />
        <SheetAction icon="visibility-off" label={t('chat.concealToggle')} selected={!!conceal}
          onPress={() => { setAttachMenu(false); setConceal(conceal ? undefined : {}); }}
          disabledReason={conceal ? undefined : concealBlocker(server) ?? undefined} />
      </Sheet>
    </View>
  );
}

const styles = StyleSheet.create({
  ...composerPill,
  pressed: { backgroundColor: colors.bgCardHover },
  sendPressed: { backgroundColor: colors.accentActive },
  disabled: { opacity: 0.4 },
  readOnly: { fontFamily: fonts.regular, fontSize: fontSize.md, color: colors.textMuted, paddingVertical: spacing.md, textAlign: 'center' },
  blocksNote: { fontFamily: fonts.regular, fontSize: fontSize.xs, color: colors.textMuted },
  tray: { gap: spacing.xs },
  chip: {
    flexDirection: 'row', alignItems: 'center', gap: spacing.xs, maxWidth: 220, paddingHorizontal: spacing.sm, paddingVertical: spacing.xs,
    borderRadius: radius.full, backgroundColor: colors.bgCard, borderWidth: 1, borderColor: colors.borderColor,
  },
  chipProgress: { fontFamily: fonts.semibold, fontSize: fontSize.xs, color: colors.accentPrimary },
  chipName: { flexShrink: 1, fontFamily: fonts.regular, fontSize: fontSize.sm, color: colors.textPrimary },
  suggestions: { maxHeight: 220, borderRadius: radius.md, backgroundColor: colors.bgPanel, borderWidth: 1, borderColor: colors.borderColor },
  suggestion: { flexDirection: 'row', alignItems: 'center', gap: spacing.sm, minHeight: 44, paddingHorizontal: spacing.md },
  suggestionName: { flexShrink: 1, fontFamily: fonts.medium, fontSize: fontSize.lg, color: colors.textPrimary },
  suggestionHint: { flex: 1, fontFamily: fonts.regular, fontSize: fontSize.sm, color: colors.textMuted },
});
