import * as Clipboard from 'expo-clipboard';
import { useEffect, useLayoutEffect, useState } from 'react';
import {
  ActivityIndicator, Alert, FlatList, Image, Pressable, StyleSheet, Text, TextInput, View,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import {
  LIMITS, MessageType, Permission, getMessageText, messageLengthLimitFor, type AttachmentMeta, type ChatMessage,
} from '@monky/shared';
import {
  canDeleteMessage, fitsChatPacket, queueChatMessage, randomId, resolveAttachmentUrl, transmitChatMessage, uploadAttachment,
} from '@monky/client-core';
import * as DocumentPicker from 'expo-document-picker';
import { monky, type MobileSession } from '../app/monky';
import { useBus } from '../app/useBus';
import { reportError, reportSuccess } from '../components/feedback';
import { Avatar, Icon, KeyboardScreen, useKeyboardVisible } from '../components/ui';
import { getLanguage, i18nEvents, t } from '../i18n';
import type { ScreenProps } from '../navigation';
import { colors, fontSize, fonts, radius, spacing, translucent } from '../theme';

function timeOf(createdAt: number): string {
  return new Date(createdAt).toLocaleTimeString(getLanguage(), { hour: '2-digit', minute: '2-digit' });
}

function Attachments({ attachments, baseUrl }: { attachments: AttachmentMeta[]; baseUrl: string }) {
  return (
    <View style={styles.attachments}>
      {attachments.map(attachment => {
        const url = resolveAttachmentUrl(attachment.url, baseUrl);
        if (attachment.kind === 'image' && url) {
          const ratio = attachment.width && attachment.height ? attachment.width / attachment.height : 4 / 3;
          return <Image key={attachment.id} source={{ uri: url }} style={[styles.image, { aspectRatio: ratio }]}
            accessibilityLabel={attachment.originalName} resizeMode="cover" />;
        }
        return (
          <View key={attachment.id} style={styles.file}>
            <Icon name="insert-drive-file" size={18} />
            <Text style={styles.fileName} numberOfLines={1}>{attachment.originalName}</Text>
          </View>
        );
      })}
    </View>
  );
}

function MessageRow({ message, session, onLongPress }: { message: ChatMessage; session: MobileSession; onLongPress: (message: ChatMessage) => void }) {
  const outgoing = session.stores.chat.getOutgoing(message.id);
  const text = getMessageText(message, getLanguage());
  const retry = () => {
    const again = session.stores.chat.retryOutgoing(message.id);
    if (again) void transmitChatMessage({ client: session.client, server: session.stores.server, chat: session.stores.chat }, again);
  };
  return (
    <Pressable
      onLongPress={() => onLongPress(message)}
      onPress={outgoing?.status === 'failed' ? retry : undefined}
      style={({ pressed }) => [styles.message, pressed && styles.messagePressed]}
      accessibilityHint={outgoing?.status === 'failed' ? t('chat.failedRetry') : undefined}
    >
      <Avatar name={message.userNickname} />
      <View style={styles.messageBody}>
        <View style={styles.messageHeader}>
          <Text style={styles.author} numberOfLines={1}>{message.userNickname}</Text>
          {message.isBot ? <Text style={styles.botBadge}>{t('chat.bot')}</Text> : null}
          <Text style={styles.time}>{timeOf(message.createdAt)}</Text>
        </View>
        {message.deletedAt ? (
          <Text style={styles.deleted}>{t('chat.deleted')}</Text>
        ) : (
          <>
            {text ? <Text style={[styles.text, outgoing && styles.pending]} selectable>{text}
              {message.editedAt ? <Text style={styles.edited}> ({t('chat.edited')})</Text> : null}</Text> : null}
            {message.attachments?.length ? <Attachments attachments={message.attachments} baseUrl={session.client.getHttpBaseUrl()} /> : null}
            {message.reactions?.length ? (
              <View style={styles.reactions}>
                {message.reactions.map(reaction => (
                  <View key={reaction.emoji} style={[styles.reaction, reaction.users.some(user => user.userId === session.stores.server.currentUser?.id) && styles.reactionMine]}>
                    <Text style={styles.reactionText}>{reaction.emoji} {reaction.users.length}</Text>
                  </View>
                ))}
              </View>
            ) : null}
          </>
        )}
        {outgoing ? (
          <Text style={[styles.delivery, outgoing.status === 'failed' && styles.deliveryFailed]}>
            {outgoing.status === 'failed' ? `${outgoing.error ?? t('chat.deliveryFailed')} · ${t('chat.failedRetry')}` : t('chat.sending')}
          </Text>
        ) : null}
      </View>
    </Pressable>
  );
}

export function ChatScreen({ navigation, route }: ScreenProps<'Chat'>) {
  const { key, channelId } = route.params;
  const session = monky.session(key);
  const insets = useSafeAreaInsets();
  const keyboard = useKeyboardVisible();
  const [draft, setDraft] = useState(() => session?.stores.chat.getDraft(channelId) ?? '');
  const [loading, setLoading] = useState(true);
  /** Progress of the file being sent, from 0 to 1; null when none is. */
  const [uploading, setUploading] = useState<number | null>(null);
  useBus(session?.bus, ['chat.message_added', 'chat.message_updated', 'chat.reactions_updated', 'chat.history_loaded',
    'chat.cleared', 'server.updated', 'server.roles_updated']);
  useBus(session?.events, ['network.status']);
  useBus(i18nEvents, ['language.changed']);

  const channel = session?.stores.server.getChannel(channelId);
  useLayoutEffect(() => {
    navigation.setOptions({ title: channel ? `#${channel.name}` : '' });
  });

  const connected = session?.client.getStatus() === 'CONNECTED';
  useEffect(() => {
    if (!session || !connected) return undefined;
    const { chat, server } = session.stores;
    monky.setViewing(key, channelId);
    chat.clearUnread(channelId);
    if (chat.hasMention(channelId)) {
      chat.clearMention(channelId);
      session.client.send(MessageType.CHAT_MENTIONS_READ, { channelId });
    }
    if (server.hasPermission(Permission.READ_MESSAGES, channelId)) {
      setLoading(true);
      session.client.send(MessageType.CHAT_LOAD_HISTORY, { channelId, limit: LIMITS.MAX_HISTORY_MESSAGES_INITIAL });
    }
    const stop = session.bus.on('chat.history_loaded', loaded => { if (loaded?.channelId === channelId) setLoading(false); });
    return () => {
      stop();
      monky.setViewing(null, null);
    };
  }, [session, connected, key, channelId]);

  useEffect(() => () => { session?.stores.chat.setDraft(channelId, draft); }, [session, channelId, draft]);

  useEffect(() => {
    if (!session || !channel) navigation.goBack();
  }, [session, channel, navigation]);
  if (!session || !channel) return null;

  const { server, chat } = session.stores;
  const canSend = connected && server.hasPermission(Permission.SEND_MESSAGES, channelId);
  const limit = messageLengthLimitFor(server.serverDetails);
  // Newest first, for the inverted list; the store keeps them oldest first.
  const messages = [...chat.getMessages(channelId)].reverse();

  const canAttach = canSend && server.hasPermission(Permission.ATTACH_FILES, channelId);

  /** Sends the draft, with the files already uploaded for it; false when it could not go. */
  const sendMessage = (attachmentIds: string[] = []): boolean => {
    const content = draft.trim();
    if ((!content && !attachmentIds.length) || !canSend) return false;
    if (content.length > limit) {
      reportError(null, t('chat.tooLong', { limit }));
      return false;
    }
    const delivery = server.serverDetails?.protocol?.features.includes('chat-delivery');
    const payload = {
      channelId, content, ...(attachmentIds.length ? { attachmentIds } : {}), ...(delivery ? { clientMessageId: randomId() } : {}),
    };
    if (!fitsChatPacket(payload)) {
      reportError(null, t('chat.messagePacketTooLarge'));
      return false;
    }
    try {
      if (delivery) queueChatMessage({ client: session.client, server, chat }, payload);
      else session.client.send(MessageType.CHAT_SEND, payload);
      setDraft('');
      chat.clearDraft(channelId);
      return true;
    } catch (error) {
      reportError(error, t('chat.deliveryFailed'));
      return false;
    }
  };

  /** A file from the phone, uploaded to the server and sent with whatever is typed. */
  const attach = async () => {
    if (!canAttach) {
      reportError(null, t('chat.attachDenied'));
      return;
    }
    const picked = await DocumentPicker.getDocumentAsync({ copyToCacheDirectory: true, multiple: false });
    const asset = picked.canceled ? undefined : picked.assets[0];
    if (!asset) return;
    setUploading(0);
    try {
      const body = await (await fetch(asset.uri)).blob();
      await session.connected();
      const meta = await uploadAttachment(session.client, channelId, { body, name: asset.name }, setUploading).promise;
      sendMessage([meta.id]);
    } catch (error) {
      reportError(error, t('chat.uploadFailed'));
    } finally {
      setUploading(null);
    }
  };

  const actions = (message: ChatMessage) => {
    const text = getMessageText(message, getLanguage());
    const canDelete = !chat.getOutgoing(message.id) && canDeleteMessage(message, server);
    Alert.alert(message.userNickname, undefined, [
      ...(text ? [{ text: t('chat.copy'), onPress: () => { void Clipboard.setStringAsync(text).then(() => reportSuccess(t('common.copied'))); } }] : []),
      ...(canDelete ? [{
        text: t('chat.delete'), style: 'destructive' as const, onPress: () => Alert.alert(t('chat.delete'), t('chat.deleteConfirm'), [
          { text: t('common.cancel'), style: 'cancel' },
          { text: t('chat.delete'), style: 'destructive', onPress: () => {
            session.client.sendRequest(MessageType.CHAT_DELETE, { channelId, messageId: message.id })
              .catch((error: unknown) => reportError(error, t('chat.actionFailed')));
          } },
        ]),
      }] : []),
      { text: t('common.cancel'), style: 'cancel' },
    ]);
  };

  return (
    <KeyboardScreen style={styles.screen}>
      <FlatList
        inverted
        data={messages}
        keyExtractor={message => message.id}
        contentContainerStyle={styles.list}
        renderItem={({ item }) => <MessageRow message={item} session={session} onLongPress={actions} />}
        ListEmptyComponent={loading && connected ? (
          <View style={styles.center}><ActivityIndicator color={colors.accentPrimary} /><Text style={styles.empty}>{t('chat.loading')}</Text></View>
        ) : <Text style={styles.empty}>{t('chat.empty')}</Text>}
      />
      <View style={[styles.composer, { paddingBottom: keyboard ? spacing.sm : Math.max(insets.bottom, spacing.sm) }]}>
        {canSend ? (
          <>
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={uploading === null ? t('chat.attach') : t('chat.uploading', { percent: Math.round(uploading * 100) })}
              accessibilityState={{ disabled: !canAttach || uploading !== null, busy: uploading !== null }}
              disabled={uploading !== null}
              onPress={() => void attach()}
              style={({ pressed }) => [styles.attach, !canAttach && styles.sendDisabled, pressed && styles.sendPressed]}
            >
              {uploading === null
                ? <Icon name="attach-file" size={22} color={colors.textSecondary} />
                : <Text style={styles.progress}>{Math.round(uploading * 100)}%</Text>}
            </Pressable>
            <TextInput
              style={styles.input}
              value={draft}
              onChangeText={setDraft}
              placeholder={t('chat.placeholder', { channel: channel.name })}
              placeholderTextColor={colors.textMuted}
              selectionColor={colors.accentPrimary}
              multiline
              accessibilityLabel={t('chat.placeholder', { channel: channel.name })}
            />
            <Pressable accessibilityRole="button" accessibilityLabel={t('chat.send')} disabled={!draft.trim()} onPress={() => sendMessage()}
              style={({ pressed }) => [styles.send, !draft.trim() && styles.sendDisabled, pressed && styles.sendPressed]}>
              <Icon name="send" size={20} color={colors.textPrimary} />
            </Pressable>
          </>
        ) : <Text style={styles.readOnly}>{connected ? t('chat.readOnly') : t('server.offline')}</Text>}
      </View>
    </KeyboardScreen>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: colors.bgApp },
  list: { paddingVertical: spacing.sm, flexGrow: 1 },
  center: { alignItems: 'center', gap: spacing.sm, marginTop: spacing.xl },
  attach: { width: 44, height: 44, borderRadius: radius.full, alignItems: 'center', justifyContent: 'center' },
  progress: { fontFamily: fonts.semibold, fontSize: fontSize.xs, color: colors.accentPrimary },
  empty: { fontFamily: fonts.regular, fontSize: fontSize.lg, color: colors.textSecondary, textAlign: 'center', margin: spacing.xl, transform: [{ scaleY: -1 }] },
  message: { flexDirection: 'row', gap: spacing.md, paddingHorizontal: spacing.lg, paddingVertical: spacing.sm },
  messagePressed: { backgroundColor: colors.bgCardHover },
  messageBody: { flex: 1, gap: 2 },
  messageHeader: { flexDirection: 'row', alignItems: 'baseline', gap: spacing.sm },
  author: { flexShrink: 1, fontFamily: fonts.semibold, fontSize: fontSize.lg, color: colors.textPrimary },
  botBadge: {
    fontFamily: fonts.bold, fontSize: 9, color: colors.textPrimary, backgroundColor: colors.accentPrimary,
    paddingHorizontal: 4, borderRadius: radius.sm, overflow: 'hidden',
  },
  time: { fontFamily: fonts.regular, fontSize: fontSize.xs, color: colors.textMuted },
  text: { fontFamily: fonts.regular, fontSize: fontSize.lg, color: colors.textPrimary, lineHeight: 20 },
  pending: { color: colors.textSecondary },
  edited: { fontFamily: fonts.regular, fontSize: fontSize.xs, color: colors.textMuted },
  deleted: { fontFamily: fonts.regular, fontSize: fontSize.md, color: colors.textMuted, fontStyle: 'italic' },
  delivery: { fontFamily: fonts.regular, fontSize: fontSize.xs, color: colors.textMuted },
  deliveryFailed: { color: colors.dangerText },
  attachments: { gap: spacing.sm, marginTop: spacing.xs },
  image: { width: '100%', maxWidth: 320, borderRadius: radius.md, backgroundColor: colors.bgCard },
  file: {
    flexDirection: 'row', alignItems: 'center', gap: spacing.sm, padding: spacing.sm, borderRadius: radius.md,
    backgroundColor: colors.bgCard, borderWidth: 1, borderColor: colors.borderColor, maxWidth: 320,
  },
  fileName: { flexShrink: 1, fontFamily: fonts.regular, fontSize: fontSize.md, color: colors.textPrimary },
  reactions: { flexDirection: 'row', flexWrap: 'wrap', gap: spacing.xs, marginTop: spacing.xs },
  reaction: { paddingHorizontal: spacing.sm, paddingVertical: 2, borderRadius: radius.full, backgroundColor: colors.bgCard, borderWidth: 1, borderColor: colors.borderColor },
  reactionMine: { borderColor: colors.accentPrimary, backgroundColor: translucent(colors.accentPrimary, 15) },
  reactionText: { fontFamily: fonts.medium, fontSize: fontSize.sm, color: colors.textPrimary },
  composer: {
    flexDirection: 'row', alignItems: 'flex-end', gap: spacing.sm, paddingHorizontal: spacing.md, paddingTop: spacing.sm,
    backgroundColor: colors.bgSidebar, borderTopWidth: 1, borderTopColor: colors.borderColor,
  },
  input: {
    flex: 1, maxHeight: 140, minHeight: 44, paddingHorizontal: spacing.md, paddingVertical: spacing.sm, borderRadius: radius.lg,
    backgroundColor: colors.bgInput, borderWidth: 1, borderColor: colors.borderColor, color: colors.textPrimary,
    fontFamily: fonts.regular, fontSize: fontSize.lg,
  },
  send: { width: 44, height: 44, borderRadius: radius.full, backgroundColor: colors.accentPrimary, alignItems: 'center', justifyContent: 'center' },
  sendDisabled: { opacity: 0.4 },
  sendPressed: { backgroundColor: colors.accentActive },
  readOnly: { flex: 1, fontFamily: fonts.regular, fontSize: fontSize.md, color: colors.textMuted, paddingVertical: spacing.md, textAlign: 'center' },
});
