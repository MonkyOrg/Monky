import { useState } from 'react';
import { ScrollView, StyleSheet } from 'react-native';
import { nicknameSchema } from '@monky/shared';
import { parseJoinInput } from '../app/joinInput';
import { monky } from '../app/monky';
import { reportError } from '../components/feedback';
import { Button, Field, KeyboardScreen } from '../components/ui';
import { t } from '../i18n';
import type { ScreenProps } from '../navigation';
import { colors, spacing } from '../theme';

export function AddServerScreen({ navigation, route }: ScreenProps<'AddServer'>) {
  const [address, setAddress] = useState(route.params?.address ?? '');
  const [password, setPassword] = useState('');
  const [nickname, setNickname] = useState(monky.nickname);
  const [busy, setBusy] = useState(false);
  const target = address.trim() ? parseJoinInput(address) : null;
  const invalid = target?.kind === 'invalid';

  const submit = async () => {
    if (!target || target.kind === 'invalid') {
      reportError(null, target?.kind === 'invalid' && target.reason === 'invite' ? t('addServer.invalidInvite') : t('addServer.invalidAddress'));
      return;
    }
    const name = nickname.trim();
    if (!nicknameSchema.safeParse(name).success) {
      reportError(null, t('addServer.nicknameRequired'));
      return;
    }
    setBusy(true);
    try {
      const session = await monky.connect({
        address: target.address,
        nickname: name,
        password: password || (target.kind === 'invite' ? target.password : undefined),
        invitedKey: target.kind === 'invite' ? target.serverKey : undefined,
      });
      if (!monky.nickname) monky.nickname = name;
      navigation.replace('Server', { key: session.key });
    } catch (error) {
      reportError(error, t('server.offline'));
    } finally {
      setBusy(false);
    }
  };

  return (
    <KeyboardScreen style={styles.screen}>
      <ScrollView contentContainerStyle={styles.content} keyboardShouldPersistTaps="handled">
        <Field
          label={t('addServer.address')}
          hint={t('addServer.addressHint')}
          invalid={invalid}
          value={address}
          onChangeText={setAddress}
          autoCapitalize="none"
          autoCorrect={false}
          keyboardType="url"
          autoFocus={!route.params?.address}
        />
        <Field label={t('identity.nickname')} value={nickname} onChangeText={setNickname} maxLength={32} />
        {target?.kind === 'invite' && target.password ? null : (
          <Field
            label={t('addServer.password')}
            hint={t('addServer.passwordHint')}
            value={password}
            onChangeText={setPassword}
            secureTextEntry
            autoCapitalize="none"
          />
        )}
        <Button
          label={busy ? t('addServer.connecting') : t('addServer.connect')}
          icon="login"
          busy={busy}
          disabled={!target}
          onPress={() => void submit()}
        />
      </ScrollView>
    </KeyboardScreen>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: colors.bgApp },
  content: { padding: spacing.lg, gap: spacing.lg },
});
