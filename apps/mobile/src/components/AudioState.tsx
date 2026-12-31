import { StyleSheet, View } from 'react-native';
import { audioMuteStatus, type AudioMute, type AudioMuteState } from '@monky/client-core';
import { t } from '../i18n';
import { colors, radius } from '../theme';
import { Icon, type IconName } from './ui';

/** Someone's muted microphone and audio as the web draws them: grey when it is their choice, red with a small sign when it is not. */
export function AudioMuteIcons({ state, afkChannelId, size = 14 }: { state: AudioMuteState; afkChannelId: string | null; size?: number }) {
  const { mic, audio, listening } = audioMuteStatus(state, afkChannelId);
  return (
    <>
      {mic ? <MuteIcon mute={mic} own="mic-off" blocked="mic" size={size} /> : null}
      {audio ? <MuteIcon mute={audio} own="headset-off" blocked="headphones" size={size} /> : null}
      {listening ? <StateIcon name="hearing" label={t('botVoice.listening')} color={colors.success} size={size} /> : null}
    </>
  );
}

function MuteIcon({ mute, own, blocked, size }: { mute: AudioMute; own: IconName; blocked: IconName; size: number }) {
  if (!mute.blocked) return <StateIcon name={own} label={t(mute.text)} color={colors.textMuted} size={size} />;
  return (
    <View accessible accessibilityRole="image" accessibilityLabel={t(mute.text)}>
      <Icon name={blocked} size={size} color={colors.danger} />
      <View style={styles.sign}><Icon name="block" size={Math.round(size * 0.65)} color={colors.danger} /></View>
    </View>
  );
}

/** An icon that says something on its own, with its words for the screen reader. */
export function StateIcon({ name, label, color, size = 14 }: { name: IconName; label: string; color: string; size?: number }) {
  return <View accessible accessibilityRole="image" accessibilityLabel={label}><Icon name={name} size={size} color={color} /></View>;
}

const styles = StyleSheet.create({
  sign: { position: 'absolute', top: -2, right: -4, borderRadius: radius.full, backgroundColor: colors.bgPanel },
});
