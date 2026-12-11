import * as DocumentPicker from 'expo-document-picker';
import { File } from 'expo-file-system';
import { useState } from 'react';
import { ScrollView, StyleSheet, Text, View } from 'react-native';
import { importDirectMessages } from '../app/directMessages';
import { monky } from '../app/monky';
import { reportError } from '../components/feedback';
import { Button, Field, KeyboardScreen } from '../components/ui';
import { t } from '../i18n';
import type { ScreenProps } from '../navigation';
import { importIdentity, OtherIdentityError } from '../platform/identity';
import { colors, fontSize, fonts, spacing } from '../theme';

export function ImportIdentityScreen({ navigation }: ScreenProps<'ImportIdentity'>) {
  const [code, setCode] = useState('');
  const [fileName, setFileName] = useState<string | null>(null);
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState(false);

  const chooseFile = async () => {
    const result = await DocumentPicker.getDocumentAsync({ copyToCacheDirectory: true, multiple: false });
    if (result.canceled) return;
    const [asset] = result.assets;
    try {
      setCode(await new File(asset.uri).text());
      setFileName(asset.name);
    } catch (error) {
      reportError(error, t('identity.importFailed'));
    }
  };

  const submit = async () => {
    setBusy(true);
    try {
      const { identity, dm } = await importIdentity(code, password);
      monky.setIdentity({ kind: 'ready', identity });
      // Friends (and history) sealed in the file join this phone's DMs.
      await importDirectMessages(dm);
      navigation.reset({ index: 0, routes: [{ name: monky.nickname ? 'Home' : 'Nickname' }] });
    } catch (error) {
      reportError(error instanceof OtherIdentityError ? new Error(t('identity.otherAccount')) : error, t('identity.importFailed'));
    } finally {
      setBusy(false);
    }
  };

  return (
    <KeyboardScreen style={styles.screen}>
      <ScrollView contentContainerStyle={styles.content} keyboardShouldPersistTaps="handled">
        <Text style={styles.text}>{t('identity.importText')}</Text>
        <View style={styles.file}>
          <Button label={t('identity.chooseFile')} icon="folder-open" variant="secondary" onPress={() => void chooseFile()} />
          {fileName ? <Text style={styles.fileName}>{t('identity.fileChosen', { name: fileName })}</Text> : null}
        </View>
        <Field
          label={t('identity.code')}
          value={code}
          onChangeText={value => { setCode(value); setFileName(null); }}
          multiline
          autoCapitalize="none"
          autoCorrect={false}
        />
        <Field
          label={t('identity.password')}
          value={password}
          onChangeText={setPassword}
          secureTextEntry
          autoCapitalize="none"
          onSubmitEditing={() => void submit()}
        />
        <Button label={t('identity.importAction')} icon="vpn-key" busy={busy} disabled={!code.trim() || !password} onPress={() => void submit()} />
      </ScrollView>
    </KeyboardScreen>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: colors.bgApp },
  content: { padding: spacing.lg, gap: spacing.lg },
  text: { fontFamily: fonts.regular, fontSize: fontSize.lg, color: colors.textSecondary },
  file: { gap: spacing.sm },
  fileName: { fontFamily: fonts.regular, fontSize: fontSize.sm, color: colors.textMuted },
});
