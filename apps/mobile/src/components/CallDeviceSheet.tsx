import { useEffect, useState } from 'react';
import { ScrollView, StyleSheet, Text, View } from 'react-native';
import type { CallDevice } from '../../modules/monky-call';
import { callDeviceState, selectCallDevice } from '../app/call/callDeviceState';
import type { MobileCall } from '../app/call/MobileCall';
import { t } from '../i18n';
import { colors, fontSize, fonts, spacing } from '../theme';
import { CallDevicePicker } from './CallDevicePicker';
import { Sheet } from './Sheet';

export type CallDeviceSheetKind = 'microphone' | 'output' | 'both';

/**
 * The desktop's microphone and output selects opened on a phone: one list (Voice settings) or both
 * (the call's audio button). A single list closes once a device is picked, as a select does.
 */
export function CallDeviceSheet({ kind, call, onClose }: {
  kind: CallDeviceSheetKind | null;
  call: MobileCall | null;
  onClose: () => void;
}) {
  // The sheet keeps its content while it slides away.
  const [shown, setShown] = useState<CallDeviceSheetKind>(kind ?? 'both');
  useEffect(() => { if (kind) setShown(kind); }, [kind]);
  const state = callDeviceState(call);
  const select = (device: CallDevice | null) => {
    selectCallDevice(call, device);
    if (shown !== 'both') onClose();
  };
  const title = shown === 'microphone' ? t('settings.microphone') : shown === 'output' ? t('callAudio.outputDevice') : t('callAudio.title');
  return (
    <Sheet visible={kind !== null} onClose={onClose} title={title}>
      <ScrollView contentContainerStyle={styles.content}>
        <Text style={styles.hint}>{t('callAudio.coupled')}</Text>
        {shown === 'both' ? (
          <>
            <View style={styles.group}>
              <Text style={styles.label}>{t('settings.microphone')}</Text>
              <CallDevicePicker kind="microphone" state={state} onSelect={select} />
            </View>
            <View style={styles.group}>
              <Text style={styles.label}>{t('callAudio.outputDevice')}</Text>
              <CallDevicePicker kind="output" state={state} onSelect={select} />
            </View>
          </>
        ) : <CallDevicePicker kind={shown} state={state} onSelect={select} />}
      </ScrollView>
    </Sheet>
  );
}

const styles = StyleSheet.create({
  content: { gap: spacing.md, paddingHorizontal: spacing.lg, paddingBottom: spacing.lg },
  group: { gap: spacing.sm },
  label: { fontFamily: fonts.semibold, fontSize: fontSize.sm, color: colors.textSecondary },
  hint: { fontFamily: fonts.regular, fontSize: fontSize.sm, color: colors.textSecondary },
});
