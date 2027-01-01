import { useEffect } from 'react';
import { Linking, StyleSheet, Text, View } from 'react-native';
import { appUpdates } from '../../app/appUpdates';
import { preferenceEvents, preferences, updatePreferences } from '../../app/preferences';
import { useBus } from '../../app/useBus';
import { useOnScreen } from '../../app/useOnScreen';
import { t } from '../../i18n';
import { colors, fontSize, fonts, radius, spacing } from '../../theme';
import { reportError } from '../feedback';
import { Button, Icon, IconButton } from '../ui';

export function openDownloadPage(url: string): void {
  Linking.openURL(url).catch((error: unknown) => reportError(error, t('changelog.openFailed')));
}

/** A newer version, told once at the foot of Home: putting it away keeps quiet until the next one. */
export function UpdateNotice({ bottomInset, onWhatsNew }: { bottomInset: number; onWhatsNew: (version: string) => void }) {
  useBus(appUpdates.events, ['changed']);
  useBus(preferenceEvents, ['changed']);
  const onScreen = useOnScreen();
  useEffect(() => {
    if (onScreen) appUpdates.checkIfDue();
  }, [onScreen]);
  const update = appUpdates.available;
  if (!update || update.version === preferences().updateDismissed) return null;

  return (
    <View style={[styles.notice, { marginBottom: bottomInset }]} accessibilityLiveRegion="polite">
      <View style={styles.header}>
        <Icon name="system-update" size={20} color={colors.accentPrimary} />
        <Text style={styles.text}>{t('update.phoneAvailable', { version: update.version })}</Text>
        <IconButton icon="close" label={t('update.notNow')} onPress={() => updatePreferences({ updateDismissed: update.version })} />
      </View>
      <Button label={t('update.openDownload')} icon="open-in-new" onPress={() => openDownloadPage(update.url)} />
      <Button label={t('update.whatsNew')} variant="ghost" onPress={() => onWhatsNew(update.version)} />
    </View>
  );
}

const styles = StyleSheet.create({
  notice: {
    gap: spacing.sm, margin: spacing.sm, padding: spacing.md, borderRadius: radius.lg, borderWidth: 1, borderColor: colors.borderColor,
    backgroundColor: colors.bgCard,
  },
  header: { flexDirection: 'row', alignItems: 'center', gap: spacing.sm },
  text: { flex: 1, fontFamily: fonts.medium, fontSize: fontSize.md, color: colors.textPrimary },
});
