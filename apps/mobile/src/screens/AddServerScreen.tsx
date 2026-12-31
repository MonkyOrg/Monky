import { useEffect, useRef, useState } from 'react';
import { ScrollView, StyleSheet } from 'react-native';
import { nicknameSchema } from '@monky/shared';
import { inviteTargets, parseJoinInput } from '@monky/client-core';
import { monky } from '../app/monky';
import { reportError } from '../components/feedback';
import { LockedCard } from '../components/SettingsPage';
import { Button, Field, KeyboardScreen, Section } from '../components/ui';
import { t } from '../i18n';
import type { ScreenProps } from '../navigation';
import { colors, spacing } from '../theme';

export function AddServerScreen({ navigation, route }: ScreenProps<'AddServer'>) {
  const [address, setAddress] = useState(route.params?.address ?? '');
  const [password, setPassword] = useState('');
  const [nickname, setNickname] = useState(monky.nickname);
  const [asksNickname] = useState(!monky.nickname);
  const [busy, setBusy] = useState(false);
  const [finding, setFinding] = useState(false);
  const search = useRef<AbortController | null>(null);
  useEffect(() => () => search.current?.abort(), []);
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
    const invite = target.kind === 'invite' ? target.invite : undefined;
    const abort = new AbortController();
    search.current = abort;
    setBusy(true);
    try {
      setFinding(invite !== undefined && inviteTargets(invite).length > 1);
      const found = target.kind === 'invite' ? await monky.inviteAddress(target.invite, abort.signal) : target.address;
      if (abort.signal.aborted) return;
      setFinding(false);
      const session = await monky.connect({
        address: found, nickname: name, password: password || invite?.password, invitedKey: invite?.serverKey,
      });
      if (!monky.nickname) monky.nickname = name;
      navigation.popTo('Home', { key: session.key });
    } catch (error) {
      reportError(error, t('server.offline'));
    } finally {
      setFinding(false);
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
        {asksNickname ? <Field label={t('identity.nickname')} value={nickname} onChangeText={setNickname} maxLength={32} /> : null}
        {target?.kind === 'invite' && target.invite.password ? null : (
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
          label={finding ? t('invite.findingAddress') : busy ? t('addServer.connecting') : t('addServer.connect')}
          icon="login"
          busy={busy}
          disabled={!target}
          onPress={() => void submit()}
        />
        <Section>
          <LockedCard title="desktopOnly.feature.hostServer" />
          <LockedCard title="desktopOnly.feature.lanServers" />
        </Section>
      </ScrollView>
    </KeyboardScreen>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: colors.bgApp },
  content: { padding: spacing.lg, gap: spacing.lg },
});
