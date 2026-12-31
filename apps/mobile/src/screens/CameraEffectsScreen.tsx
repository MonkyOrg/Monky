import { useState } from 'react';
import { ScrollView, StyleSheet, Text, View, useWindowDimensions } from 'react-native';
import { RTCView } from 'react-native-webrtc';
import {
  CAMERA_EFFECT_MODES, CAMERA_EFFECT_RANGES, CAMERA_PERSON_FOCUS, COLOR_PRESETS, CameraEffectError, cameraEffectPanels, isHexColor,
  type CameraBackgroundSource, type CameraEffectMode, type CameraEffectSettings, type CameraPersonFocus,
} from '@monky/client-core';
import { useCameraPreview } from '../app/call/useCameraPreview';
import {
  cameraBackgroundUri, cameraEffectEvents, cameraEffects, chooseCameraBackground, removeCameraBackground, updateCameraEffects,
} from '../app/cameraEffects';
import { useBus } from '../app/useBus';
import { useOnScreen } from '../app/useOnScreen';
import { cameraErrorText, reportCameraError } from '../components/cameraFeedback';
import { CameraFraming } from '../components/CameraFraming';
import { ColorSwatches } from '../components/ColorSwatches';
import { reportError } from '../components/feedback';
import { SettingSlider } from '../components/SettingSlider';
import { Button, Card, ChoiceCards, Icon, Section, Toggle, type IconName } from '../components/ui';
import { i18nEvents, t, type TranslationKey } from '../i18n';
import type { ScreenProps } from '../navigation';
import { colors, fontSize, fonts, radius, spacing } from '../theme';
import { SettingInput } from './admin/settingControls';
import { streamUrl } from './CallScreen';

const MODES: Record<CameraEffectMode, { icon: IconName; label: TranslationKey; description: TranslationKey }> = {
  off: { icon: 'videocam', label: 'cameraEffects.modeOff', description: 'cameraEffects.offDescription' },
  blur: { icon: 'blur-on', label: 'cameraEffects.modeBlur', description: 'cameraEffects.blurDescription' },
  color: { icon: 'palette', label: 'cameraEffects.modeColor', description: 'cameraEffects.colorDescription' },
  image: { icon: 'image', label: 'cameraEffects.modeImage', description: 'cameraEffects.imageDescription' },
  chroma: { icon: 'filter-center-focus', label: 'cameraEffects.modeChroma', description: 'cameraEffects.chromaDescription' },
};

const FOCUS: Record<CameraPersonFocus, { icon: IconName; label: TranslationKey }> = {
  all: { icon: 'groups', label: 'cameraEffects.focusAll' },
  main: { icon: 'person', label: 'cameraEffects.focusMain' },
};

/** The colors a backdrop is usually made of. */
const KEY_COLORS = ['#00ff00', '#0000ff', '#ff0000', '#00ffff', '#ff00ff', '#ffff00'];

const FRAME_MAX_WIDTH = 480;
const FRAME_MAX_HEIGHT = 280;
/** Long side over short side of what most phone cameras record, until the preview tells this phone's own. */
const USUAL_SHAPE = 16 / 9;

const percentage = (value: number) => t('cameraEffects.percentage', { value });
const pixels = (value: number) => t('cameraEffects.pixels', { value });

function change(patch: Partial<CameraEffectSettings>): void {
  try {
    updateCameraEffects(patch);
  } catch (error) {
    reportCameraError(error);
  }
}

const isLandscape = (screen: { width: number; height: number }) => screen.width > screen.height;

/** The shape of the video this phone sends: upright when it is held upright. */
function useVideoFrame(shape: number): { width: number; height: number } {
  const screen = useWindowDimensions();
  const ratio = isLandscape(screen) ? shape : 1 / shape;
  const width = Math.min(screen.width - spacing.lg * 2, FRAME_MAX_WIDTH, FRAME_MAX_HEIGHT * ratio);
  return { width, height: width / ratio };
}

function ColorSetting({ label, colors: options, value, onChange }: {
  label: string; colors: readonly string[]; value: string; onChange: (color: string) => void;
}) {
  return (
    <>
      <ColorSwatches label={label} options={options} value={value} onChange={onChange} />
      <SettingInput label={t('serverAdmin.colorHex')} persisted={value} pending={false} maxLength={7} autoCapitalize="none" autoCorrect={false}
        onCommit={text => {
          const color = text.trim();
          if (isHexColor(color)) onChange(color);
          else reportError(null, t('serverAdmin.colorHexInvalid'));
        }} />
    </>
  );
}

function BackgroundPicture({ settings, frame }: { settings: CameraEffectSettings; frame: { width: number; height: number } }) {
  const [busy, setBusy] = useState(false);
  const background = cameraEffects().choices?.background ?? null;
  const uri = cameraBackgroundUri();
  const choose = async () => {
    setBusy(true);
    try {
      await chooseCameraBackground();
    } catch (error) {
      if (error instanceof CameraEffectError) reportCameraError(error);
      else reportError(error, t('cameraEffects.errorImageDecode'));
    } finally {
      setBusy(false);
    }
  };
  const remove = () => {
    try {
      removeCameraBackground();
    } catch (error) {
      reportCameraError(error);
    }
  };
  return (
    <Section icon="image" title={t('cameraEffects.imagePreview')} description={t('cameraEffects.phoneImageHint')}>
      <Text style={styles.label}>{uri && background ? background.name : t('cameraEffects.noImage')}</Text>
      <Button label={t('cameraEffects.chooseImage')} icon="add-photo-alternate" variant="secondary" busy={busy} onPress={() => { void choose(); }} />
      <Button label={t('cameraEffects.removeImage')} icon="delete" variant="secondary" disabled={!background || busy} onPress={remove} />
      {uri && background
        ? <CameraFraming key={background.file} uri={uri} picture={background} frame={frame} framing={settings} onCommit={change} />
        : null}
    </Section>
  );
}

/** The desktop's camera effects: what replaces the background of the person's camera, with the video as it is sent. */
export function CameraEffectsScreen(_props: ScreenProps<'CameraEffects'>) {
  useBus(i18nEvents, ['language.changed']);
  useBus(cameraEffectEvents, ['changed']);
  const [previewing, setPreviewing] = useState(false);
  const onScreen = useOnScreen();
  const preview = useCameraPreview(previewing && onScreen);
  const [shape, setShape] = useState(USUAL_SHAPE);
  const frame = useVideoFrame(shape);
  const landscape = isLandscape(useWindowDimensions());
  // The preview stays in sight while the settings under it are adjusted, unless a phone on its side has no height for both.
  const pinned = previewing && !landscape;
  const { choices, error: unreadable } = cameraEffects();
  const settings = choices?.settings ?? null;
  const panels = settings ? cameraEffectPanels(settings) : null;
  const url = streamUrl(preview.stream);
  const failure = unreadable ?? preview.error;

  return (
    <ScrollView style={styles.screen} contentContainerStyle={styles.content} keyboardShouldPersistTaps="handled"
      stickyHeaderIndices={pinned ? [1] : []}>
      <Section icon="auto-awesome" title={t('cameraEffects.title')} description={t('cameraEffects.localOnly')}>
        <Card title={t('cameraEffects.showPreview')} description={t('cameraEffects.previewHint')}>
          <Toggle value={previewing} label={t('cameraEffects.showPreview')} onChange={setPreviewing} />
        </Card>
      </Section>

      <View style={styles.previewing}>
        <View style={[styles.preview, frame]}>
          {url
            ? <RTCView streamURL={url} style={styles.video} objectFit="contain"
                onDimensionsChange={({ nativeEvent: { width, height } }) => {
                  if (width > 0 && height > 0) setShape(Math.max(width, height) / Math.min(width, height));
                }} />
            : <Icon name={failure ? 'videocam-off' : 'videocam'} size={32} color={colors.textMuted} />}
        </View>
        <Text style={[styles.status, !!failure && styles.failed]} accessibilityLiveRegion="polite">
          {failure ? cameraErrorText(failure)
            : t(!previewing ? 'cameraEffects.previewOff' : url ? 'cameraEffects.previewActive' : 'cameraEffects.previewStarting')}
        </Text>
        {failure ? (
          <>
            {preview.error ? <Button label={t('cameraEffects.retryPreview')} icon="refresh" variant="secondary" onPress={preview.retry} /> : null}
            <Button label={t('cameraEffects.disableEffect')} icon="videocam" variant="secondary" onPress={() => change({ mode: 'off' })} />
          </>
        ) : null}
      </View>

      <View style={styles.choices}>
        <Card title={t('cameraEffects.mirror')} description={t('cameraEffects.mirrorHelp')}>
          <Toggle value={!!settings?.mirror} label={t('cameraEffects.mirror')} disabled={!settings} onChange={mirror => change({ mirror })} />
        </Card>
        <ChoiceCards<CameraEffectMode | 'unreadable'> value={settings?.mode ?? 'unreadable'}
          onChange={mode => { if (mode !== 'unreadable') change({ mode }); }}
          options={CAMERA_EFFECT_MODES.map(mode => ({
            value: mode, icon: MODES[mode].icon, label: t(MODES[mode].label), description: t(MODES[mode].description),
          }))} />
      </View>

      {settings && panels?.blur ? (
        <Section icon="blur-on" title={t('cameraEffects.modeBlur')}>
          <SettingSlider label={t('cameraEffects.blurStrength')} hint={t('cameraEffects.blurStrengthHelp')} value={settings.blurRadius}
            range={CAMERA_EFFECT_RANGES.blurRadius} format={pixels} onCommit={blurRadius => change({ blurRadius })} />
        </Section>
      ) : null}

      {settings && panels?.person ? (
        <Section icon="person" title={t('cameraEffects.personFocus')} description={t('cameraEffects.personFocusHelp')}>
          <ChoiceCards<CameraPersonFocus> value={settings.personFocus} onChange={personFocus => change({ personFocus })}
            options={CAMERA_PERSON_FOCUS.map(focus => ({ value: focus, icon: FOCUS[focus].icon, label: t(FOCUS[focus].label) }))} />
          {settings.personFocus === 'main' ? <Text style={styles.hint}>{t('cameraEffects.focusMainHint')}</Text> : null}
          <Text style={styles.hint}>{t('cameraEffects.approximation')}</Text>
        </Section>
      ) : null}

      {settings && panels?.chroma ? (
        <Section icon="filter-center-focus" title={t('cameraEffects.modeChroma')} description={t('cameraEffects.chromaCompositeHint')}>
          <Text style={styles.label}>{t('cameraEffects.keyColor')}</Text>
          <Text style={styles.hint}>{t('cameraEffects.keyColorHelp')}</Text>
          <ColorSetting label={t('cameraEffects.keyColor')} colors={KEY_COLORS} value={settings.keyColor} onChange={keyColor => change({ keyColor })} />
          <SettingSlider label={t('cameraEffects.keyTolerance')} hint={t('cameraEffects.keyToleranceHelp')} value={settings.keyTolerance}
            range={CAMERA_EFFECT_RANGES.keyTolerance} format={percentage} onCommit={keyTolerance => change({ keyTolerance })} />
          <SettingSlider label={t('cameraEffects.keySoftness')} hint={t('cameraEffects.keySoftnessHelp')} value={settings.keySoftness}
            range={CAMERA_EFFECT_RANGES.keySoftness} format={percentage} onCommit={keySoftness => change({ keySoftness })} />
          <SettingSlider label={t('cameraEffects.spillReduction')} hint={t('cameraEffects.spillReductionHelp')} value={settings.spillReduction}
            range={CAMERA_EFFECT_RANGES.spillReduction} format={percentage} onCommit={spillReduction => change({ spillReduction })} />
          <Text style={styles.label}>{t('cameraEffects.chromaReplacement')}</Text>
          <ChoiceCards<CameraBackgroundSource> value={settings.backgroundSource} onChange={backgroundSource => change({ backgroundSource })}
            options={[
              { value: 'color', icon: 'palette', label: t('cameraEffects.replacementColor') },
              { value: 'image', icon: 'image', label: t('cameraEffects.replacementImage') },
            ]} />
        </Section>
      ) : null}

      {settings && panels?.color ? (
        <Section icon="palette" title={t('cameraEffects.backgroundColor')} description={t('cameraEffects.backgroundColorHelp')}>
          <ColorSetting label={t('cameraEffects.backgroundColor')} colors={COLOR_PRESETS} value={settings.backgroundColor}
            onChange={backgroundColor => change({ backgroundColor })} />
        </Section>
      ) : null}

      {settings && panels?.image ? <BackgroundPicture settings={settings} frame={frame} /> : null}

      {settings && panels?.performance ? (
        <Card title={t('cameraEffects.limitQuality')} description={t('cameraEffects.performanceHint')}>
          <Toggle value={settings.limitQuality} label={t('cameraEffects.limitQuality')} onChange={limitQuality => change({ limitQuality })} />
        </Card>
      ) : null}
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: colors.bgApp },
  content: { gap: spacing.xl, padding: spacing.lg, paddingBottom: spacing.xl * 2 },
  previewing: { gap: spacing.sm, paddingVertical: spacing.sm, backgroundColor: colors.bgApp },
  choices: { gap: spacing.sm },
  preview: {
    alignSelf: 'center', alignItems: 'center', justifyContent: 'center', overflow: 'hidden', borderRadius: radius.md,
    borderWidth: 1, borderColor: colors.borderColor, backgroundColor: colors.bgCard,
  },
  video: { width: '100%', height: '100%' },
  status: { textAlign: 'center', fontFamily: fonts.medium, fontSize: fontSize.sm, color: colors.textSecondary },
  failed: { color: colors.dangerText },
  label: { fontFamily: fonts.semibold, fontSize: fontSize.sm, color: colors.textSecondary },
  hint: { fontFamily: fonts.regular, fontSize: fontSize.sm, color: colors.textMuted },
});
