import { useState } from 'react';
import { formatBytes } from '@monky/client-core';
import { shareLogs } from '../app/sendLogs';
import { useBus } from '../app/useBus';
import { SendLogsSheet } from '../components/SendLogsSheet';
import { SettingsHint, SettingsPage } from '../components/SettingsPage';
import { reportError, reportSuccess } from '../components/feedback';
import { Button, Card, Section, Toggle } from '../components/ui';
import { i18nEvents, t } from '../i18n';
import { appLogs } from '../platform/log';

/** What the app writes down about its own work, to look into a problem. */
export function LogsScreen() {
  useBus(i18nEvents, ['language.changed']);
  const [enabled, setEnabled] = useState(appLogs.enabled);
  const [used, setUsed] = useState(() => appLogs.usedBytes());
  const [sending, setSending] = useState(false);
  const [sharing, setSharing] = useState(false);

  const share = async () => {
    setSharing(true);
    try {
      await shareLogs();
    } catch (error) {
      reportError(error, t('settings.logsShareFailed'));
    } finally {
      setSharing(false);
    }
  };

  const clear = () => {
    try {
      appLogs.clearOld();
      setUsed(appLogs.usedBytes());
      reportSuccess(t('settings.logsClearSuccess'));
    } catch (error) {
      reportError(error, t('settings.logsClearFailed'));
    }
  };

  return (
    <SettingsPage>
      <Section title={t('settings.logsSection')} description={t('settings.logsHint')}>
        <Card title={t('settings.logsEnabled')} description={t('settings.logsEnabledHint')}>
          <Toggle value={enabled} label={t('settings.logsEnabled')} onChange={value => {
            appLogs.setEnabled(value);
            setEnabled(value);
          }} />
        </Card>
        <Card title={t('settings.logsCurrentSize')} description={formatBytes(used)} />
      </Section>
      <Section title={t('settings.logsActions')}>
        <Button label={t('settings.logsShare')} icon="ios-share" variant="secondary" busy={sharing} onPress={() => void share()} />
        <Button label={t('settings.logsSendToChannel')} icon="send" variant="secondary" onPress={() => setSending(true)} />
        <Button label={t('settings.logsClear')} icon="delete-sweep" variant="danger" onPress={clear} />
        <SettingsHint>{t('settings.logsClearHint')}</SettingsHint>
      </Section>
      <SendLogsSheet visible={sending} onClose={() => setSending(false)} />
    </SettingsPage>
  );
}
