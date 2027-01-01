import { Linking } from 'react-native';
import { BUG_REPORT_URL } from '@monky/shared';
import { PROJECT_LINKS } from '@monky/client-core';
import { appUpdates, installedVersion } from '../app/appUpdates';
import { preferenceEvents, preferences } from '../app/preferences';
import { useBus } from '../app/useBus';
import { LockedCard, SettingsHint, SettingsPage } from '../components/SettingsPage';
import { reportError, reportSuccess } from '../components/feedback';
import { openDownloadPage } from '../components/main/UpdateNotice';
import { Button, Card, Icon, Section, Toggle } from '../components/ui';
import { i18nEvents, t } from '../i18n';
import type { ScreenProps } from '../navigation';
import { colors } from '../theme';

function openPage(url: string): void {
  Linking.openURL(url).catch((error: unknown) => reportError(error, t('settings.linkOpenFailed', { url })));
}

/** The installed version and its updates, the license and the project's pages. */
export function AboutScreen({ navigation }: ScreenProps<'About'>) {
  useBus(i18nEvents, ['language.changed']);
  useBus(appUpdates.events, ['changed']);
  useBus(preferenceEvents, ['changed']);
  const { available, checking } = appUpdates;
  const check = async () => {
    try {
      if (!await appUpdates.check()) reportSuccess(t('settings.upToDate'));
    } catch (error) {
      console.warn('[Settings] Could not look for a newer version', error);
      reportError(null, t('settings.updateCheckFailed'));
    }
  };
  return (
    <SettingsPage>
      <Section title={t('settings.updatesSection')}>
        <Card title={t('settings.version', { version: installedVersion })} />
        {available ? (
          <Card title={t('update.phoneAvailable', { version: available.version })} description={t('update.openDownload')}
            onPress={() => openDownloadPage(available.url)}>
            <Icon name="open-in-new" color={colors.accentPrimary} />
          </Card>
        ) : null}
        <Button label={t(checking ? 'settings.checking' : 'settings.checkUpdates')} icon="refresh" variant="secondary" busy={checking}
          onPress={() => void check()} />
        <Button label={t('changelog.title')} icon="new-releases" variant="secondary" onPress={() => navigation.navigate('WhatsNew')} />
        <Card title={t('settings.betaChannel')} description={t('settings.betaChannelDesc')}>
          <Toggle value={preferences().betaUpdates} label={t('settings.betaChannel')} disabled={checking} onChange={beta => {
            appUpdates.setBeta(beta);
            void check();
          }} />
        </Card>
        <LockedCard title="desktopOnly.feature.autoStart" />
        <LockedCard title="desktopOnly.feature.tray" />
        <SettingsHint>{t('settings.updatesHint')}</SettingsHint>
      </Section>
      <Section title={t('settings.licenseSection')} description={t('settings.licenseDescription')}>
        <Button label={t('settings.sourceCode')} variant="secondary" onPress={() => openPage(PROJECT_LINKS.source)} />
      </Section>
      <Section title={t('settings.communitySection')} description={t('settings.communityDesc')}>
        <Button label={t('settings.supportProject')} icon="coffee" variant="support" onPress={() => openPage(PROJECT_LINKS.donate)} />
        <Button label={t('settings.suggestIdea')} icon="lightbulb" variant="secondary" onPress={() => openPage(PROJECT_LINKS.newIdea)} />
        <Button label={t('settings.voteIdeas')} icon="how-to-vote" variant="secondary" onPress={() => openPage(PROJECT_LINKS.ideas)} />
        <Button label={t('settings.reportBug')} icon="bug-report" variant="secondary" onPress={() => openPage(BUG_REPORT_URL)} />
      </Section>
    </SettingsPage>
  );
}
