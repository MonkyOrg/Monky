import { useState } from 'react';
import { Image, Pressable, ScrollView, StyleSheet, Text, View, type LayoutChangeEvent } from 'react-native';
import { resolveBotCarouselPresentation, type BotCarouselPresentation } from '@monky/shared';
import { t } from '../i18n';
import { colors, fontSize, fonts, radius, spacing, translucent } from '../theme';

/** The desktop's carousel formats, as width over height. */
const ASPECT: Record<Required<BotCarouselPresentation>['format'], number> = {
  banner: 5 / 2, landscape: 4 / 3, square: 1, portrait: 4 / 5,
};

/**
 * Images a bot, an event or a live action shows one at a time: swipe between
 * them, tap to open in full. The format and fit follow the presentation the
 * author chose, as on the desktop.
 */
export function ImageCarousel({ urls, label, presentation, onOpen }: {
  urls: readonly string[];
  label: string;
  presentation?: BotCarouselPresentation;
  onOpen?: (index: number) => void;
}) {
  const [width, setWidth] = useState(0);
  const [index, setIndex] = useState(0);
  const { format, fit, size } = resolveBotCarouselPresentation(presentation);
  if (urls.length === 0) return null;
  const shown = size === 'compact' ? width * 0.7 : width;
  const height = shown / ASPECT[format];
  return (
    <View onLayout={(event: LayoutChangeEvent) => setWidth(event.nativeEvent.layout.width)} accessibilityLabel={label}>
      {width > 0 ? (
        <View style={[styles.frame, { width: shown, height }]}>
          <ScrollView horizontal pagingEnabled showsHorizontalScrollIndicator={false}
            onMomentumScrollEnd={event => setIndex(Math.round(event.nativeEvent.contentOffset.x / shown))}>
            {urls.map((url, at) => (
              <Pressable key={`${url}-${at}`} disabled={!onOpen} onPress={() => onOpen?.(at)} accessibilityRole={onOpen ? 'imagebutton' : 'image'}
                accessibilityLabel={t('botChat.imagePosition', { current: at + 1, total: urls.length })}>
                <Image source={{ uri: url }} resizeMode={fit} style={{ width: shown, height }} accessibilityIgnoresInvertColors />
              </Pressable>
            ))}
          </ScrollView>
          {urls.length > 1 ? (
            <View style={styles.position}><Text style={styles.positionText}>{`${index + 1}/${urls.length}`}</Text></View>
          ) : null}
        </View>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  frame: { borderRadius: radius.md, overflow: 'hidden', backgroundColor: colors.bgCard, marginVertical: spacing.xs },
  position: {
    position: 'absolute', right: spacing.sm, bottom: spacing.sm, paddingHorizontal: spacing.sm, paddingVertical: 2,
    borderRadius: radius.full, backgroundColor: translucent(colors.bgApp, 80),
  },
  positionText: { fontFamily: fonts.semibold, fontSize: fontSize.xs, color: colors.textPrimary },
});
