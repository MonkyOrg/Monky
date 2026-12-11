import Constants from 'expo-constants';
import { File, Paths } from 'expo-file-system';
import * as Sharing from 'expo-sharing';
import * as Clipboard from 'expo-clipboard';
import { useState } from 'react';
import { Alert, ScrollView, StyleSheet, Text, View } from 'react-native';
import { secretPasswordHint, secretPasswordMessage } from '@monky/client-core';
import { exportDirectMessages, wipeDirectMessages } from '../app/directMessages';
import { monky } from '../app/monky';
import { ownAvatar, ownProfileEvents } from '../app/ownProfile';
import { preferenceEvents, preferences, updatePreferences } from '../app/preferences';
import { useBus } from '../app/useBus';
import { sendVoiceAttentionPreference } from '../app/voiceActions';
import { reportError, reportSuccess } from '../components/feedback';
import { Avatar, Button, Card, ChoiceCards, Field, Icon, KeyboardScreen, Section, Toggle } from '../components/ui';
import { SUPPORTED_LANGUAGES, getLanguage, i18nEvents, setLanguage, t, type TranslationKey } from '../i18n';
import type { ScreenProps } from '../navigation';
import { deleteIdentity, exportIdentity } from '../platform/identity';
import { colors, fontSize, fonts, spacing, translucent } from '../theme';

/** What only the desktop app does, listed so it is found and its reason read, never hidden. */
const DESKTOP_ONLY: readonly TranslationKey[] = [
  'desktopOnly.feature.hostServer', 'desktopOnly.feature.lanServers', 'desktopOnly.feature.overlay',
  'desktopOnly.feature.globalShortcuts', 'desktopOnly.feature.localTools', 'desktopOnly.feature.screenAudio',
  'desktopOnly.feature.screenEncoder', 'desktopOnly.feature.screenReceiver', 'desktopOnly.feature.tray',
  'desktopOnly.feature.autoStart',
];

export function SettingsScreen({ navigation }: ScreenProps<'Settings'>) {
  useBus(i18nEvents, ['language.changed']);
  useBus(monky.bus, ['identity.changed']);
  useBus(ownProfileEvents, ['changed']);
  useBus(preferenceEvents, ['changed']);
  const prefs = preferences();
  const [exporting, setExporting] = useState(false);
  const [password, setPassword] = useState('');
  const [confirm, setConfirm] = useState('');
  const [busy, setBusy] = useState(false);
  const [withFriends, setWithFriends] = useState(true);
  const [withHistory, setWithHistory] = useState(false);
  const identity = monky.identity.kind === 'ready' ? monky.identity.identity : null;
  const [autoConnect, setAutoConnect] = useState(monky.autoConnect);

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

        <Section icon="notifications" title={t('settings.chatNotifications')} description={t('settings.chatNotificationsDesc')}>
          <Card title={t('settings.chatSoundEnabled')} description={t('settings.chatSoundEnabledDesc')}>
            <Toggle value={prefs.chatSound} label={t('settings.chatSoundEnabled')} onChange={chatSound => updatePreferences({ chatSound })} />
          </Card>
          <Card title={t('settings.chatSoundMentionsOnly')} description={t('settings.chatSoundMentionsDesc')}>
            <Toggle value={prefs.chatSoundMentionsOnly} label={t('settings.chatSoundMentionsOnly')} disabled={!prefs.chatSound}
              onChange={chatSoundMentionsOnly => updatePreferences({ chatSoundMentionsOnly })} />
          </Card>
          <Card title={t('settings.voiceAttentionEnabled')} description={t('settings.voiceAttentionEnabledDesc')}>
            <Toggle value={prefs.voiceAttention} label={t('settings.voiceAttentionEnabled')} onChange={voiceAttention => {
              updatePreferences({ voiceAttention });
              sendVoiceAttentionPreference(monky, voiceAttention);
            }} />
          </Card>
          <Card title={t('settings.haptics')} description={t('settings.hapticsDesc')}>
            <Toggle value={prefs.haptics} label={t('settings.haptics')} onChange={haptics => updatePreferences({ haptics })} />
          </Card>
        </Section>

        <Section icon="tune" title={t('settings.title')}>
          <Card title={t('settings.tabVoiceVideo')} description={t('settings.voiceHint')} onPress={() => navigation.navigate('VoiceSettings')}>
            <Icon name="chevron-right" />
          </Card>
          <Card title={t('settings.tabAccessibility')} description={t('settings.accessibilityHint')} onPress={() => navigation.navigate('Accessibility')}>
            <Icon name="chevron-right" />
          </Card>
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

        <Section icon="desktop-windows" title={t('desktopOnly.title')} description={t('settings.desktopOnlyHint')}>
          {DESKTOP_ONLY.map(feature => (
            <Card key={feature} title={t(feature)} description={t('desktopOnly.tooltip')}>
              <Icon name="desktop-windows" color={colors.textMuted} />
            </Card>
          ))}
        </Section>

        <Section icon="info-outline" title={t('settings.about')}>
          <Text style={styles.version}>{t('settings.version', { version: Constants.expoConfig?.version ?? '' })}</Text>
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
  row: { flexDirection: 'row', gap: spacing.sm },
  grow: { flex: 1 },
  version: { fontFamily: fonts.regular, fontSize: fontSize.md, color: colors.textSecondary },
});
