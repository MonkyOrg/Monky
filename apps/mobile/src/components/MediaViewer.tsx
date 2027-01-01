import { useVideoPlayer, VideoView } from 'expo-video';
import { useEffect, useRef, useState } from 'react';
import {
  ActivityIndicator, FlatList, Image, Modal, Pressable, StyleSheet, Text, View, useWindowDimensions,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useReducedMotion } from '../app/motion';
import { t } from '../i18n';
import { shareRemoteFile } from '../platform/remoteFiles';
import { colors, fontSize, fonts, radius, spacing, translucent } from '../theme';
import { reportError } from './feedback';
import { Icon } from './ui';
import { ZoomView } from './ZoomView';

export interface MediaItem {
  key: string;
  kind: 'image' | 'video';
  url: string;
  name: string;
  mime: string;
  /** Who sent it and when, shown above the picture. */
  caption?: string;
}

function VideoPage({ url }: { url: string }) {
  const player = useVideoPlayer(url, created => { created.play(); });
  return <VideoView player={player} style={styles.media} nativeControls contentFit="contain" />;
}

/** Photos and videos of a message in full screen: swipe between them, share or save the one on screen. */
export function MediaViewer({ items, index, onClose }: { items: MediaItem[]; index: number | null; onClose: () => void }) {
  const { width, height } = useWindowDimensions();
  const insets = useSafeAreaInsets();
  const reduced = useReducedMotion();
  const [current, setCurrent] = useState(index ?? 0);
  const [sharing, setSharing] = useState(false);
  const [zoomed, setZoomed] = useState(false);
  const list = useRef<FlatList<MediaItem>>(null);

  useEffect(() => { if (index !== null) setCurrent(index); }, [index]);
  if (index === null || !items.length) return null;
  const item = items[Math.min(current, items.length - 1)];

  const share = async () => {
    setSharing(true);
    try {
      await shareRemoteFile(item.url, item.name, item.mime);
    } catch (error) {
      reportError(null, t('chat.downloadFailedMessage', { error: error instanceof Error ? error.message : '' }));
    } finally {
      setSharing(false);
    }
  };

  const move = (step: number) => {
    const next = Math.max(0, Math.min(items.length - 1, current + step));
    list.current?.scrollToIndex({ index: next, animated: !reduced });
    setCurrent(next);
  };

  return (
    <Modal visible animationType={reduced ? 'none' : 'fade'} onRequestClose={onClose} statusBarTranslucent navigationBarTranslucent>
      <View style={styles.root}>
        <FlatList
          ref={list}
          data={items}
          horizontal
          pagingEnabled
          scrollEnabled={!zoomed}
          initialScrollIndex={index}
          getItemLayout={(_, page) => ({ length: width, offset: width * page, index: page })}
          keyExtractor={entry => entry.key}
          showsHorizontalScrollIndicator={false}
          onMomentumScrollEnd={event => setCurrent(Math.round(event.nativeEvent.contentOffset.x / width))}
          renderItem={({ item: entry, index: page }) => (
            <View style={{ width, height }}>
              {entry.kind === 'image'
                ? (
                  <ZoomView resetKey={page === current} onZoomed={page === current ? setZoomed : undefined}>
                    <Image source={{ uri: entry.url }} style={styles.media} resizeMode="contain" accessibilityLabel={entry.name} />
                  </ZoomView>
                )
                : page === current ? <VideoPage url={entry.url} /> : <ActivityIndicator style={styles.media} color={colors.textSecondary} />}
            </View>
          )}
        />
        <View style={[styles.bar, { paddingTop: insets.top + spacing.sm }]}>
          <Pressable accessibilityRole="button" accessibilityLabel={t('common.close')} onPress={onClose} hitSlop={8} style={styles.button}>
            <Icon name="close" size={24} color={colors.textPrimary} />
          </Pressable>
          <View style={styles.caption}>
            <Text style={styles.name} numberOfLines={1}>{item.name}</Text>
            {item.caption ? <Text style={styles.detail} numberOfLines={1}>{item.caption}</Text> : null}
          </View>
          <Pressable accessibilityRole="button" accessibilityLabel={t('common.download')} accessibilityState={{ busy: sharing }}
            disabled={sharing} onPress={() => void share()} hitSlop={8} style={styles.button}>
            {sharing ? <ActivityIndicator color={colors.textPrimary} /> : <Icon name="file-download" size={24} color={colors.textPrimary} />}
          </Pressable>
        </View>
        {items.length > 1 ? (
          <View style={[styles.pager, { bottom: insets.bottom + spacing.lg }]}>
            <Pressable accessibilityRole="button" accessibilityLabel={t('community.previous')} disabled={current === 0}
              onPress={() => move(-1)} style={[styles.button, current === 0 && styles.disabled]}>
              <Icon name="chevron-left" size={28} color={colors.textPrimary} />
            </Pressable>
            <Text style={styles.detail}>{t('community.imagePosition', { current: current + 1, total: items.length })}</Text>
            <Pressable accessibilityRole="button" accessibilityLabel={t('community.next')} disabled={current === items.length - 1}
              onPress={() => move(1)} style={[styles.button, current === items.length - 1 && styles.disabled]}>
              <Icon name="chevron-right" size={28} color={colors.textPrimary} />
            </Pressable>
          </View>
        ) : null}
      </View>
    </Modal>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: colors.bgApp },
  media: { flex: 1, width: '100%', height: '100%' },
  bar: {
    position: 'absolute', top: 0, left: 0, right: 0, flexDirection: 'row', alignItems: 'center', gap: spacing.sm,
    paddingHorizontal: spacing.sm, paddingBottom: spacing.sm, backgroundColor: translucent(colors.bgApp, 75),
  },
  button: { width: 44, height: 44, borderRadius: radius.full, alignItems: 'center', justifyContent: 'center' },
  disabled: { opacity: 0.35 },
  caption: { flex: 1, gap: 2 },
  name: { fontFamily: fonts.semibold, fontSize: fontSize.lg, color: colors.textPrimary },
  detail: { fontFamily: fonts.regular, fontSize: fontSize.sm, color: colors.textSecondary },
  pager: {
    position: 'absolute', left: spacing.lg, right: spacing.lg, flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between',
    borderRadius: radius.full, backgroundColor: translucent(colors.bgApp, 75), paddingHorizontal: spacing.sm,
  },
});
