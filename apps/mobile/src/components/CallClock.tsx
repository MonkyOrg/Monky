import { StyleSheet, Text } from 'react-native';
import type { MobileSession } from '../app/monky';
import { useBus } from '../app/useBus';
import { useElapsed } from '../app/useElapsed';
import { t } from '../i18n';
import { colors, fontSize, fonts } from '../theme';

/** How long the call of a voice room has been going. It ticks on its own, without redrawing what is around it. */
export function CallClock({ session, channelId }: { session: MobileSession; channelId: string }) {
  useBus(session.bus, ['participants.updated']);
  const elapsed = useElapsed(session.stores.participants.callStartedAt(channelId));
  if (elapsed === null) return null;
  return <Text style={styles.clock} numberOfLines={1} accessibilityLabel={`${t('main.callTime')}: ${elapsed}`}>{elapsed}</Text>;
}

const styles = StyleSheet.create({
  clock: { fontFamily: fonts.semibold, fontSize: fontSize.sm, color: colors.success, fontVariant: ['tabular-nums'] },
});
