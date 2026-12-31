import { useMemo, useRef, useState } from 'react';
import { Image, PanResponder, StyleSheet, Text, View } from 'react-native';
import {
  CAMERA_BACKGROUND_ZOOM, DEFAULT_CAMERA_EFFECT_SETTINGS, backgroundImageRect, moveBackground, zoomBackgroundAt, type CameraBackgroundFraming,
} from '@monky/client-core';
import { t, type TranslationKey } from '../i18n';
import { colors, fontSize, fonts, radius, spacing } from '../theme';
import { SettingSlider } from './SettingSlider';
import { Button } from './ui';

/** What a screen reader does instead of dragging: a tenth of the frame at a time. */
const NUDGES: ReadonlyArray<{ name: string; label: TranslationKey; x: number; y: number }> = [
  { name: 'left', label: 'cameraEffects.moveLeft', x: -0.1, y: 0 },
  { name: 'right', label: 'cameraEffects.moveRight', x: 0.1, y: 0 },
  { name: 'up', label: 'cameraEffects.moveUp', x: 0, y: -0.1 },
  { name: 'down', label: 'cameraEffects.moveDown', x: 0, y: 0.1 },
];

const percentage = (value: number) => t('cameraEffects.percentage', { value: Math.round(value) });

/**
 * Which part of the picture fills the background: dragged inside a frame with the shape of the video, and zoomed.
 * The choice is applied once, when the finger leaves.
 */
export function CameraFraming({ uri, picture, frame, framing, onCommit }: {
  uri: string; picture: { width: number; height: number }; frame: { width: number; height: number };
  framing: CameraBackgroundFraming; onCommit: (framing: CameraBackgroundFraming) => void;
}) {
  const [draft, setDraft] = useState<CameraBackgroundFraming | null>(null);
  const shown = draft ?? framing;
  const commit = (next: CameraBackgroundFraming) => {
    setDraft(null);
    onCommit(next);
  };
  const move = (from: CameraBackgroundFraming, x: number, y: number) =>
    moveBackground(frame.width, frame.height, picture.width, picture.height, from, x, y);
  const zoom = (value: number) =>
    zoomBackgroundAt(frame.width, frame.height, picture.width, picture.height, framing, value, frame.width / 2, frame.height / 2);

  const latest = useRef({ framing, move, commit });
  latest.current = { framing, move, commit };
  const responder = useMemo(() => {
    let start = latest.current.framing;
    return PanResponder.create({
      onStartShouldSetPanResponder: () => true,
      onPanResponderGrant: () => { start = latest.current.framing; },
      onPanResponderMove: (_event, gesture) => setDraft(latest.current.move(start, gesture.dx, gesture.dy)),
      onPanResponderTerminationRequest: () => false,
      onPanResponderRelease: (_event, gesture) => {
        if (gesture.dx || gesture.dy) latest.current.commit(latest.current.move(start, gesture.dx, gesture.dy));
      },
      onPanResponderTerminate: () => setDraft(null),
    });
  }, []);

  const rect = backgroundImageRect(frame.width, frame.height, picture.width, picture.height, shown);
  const { backgroundZoom, backgroundPositionX, backgroundPositionY } = DEFAULT_CAMERA_EFFECT_SETTINGS;
  const untouched = shown.backgroundZoom === backgroundZoom && shown.backgroundPositionX === backgroundPositionX
    && shown.backgroundPositionY === backgroundPositionY;
  const position = t('cameraEffects.framingPosition', {
    x: Math.round(shown.backgroundPositionX), y: Math.round(shown.backgroundPositionY),
  });
  return (
    <View style={styles.framing}>
      <View
        {...responder.panHandlers}
        style={[styles.frame, frame]}
        accessible accessibilityLabel={t('cameraEffects.framing')} accessibilityValue={{ text: position }}
        accessibilityActions={NUDGES.map(({ name, label }) => ({ name, label: t(label) }))}
        onAccessibilityAction={event => {
          const nudge = NUDGES.find(({ name }) => name === event.nativeEvent.actionName);
          if (nudge) commit(move(framing, nudge.x * frame.width, nudge.y * frame.height));
        }}
      >
        <Image source={{ uri }} resizeMode="stretch" accessible={false}
          style={[styles.picture, { left: rect.x, top: rect.y, width: rect.width, height: rect.height }]} />
      </View>
      <Text style={styles.position}>{position}</Text>
      <Text style={styles.hint}>{t('cameraEffects.phoneFramingHelp')}</Text>
      <SettingSlider label={t('cameraEffects.backgroundZoom')} value={framing.backgroundZoom} range={CAMERA_BACKGROUND_ZOOM} format={percentage}
        onDraft={value => setDraft(zoom(value))} onCommit={value => commit(zoom(value))} />
      <Button label={t('cameraEffects.resetFraming')} variant="secondary" icon="center-focus-strong" disabled={untouched}
        onPress={() => commit({ backgroundZoom, backgroundPositionX, backgroundPositionY })} />
    </View>
  );
}

const styles = StyleSheet.create({
  framing: { gap: spacing.sm },
  frame: { alignSelf: 'center', overflow: 'hidden', borderRadius: radius.md, backgroundColor: colors.bgCard },
  picture: { position: 'absolute' },
  position: { textAlign: 'center', fontFamily: fonts.medium, fontSize: fontSize.sm, color: colors.textSecondary },
  hint: { fontFamily: fonts.regular, fontSize: fontSize.sm, color: colors.textMuted },
});
