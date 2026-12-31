import { File, Paths } from 'expo-file-system';
import * as Clipboard from 'expo-clipboard';
import * as Sharing from 'expo-sharing';
import { useState } from 'react';
import { StyleSheet } from 'react-native';
import { secretPasswordHint, secretPasswordMessage } from '@monky/client-core';
import { exportDirectMessages } from '../app/directMessages';
import { monky } from '../app/monky';
import { signOut } from '../app/signOut';
import { useBus } from '../app/useBus';
import { SettingsPage } from '../components/SettingsPage';
import { reportError, reportSuccess } from '../components/feedback';
import { Button, Card, Field, Icon, KeyboardScreen, LinkRow, Section, Toggle } from '../components/ui';
import { i18nEvents, t } from '../i18n';
import type { ScreenProps } from '../navigation';
import { exportIdentity } from '../platform/identity';
import { colors } from '../theme';

/** The key other people know this person by, its backup, and leaving it. */
export function IdentityScreen({ navigation }: ScreenProps<'Identity'>) {
  useBus(i18nEvents, ['language.changed']);
  useBus(monky.bus, ['identity.changed']);
  const [exporting, setExporting] = useState(false);
  const [password, setPassword] = useState('');
  const [confirm, setConfirm] = useState('');
  const [busy, setBusy] = useState(false);
  const [withFriends, setWithFriends] = useState(true);
  const [withHistory, setWithHistory] = useState(false);
  const identity = monky.identity.kind === 'ready' ? monky.identity.identity : null;

  const close = () => {
    setExporting(false);
    setPassword('');
    setConfirm('');
  };

  const exportCopy = async () => {
    const problem = secretPasswordMessage(password);
    if (problem) return reportError(null, problem);
    if (password !== confirm) return reportError(null, t('settings.exportMismatch'));
    setBusy(true);
    try {
      const dm = withFriends ? await exportDirectMessages(withHistory) : undefined;
      const code = await exportIdentity(password, dm);
      // The same file the desktop saves and opens (`.monkybackup`), shared through the system sheet.
      const file = new File(Paths.cache, 'monky.monkybackup');
      if (file.exists) file.delete();
      file.create();
      file.write(code);
      await Sharing.shareAsync(file.uri, { mimeType: 'application/octet-stream', dialogTitle: t('settings.export') });
      close();
    } catch (error) {
      reportError(error, t('settings.exportFailed'));
    } finally {
      setBusy(false);
    }
  };

  return (
    <KeyboardScreen style={styles.screen}>
      <SettingsPage>
        <Section description={t('identity.sectionReady')}>
          {identity ? (
            <Card title={t('settings.publicKey')} description={identity.publicKey.slice(-16)}
              onPress={() => { void Clipboard.setStringAsync(identity.publicKey).then(() => reportSuccess(t('common.copied'))); }}>
              <Icon name="content-copy" color={colors.textMuted} />
            </Card>
          ) : null}
          <Card title={t('settings.export')} description={t('settings.identityHint')}>
            <Button label={t('settings.exportAction')} icon="file-download" variant="secondary" disabled={!identity || exporting}
              onPress={() => setExporting(true)} />
          </Card>
          <Card title={t('identity.restoreTitle')} description={t('settings.restoreHint')}>
            <Button label={t('identity.restoreAction')} icon="settings-backup-restore" variant="secondary" disabled={busy}
              onPress={() => navigation.navigate('RestoreIdentity')} />
          </Card>
        </Section>
        {exporting ? (
          <Section title={t('settings.export')}>
            <Field label={t('settings.exportPassword')} hint={secretPasswordHint()} value={password} onChangeText={setPassword}
              secureTextEntry autoCapitalize="none" />
            <Field label={t('settings.exportPasswordConfirm')} value={confirm} onChangeText={setConfirm} secureTextEntry autoCapitalize="none" />
            <Card title={t('settings.exportFriends')} description={t('settings.exportFriendsHint')}>
              <Toggle value={withFriends} onChange={setWithFriends} label={t('settings.exportFriends')} />
            </Card>
            <Card title={t('settings.exportHistory')}
              description={withFriends ? t('settings.exportHistoryHint') : t('settings.exportHistoryNeedsFriends')}>
              <Toggle value={withFriends && withHistory} onChange={setWithHistory} label={t('settings.exportHistory')} disabled={!withFriends} />
            </Card>
            <Button label={t('settings.exportAction')} icon="ios-share" busy={busy} onPress={() => void exportCopy()} />
            <Button label={t('common.cancel')} variant="secondary" disabled={busy} onPress={close} />
          </Section>
        ) : null}
        <Section>
          <LinkRow icon="logout" title={t('settings.signOut')} description={t('settings.signOutHint')} danger
            onPress={() => void signOut(() => navigation.reset({ index: 0, routes: [{ name: 'Welcome' }] }), () => undefined)} />
        </Section>
      </SettingsPage>
    </KeyboardScreen>
  );
}

const styles = StyleSheet.create({ screen: { flex: 1, backgroundColor: colors.bgApp } });
