import * as Clipboard from 'expo-clipboard';
import * as DocumentPicker from 'expo-document-picker';
import { File } from 'expo-file-system';
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { ActivityIndicator, Alert, FlatList, Pressable, StyleSheet, Text, TextInput, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { formatBytes } from '@monky/client-core';
import type { DmAttachmentView, DmMessageView } from '@monky/shared';
import type { MobileDmStore, MobileDraftFile } from '../app/directMessages';
import { monky } from '../app/monky';
import { useBus } from '../app/useBus';
import { useDirectMessages } from '../app/useDirectMessages';
import { reportError, reportSuccess } from '../components/feedback';
import { peerName, runDm } from '../components/friendActions';
import { Avatar, Icon, KeyboardScreen, useKeyboardVisible } from '../components/ui';
import { getLanguage, i18nEvents, t } from '../i18n';
import type { ScreenProps } from '../navigation';
import { colors, fontSize, fonts, radius, spacing } from '../theme';

function timeOf(createdAt: number): string {
  return new Date(createdAt).toLocaleTimeString(getLanguage(), { hour: '2-digit', minute: '2-digit' });
}

/** A received or sent file: ready ones go to the share sheet, the others say how far they are. */
function AttachmentChip({ attachment, onOpen }: { attachment: DmAttachmentView; onOpen: () => void }) {
  const ready = attachment.state === 'ready' || attachment.state === 'local';
  const status = attachment.state === 'downloading' || attachment.state === 'pending'
    ? t('dm.fileReceiving', { percent: attachment.size ? Math.round((attachment.receivedBytes / attachment.size) * 100) : 0 })
    : attachment.state === 'ready' || attachment.state === 'local' ? formatBytes(attachment.size)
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
      <Icon name={ready ? 'insert-drive-file' : 'downloading'} size={18} />
      <View style={styles.fileText}>
        <Text style={styles.fileName} numberOfLines={1}>{attachment.name}</Text>
        <Text style={styles.fileMeta}>{status}</Text>
      </View>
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

function MessageRow({ dms, message, mine, author, onLongPress }: {
  dms: MobileDmStore; message: DmMessageView; mine: boolean; author: string; onLongPress: () => void;
}) {
  const delivery = mine ? deliveryText(message) : null;
  const resend = message.delivery === 'failed' ? () => void runDm(dms.resendMessage(message.peer, message.id), author) : undefined;
  return (
    <Pressable onLongPress={onLongPress} onPress={resend} style={({ pressed }) => [styles.message, pressed && styles.pressed]}>
      <Avatar name={author} />
      <View style={styles.messageBody}>
        <View style={styles.messageHeader}>
          <Text style={styles.author} numberOfLines={1}>{author}</Text>
          <Text style={styles.time}>{timeOf(message.createdAt)}</Text>
        </View>
        {message.deleted ? <Text style={styles.deleted}>{t('chat.deleted')}</Text> : (
          <>
            {message.content ? <Text style={styles.text} selectable>{message.content}
              {message.editedAt ? <Text style={styles.edited}> ({t('chat.edited')})</Text> : null}</Text> : null}
            {message.attachments.map(attachment => (
              <AttachmentChip key={attachment.fileId} attachment={attachment} onOpen={() => {
                void dms.saveAttachment(message.peer, message.id, attachment.fileId).then(failure => {
                  if (failure) reportError(null, t('dm.fileUnavailable'));
                });
              }} />
            ))}
            {message.reactions.length ? (
              <View style={styles.reactions}>
                {message.reactions.map(reaction => (
                  <View key={reaction.emoji} style={styles.reaction}><Text style={styles.reactionText}>{reaction.emoji} {reaction.users.length}</Text></View>
                ))}
              </View>
            ) : null}
          </>
        )}
        {delivery ? (
          <Text style={[styles.delivery, message.delivery === 'failed' && styles.deliveryFailed]}>
            {message.delivery === 'failed' ? `${delivery} · ${t('chat.failedRetry')}` : delivery}
          </Text>
        ) : null}
      </View>
    </Pressable>
  );
}

/** One end-to-end encrypted conversation with a friend (#743). */
export function DmScreen({ navigation, route }: ScreenProps<'Dm'>) {
  const { peer } = route.params;
  const dms = useDirectMessages(['changed', 'messages', 'typing', 'presence', 'attachment-progress']);
  useBus(i18nEvents, ['language.changed']);
  useBus(monky.bus, ['sessions.changed']);
  const insets = useSafeAreaInsets();
  const keyboard = useKeyboardVisible();
  const saved = dms?.draft(peer);
  const [text, setText] = useState(saved?.text ?? '');
  const [files, setFiles] = useState<MobileDraftFile[]>(saved?.files ?? []);
  const [sending, setSending] = useState(false);
  const draft = useRef({ text, files });
  draft.current = { text, files };

  const name = dms ? peerName(dms, peer) : '';
  const online = dms?.isOnline(peer) ?? false;
  const typing = dms?.isTyping(peer) ?? false;
  useLayoutEffect(() => {
    navigation.setOptions({
      headerTitle: () => (
        <View>
          <Text style={styles.title} numberOfLines={1}>{name}</Text>
          <Text style={styles.subtitle}>{typing ? t('dm.typing') : online ? t('dm.online') : t('dm.offline')}</Text>
        </View>
      ),
    });
  });

  useEffect(() => {
    if (!dms) return undefined;
    void dms.open(peer);
    return () => {
      dms.setDraft(peer, { text: draft.current.text, files: draft.current.files, replyTo: null, editing: null });
      dms.leave(peer);
    };
  }, [dms, peer]);

  if (!dms) return <View style={[styles.screen, styles.center]}><ActivityIndicator color={colors.accentPrimary} /></View>;

  const me = dms.snapshot.me?.publicKey;
  const view = dms.peer(peer);
  const state = dms.conversation(peer);
  const summary = dms.snapshot.conversations.find(conversation => conversation.peer === peer);
  const canSend = view?.relation === 'friend' && !view.blocked && !summary?.readOnly;
  const messages = [...(state?.messages ?? [])].reverse();
  const myName = monky.nickname || t('call.you');

  const attach = async () => {
    const picked = await DocumentPicker.getDocumentAsync({ copyToCacheDirectory: true, multiple: true });
    if (picked.canceled) return;
    setFiles(current => [...current, ...picked.assets.map(asset => ({
      uri: asset.uri, name: asset.name, mime: asset.mimeType ?? 'application/octet-stream', size: asset.size ?? 0,
    }))]);
  };

  const send = async () => {
    const content = text.trim();
    if ((!content && files.length === 0) || sending) return;
    setSending(true);
    try {
      const outgoing = await Promise.all(files.map(async file => ({ name: file.name, mime: file.mime, data: await new File(file.uri).bytes() })));
      if (await runDm(dms.sendMessage(peer, content, outgoing), name)) {
        setText('');
        setFiles([]);
      }
    } catch (error) {
      reportError(error, t('dm.fileUnreadable'));
    } finally {
      setSending(false);
    }
  };

  const actions = (message: DmMessageView) => {
    if (message.deleted) return;
    const mine = message.author === me;
    Alert.alert(mine ? myName : name, undefined, [
      ...(message.content ? [{ text: t('chat.copy'), onPress: () => { void Clipboard.setStringAsync(message.content).then(() => reportSuccess(t('common.copied'))); } }] : []),
      ...(mine ? [{
        text: t('chat.delete'), style: 'destructive' as const, onPress: () => Alert.alert(t('chat.delete'), t('dm.deleteConfirm'), [
          { text: t('common.cancel'), style: 'cancel' },
          { text: t('chat.delete'), style: 'destructive', onPress: () => void runDm(dms.deleteMessage(peer, message.id), name) },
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
        onEndReached={() => void dms.loadOlder(peer)}
        renderItem={({ item }) => {
          const mine = item.author === me;
          return <MessageRow dms={dms} message={item} mine={mine} author={mine ? myName : name} onLongPress={() => actions(item)} />;
        }}
        ListEmptyComponent={state ? <Text style={styles.empty}>{t('dm.noMessages', { nickname: name })}</Text>
          : <View style={styles.emptyLoading}><ActivityIndicator color={colors.accentPrimary} /></View>}
      />
      {files.length ? (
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
      <View style={[styles.composer, { paddingBottom: keyboard ? spacing.sm : Math.max(insets.bottom, spacing.sm) }]}>
        {canSend ? (
          <>
            <Pressable accessibilityRole="button" accessibilityLabel={t('chat.attach')} onPress={() => void attach()}
              style={({ pressed }) => [styles.attach, pressed && styles.pressed]}>
              <Icon name="attach-file" size={22} color={colors.textSecondary} />
            </Pressable>
            <TextInput
              style={styles.input}
              value={text}
              onChangeText={value => {
                setText(value);
                if (value.trim()) dms.typing(peer);
              }}
              placeholder={t('dm.placeholder', { nickname: name })}
              placeholderTextColor={colors.textMuted}
              selectionColor={colors.accentPrimary}
              multiline
              accessibilityLabel={t('dm.placeholder', { nickname: name })}
            />
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={t('chat.send')}
              accessibilityState={{ disabled: (!text.trim() && !files.length) || sending, busy: sending }}
              disabled={(!text.trim() && !files.length) || sending}
              onPress={() => void send()}
              style={({ pressed }) => [styles.send, ((!text.trim() && !files.length) || sending) && styles.disabled, pressed && styles.pressed]}
            >
              {sending ? <ActivityIndicator size="small" color={colors.textPrimary} /> : <Icon name="send" size={20} color={colors.textPrimary} />}
            </Pressable>
          </>
        ) : <Text style={styles.readOnly}>{view?.blocked ? t('dm.blockedHint') : t('dm.notFriends')}</Text>}
      </View>
    </KeyboardScreen>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: colors.bgApp },
  center: { alignItems: 'center', justifyContent: 'center' },
  title: { fontFamily: fonts.semibold, fontSize: fontSize.title, color: colors.textPrimary },
  subtitle: { fontFamily: fonts.regular, fontSize: fontSize.xs, color: colors.textSecondary },
  list: { paddingVertical: spacing.sm, flexGrow: 1 },
  empty: { fontFamily: fonts.regular, fontSize: fontSize.lg, color: colors.textSecondary, textAlign: 'center', margin: spacing.xl, transform: [{ scaleY: -1 }] },
  emptyLoading: { marginTop: spacing.xl, alignItems: 'center' },
  message: { flexDirection: 'row', gap: spacing.md, paddingHorizontal: spacing.lg, paddingVertical: spacing.sm },
  pressed: { backgroundColor: colors.bgCardHover },
  messageBody: { flex: 1, gap: 2 },
  messageHeader: { flexDirection: 'row', alignItems: 'baseline', gap: spacing.sm },
  author: { flexShrink: 1, fontFamily: fonts.semibold, fontSize: fontSize.lg, color: colors.textPrimary },
  time: { fontFamily: fonts.regular, fontSize: fontSize.xs, color: colors.textMuted },
  text: { fontFamily: fonts.regular, fontSize: fontSize.lg, color: colors.textPrimary, lineHeight: 20 },
  edited: { fontFamily: fonts.regular, fontSize: fontSize.xs, color: colors.textMuted },
  deleted: { fontFamily: fonts.regular, fontSize: fontSize.md, color: colors.textMuted, fontStyle: 'italic' },
  delivery: { fontFamily: fonts.regular, fontSize: fontSize.xs, color: colors.textMuted },
  deliveryFailed: { color: colors.dangerText },
  file: {
    flexDirection: 'row', alignItems: 'center', gap: spacing.sm, padding: spacing.sm, marginTop: spacing.xs, borderRadius: radius.md,
    backgroundColor: colors.bgCard, borderWidth: 1, borderColor: colors.borderColor, maxWidth: 320,
  },
  fileText: { flexShrink: 1 },
  fileName: { fontFamily: fonts.medium, fontSize: fontSize.md, color: colors.textPrimary },
  fileMeta: { fontFamily: fonts.regular, fontSize: fontSize.xs, color: colors.textSecondary },
  reactions: { flexDirection: 'row', flexWrap: 'wrap', gap: spacing.xs, marginTop: spacing.xs },
  reaction: { paddingHorizontal: spacing.sm, paddingVertical: 2, borderRadius: radius.full, backgroundColor: colors.bgCard, borderWidth: 1, borderColor: colors.borderColor },
  reactionText: { fontFamily: fonts.medium, fontSize: fontSize.sm, color: colors.textPrimary },
  tray: { flexDirection: 'row', flexWrap: 'wrap', gap: spacing.sm, paddingHorizontal: spacing.md, paddingTop: spacing.sm, borderTopWidth: 1, borderTopColor: colors.borderColor, backgroundColor: colors.bgPanel },
  trayFile: {
    flexDirection: 'row', alignItems: 'center', gap: spacing.xs, paddingHorizontal: spacing.sm, paddingVertical: spacing.xs, maxWidth: 220,
    borderRadius: radius.md, backgroundColor: colors.bgCard, borderWidth: 1, borderColor: colors.borderColor,
  },
  trayName: { flexShrink: 1, fontFamily: fonts.regular, fontSize: fontSize.sm, color: colors.textPrimary },
  composer: {
    flexDirection: 'row', alignItems: 'flex-end', gap: spacing.sm, paddingHorizontal: spacing.md, paddingTop: spacing.sm,
    borderTopWidth: 1, borderTopColor: colors.borderColor, backgroundColor: colors.bgPanel,
  },
  attach: { width: 44, height: 44, borderRadius: radius.full, alignItems: 'center', justifyContent: 'center' },
  input: {
    flex: 1, minHeight: 44, maxHeight: 140, paddingHorizontal: spacing.md, paddingVertical: spacing.sm, borderRadius: radius.lg,
    backgroundColor: colors.bgInput, color: colors.textPrimary, fontFamily: fonts.regular, fontSize: fontSize.lg,
  },
  send: { width: 44, height: 44, borderRadius: radius.full, alignItems: 'center', justifyContent: 'center', backgroundColor: colors.accentPrimary },
  disabled: { opacity: 0.4 },
  readOnly: { flex: 1, fontFamily: fonts.regular, fontSize: fontSize.md, color: colors.textSecondary, textAlign: 'center', paddingVertical: spacing.md },
});
