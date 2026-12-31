import { useState } from 'react';
import { StyleSheet, Text, View } from 'react-native';
import { CapacityEstimator, type HostSpecs } from '@monky/shared';
import { Icon, groupedRow } from '../../components/ui';
import { Dropdown } from '../../components/bots/BotFields';
import { t } from '../../i18n';
import { colors, fontSize, fonts, radius, spacing } from '../../theme';
import { SettingStackRow } from './settingControls';

const UPLOADS = [
  { value: '50', label: '50 Mbps' }, { value: '100', label: '100 Mbps' }, { value: '300', label: '300 Mbps' },
  { value: '500', label: '500 Mbps' }, { value: '1000', label: '1 Gbps' },
] as const;

function Result({ label, value, unit, tone = colors.textPrimary }: { label: string; value: number; unit: string; tone?: string }) {
  return (
    <View style={styles.result} accessible>
      <Text style={styles.resultText} numberOfLines={2}>{label}</Text>
      <Text style={[styles.value, { color: tone }]}>~{value}</Text>
      <Text style={styles.resultText}>{unit}</Text>
    </View>
  );
}

/** How many people the server can hold in SFU mode, the desktop's estimate from the machine the server runs on. */
export const CapacityCard = groupedRow(function CapacityCard({ hostSpecs }: { hostSpecs: HostSpecs | null | undefined }) {
  const [upload, setUpload] = useState('100');
  const estimate = hostSpecs ? CapacityEstimator.estimate(Number(upload), hostSpecs.cpuCores, hostSpecs.ramTotalGb) : null;
  return (
    <SettingStackRow>
      <View style={styles.header}>
        <Icon name="speed" size={20} />
        <Text style={styles.title}>{t('capacity.title')}</Text>
      </View>
      <View style={styles.upload}>
        <Text style={styles.specs}>{t('capacity.uploadSpeed')}</Text>
        <Dropdown label={t('capacity.uploadSpeed')} placeholder={t('capacity.uploadSpeed')} value={upload} choices={UPLOADS}
          onValue={value => { if (value) setUpload(value); }} disabled={!estimate} invalid={false} required />
      </View>
      {estimate ? (
        <>
          <View style={styles.results}>
            <Result label={t('capacity.voiceUsers')} value={estimate.maxAudioParticipants} unit={t('capacity.usersUnit')} />
            <Result label={t('capacity.screenUsers')} value={estimate.maxScreenShareParticipants} unit={t('capacity.viewersUnit')} tone={colors.accentPrimary} />
            <Result label={t('capacity.recommendedMax')} value={estimate.recommendedMaxUsers} unit={t('capacity.usersUnit')} tone={colors.success} />
          </View>
          <Text style={styles.specs}>{t('capacity.specs', { cores: estimate.cpuCores, ram: estimate.ramTotalGb })}</Text>
          <Text style={styles.text}>{t('capacity.summary', {
            cores: estimate.cpuCores, ram: estimate.ramTotalGb, upload: estimate.uploadMbps,
            screen: estimate.maxScreenShareParticipants, voice: estimate.maxAudioParticipants,
          })}</Text>
          <Text style={styles.text}>{t('capacity.sourceServer')}</Text>
        </>
      ) : <Text style={styles.text}>{t('capacity.unavailable')}</Text>}
    </SettingStackRow>
  );
});

const styles = StyleSheet.create({
  header: { flexDirection: 'row', alignItems: 'center', gap: spacing.sm },
  upload: { gap: spacing.xs },
  title: { flex: 1, fontFamily: fonts.medium, fontSize: fontSize.lg, color: colors.textPrimary },
  results: { flexDirection: 'row', gap: spacing.sm },
  result: { flex: 1, alignItems: 'center', gap: 2, paddingVertical: 10, paddingHorizontal: spacing.xs, borderRadius: radius.md, backgroundColor: colors.bgInput },
  value: { fontFamily: fonts.bold, fontSize: fontSize.title },
  resultText: { fontFamily: fonts.regular, fontSize: fontSize.xs, color: colors.textMuted, textAlign: 'center' },
  specs: { fontFamily: fonts.semibold, fontSize: fontSize.sm, color: colors.textSecondary },
  text: { fontFamily: fonts.regular, fontSize: fontSize.sm, lineHeight: 17, color: colors.textSecondary },
});
