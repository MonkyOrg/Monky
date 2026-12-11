import { useMemo, useState } from 'react';
import { ActivityIndicator, FlatList, Pressable, StyleSheet, Text, TextInput, View } from 'react-native';
import {
  FORWARD_MAX_DESTINATIONS, channelForwardBlocker, dmForwardBlocker, forwardChannels, forwardFriends, forwardItemsToDm, forwardKey,
  resolveImageUrl, sendItemsToChannel, type ForwardDestination, type ForwardItem,
} from '@monky/client-core';
import type { MobileDmStore } from '../../app/directMessages';
import type { MobileSession } from '../../app/monky';
import { t } from '../../i18n';
import { colors, fontSize, fonts, radius, spacing } from '../../theme';
import { reportError, reportSuccess } from '../feedback';
import { Sheet } from '../Sheet';
import { Avatar, Button, Icon } from '../ui';

interface Option {
  destination: ForwardDestination;
  label: string;
  icon?: 'tag' | 'volume-up';
  detail?: string;
  avatar?: string | null;
  blocker: string | null;
}

const tCount = (key: 'chat.forwardTitle' | 'chat.forwardDone' | 'chat.forwardDoneMany', count: number, params: Record<string, string | number> = {}) =>
  t(`${key}.${count === 1 ? 'one' : 'other'}`, { count, ...params });

/**
 * Where to forward messages: the channels of this server and every friend, several at once, as on the
 * desktop. Each destination gets the messages one by one; one failing never stops the others.
 */
export function ForwardSheet({ items, session, dms, source, onClose }: {
  items: ForwardItem[] | null;
  /** The server the messages come from; its channels are offered. */
  session: MobileSession | undefined;
  dms: MobileDmStore | null;
  source: ForwardDestination;
  onClose: (sent: boolean) => void;
}) {
  const [query, setQuery] = useState('');
  const [selected, setSelected] = useState<string[]>([]);
  const [progress, setProgress] = useState<string | null>(null);
  const server = session?.stores.server;

  const options = useMemo<Option[]>(() => {
    if (!items) return [];
    const channels = server ? forwardChannels(server, source).map((channel): Option => ({
      destination: { kind: 'channel', channelId: channel.id },
      label: channel.name,
      icon: channel.type === 'VOICE' ? 'volume-up' : 'tag',
      blocker: channelForwardBlocker(items, channel.id, server),
    })) : [];
    const friends = dms ? forwardFriends(dms.friends(), source).map((peer): Option => ({
      destination: { kind: 'dm', peer: peer.publicKey },
      label: peer.nickname,
      avatar: peer.avatar,
      detail: t(dms.isOnline(peer.publicKey) ? 'chat.forwardFriendOnline' : 'chat.forwardFriendOffline'),
      blocker: dmForwardBlocker(items, peer),
    })) : [];
    return [...channels, ...friends];
  }, [items, server, dms, source]);

  const shown = options.filter(option => `${option.label} ${option.detail ?? ''}`.toLowerCase().includes(query.trim().toLowerCase()));
  const close = (sent: boolean) => {
    setQuery('');
    setSelected([]);
    setProgress(null);
    onClose(sent);
  };

  const toggle = (key: string) => {
    if (progress) return;
    if (selected.includes(key)) setSelected(current => current.filter(entry => entry !== key));
    else if (selected.length >= FORWARD_MAX_DESTINATIONS) reportError(null, t('chat.forwardDestinationLimit', { max: FORWARD_MAX_DESTINATIONS }));
    else setSelected(current => [...current, key]);
  };

  const send = async () => {
    if (!items || !selected.length || progress !== null) return;
    const targets = selected.flatMap(key => options.filter(option => forwardKey(option.destination) === key));
    const failures: string[] = [];
    let reached = 0;
    setProgress('');
    for (const target of targets) {
      const onProgress = (sent: number) => setProgress(t('chat.forwardProgressTo', { destination: target.label, sent, total: items.length }));
      const result = target.destination.kind === 'channel'
        ? session ? await sendItemsToChannel(items, target.destination.channelId,
          { client: session.client, server: session.stores.server, chat: session.stores.chat }, true, onProgress) : { sent: 0, error: t('server.offline') }
        : dms ? await forwardItemsToDm(items, dms.peer(target.destination.peer), dms, onProgress) : { sent: 0, error: t('chat.forwardFailed') };
      if (result.sent > 0) reached++;
      if (result.error) {
        failures.push(t('chat.forwardFailedFor', {
          label: target.label,
          error: result.sent > 0 ? t('chat.forwardPartialShort', { sent: result.sent, total: items.length, error: result.error }) : result.error,
        }));
      }
    }
    if (!failures.length) {
      reportSuccess(targets.length === 1
        ? tCount('chat.forwardDone', items.length, { destination: targets[0].label })
        : tCount('chat.forwardDoneMany', items.length, { destinations: targets.length }));
    } else reportError(null, failures.join(' '));
    if (reached > 0) close(true);
    else setProgress(null);
  };

  return (
    <Sheet visible={!!items} onClose={() => { if (progress === null) close(false); }} title={items ? tCount('chat.forwardTitle', items.length) : ''} fill>
      <View style={styles.search}>
        <Icon name="search" size={18} color={colors.textMuted} />
        <TextInput style={styles.searchInput} value={query} onChangeText={setQuery} placeholder={t('chat.forwardSearch')}
          placeholderTextColor={colors.textMuted} selectionColor={colors.accentPrimary} accessibilityLabel={t('chat.forwardSearch')}
          editable={progress === null} />
      </View>
      <FlatList
        data={shown}
        keyExtractor={option => forwardKey(option.destination)}
        contentContainerStyle={styles.list}
        keyboardShouldPersistTaps="handled"
        ListEmptyComponent={<Text style={styles.empty}>{t('chat.forwardNoChannels')}</Text>}
        renderItem={({ item }) => {
          const key = forwardKey(item.destination);
          const on = selected.includes(key);
          return (
            <Pressable
              accessibilityRole="switch"
              accessibilityLabel={item.blocker ? `${item.label}, ${item.blocker}` : item.label}
              accessibilityState={{ checked: on, disabled: !!item.blocker }}
              disabled={!!item.blocker || progress !== null}
              onPress={() => toggle(key)}
              style={({ pressed }) => [styles.row, pressed && styles.rowPressed, !!item.blocker && styles.rowDisabled]}
            >
              {item.destination.kind === 'dm'
                ? <Avatar name={item.label} uri={resolveImageUrl(item.avatar, '')} size={32} />
                : <View style={styles.channelIcon}><Icon name={item.icon ?? 'tag'} size={18} /></View>}
              <View style={styles.rowText}>
                <Text style={styles.label} numberOfLines={1}>{item.label}</Text>
                {item.blocker || item.detail ? <Text style={styles.detail} numberOfLines={2}>{item.blocker ?? item.detail}</Text> : null}
              </View>
              <Icon name={on ? 'check-circle' : 'radio-button-unchecked'} size={22} color={on ? colors.accentPrimary : colors.textMuted} />
            </Pressable>
          );
        }}
      />
      {progress ? (
        <View style={styles.progress} accessibilityLiveRegion="polite">
          <ActivityIndicator color={colors.accentPrimary} />
          <Text style={styles.detail}>{progress}</Text>
        </View>
      ) : null}
      <View style={styles.footer}>
        <Button label={selected.length > 1 ? t('chat.forwardToMany', { count: selected.length }) : t('chat.forwardAction')} icon="forward"
          busy={progress !== null} disabled={!selected.length} onPress={() => void send()} />
      </View>
    </Sheet>
  );
}

const styles = StyleSheet.create({
  search: {
    flexDirection: 'row', alignItems: 'center', gap: spacing.sm, marginHorizontal: spacing.lg, marginBottom: spacing.sm, paddingHorizontal: spacing.md,
    borderRadius: radius.md, borderWidth: 1, borderColor: colors.borderColor, backgroundColor: colors.bgInput,
  },
  searchInput: { flex: 1, minHeight: 40, color: colors.textPrimary, fontFamily: fonts.regular, fontSize: fontSize.lg },
  list: { paddingBottom: spacing.md },
  empty: { margin: spacing.lg, fontFamily: fonts.regular, fontSize: fontSize.md, color: colors.textMuted },
  row: { flexDirection: 'row', alignItems: 'center', gap: spacing.md, minHeight: 52, paddingHorizontal: spacing.lg },
  rowPressed: { backgroundColor: colors.bgCardHover },
  rowDisabled: { opacity: 0.55 },
  channelIcon: { width: 32, height: 32, borderRadius: radius.md, backgroundColor: colors.bgCard, alignItems: 'center', justifyContent: 'center' },
  rowText: { flex: 1, gap: 2 },
  label: { fontFamily: fonts.medium, fontSize: fontSize.lg, color: colors.textPrimary },
  detail: { fontFamily: fonts.regular, fontSize: fontSize.sm, color: colors.textSecondary },
  progress: { flexDirection: 'row', alignItems: 'center', gap: spacing.sm, paddingHorizontal: spacing.lg, paddingVertical: spacing.sm },
  footer: { paddingHorizontal: spacing.lg, paddingTop: spacing.sm },
});
