import { useAudioPlayer, useAudioPlayerStatus } from 'expo-audio';
import { useEffect, useState } from 'react';
import { Image, Pressable, StyleSheet, Text, View } from 'react-native';
import type { AttachmentMeta } from '@monky/shared';
import { attachmentRemovalKey, formatBytes, isAudioFile, resolveAttachmentUrl } from '@monky/client-core';
import { preferenceEvents, preferences, updatePreferences } from '../../app/preferences';
import { useBus } from '../../app/useBus';
import { t } from '../../i18n';
import { shareRemoteFile } from '../../platform/remoteFiles';
import { colors, radius, spacing } from '../../theme';
import { reportError } from '../feedback';
import type { MediaItem } from '../MediaViewer';
import { Slider } from '../Slider';
import { Icon, IconButton } from '../ui';
import { FileCard, fileCardStyles, fileIcon } from './FileCard';

const clock = (seconds: number) => {
  const whole = Math.max(0, Math.floor(seconds));
  return `${Math.floor(whole / 60)}:${String(whole % 60).padStart(2, '0')}`;
};

/** The proportions a photo or video shows with. Without the size the server measured, a 4:3 box. */
export function mediaAspectRatio({ width, height }: AttachmentMeta): number {
  return width && height ? Math.max(0.5, Math.min(2.4, width / height)) : 4 / 3;
}

function AudioAttachment({ url, name }: { url: string; name: string }) {
  const player = useAudioPlayer(url);
  const status = useAudioPlayerStatus(player);
  useBus(preferenceEvents, ['changed']);
  const volume = preferences().audioVolume;
  /** Where the finger holds the line; the sound only jumps when it is let go. */
  const [seeking, setSeeking] = useState<number | null>(null);
  useEffect(() => { player.volume = volume / 100; }, [player, volume]);
  const toggle = () => {
    if (status.playing) player.pause();
    else {
      if (status.duration > 0 && status.currentTime >= status.duration - 0.25) void player.seekTo(0);
      player.play();
    }
  };
  const at = seeking ?? status.currentTime;
  const elapsed = `${clock(at)} / ${clock(status.duration)}`;
  return (
    <View style={[fileCardStyles.card, styles.audio]}>
      <Pressable accessibilityRole="button" accessibilityLabel={status.playing ? t('common.pause') : t('common.play')}
        onPress={toggle} style={styles.play} hitSlop={6}>
        <Icon name={status.playing ? 'pause' : 'play-arrow'} size={22} color={colors.textPrimary} />
      </Pressable>
      <View style={styles.audioBody}>
        <Text style={fileCardStyles.name} numberOfLines={1}>{name}</Text>
        <View style={styles.audioLine}>
          <Slider value={at} max={Math.max(status.duration, 1)} disabled={status.duration <= 0} label={t('chat.audioSeek')} text={elapsed}
            onChange={setSeeking} onDone={seconds => { void player.seekTo(seconds).finally(() => setSeeking(null)); }} />
          <Text style={fileCardStyles.detail}>{elapsed}</Text>
        </View>
        <View style={styles.audioLine}>
          <IconButton icon={volume === 0 ? 'volume-off' : 'volume-up'} active={volume === 0} label={t(volume === 0 ? 'userMenu.restoreVolume' : 'volume.silence')}
            onPress={() => updatePreferences({ audioVolume: volume === 0 ? 100 : 0 })} />
          <Slider value={volume} max={100} step={5} label={t('chat.audioVolume')} text={`${volume}%`} onChange={audioVolume => updatePreferences({ audioVolume })} />
        </View>
      </View>
    </View>
  );
}

function FileAttachment({ attachment, url, onLongPress }: { attachment: AttachmentMeta; url: string; onLongPress?: () => void }) {
  const [busy, setBusy] = useState(false);
  const open = async () => {
    setBusy(true);
    try {
      await shareRemoteFile(url, attachment.originalName, attachment.mimeType);
    } catch (error) {
      reportError(null, t('chat.downloadFailedMessage', { error: error instanceof Error ? error.message : '' }));
    } finally {
      setBusy(false);
    }
  };
  return (
    <FileCard icon={fileIcon(attachment.kind, attachment.mimeType, attachment.originalName)} name={attachment.originalName}
      detail={formatBytes(attachment.sizeBytes)} action="file-download" busy={busy} onPress={() => void open()} onLongPress={onLongPress}
      label={`${attachment.originalName}, ${formatBytes(attachment.sizeBytes)}. ${t('common.download')}`} />
  );
}

/** The photos, videos and files below a message; a tap on a photo or video opens it in full screen. */
export function Attachments({ attachments, baseUrl, caption, onOpenMedia, onLongPress }: {
  attachments: readonly AttachmentMeta[];
  baseUrl: string;
  caption: string;
  onOpenMedia: (items: MediaItem[], index: number) => void;
  /** Holding a file opens its message's actions, as holding the text does. */
  onLongPress?: () => void;
}) {
  const media: MediaItem[] = attachments.flatMap(attachment => {
    const url = resolveAttachmentUrl(attachment.url, baseUrl);
    return url && (attachment.kind === 'image' || attachment.kind === 'video')
      ? [{ key: attachment.id, kind: attachment.kind, url, name: attachment.originalName, mime: attachment.mimeType, caption }]
      : [];
  });
  return (
    <View style={styles.attachments}>
      {attachments.map(attachment => {
        const url = resolveAttachmentUrl(attachment.url, baseUrl);
        if (!url) {
          // The file was removed while its message stays: which file, and who removed it.
          const reason = t(attachmentRemovalKey(attachment));
          return (
            <View key={attachment.id} style={[fileCardStyles.card, styles.removed]} accessible accessibilityLabel={`${attachment.originalName}: ${reason}`}>
              <Icon name={attachment.removedBy === 'admin' ? 'delete' : 'hide-source'} size={24} color={colors.textMuted} />
              <View style={fileCardStyles.text}>
                <Text style={[fileCardStyles.name, styles.removedName]} numberOfLines={1}>{attachment.originalName}</Text>
                <Text style={fileCardStyles.detail}>{reason}</Text>
              </View>
            </View>
          );
        }
        const mediaIndex = media.findIndex(item => item.key === attachment.id);
        if (attachment.kind === 'image' || attachment.kind === 'video') {
          // Without the size the server measured, the whole picture shows in a 4:3 box instead of a cropped part.
          const known = !!attachment.width && !!attachment.height;
          return (
            <Pressable key={attachment.id} accessibilityRole="imagebutton" accessibilityLabel={`${attachment.originalName}. ${t('chat.openMediaViewer')}`}
              onPress={() => onOpenMedia(media, mediaIndex)} onLongPress={onLongPress} style={[styles.media, { aspectRatio: mediaAspectRatio(attachment) }]}>
              {attachment.kind === 'image'
                ? <Image source={{ uri: url }} style={styles.mediaImage} resizeMode={known ? 'cover' : 'contain'} />
                : (
                  <View style={styles.video}>
                    <Icon name="play-circle" filled size={56} color={colors.textPrimary} />
                    <Text style={fileCardStyles.name} numberOfLines={1}>{attachment.originalName}</Text>
                  </View>
                )}
            </Pressable>
          );
        }
        if (isAudioFile(attachment.mimeType, attachment.originalName)) return <AudioAttachment key={attachment.id} url={url} name={attachment.originalName} />;
        return <FileAttachment key={attachment.id} attachment={attachment} url={url} onLongPress={onLongPress} />;
      })}
    </View>
  );
}

/** Stickers are drawn as fixed squares, like a large emoji, without the viewer or download (#356). */
export function Stickers({ stickers, baseUrl }: { stickers: readonly AttachmentMeta[]; baseUrl: string }) {
  return (
    <View style={styles.stickers}>
      {stickers.map(sticker => {
        const url = resolveAttachmentUrl(sticker.url, baseUrl);
        return url
          ? <Image key={sticker.id} source={{ uri: url }} style={styles.sticker} accessibilityLabel={sticker.originalName} />
          : (
            <View key={sticker.id} style={[styles.sticker, styles.stickerEvicted]} accessibilityLabel={t(attachmentRemovalKey(sticker))}>
              <Icon name="hide-source" size={24} color={colors.textMuted} />
            </View>
          );
      })}
    </View>
  );
}

const styles = StyleSheet.create({
  attachments: { gap: spacing.sm, marginTop: spacing.xs },
  media: { width: '100%', maxWidth: 320, borderRadius: radius.md, overflow: 'hidden', backgroundColor: colors.bgCard },
  mediaImage: { width: '100%', height: '100%' },
  video: { flex: 1, alignItems: 'center', justifyContent: 'center', gap: spacing.sm, padding: spacing.md, backgroundColor: colors.bgPanel },
  audio: { width: '100%', maxWidth: 320 },
  removed: { borderStyle: 'dashed' },
  removedName: { color: colors.textSecondary, textDecorationLine: 'line-through' },
  play: { width: 40, height: 40, borderRadius: radius.full, backgroundColor: colors.accentPrimary, alignItems: 'center', justifyContent: 'center' },
  audioBody: { flex: 1, gap: 4 },
  audioLine: { flexDirection: 'row', alignItems: 'center', gap: spacing.md, paddingRight: spacing.xs },
  stickers: { flexDirection: 'row', flexWrap: 'wrap', gap: spacing.sm, marginTop: spacing.xs },
  sticker: { width: 128, height: 128, borderRadius: radius.md },
  stickerEvicted: { alignItems: 'center', justifyContent: 'center', backgroundColor: colors.bgCard },
});
