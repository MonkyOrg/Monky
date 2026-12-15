import { useState } from 'react';
import { ScrollView, StyleSheet, Text } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { nicknameSchema } from '@monky/shared';
import { monky } from '../app/monky';
import { Button, Field, KeyboardScreen } from '../components/ui';
import { t } from '../i18n';
import type { ScreenProps } from '../navigation';
import { colors, fontSize, fonts, spacing } from '../theme';

export function NicknameScreen({ navigation }: ScreenProps<'Nickname'>) {
  const [nickname, setNickname] = useState(monky.nickname);
  const valid = nicknameSchema.safeParse(nickname.trim()).success;

  const submit = () => {
    if (!valid) return;
    monky.nickname = nickname.trim();
    navigation.reset({ index: 0, routes: [{ name: 'Home' }] });
  };

  return (
    <SafeAreaView style={styles.screen}>
      <KeyboardScreen style={styles.screen}>
        <ScrollView contentContainerStyle={styles.content} keyboardShouldPersistTaps="handled">
          <Text accessibilityRole="header" style={styles.title}>{t('identity.nicknameTitle')}</Text>
          <Text style={styles.text}>{t('identity.nicknameText')}</Text>
          <Field
            label={t('identity.nickname')}
            value={nickname}
            onChangeText={setNickname}
            autoFocus
            maxLength={32}
            returnKeyType="done"
            onSubmitEditing={submit}
          />
          <Button label={t('common.continue')} icon="arrow-forward" disabled={!valid} onPress={submit} />
        </ScrollView>
      </KeyboardScreen>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: colors.bgApp },
  content: { flexGrow: 1, justifyContent: 'center', padding: spacing.xl, gap: spacing.lg },
  title: { fontFamily: fonts.bold, fontSize: 22, color: colors.textPrimary },
  text: { fontFamily: fonts.regular, fontSize: fontSize.lg, color: colors.textSecondary },
});
