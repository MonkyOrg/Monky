import { useState } from 'react';
import { monky } from '../app/monky';
import { useBus } from '../app/useBus';
import { LockedCard, SettingsPage } from '../components/SettingsPage';
import { Card, Icon, Section, Toggle } from '../components/ui';
import { i18nEvents, t } from '../i18n';
import type { ScreenProps } from '../navigation';
import { colors } from '../theme';

/** How the app connects to the saved servers, and what miniapps keep on this phone. */
export function ServersScreen({ navigation }: ScreenProps<'Servers'>) {
  useBus(i18nEvents, ['language.changed']);
  const [autoConnect, setAutoConnect] = useState(monky.autoConnect);
  return (
    <SettingsPage>
      <Section title={t('settings.connectionsSection')}>
        <Card title={t('settings.autoConnect')} description={t('settings.autoConnectHint')}>
          <Toggle value={autoConnect} label={t('settings.autoConnect')} onChange={value => {
            monky.autoConnect = value;
            setAutoConnect(value);
          }} />
        </Card>
        <LockedCard title="desktopOnly.feature.hostServer" />
        <LockedCard title="desktopOnly.feature.lanServers" />
      </Section>
      <Section>
        <Card title={t('botStorage.localTitle')} description={t('botStorage.localDescription')} onPress={() => navigation.navigate('BotData')}>
          <Icon name="chevron-right" color={colors.textMuted} />
        </Card>
      </Section>
    </SettingsPage>
  );
}
