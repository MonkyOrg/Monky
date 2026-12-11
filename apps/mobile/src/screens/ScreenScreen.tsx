import { useEffect, useLayoutEffect } from 'react';
import { Pressable, StyleSheet, View } from 'react-native';
import { RTCView } from 'react-native-webrtc';
import { monky } from '../app/monky';
import { useBus } from '../app/useBus';
import { Icon } from '../components/ui';
import { i18nEvents, t } from '../i18n';
import type { ScreenProps } from '../navigation';
import { colors, spacing } from '../theme';
import { streamUrl } from './CallScreen';

/** One shared screen, as large as the phone shows it. */
export function ScreenScreen({ navigation, route }: ScreenProps<'Screen'>) {
  const { publisher, shareId } = route.params;
  useBus(monky.bus, ['call.changed']);
  useBus(i18nEvents, ['language.changed']);
  const call = monky.call;
  const person = call?.session.stores.participants.get(publisher);
  const name = person ? call?.session.stores.participants.displayName(person) ?? '' : '';
  const status = call?.screens.status(publisher, shareId);
  const url = status?.state === 'playing' ? streamUrl(status.stream) : null;

  useLayoutEffect(() => {
    navigation.setOptions({
      title: t('call.screenOf', { name }),
      headerRight: () => (
        <Pressable accessibilityRole="button" accessibilityLabel={t('call.screenStop')} hitSlop={12} onPress={() => {
          call?.screens.stop(publisher, shareId);
          navigation.goBack();
        }}>
          <Icon name="close" size={22} color={colors.textSecondary} />
        </Pressable>
      ),
    });
  });

  // The screen stopped playing (it ended, or the call did): there is nothing left to show here.
  useEffect(() => {
    if (!url && navigation.canGoBack()) navigation.goBack();
  }, [url, navigation]);

  return (
    <View style={styles.screen}>
      {url ? <RTCView streamURL={url} style={styles.video} objectFit="contain" accessibilityLabel={t('call.screenOf', { name })} /> : null}
    </View>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: colors.bgApp, padding: spacing.xs },
  video: { flex: 1 },
});
