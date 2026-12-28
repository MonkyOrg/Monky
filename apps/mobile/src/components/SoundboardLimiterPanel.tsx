import { useEffect, useState } from 'react';
import { StyleSheet, Text, View } from 'react-native';
import { soundboardIntensityState } from '@monky/client-core';
import { updatePreferences } from '../app/preferences';
import { soundboardPlayer } from '../app/soundboard/playback';
import { useBus } from '../app/useBus';
import { getLanguage, t } from '../i18n';
import { colors, fontSize, fonts, radius, spacing } from '../theme';
import { Card, Stepper, Toggle } from './ui';

/** How often the meter follows the clip: the desktop's limiter reports 20 times a second. */
const METER_MS = 50;

/** Where a level from 1 to 10 sits on the meter's track, as on the desktop. */
function position(value: number): `${number}%` {
  return `${(Math.min(10, Math.max(1, value)) - 1) / 9 * 100}%`;
}

/** How loud the clip playing now was before the limit, against the ceiling. */
function LimiterMeter({ enabled, limit }: { enabled: boolean; limit: number }) {
  useBus(soundboardPlayer.events, ['changed']);
  const playing = soundboardPlayer.list().length > 0;
  const [intensity, setIntensity] = useState<number | null>(null);

  useEffect(() => {
    if (!enabled || !playing) {
      setIntensity(null);
      return undefined;
    }
    const read = () => {
      const value = soundboardPlayer.intensity();
      setIntensity(value === null ? null : Math.round(value * 10) / 10);
    };
    read();
    const timer = setInterval(read, METER_MS);
    return () => clearInterval(timer);
  }, [enabled, playing]);

  const state = intensity === null ? null : soundboardIntensityState(intensity, limit);
  const reading = intensity === null ? t('soundboard.intensityIdle')
    : t('soundboard.intensityCurrent', { value: new Intl.NumberFormat(getLanguage(), { minimumFractionDigits: 1, maximumFractionDigits: 1 }).format(intensity) });
  const status = !enabled ? t('soundboard.limiterInactive')
    : state === 'above' ? t('soundboard.intensityAbove') : state === 'near' ? t('soundboard.intensityNear')
    : state === 'below' ? t('soundboard.intensityBelow') : '';
  return (
    <View style={styles.meter}>
      {/* The desktop's neutral scale: up to the ceiling, the ceiling's knob, and a mark for the sound playing. */}
      <View style={[styles.track, !enabled && styles.off]} accessible accessibilityRole="progressbar" accessibilityLabel={t('soundboard.intensityLabel')}
        accessibilityValue={{ min: 0, max: 10, now: Math.min(10, intensity ?? 0), text: status ? `${reading}. ${status}` : reading }}>
        <View style={styles.bands}>
          <View style={[styles.allowed, { width: position(limit) }]} />
        </View>
        <View style={[styles.knob, { left: position(limit) }]} />
        {intensity !== null ? <View style={[styles.mark, { left: position(intensity) }]} /> : null}
      </View>
      <View style={styles.reading}>
        <Text style={[styles.readingText, styles.figures]}>{reading}</Text>
        {status ? <Text style={[styles.readingText, styles.status]}>{status}</Text> : null}
      </View>
    </View>
  );
}

/**
 * The desktop's soundboard limiter: a switch, the ceiling from 1 to 10 and the meter of the clip
 * playing now. The ceiling stays in view while the limiter is off, turned off with it.
 */
export function SoundboardLimiterPanel({ enabled, limit }: { enabled: boolean; limit: number }) {
  return (
    <>
      <Card title={t('settings.soundboardLimiter')} description={t('settings.soundboardLimiterDesc')}>
        <Toggle value={enabled} label={t('settings.soundboardLimiter')}
          onChange={soundboardLimiterEnabled => updatePreferences({ soundboardLimiterEnabled })} />
      </Card>
      <View style={styles.panel}>
        <View style={styles.heading}>
          <View style={styles.text}>
            <Text style={styles.title}>{t('settings.soundboardCeiling')}</Text>
            <Text style={styles.description}>{t('soundboard.limiterNextClip')}</Text>
          </View>
          <Stepper value={limit} min={1} max={10} text={`${limit} / 10`} label={t('settings.soundboardCeiling')}
            lessLabel={t('soundboard.ceilingDown')} moreLabel={t('soundboard.ceilingUp')} disabled={!enabled}
            onChange={soundboardLoudnessLimit => updatePreferences({ soundboardLoudnessLimit })} />
        </View>
        <LimiterMeter enabled={enabled} limit={limit} />
      </View>
    </>
  );
}

const styles = StyleSheet.create({
  panel: {
    gap: spacing.md, padding: spacing.md, borderRadius: radius.md,
    backgroundColor: colors.bgCard, borderWidth: 1, borderColor: colors.borderColor,
  },
  heading: { flexDirection: 'row', alignItems: 'center', gap: spacing.md },
  text: { flex: 1, gap: 2 },
  title: { fontFamily: fonts.medium, fontSize: fontSize.lg, color: colors.textPrimary },
  description: { fontFamily: fonts.regular, fontSize: fontSize.sm, color: colors.textSecondary },
  meter: { gap: spacing.xs },
  track: { height: 22, justifyContent: 'center', marginHorizontal: spacing.sm },
  off: { opacity: 0.5 },
  bands: { height: 6, overflow: 'hidden', borderRadius: radius.sm, backgroundColor: colors.borderColor },
  allowed: { height: '100%', backgroundColor: colors.textSecondary },
  knob: { position: 'absolute', top: 4, width: 14, height: 14, marginLeft: -7, borderRadius: radius.full, backgroundColor: colors.textPrimary },
  mark: { position: 'absolute', top: 0, bottom: 0, width: 2, marginLeft: -1, backgroundColor: colors.textPrimary },
  reading: { flexDirection: 'row', justifyContent: 'space-between', gap: spacing.sm },
  readingText: { flexShrink: 1, fontFamily: fonts.regular, fontSize: fontSize.xs, color: colors.textSecondary },
  figures: { fontVariant: ['tabular-nums'] },
  status: { textAlign: 'right' },
});
