import { useState } from 'react';
import { Image, ScrollView, StyleSheet, Text, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { monky } from '../app/monky';
import { Button } from '../components/ui';
import { reportError } from '../components/feedback';
import { t } from '../i18n';
import type { ScreenProps } from '../navigation';
import { createIdentity } from '../platform/identity';
import { colors, fontSize, fonts, spacing } from '../theme';

export function WelcomeScreen({ navigation }: ScreenProps<'Welcome'>) {
  const [creating, setCreating] = useState(false);
  const unreadable = monky.identity.kind === 'unreadable';

  const create = async () => {
    setCreating(true);
    try {
      const identity = await createIdentity();
      monky.setIdentity({ kind: 'ready', identity });
      navigation.reset({ index: 0, routes: [{ name: monky.nickname ? 'Home' : 'Nickname' }] });
    } catch (error) {
      reportError(error, t('identity.unreadable'));
    } finally {
      setCreating(false);
    }
  };

  return (
    <SafeAreaView style={styles.screen}>
      <ScrollView contentContainerStyle={styles.content}>
        <Image source={require('../../assets/splash-icon.png')} style={styles.logo} accessibilityIgnoresInvertColors />
        <Text accessibilityRole="header" style={styles.title}>{t('identity.welcomeTitle')}</Text>
        <Text style={styles.text}>{unreadable ? t('identity.unreadable') : t('identity.welcomeText')}</Text>
        <View style={styles.actions}>
          {!unreadable ? <Button label={creating ? t('identity.creating') : t('identity.create')} icon="person-add" busy={creating} onPress={create} /> : null}
          <Button label={t('identity.import')} icon="file-upload" variant="secondary" onPress={() => navigation.navigate('ImportIdentity')} />
        </View>
      </ScrollView>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: colors.bgApp },
  content: { flexGrow: 1, justifyContent: 'center', padding: spacing.xl, gap: spacing.lg },
  logo: { width: 120, height: 120, alignSelf: 'center' },
  title: { fontFamily: fonts.bold, fontSize: 24, color: colors.textPrimary, textAlign: 'center' },
  text: { fontFamily: fonts.regular, fontSize: fontSize.lg, color: colors.textSecondary, textAlign: 'center' },
  actions: { gap: spacing.md, marginTop: spacing.lg },
});
