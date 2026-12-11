import * as DocumentPicker from 'expo-document-picker';
import * as ImagePicker from 'expo-image-picker';
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { ActivityIndicator, Alert, FlatList, Image, Pressable, StyleSheet, Text, TextInput, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import {
  MessageType, Permission, messageLengthLimitFor, type ForumCursor, type ForumPost, type ForumPostSaved,
} from '@monky/shared';
import { deletedChannelOf, forumListResult, forumPostRules, forumPostSavedOf, randomId, resolveAttachmentUrl } from '@monky/client-core';
import { useAttachmentTray, type PickedFile } from '../app/attachmentTray';
import { monky, type MobileSession } from '../app/monky';
import { useBus } from '../app/useBus';
import { formatDateTime } from '../components/chat/ChannelMessage';
import { reportError } from '../components/feedback';
import { Sheet, SheetAction } from '../components/Sheet';
import { Button, Field, Icon, PillChoices } from '../components/ui';
import { i18nEvents, t } from '../i18n';
import type { ScreenProps } from '../navigation';
import { colors, fontSize, fonts, radius, spacing } from '../theme';

type Sort = 'latest' | 'newest' | 'oldest';

const SEARCH_DELAY_MS = 350;

/** A whole, non-negative count the server sent, or 0. */
const whole = (value: unknown) => typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 ? value : 0;

/** Whether `post` sits above `other` in the order the list is in. */
function before(post: ForumPost, other: ForumPost, sort: Sort): boolean {
  if (post.pinned !== other.pinned) return post.pinned;
  const at = (entry: ForumPost) => sort === 'latest' ? entry.updatedAt : entry.createdAt;
  return sort === 'oldest' ? at(post) < at(other) : at(post) > at(other);
}

/**
 * A forum channel: its posts, searched and ordered as on the desktop, a new one, and what its author and
 * the channel managers may do with each. A post opens as the chat of its own channel.
 */
export function ForumScreen({ navigation, route }: ScreenProps<'Forum'>) {
  const { key, channelId } = route.params;
  const session = monky.session(key);
  const insets = useSafeAreaInsets();
  useBus(session?.bus, ['server.updated', 'server.roles_updated']);
  useBus(session?.events, ['network.status']);
  useBus(i18nEvents, ['language.changed']);
  const [posts, setPosts] = useState<ForumPost[]>([]);
  const [query, setQuery] = useState('');
  const [sort, setSort] = useState<Sort>('latest');
  const [loading, setLoading] = useState(true);
  const [more, setMore] = useState<{ offset: number; cursor?: ForumCursor } | null>(null);
  const [menuFor, setMenuFor] = useState<ForumPost | null>(null);
  const [renaming, setRenaming] = useState<{ post: ForumPost; title: string } | null>(null);
  const [creating, setCreating] = useState(false);
  const generation = useRef(0);
  const channel = session?.stores.server.getChannel(channelId);
  const connected = session?.client.getStatus() === 'CONNECTED';

  useLayoutEffect(() => {
    navigation.setOptions({ title: channel?.name ?? t('forum.title') });
  });

  const load = useCallback(async (page?: { offset: number; cursor?: ForumCursor }) => {
    if (!session || session.client.getStatus() !== 'CONNECTED') return;
    const current = page ? generation.current : ++generation.current;
    setLoading(true);
    try {
      const cursor = session.stores.server.serverDetails?.protocol?.features.includes('forum-cursor');
      const result = forumListResult(await session.client.sendRequest<unknown>(MessageType.FORUM_LIST, {
        channelId, sort, ...(query.trim() ? { query: query.trim() } : {}),
        ...(page ? cursor && page.cursor ? { after: page.cursor } : { offset: page.offset } : {}),
      }));
      if (current !== generation.current) return;
      if (!result) throw new Error(t('community.actionFailed'));
      setPosts(shown => {
        const known = page ? shown : [];
        return [...known, ...result.posts.filter(post => !known.some(entry => entry.channelId === post.channelId))];
      });
      setMore(result.hasMore ? { offset: result.nextOffset, cursor: result.nextCursor } : null);
    } catch (error) {
      if (current === generation.current) reportError(error, t('community.actionFailed'));
    } finally {
      if (current === generation.current) setLoading(false);
    }
  }, [session, channelId, sort, query]);

  // A new search or order replaces the list; typing waits a moment before asking.
  useEffect(() => {
    if (!connected) return undefined;
    const timer = setTimeout(() => void load(), query ? SEARCH_DELAY_MS : 0);
    return () => clearTimeout(timer);
  }, [connected, load, query]);

  // Saved, moved and deleted posts arrive as they happen.
  useEffect(() => {
    if (!session) return undefined;
    return session.client.onEvent((event, payload) => {
      const saved = event === `message.${MessageType.FORUM_POST_SAVED}` ? forumPostSavedOf(payload) : null;
      if (saved && saved.post.forumId === channelId) {
        const { post, deleted } = saved;
        setPosts(shown => {
          const rest = shown.filter(entry => entry.channelId !== post.channelId);
          if (deleted) return rest;
          const index = rest.findIndex(entry => before(post, entry, sort));
          return index < 0 ? (shown.some(entry => entry.channelId === post.channelId) || !more ? [...rest, post] : rest)
            : [...rest.slice(0, index), post, ...rest.slice(index)];
        });
      }
      const deleted = event === `message.${MessageType.CHANNEL_DELETED}` ? deletedChannelOf(payload) : null;
      if (deleted) setPosts(shown => shown.filter(entry => entry.channelId !== deleted));
    });
  }, [session, channelId, sort, more]);

  useEffect(() => {
    if (!session || !channel) navigation.goBack();
  }, [session, channel, navigation]);
  if (!session || !channel) return null;
  const { client, stores: { server } } = session;
  const canRead = server.hasPermission(Permission.READ_MESSAGES, channelId);
  const canPost = connected && canRead && server.hasPermission(Permission.SEND_MESSAGES, channelId);
  const baseUrl = client.getHttpBaseUrl();

  const update = (post: ForumPost, change: { pinned?: boolean; locked?: boolean; closed?: boolean; title?: string }) => {
    client.sendRequest(MessageType.FORUM_UPDATE_POST, { channelId: post.channelId, ...change })
      .catch((error: unknown) => reportError(error, t('community.actionFailed')));
  };

  const remove = (post: ForumPost) => Alert.alert(t('forum.delete'), t('forum.deleteConfirm', { title: post.title }), [
    { text: t('common.cancel'), style: 'cancel' },
    { text: t('forum.delete'), style: 'destructive', onPress: () => {
      client.sendRequest(MessageType.FORUM_DELETE_POST, { channelId: post.channelId })
        .catch((error: unknown) => reportError(error, t('community.actionFailed')));
    } },
  ]);

  const open = (post: ForumPost) => navigation.navigate('Chat', { key, channelId: post.channelId });
  const rules = menuFor ? forumPostRules(menuFor, server) : null;
  const close = (run: () => void) => () => { setMenuFor(null); run(); };

  return (
    <View style={styles.screen}>
      <FlatList
        data={canRead ? posts : []}
        keyExtractor={post => post.channelId}
        contentContainerStyle={[styles.list, { paddingBottom: insets.bottom + spacing.xl * 3 }]}
        keyboardShouldPersistTaps="handled"
        onEndReachedThreshold={0.4}
        onEndReached={() => { if (more && !loading) void load(more); }}
        ListHeaderComponent={(
          <View style={styles.header}>
            <View style={styles.search}>
              <Icon name="search" size={20} color={colors.textMuted} />
              <TextInput style={styles.searchInput} value={query} onChangeText={setQuery} maxLength={200}
                placeholder={t('forum.search')} placeholderTextColor={colors.textMuted} selectionColor={colors.accentPrimary}
                accessibilityLabel={t('forum.search')} />
            </View>
            <PillChoices label={t('forum.order')} value={sort} onChange={setSort} options={[
              { value: 'latest', label: t('forum.latest') }, { value: 'newest', label: t('forum.newest') }, { value: 'oldest', label: t('forum.oldest') },
            ]} />
          </View>
        )}
        ListEmptyComponent={!canRead ? (
          <View style={styles.empty}>
            <Icon name="lock" size={32} color={colors.textMuted} />
            <Text style={styles.emptyTitle}>{t('channelPermissions.readDeniedTitle')}</Text>
            <Text style={styles.emptyText}>{t('channelPermissions.readDenied')}</Text>
          </View>
        ) : loading ? <ActivityIndicator style={styles.loading} color={colors.accentPrimary} /> : query.trim() ? (
          <View style={styles.empty}>
            <Icon name="search-off" size={32} color={colors.textMuted} />
            <Text style={styles.emptyText}>{t('forum.noResults')}</Text>
          </View>
        ) : (
          <View style={styles.empty}>
            <Icon name="forum" size={32} color={colors.textMuted} />
            <Text style={styles.emptyTitle}>{t('forum.emptyTitle')}</Text>
            <Text style={styles.emptyText}>{t('forum.emptyDescription', { channel: channel.name })}</Text>
          </View>
        )}
        ListFooterComponent={more ? <ActivityIndicator style={styles.loading} color={colors.accentPrimary} /> : undefined}
        renderItem={({ item: post }) => {
          const author = server.knownMembers.get(post.authorId)?.nickname;
          const thumbnail = resolveAttachmentUrl(post.thumbnailUrl, baseUrl);
          const replies = whole(post.replyCount);
          const reactions = whole(post.reactionCount);
          return (
            <Pressable accessibilityRole="button" accessibilityLabel={`${post.title}. ${t('forum.replies', { count: replies })}`}
              onPress={() => open(post)} onLongPress={() => setMenuFor(post)}
              style={({ pressed }) => [styles.post, pressed && styles.pressed]}>
              <View style={styles.postBody}>
                {author ? <Text style={styles.author} numberOfLines={1}>{author}</Text> : null}
                <View style={styles.titleRow}>
                  {post.pinned ? <Icon name="push-pin" size={16} color={colors.accentPrimary} /> : null}
                  <Text style={styles.title} numberOfLines={2}>{post.title}</Text>
                </View>
                {post.preview ? <Text style={styles.preview} numberOfLines={2}>{post.preview}</Text> : null}
                <View style={styles.stats}>
                  <Icon name="chat-bubble-outline" size={14} color={colors.textMuted} />
                  <Text style={styles.stat}>{replies}</Text>
                  <Icon name="add-reaction" size={14} color={colors.textMuted} />
                  <Text style={styles.stat}>{reactions}</Text>
                  <Text style={styles.stat}>{formatDateTime(post.updatedAt)}</Text>
                  {post.locked ? <><Icon name="lock" size={14} color={colors.warning} /><Text style={styles.stat}>{t('forum.locked')}</Text></> : null}
                  {post.closed ? <><Icon name="check-circle" size={14} color={colors.success} /><Text style={styles.stat}>{t('forum.closed')}</Text></> : null}
                </View>
              </View>
              {thumbnail ? <Image source={{ uri: thumbnail }} style={styles.thumbnail} /> : null}
              <Pressable accessibilityRole="button" accessibilityLabel={t('common.moreOptions')} hitSlop={8} onPress={() => setMenuFor(post)}>
                <Icon name="more-vert" size={22} />
              </Pressable>
            </Pressable>
          );
        }}
      />
      <View style={[styles.fab, { bottom: insets.bottom + spacing.lg }]}>
        <Button label={t('forum.newPost')} icon="add-comment" onPress={() => setCreating(true)} disabled={!canPost} />
        {!canPost ? <Text style={styles.fabNote}>{connected ? t('chat.sendPermissionDenied') : t('server.offline')}</Text> : null}
      </View>

      <Sheet visible={!!menuFor} onClose={() => setMenuFor(null)} title={menuFor?.title}>
        {menuFor && rules ? (
          <>
            <SheetAction icon="forum" label={t('community.open')} onPress={close(() => open(menuFor))} />
            {rules.rename ? <SheetAction icon="edit" label={t('forum.rename')} onPress={close(() => setRenaming({ post: menuFor, title: menuFor.title }))} /> : null}
            {rules.pin ? <SheetAction icon="push-pin" label={t(menuFor.pinned ? 'forum.unpin' : 'forum.pin')} onPress={close(() => update(menuFor, { pinned: !menuFor.pinned }))} /> : null}
            {rules.lock ? <SheetAction icon={menuFor.locked ? 'lock-open' : 'lock'} label={t(menuFor.locked ? 'forum.unlock' : 'forum.lock')}
              onPress={close(() => update(menuFor, { locked: !menuFor.locked }))} /> : null}
            {rules.close ? <SheetAction icon={menuFor.closed ? 'lock-open' : 'check-circle'} label={t(menuFor.closed ? 'forum.reopen' : 'forum.close')}
              onPress={close(() => update(menuFor, { closed: !menuFor.closed }))} /> : null}
            {rules.delete ? <SheetAction icon="delete" danger label={t('forum.delete')} onPress={close(() => remove(menuFor))} /> : null}
          </>
        ) : null}
      </Sheet>
      <Sheet visible={!!renaming} onClose={() => setRenaming(null)} title={t('forum.rename')}>
        {renaming ? (
          <View style={styles.form}>
            <Field label={t('forum.renameLabel')} value={renaming.title} maxLength={100} autoFocus
              onChangeText={title => setRenaming({ ...renaming, title })} />
            <Button label={t('common.save')} icon="check" disabled={!renaming.title.trim() || renaming.title.trim() === renaming.post.title}
              onPress={() => { update(renaming.post, { title: renaming.title.trim() }); setRenaming(null); }} />
          </View>
        ) : null}
      </Sheet>
      <NewPostSheet visible={creating} session={session} channelId={channelId} onClose={() => setCreating(false)}
        onPublished={post => { setCreating(false); open(post); }} />
    </View>
  );
}

/** A new post: title, first message and its photos, videos or files, as the desktop's composer has them. */
function NewPostSheet({ visible, session, channelId, onClose, onPublished }: {
  visible: boolean;
  session: MobileSession;
  channelId: string;
  onClose: () => void;
  onPublished: (post: ForumPost) => void;
}) {
  const [title, setTitle] = useState('');
  const [content, setContent] = useState('');
  const [busy, setBusy] = useState(false);
  const tray = useAttachmentTray(session, channelId);
  const limit = messageLengthLimitFor(session.stores.server.serverDetails);
  const canAttach = session.stores.server.hasPermission(Permission.ATTACH_FILES, channelId);

  const reset = () => {
    setTitle('');
    setContent('');
    tray.clear();
  };

  const pickMedia = async () => {
    const permission = await ImagePicker.requestMediaLibraryPermissionsAsync();
    if (!permission.granted) {
      reportError(null, t('media.photosDenied'));
      return;
    }
    const picked = await ImagePicker.launchImageLibraryAsync({ mediaTypes: ['images', 'videos'], allowsMultipleSelection: true, quality: 0.9 });
    if (!picked.canceled) {
      void tray.add(picked.assets.map((asset, index): PickedFile => ({
        uri: asset.uri, size: asset.fileSize,
        name: asset.fileName ?? `${asset.type === 'video' ? 'video' : 'foto'}-${Date.now()}-${index}.${asset.type === 'video' ? 'mp4' : 'jpg'}`,
      })));
    }
  };

  const pickFiles = async () => {
    const picked = await DocumentPicker.getDocumentAsync({ copyToCacheDirectory: true, multiple: true });
    if (!picked.canceled) void tray.add(picked.assets.map((asset): PickedFile => ({ uri: asset.uri, name: asset.name, size: asset.size })));
  };

  const publish = async () => {
    if (busy || tray.uploading || !title.trim() || (!content.trim() && !tray.uploaded.length)) return;
    if (limit > 0 && content.trim().length > limit) {
      reportError(null, t('chat.messageTooLong', { max: limit }));
      return;
    }
    setBusy(true);
    try {
      const result = await session.client.sendRequest<ForumPostSaved>(MessageType.FORUM_CREATE_POST, {
        id: randomId(), channelId, title: title.trim(), content: content.trim(),
        ...(tray.uploaded.length ? { attachmentIds: tray.uploaded.map(meta => meta.id) } : {}),
      });
      reset();
      onPublished(result.post);
    } catch (error) {
      reportError(error, t('community.actionFailed'));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Sheet visible={visible} onClose={() => { if (!busy) onClose(); }} title={t('forum.newPost')} fill>
      <View style={styles.form}>
        <Field label={t('forum.postTitle')} value={title} onChangeText={setTitle} maxLength={100} />
        <Field label={t('forum.message')} value={content} onChangeText={setContent} multiline maxLength={limit > 0 ? limit : undefined} />
        <View style={styles.attachRow}>
          <Button label={t('forum.addMedia')} icon="perm-media" variant="secondary" style={styles.flex} disabled={!canAttach} onPress={() => void pickMedia()} />
          <Button label={t('forum.addFiles')} icon="attach-file" variant="secondary" style={styles.flex} disabled={!canAttach} onPress={() => void pickFiles()} />
        </View>
        {!canAttach ? <Text style={styles.fabNote}>{t('chat.attachDenied')}</Text> : null}
        {tray.items.map(item => (
          <View key={item.key} style={styles.file}>
            {item.meta ? <Icon name="check-circle" size={18} color={colors.success} />
              : <Text style={styles.progress}>{Math.round(item.progress * 100)}%</Text>}
            <Text style={styles.fileName} numberOfLines={1}>{item.name}</Text>
            <Pressable accessibilityRole="button" accessibilityLabel={t('forum.removeAttachment')} onPress={() => tray.remove(item.key)} hitSlop={8}>
              <Icon name="close" size={18} />
            </Pressable>
          </View>
        ))}
        <Button label={t('forum.publish')} icon="send" busy={busy} disabled={tray.uploading || !title.trim() || (!content.trim() && !tray.uploaded.length)}
          onPress={() => void publish()} />
      </View>
    </Sheet>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: colors.bgApp },
  list: { flexGrow: 1 },
  header: { gap: spacing.md, padding: spacing.lg },
  search: {
    flexDirection: 'row', alignItems: 'center', gap: spacing.sm, paddingHorizontal: spacing.md,
    borderRadius: radius.md, borderWidth: 1, borderColor: colors.borderColor, backgroundColor: colors.bgInput,
  },
  searchInput: { flex: 1, minHeight: 44, color: colors.textPrimary, fontFamily: fonts.regular, fontSize: fontSize.lg },
  loading: { margin: spacing.xl },
  empty: { alignItems: 'center', gap: spacing.sm, padding: spacing.xl },
  emptyTitle: { fontFamily: fonts.semibold, fontSize: fontSize.title, color: colors.textPrimary, textAlign: 'center' },
  emptyText: { fontFamily: fonts.regular, fontSize: fontSize.md, color: colors.textSecondary, textAlign: 'center' },
  post: {
    flexDirection: 'row', alignItems: 'center', gap: spacing.md, marginHorizontal: spacing.lg, marginBottom: spacing.sm, padding: spacing.md,
    borderRadius: radius.md, borderWidth: 1, borderColor: colors.borderColor, backgroundColor: colors.bgCard,
  },
  pressed: { backgroundColor: colors.bgCardHover },
  postBody: { flex: 1, gap: 4 },
  author: { fontFamily: fonts.regular, fontSize: fontSize.sm, color: colors.textMuted },
  titleRow: { flexDirection: 'row', alignItems: 'center', gap: spacing.xs },
  title: { flexShrink: 1, fontFamily: fonts.semibold, fontSize: fontSize.title, color: colors.textPrimary },
  preview: { fontFamily: fonts.regular, fontSize: fontSize.md, color: colors.textSecondary },
  stats: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: 4 },
  stat: { fontFamily: fonts.regular, fontSize: fontSize.xs, color: colors.textMuted, marginRight: spacing.xs },
  thumbnail: { width: 64, height: 64, borderRadius: radius.md, backgroundColor: colors.bgPanel },
  fab: { position: 'absolute', left: spacing.lg, right: spacing.lg, gap: spacing.xs },
  fabNote: { fontFamily: fonts.regular, fontSize: fontSize.sm, color: colors.textMuted, textAlign: 'center' },
  form: { gap: spacing.md, paddingHorizontal: spacing.lg, paddingBottom: spacing.lg },
  attachRow: { flexDirection: 'row', gap: spacing.sm },
  flex: { flex: 1 },
  file: {
    flexDirection: 'row', alignItems: 'center', gap: spacing.sm, padding: spacing.sm, borderRadius: radius.md,
    borderWidth: 1, borderColor: colors.borderColor, backgroundColor: colors.bgCard,
  },
  progress: { fontFamily: fonts.semibold, fontSize: fontSize.xs, color: colors.accentPrimary },
  fileName: { flex: 1, fontFamily: fonts.regular, fontSize: fontSize.md, color: colors.textPrimary },
});
