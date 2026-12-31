import { useEffect, useLayoutEffect, useState } from 'react';
import { ActivityIndicator, StyleSheet, Text, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { RTCView } from 'react-native-webrtc';
import { getScreenShareProfile, getScreenShareQualities, screenShareProfileKey, type ScreenShareQuality } from '@monky/shared';
import { FLOATING_BLOCKED, useFloatingScreen } from '../app/call/useFloatingScreen';
import { volumeOf } from '../app/call/volumes';
import { monky } from '../app/monky';
import { preferenceEvents, preferences, setPersonVolume } from '../app/preferences';
import { useBus } from '../app/useBus';
import { HeaderButton } from '../components/CompactHeader';
import { reportError } from '../components/feedback';
import { ScreenViewers } from '../components/ScreenViewers';
import { Sheet } from '../components/Sheet';
import { ChoiceCards, IconButton } from '../components/ui';
import { VolumeControl } from '../components/VolumeControl';
import { ZoomView } from '../components/ZoomView';
import { i18nEvents, t } from '../i18n';
import type { ScreenProps } from '../navigation';
import { colors, fontSize, fonts, spacing } from '../theme';
import { streamUrl } from './CallScreen';

/** One shared screen, as large as the phone shows it: enlarged with the fingers, with its volume, its quality, who watches and the floating window. */
export function ScreenScreen({ navigation, route }: ScreenProps<'Screen'>) {
  const { publisher, shareId } = route.params;
  useBus(monky.bus, ['call.changed']);
  useBus(i18nEvents, ['language.changed']);
  useBus(preferenceEvents, ['changed']);
  const [bare, setBare] = useState(false);
  const [adjusting, setAdjusting] = useState(false);
  const call = monky.call;
  const person = call?.session.stores.participants.get(publisher);
  const name = person ? call?.session.stores.participants.displayName(person) ?? '' : '';
  const source = person?.voiceState?.nativeScreenShares?.find(share => share.shareId === shareId);
  const status = call?.screens.status(publisher, shareId);
  const url = status?.state === 'playing' ? streamUrl(status.stream) : null;
  const watching = !!call?.screens.isWatching(publisher, shareId);

  const floating = useFloatingScreen({
    url, watching, video: source?.video,
    microphone: {
      muted: !!call?.isMuted,
      label: call?.switches.isMuted ? t('call.unmute') : t('call.mute'),
      toggle: () => call?.setMuted(!call.switches.isMuted),
    },
  });
  const blocked = FLOATING_BLOCKED[floating.support];

  useLayoutEffect(() => {
    navigation.setOptions({
      title: t('call.screenOf', { name }),
      headerShown: !bare,
      headerRight: () => (
        <HeaderButton icon="close" label={t('call.screenStop')} onPress={() => {
          call?.screens.stop(publisher, shareId);
          navigation.goBack();
        }} />
      ),
    });
  });

  // Nobody watches it here any more (it ended, failed, or the call did): there is nothing left to show.
  useEffect(() => {
    if (!watching && navigation.canGoBack()) navigation.goBack();
  }, [watching, navigation]);
  if (!call || !source) return <SafeAreaView style={styles.screen} />;

  const codec = source.codec ?? 'h264';
  const qualities = getScreenShareQualities(source.video, codec);
  const picked = screenShareProfileKey(getScreenShareProfile(source.video, call.screens.quality(publisher, shareId), codec));
  const quality = qualities.find(option => screenShareProfileKey(option.profile) === picked)?.quality ?? 'source';

  return (
    <SafeAreaView style={styles.screen} edges={['bottom', 'left', 'right']}>
      <View style={styles.stage} accessible accessibilityLabel={t('call.screenOf', { name })}>
        {url ? (
          <ZoomView resetKey={shareId} onTap={() => setBare(value => !value)}>
            <RTCView ref={floating.view} {...floating.videoProps} streamURL={url} style={styles.video} objectFit="contain" />
          </ZoomView>
        ) : (
          <View style={styles.waiting}>
            <ActivityIndicator color={colors.accentPrimary} />
            <Text style={styles.note}>{t('call.screenConnecting')}</Text>
          </View>
        )}
      </View>
      {bare ? null : (
        <View style={styles.bar}>
          <ScreenViewers call={call} publisher={publisher} shareId={shareId} />
          <Text style={styles.reason}>{blocked ? t(blocked) : ''}</Text>
          <View style={styles.actions}>
            <IconButton icon="picture-in-picture-alt" label={t('stage.pictureInPicture')} disabled={!!blocked || !url}
              onPress={() => {
                floating.float().then(opened => { if (!opened) reportError(null, t('stage.pictureInPictureErrorMessage')); },
                  error => reportError(error, t('stage.pictureInPictureErrorMessage')));
              }} />
            <IconButton icon="tune" label={t('screen.adjust')} onPress={() => setAdjusting(true)} />
          </View>
        </View>
      )}
      <Sheet visible={adjusting} onClose={() => setAdjusting(false)} title={t('screen.adjust')}>
        <View style={styles.sheet}>
          <VolumeControl label={t('stage.screenAudioVolume')} hint={source.audio ? undefined : t('screen.noAudio')}
            value={person ? volumeOf(preferences().screenVolumes, person.user.id) : 100}
            onChange={volume => { if (person) setPersonVolume('screenVolumes', person.user.id, volume); }} />
          <Text style={styles.label}>{t('stage.screenQuality')}</Text>
          <ChoiceCards<ScreenShareQuality> value={quality} onChange={next => call.screens.setQuality(publisher, shareId, next)}
            options={qualities.map(option => ({
              value: option.quality,
              label: option.quality === 'source' ? t('stage.screenQualitySource')
                : t('stage.screenQualityTitle', { height: option.profile.height, fps: option.profile.fps }),
              description: t('stage.screenQualityOption', {
                width: option.profile.width, height: option.profile.height, fps: option.profile.fps, bitrate: option.profile.maxBitrateKbps,
              }),
            }))} />
        </View>
      </Sheet>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: colors.bgApp },
  // Android never brings back a video with no size: the tiny floating window must not squeeze it to nothing.
  stage: { flex: 1, minHeight: 48 },
  video: { flex: 1 },
  waiting: { flex: 1, alignItems: 'center', justifyContent: 'center', gap: spacing.sm },
  note: { fontFamily: fonts.regular, fontSize: fontSize.sm, color: colors.textSecondary },
  bar: { flexDirection: 'row', alignItems: 'center', gap: spacing.sm, padding: spacing.sm },
  reason: { flex: 1, fontFamily: fonts.regular, fontSize: fontSize.xs, color: colors.textMuted },
  actions: { flexDirection: 'row', gap: spacing.sm },
  sheet: { gap: spacing.md, paddingHorizontal: spacing.lg, paddingBottom: spacing.lg },
  label: { fontFamily: fonts.semibold, fontSize: fontSize.sm, color: colors.textSecondary },
});
