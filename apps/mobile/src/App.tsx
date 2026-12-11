import { Inter_400Regular, Inter_500Medium, Inter_600SemiBold, Inter_700Bold, useFonts } from '@expo-google-fonts/inter';
import { DarkTheme, NavigationContainer, createNavigationContainerRef, type Theme } from '@react-navigation/native';
import { createNativeStackNavigator } from '@react-navigation/native-stack';
import * as SplashScreen from 'expo-splash-screen';
import { StatusBar } from 'expo-status-bar';
import { useEffect, useState } from 'react';
import { Linking } from 'react-native';
import { SafeAreaProvider } from 'react-native-safe-area-context';
import { directMessages, startDirectMessages } from './app/directMessages';
import { DmIncomingBurst } from '@monky/client-core';
import { bindLiveNotices } from './app/liveNotices';
import { monky } from './app/monky';
import { announceDirectMessage } from './app/announcements';
import { playCue } from './app/sounds';
import { profileSync } from './app/profile';
import { serverSoundPack } from './app/serverSoundPack';
import { useBus } from './app/useBus';
import { reportError, reportSuccess, Toasts } from './components/feedback';
import { peerName } from './components/friendActions';
import { i18nEvents, t } from './i18n';
import type { RootStackParams } from './navigation';
import { loadIdentity } from './platform/identity';
import { AddServerScreen } from './screens/AddServerScreen';
import { CallScreen } from './screens/CallScreen';
import { ChatScreen } from './screens/ChatScreen';
import { DmScreen } from './screens/DmScreen';
import { ForumScreen } from './screens/ForumScreen';
import { FriendsScreen } from './screens/FriendsScreen';
import { HomeScreen } from './screens/HomeScreen';
import { ImportIdentityScreen } from './screens/ImportIdentityScreen';
import { MembersScreen } from './screens/MembersScreen';
import { NicknameScreen } from './screens/NicknameScreen';
import { ProfileScreen } from './screens/ProfileScreen';
import { AccessibilityScreen } from './screens/AccessibilityScreen';
import { VoiceSettingsScreen } from './screens/VoiceSettingsScreen';
import { NotificationsScreen } from './screens/NotificationsScreen';
import { RecentSoundsScreen } from './screens/RecentSoundsScreen';
import { SoundboardScreen } from './screens/SoundboardScreen';
import { ServerScreen } from './screens/ServerScreen';
import { ScreenScreen } from './screens/ScreenScreen';
import { SearchScreen } from './screens/SearchScreen';
import { SettingsScreen } from './screens/SettingsScreen';
import { WelcomeScreen } from './screens/WelcomeScreen';
import { ChannelFormScreen } from './screens/admin/ChannelFormScreen';
import { BotSettingsScreen } from './screens/bots/BotSettingsScreen';
import { BotsScreen } from './screens/bots/BotsScreen';
import { CommunityScreen } from './screens/community/CommunityScreen';
import { EventFormScreen } from './screens/community/EventFormScreen';
import { EventScreen } from './screens/community/EventScreen';
import { FormResultsScreen } from './screens/community/FormResultsScreen';
import { LiveFormCreateScreen } from './screens/community/LiveFormCreateScreen';
import { LiveItemScreen } from './screens/community/LiveItemScreen';
import { IdentityBansScreen } from './screens/admin/IdentityBansScreen';
import { InviteScreen } from './screens/admin/InviteScreen';
import { RoleEditScreen } from './screens/admin/RoleEditScreen';
import { ServerAuditScreen } from './screens/admin/ServerAuditScreen';
import { ServerSettingsScreen } from './screens/admin/ServerSettingsScreen';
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
    const notices = bindLiveNotices();
    // The chosen server's sounds stay on the phone, ready before a cue needs them.
    const pack = serverSoundPack.start();
    return () => { ended(); microphone(); notices(); pack(); };
  }, []);

  useEffect(() => {
    void loadIdentity().then(state => {
      monky.setIdentity(state);
      setIdentityLoaded(true);
    });
  }, []);

  // Friends and DMs run for the identity on this phone, from the moment there is one.
  const identityReady = monky.identity.kind === 'ready';
  // The saved servers come back on their own when the app opens, unless the person turned that off.
  useEffect(() => {
    if (identityReady && monky.nickname && monky.autoConnect) monky.connectSaved();
  }, [identityReady]);
  useEffect(() => {
    if (!identityReady) return undefined;
    let stop = () => {};
    let cancelled = false;
    void startDirectMessages().then(() => {
      const dms = directMessages();
      if (!dms || cancelled) return;
      // A new message or friend request is told wherever the person is, unless that conversation is on screen.
      // A friend's whole outbox arriving at once rings once, as one "N new messages" notice, as on the desktop.
      const burst = new DmIncomingBurst({
        sound: () => playCue('chat_message'),
        toast: (peer, count) => {
          if (dms.activePeer === peer) return;
          const nickname = peerName(dms, peer);
          reportSuccess(count > 1 ? t('dm.newMessagesToast', { count, nickname }) : t('dm.newMessageToast', { nickname }));
        },
      });
      const incoming = dms.bus.on('incoming', event => {
        if (!event) return;
        if (dms.activePeer !== event.peer) burst.add(event.peer);
        else announceDirectMessage(peerName(dms, event.peer), event.message.content, event.message.attachments.length);
      });
      const request = dms.bus.on('friend-request', event => {
        if (!event) return;
        playCue('chat_message');
        reportSuccess(t('dm.friendRequestToast', { nickname: event.nickname || peerName(dms, event.peer) }));
      });
      const accepted = dms.bus.on('friend-accepted', event => {
        if (!event) return;
        playCue('chat_message');
        reportSuccess(t('dm.friendAcceptedToast', { nickname: event.nickname || peerName(dms, event.peer) }));
      });
      stop = () => { incoming(); request(); accepted(); burst.dispose(); };
      // The picture and nickname changed on another device arrive over DMs and are adopted here.
      void profileSync.start().then(off => {
        if (cancelled) off();
        else {
          const before = stop;
          stop = () => { before(); off(); };
        }
      });
    });
    return () => {
      cancelled = true;
      stop();
    };
  }, [identityReady]);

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
          <Stack.Screen name="Forum" component={ForumScreen} />
          <Stack.Screen name="Search" component={SearchScreen} options={{ title: t('messageSearch.title') }} />
          <Stack.Screen name="Members" component={MembersScreen} options={{ title: t('members.title') }} />
          <Stack.Screen name="Bots" component={BotsScreen} />
          <Stack.Screen name="BotSettings" component={BotSettingsScreen} />
          <Stack.Screen name="Community" component={CommunityScreen} />
          <Stack.Screen name="Event" component={EventScreen} />
          <Stack.Screen name="EventForm" component={EventFormScreen} />
          <Stack.Screen name="LiveItem" component={LiveItemScreen} />
          <Stack.Screen name="FormResults" component={FormResultsScreen} />
          <Stack.Screen name="LiveFormCreate" component={LiveFormCreateScreen} />
          <Stack.Screen name="Call" component={CallScreen} options={{ title: t('call.title') }} />
          <Stack.Screen name="Screen" component={ScreenScreen} />
          <Stack.Screen name="Friends" component={FriendsScreen} options={{ title: t('dm.title') }} />
          <Stack.Screen name="Dm" component={DmScreen} />
          <Stack.Screen name="Settings" component={SettingsScreen} options={{ title: t('settings.title') }} />
          <Stack.Screen name="Profile" component={ProfileScreen} options={{ title: t('profile.title') }} />
          <Stack.Screen name="Accessibility" component={AccessibilityScreen} options={{ title: t('settings.tabAccessibility') }} />
          <Stack.Screen name="VoiceSettings" component={VoiceSettingsScreen} options={{ title: t('settings.tabVoiceVideo') }} />
          <Stack.Screen name="Notifications" component={NotificationsScreen} options={{ title: t('settings.tabNotifications') }} />
          <Stack.Screen name="Soundboard" component={SoundboardScreen} options={{ title: t('settings.tabSoundboard') }} />
          <Stack.Screen name="RecentSounds" component={RecentSoundsScreen} options={{ title: t('recentSounds.title') }} />
          <Stack.Screen name="ChannelForm" component={ChannelFormScreen} />
          <Stack.Screen name="Invite" component={InviteScreen} options={{ title: t('invite.title') }} />
          <Stack.Screen name="ServerSettings" component={ServerSettingsScreen} options={{ title: t('serverSettings.title') }} />
          <Stack.Screen name="RoleEdit" component={RoleEditScreen} />
          <Stack.Screen name="IdentityBans" component={IdentityBansScreen} options={{ title: t('identity.bansTitle') }} />
          <Stack.Screen name="ServerAudit" component={ServerAuditScreen} options={{ title: t('serverAudit.title') }} />
        </Stack.Navigator>
      </NavigationContainer>
      <Toasts />
    </SafeAreaProvider>
  );
}
