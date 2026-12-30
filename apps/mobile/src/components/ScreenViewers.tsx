import { useEffect, useState } from 'react';
import { Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { listScreenViewers, resolveImageUrl, screenViewersSummary, type ScreenViewer } from '@monky/client-core';
import type { MobileCall } from '../app/call/MobileCall';
import { t } from '../i18n';
import { colors, fontSize, fonts, radius, spacing, translucent } from '../theme';
import { Sheet } from './Sheet';
import { Avatar, Icon } from './ui';

const REFRESH_MS = 2000;

/** Who watches a screen of the call, asked while it is on display; null until the server answers. */
function useScreenViewers(call: MobileCall, publisher: string, shareId: string): { ids: string[] | null; failed: boolean } {
  const [state, setState] = useState<{ ids: string[] | null; failed: boolean }>({ ids: null, failed: false });
  useEffect(() => {
    let active = true;
    let timer: ReturnType<typeof setTimeout>;
    setState({ ids: null, failed: false });
    const refresh = async () => {
      try {
        const ids = await call.screens.viewers(publisher, shareId);
        if (active) setState(current => !current.failed && current.ids?.join() === ids.join() ? current : { ids, failed: false });
      } catch {
        if (active) setState(current => current.failed ? current : { ids: null, failed: true });
      }
      if (active) timer = setTimeout(() => void refresh(), REFRESH_MS);
    };
    void refresh();
    return () => { active = false; clearTimeout(timer); };
  }, [call, publisher, shareId]);
  return state;
}

/** The audience of a screen as a small tag; pressed, it lists the names. */
export function ScreenViewers({ call, publisher, shareId }: { call: MobileCall; publisher: string; shareId: string }) {
  const { ids, failed } = useScreenViewers(call, publisher, shareId);
  const [open, setOpen] = useState(false);
  const { participants, server } = call.session.stores;
  const viewers: ScreenViewer[] | null = ids && listScreenViewers(ids, server.currentUser?.sessionId, id => {
    const participant = participants.get(id);
    return participant && participants.displayName(participant);
  });
  const summary = screenViewersSummary(viewers, failed);
  return (
    <>
      <Pressable accessibilityRole="button" accessibilityLabel={summary} hitSlop={8} onPress={() => setOpen(true)} style={styles.tag}>
        <Icon name="visibility" size={14} color={colors.textPrimary} />
        <Text style={styles.count}>{viewers ? viewers.length : '–'}</Text>
      </Pressable>
      <Sheet visible={open} onClose={() => setOpen(false)} title={summary}>
        <ScrollView style={styles.list}>
          {(viewers ?? []).map(viewer => (
            <View key={viewer.id} style={styles.person}>
              <Avatar name={viewer.name} size={32} uri={resolveImageUrl(participants.get(viewer.id)?.user.avatarUrl, call.session.client.getHttpBaseUrl())} />
              <Text style={styles.name} numberOfLines={1}>{viewer.name}{viewer.isSelf ? ` (${t('common.you')})` : ''}</Text>
            </View>
          ))}
        </ScrollView>
      </Sheet>
    </>
  );
}

const styles = StyleSheet.create({
  tag: {
    flexDirection: 'row', alignItems: 'center', gap: spacing.xs, paddingHorizontal: spacing.sm, paddingVertical: spacing.xs,
    borderRadius: radius.full, backgroundColor: translucent(colors.bgApp, 70),
  },
  count: { fontFamily: fonts.semibold, fontSize: fontSize.sm, color: colors.textPrimary },
  list: { flexGrow: 0 },
  person: { flexDirection: 'row', alignItems: 'center', gap: spacing.md, paddingHorizontal: spacing.lg, paddingVertical: spacing.sm },
  name: { flexShrink: 1, fontFamily: fonts.medium, fontSize: fontSize.lg, color: colors.textPrimary },
});
