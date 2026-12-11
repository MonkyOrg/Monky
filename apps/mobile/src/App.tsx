import { Inter_400Regular, Inter_500Medium, Inter_600SemiBold, Inter_700Bold, useFonts } from '@expo-google-fonts/inter';
import { DarkTheme, NavigationContainer, createNavigationContainerRef, type Theme } from '@react-navigation/native';
import { createNativeStackNavigator } from '@react-navigation/native-stack';
import * as SplashScreen from 'expo-splash-screen';
import { StatusBar } from 'expo-status-bar';
import { useEffect, useState } from 'react';
import { Linking } from 'react-native';
import { SafeAreaProvider } from 'react-native-safe-area-context';
import { monky } from './app/monky';
import { useBus } from './app/useBus';
import { reportError, Toasts } from './components/feedback';
import { i18nEvents, t } from './i18n';
import type { RootStackParams } from './navigation';
import { loadIdentity } from './platform/identity';
import { AddServerScreen } from './screens/AddServerScreen';
import { CallScreen } from './screens/CallScreen';
import { ChatScreen } from './screens/ChatScreen';
import { HomeScreen } from './screens/HomeScreen';
import { ImportIdentityScreen } from './screens/ImportIdentityScreen';
import { MembersScreen } from './screens/MembersScreen';
import { NicknameScreen } from './screens/NicknameScreen';
import { ServerScreen } from './screens/ServerScreen';
import { SettingsScreen } from './screens/SettingsScreen';
import { WelcomeScreen } from './screens/WelcomeScreen';
import { colors, fonts } from './theme';

void SplashScreen.preventAutoHideAsync();

const Stack = createNativeStackNavigator<RootStackParams>();
const navigation = createNavigationContainerRef<RootStackParams>();

const theme: Theme = {
  ...DarkTheme,
  colors: {
    ...DarkTheme.colors,
    primary: colors.accentPrimary,
    background: colors.bgApp,
    card: colors.bgSidebar,
    text: colors.textPrimary,
    border: colors.borderColor,
    notification: colors.danger,
  },
};

/** A `monky://` or web invitation opened from outside lands on "Add server", filled in. */
function openInvite(url: string | null | undefined): void {
  if (!url || !navigation.isReady() || monky.identity.kind !== 'ready') return;
  navigation.navigate('AddServer', { address: url });
}

export default function App() {
  const [fontsLoaded] = useFonts({ Inter_400Regular, Inter_500Medium, Inter_600SemiBold, Inter_700Bold });
  const [identityLoaded, setIdentityLoaded] = useState(false);
  useBus(i18nEvents, ['language.changed']);
  useBus(monky.bus, ['identity.changed']);

  // A call that ends by itself, or goes on without a microphone, says so wherever the person is.
  useEffect(() => {
    const ended = monky.bus.on('call.ended', event => {
      if (!event) return;
      const reason = event.reason === 'kicked' ? t('call.kicked')
        : event.reason === 'removed' ? t('call.removed')
          : event.reason === 'unavailable' ? t('call.lost') : event.error ?? t('call.joinFailed');
      reportError(null, reason);
    });
    const microphone = monky.bus.on('call.microphone_failed', () => reportError(null, t('call.microphoneUnavailable')));
    return () => { ended(); microphone(); };
  }, []);

  useEffect(() => {
    void loadIdentity().then(state => {
      monky.setIdentity(state);
      setIdentityLoaded(true);
    });
  }, []);

  const ready = fontsLoaded && identityLoaded;
  useEffect(() => {
    if (!ready) return undefined;
    void SplashScreen.hideAsync();
    void Linking.getInitialURL().then(openInvite);
    const subscription = Linking.addEventListener('url', event => openInvite(event.url));
    return () => subscription.remove();
  }, [ready]);

  if (!ready) return null;
  const signedIn = monky.identity.kind === 'ready';
  return (
    <SafeAreaProvider>
      <StatusBar style="light" />
      <NavigationContainer ref={navigation} theme={theme}>
        <Stack.Navigator
          initialRouteName={!signedIn ? 'Welcome' : monky.nickname ? 'Home' : 'Nickname'}
          screenOptions={{
            headerStyle: { backgroundColor: colors.bgSidebar },
            headerTintColor: colors.textPrimary,
            headerTitleStyle: { fontFamily: fonts.semibold },
            contentStyle: { backgroundColor: colors.bgApp },
            animation: 'slide_from_right',
          }}
        >
          <Stack.Screen name="Welcome" component={WelcomeScreen} options={{ headerShown: false }} />
          <Stack.Screen name="ImportIdentity" component={ImportIdentityScreen} options={{ title: t('identity.importTitle') }} />
          <Stack.Screen name="Nickname" component={NicknameScreen} options={{ headerShown: false }} />
          <Stack.Screen name="Home" component={HomeScreen} options={{ title: t('home.title') }} />
          <Stack.Screen name="AddServer" component={AddServerScreen} options={{ title: t('addServer.title'), presentation: 'modal' }} />
          <Stack.Screen name="Server" component={ServerScreen} />
          <Stack.Screen name="Chat" component={ChatScreen} />
          <Stack.Screen name="Members" component={MembersScreen} options={{ title: t('members.title') }} />
          <Stack.Screen name="Call" component={CallScreen} options={{ title: t('call.title') }} />
          <Stack.Screen name="Settings" component={SettingsScreen} options={{ title: t('settings.title') }} />
        </Stack.Navigator>
      </NavigationContainer>
      <Toasts />
    </SafeAreaProvider>
  );
}
