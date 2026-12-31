import { File, Paths } from 'expo-file-system';
import * as Sharing from 'expo-sharing';
import * as Clipboard from 'expo-clipboard';
import { useState } from 'react';
import { Alert, ScrollView, StyleSheet, Text, View } from 'react-native';
import {
  ACCENT_COLORS, ACCENT_NAMES, DEFAULT_ACCENT, formatBytes, secretPasswordHint, secretPasswordMessage, type AccentName,
} from '@monky/client-core';
import { appUpdates, installedVersion } from '../app/appUpdates';
import { exportDirectMessages, wipeDirectMessages } from '../app/directMessages';
import { monky } from '../app/monky';
import { ownAvatar, ownProfileEvents } from '../app/ownProfile';
import { preferenceEvents, preferences, updatePreferences } from '../app/preferences';
import { shareLogs } from '../app/sendLogs';
import { appliedAccent } from '../app/startupColors';
import { useBus } from '../app/useBus';
import { ColorSwatches } from '../components/ColorSwatches';
import { reportError, reportSuccess } from '../components/feedback';
import { openDownloadPage } from '../components/main/UpdateNotice';
import { SendLogsSheet } from '../components/SendLogsSheet';
import { Avatar, Button, Card, ChoiceCards, Field, Icon, KeyboardScreen, Section, Toggle } from '../components/ui';
import { SUPPORTED_LANGUAGES, getLanguage, i18nEvents, setLanguage, t, type TranslationKey } from '../i18n';
import type { ScreenProps } from '../navigation';
import { deleteIdentity, exportIdentity } from '../platform/identity';
import { appLogs } from '../platform/log';
import { colors, fontSize, fonts, spacing } from '../theme';

/** What only the desktop app does, listed so it is found and its reason read, never hidden. */
const DESKTOP_ONLY: readonly TranslationKey[] = [
  'desktopOnly.feature.hostServer', 'desktopOnly.feature.lanServers', 'desktopOnly.feature.overlay',
  'desktopOnly.feature.globalShortcuts', 'desktopOnly.feature.soundboardShortcuts', 'desktopOnly.feature.localTools', 'automation.title', 'desktopOnly.feature.screenAudio',
  'desktopOnly.feature.screenEncoder', 'desktopOnly.feature.screenReceiver', 'desktopOnly.feature.tray',
  'desktopOnly.feature.autoStart',
];

const accentOf = (color: string): AccentName => ACCENT_NAMES.find(name => ACCENT_COLORS[name] === color) ?? DEFAULT_ACCENT;

/** The color of buttons, switches and highlights, applied when the app opens. */
function AccentChoice() {
  useBus(preferenceEvents, ['changed']);
  const { accent } = preferences();
  return (
    <View style={styles.accent}>
      <Text style={styles.label}>{t('settings.accentColor')}</Text>
      <ColorSwatches label={t('settings.accentColor')} options={ACCENT_NAMES.map(name => ACCENT_COLORS[name])} value={ACCENT_COLORS[accent]}
        onChange={color => updatePreferences({ accent: accentOf(color) })} describe={color => t(`accent.${accentOf(color)}`)} />
      {accent !== appliedAccent ? <Text style={styles.version}>{t('a11y.reopenToApply')}</Text> : null}
    </View>
  );
}

function UpdatesSection({ onWhatsNew }: { onWhatsNew: () => void }) {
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
    <Section icon="system-update" title={t('settings.updatesSection')} description={t('settings.updatesHint')}>
      {available ? (
        <Card title={t('update.phoneAvailable', { version: available.version })} description={t('update.openDownload')}
          onPress={() => openDownloadPage(available.url)}>
          <Icon name="open-in-new" />
        </Card>
      ) : null}
      <Button label={t(checking ? 'settings.checking' : 'settings.checkUpdates')} icon="refresh" variant="secondary" busy={checking} onPress={() => void check()} />
      <Card title={t('settings.betaChannel')} description={t('settings.betaChannelDesc')}>
        <Toggle value={preferences().betaUpdates} label={t('settings.betaChannel')} disabled={checking} onChange={beta => {
          appUpdates.setBeta(beta);
          void check();
        }} />
      </Card>
      <Card title={t('changelog.title')} description={t('settings.whatsNewHint')} onPress={onWhatsNew}>
        <Icon name="chevron-right" />
      </Card>
    </Section>
  );
}

export function SettingsScreen({ navigation }: ScreenProps<'Settings'>) {
  useBus(i18nEvents, ['language.changed']);
  useBus(monky.bus, ['identity.changed']);
  useBus(ownProfileEvents, ['changed']);
  const [exporting, setExporting] = useState(false);
  const [password, setPassword] = useState('');
  const [confirm, setConfirm] = useState('');
  const [busy, setBusy] = useState(false);
  const [withFriends, setWithFriends] = useState(true);
  const [withHistory, setWithHistory] = useState(false);
  const identity = monky.identity.kind === 'ready' ? monky.identity.identity : null;
  const [autoConnect, setAutoConnect] = useState(monky.autoConnect);
  const [logsEnabled, setLogsEnabled] = useState(appLogs.enabled);
  const [logsUsed, setLogsUsed] = useState(() => appLogs.usedBytes());
  const [sendingLogs, setSendingLogs] = useState(false);
  const [sharingLogs, setSharingLogs] = useState(false);

  const share = async () => {
    if (sharingLogs) return;
    setSharingLogs(true);
    try {
      await shareLogs();
    } catch (error) {
      reportError(error, t('settings.logsShareFailed'));
    } finally {
      setSharingLogs(false);
    }
  };

  const clearLogs = () => {
    try {
      appLogs.clearOld();
      setLogsUsed(appLogs.usedBytes());
      reportSuccess(t('settings.logsClearSuccess'));
    } catch (error) {
      reportError(error, t('settings.logsClearFailed'));
    }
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
      setExporting(false);
      setPassword('');
      setConfirm('');
    } catch (error) {
      reportError(error, t('settings.exportFailed'));
    } finally {
      setBusy(false);
    }
  };

  const signOut = () => {
    Alert.alert(t('settings.signOut'), t('settings.signOutConfirm'), [
      { text: t('common.cancel'), style: 'cancel' },
      {
        text: t('settings.signOut'), style: 'destructive', onPress: () => {
          void deleteIdentity().then(async () => {
            await wipeDirectMessages();
            monky.signOut();
            monky.setIdentity({ kind: 'missing' });
            navigation.reset({ index: 0, routes: [{ name: 'Welcome' }] });
          }, (error: unknown) => reportError(error, t('settings.signOutFailed')));
        },
      },
    ]);
  };

  return (
    <KeyboardScreen style={styles.screen}>
      <ScrollView contentContainerStyle={styles.content} keyboardShouldPersistTaps="handled">
        <Section icon="person" title={t('settings.tabAccount')}>
          <Card title={t('profile.title')} description={t('settings.accountIntro')} onPress={() => navigation.navigate('Profile')}>
            <View style={styles.profileRow}>
              <Avatar name={monky.nickname || '?'} uri={ownAvatar()} size={32} />
              <Icon name="chevron-right" />
            </View>
          </Card>
        </Section>

        <Section icon="tune" title={t('settings.title')}>
          <Card title={t('settings.tabNotifications')} description={t('settings.notificationsHint')} onPress={() => navigation.navigate('Notifications')}>
            <Icon name="chevron-right" />
          </Card>
          <Card title={t('settings.tabSoundboard')} description={t('settings.soundboardHint')} onPress={() => navigation.navigate('Soundboard', {})}>
            <Icon name="chevron-right" />
          </Card>
          <Card title={t('settings.tabVoiceVideo')} description={t('settings.voiceHint')} onPress={() => navigation.navigate('VoiceSettings')}>
            <Icon name="chevron-right" />
          </Card>
          <Card title={t('settings.tabAccessibility')} description={t('settings.accessibilityHint')} onPress={() => navigation.navigate('Accessibility')}>
            <Icon name="chevron-right" />
          </Card>
        </Section>

        <Section icon="palette" title={t('settings.appearance')} description={t('settings.appearanceHint')}>
          <AccentChoice />
        </Section>

        <Section icon="language" title={t('settings.language')} description={t('settings.languageHint')}>
          <ChoiceCards
            value={getLanguage()}
            options={SUPPORTED_LANGUAGES.map(language => ({ value: language.code, label: language.label }))}
            onChange={setLanguage}
          />
        </Section>

        <Section icon="dns" title={t('settings.servers')}>
          <Card title={t('settings.autoConnect')} description={t('settings.autoConnectHint')}>
            <Toggle value={autoConnect} label={t('settings.autoConnect')} onChange={value => {
              monky.autoConnect = value;
              setAutoConnect(value);
            }} />
          </Card>
          <Card title={t('botStorage.localTitle')} description={t('botStorage.localDescription')} onPress={() => navigation.navigate('BotData')}>
            <Icon name="chevron-right" />
          </Card>
        </Section>

        <Section icon="fingerprint" title={t('settings.identity')} description={t('settings.identityHint')}>
          {identity ? (
            <Card
              title={t('settings.publicKey')}
              description={`${identity.publicKey.slice(-16)}`}
              onPress={() => { void Clipboard.setStringAsync(identity.publicKey).then(() => reportSuccess(t('common.copied'))); }}
            >
              <Icon name="content-copy" />
            </Card>
          ) : null}
          {identity ? (
            <Card title={t('identity.sessionsTitle')} description={t('settings.devicesHint')} onPress={() => navigation.navigate('Devices')}>
              <Icon name="chevron-right" />
            </Card>
          ) : null}
          {exporting ? (
            <View style={styles.export}>
              <Field label={t('settings.exportPassword')} hint={secretPasswordHint()} value={password} onChangeText={setPassword} secureTextEntry autoCapitalize="none" />
              <Field label={t('settings.exportPasswordConfirm')} value={confirm} onChangeText={setConfirm} secureTextEntry autoCapitalize="none" />
              <Card title={t('settings.exportFriends')} description={t('settings.exportFriendsHint')}>
                <Toggle value={withFriends} onChange={setWithFriends} label={t('settings.exportFriends')} />
              </Card>
              <Card
                title={t('settings.exportHistory')}
                description={withFriends ? t('settings.exportHistoryHint') : t('settings.exportHistoryNeedsFriends')}
              >
                <Toggle value={withFriends && withHistory} onChange={setWithHistory} label={t('settings.exportHistory')} disabled={!withFriends} />
              </Card>
              <View style={styles.row}>
                <Button label={t('common.cancel')} variant="secondary" onPress={() => setExporting(false)} style={styles.grow} />
                <Button label={t('settings.exportAction')} icon="ios-share" busy={busy} onPress={() => void exportCopy()} style={styles.grow} />
              </View>
            </View>
          ) : (
            <Button label={t('settings.export')} icon="file-download" variant="secondary" onPress={() => setExporting(true)} />
          )}
          <Card title={t('settings.signOut')} description={t('settings.signOutHint')} onPress={signOut}>
            <Icon name="logout" color={colors.dangerText} />
          </Card>
        </Section>

        <Section icon="bug-report" title={t('settings.logsSection')} description={t('settings.logsHint')}>
          <Card title={t('settings.logsEnabled')} description={t('settings.logsEnabledHint')}>
            <Toggle value={logsEnabled} label={t('settings.logsEnabled')} onChange={value => {
              appLogs.setEnabled(value);
              setLogsEnabled(value);
            }} />
          </Card>
          <Card title={t('settings.logsSendToChannel')} description={t('settings.logsSendHint')} onPress={() => setSendingLogs(true)}>
            <Icon name="send" />
          </Card>
          <Card title={t('settings.logsShare')} description={t('settings.logsShareHint')} onPress={() => void share()}>
            <Icon name="ios-share" />
          </Card>
          <Card title={t('settings.logsCurrentSize')} description={formatBytes(logsUsed)} />
          <Card title={t('settings.logsClear')} description={t('settings.logsClearHint')} onPress={clearLogs}>
            <Icon name="delete-sweep" />
          </Card>
        </Section>
        <SendLogsSheet visible={sendingLogs} onClose={() => setSendingLogs(false)} />

        <Section icon="desktop-windows" title={t('desktopOnly.title')} description={t('settings.desktopOnlyHint')}>
          {DESKTOP_ONLY.map(feature => (
            <Card key={feature} title={t(feature)} description={t('desktopOnly.tooltip')}>
              <Icon name="desktop-windows" color={colors.textMuted} />
            </Card>
          ))}
        </Section>

        <UpdatesSection onWhatsNew={() => navigation.navigate('WhatsNew')} />

        <Section icon="info-outline" title={t('settings.about')}>
          <Text style={styles.version}>{t('settings.version', { version: installedVersion })}</Text>
        </Section>
      </ScrollView>
    </KeyboardScreen>
  );
}

const styles = StyleSheet.create({
  profileRow: { flexDirection: 'row', alignItems: 'center', gap: spacing.sm },
  screen: { flex: 1, backgroundColor: colors.bgApp },
  content: { padding: spacing.lg, gap: spacing.xl },
  export: { gap: spacing.md },
  accent: { gap: spacing.sm },
  label: { fontFamily: fonts.semibold, fontSize: fontSize.sm, color: colors.textSecondary },
  row: { flexDirection: 'row', gap: spacing.sm },
  grow: { flex: 1 },
  version: { fontFamily: fonts.regular, fontSize: fontSize.md, color: colors.textSecondary },
});
