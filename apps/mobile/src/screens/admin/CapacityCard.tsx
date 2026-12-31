import { useState } from 'react';
import { StyleSheet, Text, View } from 'react-native';
import { CapacityEstimator, type HostSpecs } from '@monky/shared';
import { Icon, PillChoices } from '../../components/ui';
import { t } from '../../i18n';
import { colors, fontSize, fonts, radius, spacing } from '../../theme';

const UPLOADS = [
  { value: '50', label: '50 Mbps' }, { value: '100', label: '100 Mbps' }, { value: '300', label: '300 Mbps' },
  { value: '500', label: '500 Mbps' }, { value: '1000', label: '1 Gbps' },
] as const;

function Result({ label, value, unit }: { label: string; value: number; unit: string }) {
  return (
    <View style={styles.result} accessible>
      <Text style={styles.resultText} numberOfLines={2}>{label}</Text>
      <Text style={styles.value}>~{value}</Text>
      <Text style={styles.resultText}>{unit}</Text>
    </View>
  );
}

/** How many people the server can hold in SFU mode, the desktop's estimate from the machine the server runs on. */
export function CapacityCard({ hostSpecs }: { hostSpecs: HostSpecs | null | undefined }) {
  const [upload, setUpload] = useState<typeof UPLOADS[number]['value']>('100');
  const estimate = hostSpecs ? CapacityEstimator.estimate(Number(upload), hostSpecs.cpuCores, hostSpecs.ramTotalGb) : null;
  return (
    <View style={styles.card}>
      <View style={styles.header}>
        <Icon name="speed" size={18} color={colors.accentPrimary} />
        <Text style={styles.title}>{t('capacity.title')}</Text>
      </View>
      <Text style={styles.text}>{t('capacity.uploadSpeed')}</Text>
      <PillChoices label={t('capacity.uploadSpeed')} value={upload} options={UPLOADS} onChange={setUpload} disabled={!estimate} />
      {estimate ? (
        <>
          <View style={styles.results}>
            <Result label={t('capacity.voiceUsers')} value={estimate.maxAudioParticipants} unit={t('capacity.usersUnit')} />
            <Result label={t('capacity.screenUsers')} value={estimate.maxScreenShareParticipants} unit={t('capacity.viewersUnit')} />
            <Result label={t('capacity.recommendedMax')} value={estimate.recommendedMaxUsers} unit={t('capacity.usersUnit')} />
          </View>
          <Text style={styles.specs}>{t('capacity.specs', { cores: estimate.cpuCores, ram: estimate.ramTotalGb })}</Text>
          <Text style={styles.text}>{t('capacity.summary', {
            cores: estimate.cpuCores, ram: estimate.ramTotalGb, upload: estimate.uploadMbps,
            screen: estimate.maxScreenShareParticipants, voice: estimate.maxAudioParticipants,
          })}</Text>
          <Text style={styles.text}>{t('capacity.sourceServer')}</Text>
        </>
      ) : <Text style={styles.text}>{t('capacity.unavailable')}</Text>}
    </View>
  );
}

const styles = StyleSheet.create({
  card: { gap: spacing.sm, padding: spacing.md, borderRadius: radius.md, borderWidth: 1, borderColor: colors.borderColor, backgroundColor: colors.bgCard },
  header: { flexDirection: 'row', alignItems: 'center', gap: spacing.sm },
  title: { flex: 1, fontFamily: fonts.semibold, fontSize: fontSize.lg, color: colors.textPrimary },
  results: { flexDirection: 'row', gap: spacing.sm },
  result: { flex: 1, alignItems: 'center', gap: 2, padding: spacing.sm, borderRadius: radius.sm, borderWidth: 1, borderColor: colors.borderColor },
  value: { fontFamily: fonts.bold, fontSize: fontSize.title, color: colors.textPrimary },
  resultText: { fontFamily: fonts.regular, fontSize: fontSize.xs, color: colors.textMuted, textAlign: 'center' },
  specs: { fontFamily: fonts.semibold, fontSize: fontSize.sm, color: colors.textSecondary },
  text: { fontFamily: fonts.regular, fontSize: fontSize.sm, color: colors.textMuted },
});
