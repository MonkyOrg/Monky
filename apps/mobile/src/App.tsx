import { Inter_400Regular, Inter_500Medium, Inter_600SemiBold, Inter_700Bold, useFonts } from '@expo-google-fonts/inter';
import { MaterialSymbols_400Regular } from '@expo-google-fonts/material-symbols/400Regular';
import { OUTLINED_ICONS } from './components/ui';
import { DarkTheme, NavigationContainer, createNavigationContainerRef, StackActions, type Theme } from '@react-navigation/native';
import { createNativeStackNavigator } from '@react-navigation/native-stack';
import * as SplashScreen from 'expo-splash-screen';
import { StatusBar } from 'expo-status-bar';
import { useEffect, useState } from 'react';
import { Linking } from 'react-native';
import { SafeAreaProvider } from 'react-native-safe-area-context';
import { directMessages, startDirectMessages } from './app/directMessages';
import { DmIncomingBurst, knownInviteServer, serverInviteFromLink } from '@monky/client-core';
import { bindLiveNotices } from './app/liveNotices';
import { monky, type MobileSession } from './app/monky';
import { handleInvites } from './app/openLink';
import { announceDirectMessage } from './app/announcements';
import { playCue } from './app/sounds';
import { profileSync } from './app/profile';
import { serverSoundPack } from './app/serverSoundPack';
import { useBus } from './app/useBus';
import { reportCameraError } from './components/cameraFeedback';
import { Dialogs } from './components/Dialog';
import { reportError, reportNotice, reportSuccess, Toasts } from './components/feedback';
import { peerName } from './components/friendActions';
import { i18nEvents, t } from './i18n';
import type { RootStackParams } from './navigation';
import { loadIdentity } from './platform/identity';
import { AddServerScreen } from './screens/AddServerScreen';
import { CallScreen } from './screens/CallScreen';
import { ChatScreen } from './screens/ChatScreen';
import { DevicesScreen } from './screens/DevicesScreen';
import { DmScreen } from './screens/DmScreen';
import { ForumScreen } from './screens/ForumScreen';
import { FriendsScreen } from './screens/FriendsScreen';
import { HomeScreen } from './screens/HomeScreen';
import { ImportIdentityScreen } from './screens/ImportIdentityScreen';
import { MembersScreen } from './screens/MembersScreen';
import { NicknameScreen } from './screens/NicknameScreen';
import { ProfileScreen } from './screens/ProfileScreen';
import { AccessibilityScreen } from './screens/AccessibilityScreen';
import { CameraEffectsScreen } from './screens/CameraEffectsScreen';
import { VoiceSettingsScreen } from './screens/VoiceSettingsScreen';
import { NotificationsScreen } from './screens/NotificationsScreen';
import { RecentSoundsScreen } from './screens/RecentSoundsScreen';
import { SoundboardScreen } from './screens/SoundboardScreen';
import { ScreenScreen } from './screens/ScreenScreen';
import { SearchScreen } from './screens/SearchScreen';
import { AboutScreen } from './screens/AboutScreen';
import { IdentityScreen } from './screens/IdentityScreen';
import { LanguageScreen } from './screens/LanguageScreen';
import { LogsScreen } from './screens/LogsScreen';
import { QualityScreen } from './screens/QualityScreen';
import { ServersScreen } from './screens/ServersScreen';
import { SettingsScreen } from './screens/SettingsScreen';
import { StickersScreen } from './screens/StickersScreen';
import { WelcomeScreen } from './screens/WelcomeScreen';
import { WhatsNewScreen } from './screens/WhatsNewScreen';
import { ChannelFormScreen } from './screens/admin/ChannelFormScreen';
import { BotDataScreen } from './screens/bots/BotDataScreen';
import { BotSettingsScreen } from './screens/bots/BotSettingsScreen';
import { BotsScreen } from './screens/bots/BotsScreen';
import { CommunityScreen } from './screens/community/CommunityScreen';
import { EventFormScreen } from './screens/community/EventFormScreen';
import { EventScreen } from './screens/community/EventScreen';
import { FormResultsScreen } from './screens/community/FormResultsScreen';
import { LiveFormCreateScreen } from './screens/community/LiveFormCreateScreen';
import { PollFormScreen } from './screens/community/PollFormScreen';
import { LiveItemScreen } from './screens/community/LiveItemScreen';
import { IdentityBansScreen } from './screens/admin/IdentityBansScreen';
import { InviteScreen } from './screens/admin/InviteScreen';
import { RoleEditScreen } from './screens/admin/RoleEditScreen';
import { ServerAuditScreen } from './screens/admin/ServerAuditScreen';
import { ServerMonitorScreen } from './screens/admin/ServerMonitorScreen';
import { ServerSettingsScreen } from './screens/admin/ServerSettingsScreen';
import { CompactHeader, SettingsHeader } from './components/CompactHeader';
import { BehindMiniapps, MiniappLayer } from './components/MiniappLayer';
import { colors } from './theme';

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

/** Shows the channel a link points at, over whatever screen is open, so going back returns to it. */
function showLinkedChannel(session: MobileSession, channelId: string): void {
  const { key } = session;
  const channel = session.stores.server.getChannel(channelId);
  if (!channel) reportError(null, t('channelLink.unavailable'));
  if (!channel || channel.type === 'VOICE') return navigation.navigate('Home', { key });
  const screen = channel.type === 'FORUM' ? 'Forum' : 'Chat';
  const current = navigation.getCurrentRoute();
  const params = current?.params as { key?: string; channelId?: string } | undefined;
  if (current?.name === screen && params?.key === key && params.channelId === channelId) return;
  navigation.dispatch(StackActions.push(screen, { key, channelId }));
}

/**
 * An invitation followed in the app or opened from outside (`monky://` or its web address): a link to a channel
 * of a server this phone already has goes straight to it, and any other lands on "Add server", filled in.
 */
async function openInvite(url: string | null | undefined): Promise<void> {
  if (!url || !navigation.isReady() || monky.identity.kind !== 'ready') return;
  const invite = serverInviteFromLink(url);
  const known = invite?.channelId ? knownInviteServer(invite, {
    sessions: monky.allSessions().map(session => ({ ...session.address, session })),
    saved: monky.servers(),
    sessionAt: address => {
      const session = monky.sessionFor(address);
      return session && { ...session.address, session };
    },
    savedAt: address => monky.findServer(address),
    pinnedKey: address => monky.pinnedKey(address),
  }) : null;
  const open = known?.session?.session;
  const reachable = open && open.client.getStatus() !== 'DISCONNECTED' ? open : undefined;
  if (!invite?.channelId || (!reachable && !known?.saved)) return navigation.navigate('AddServer', { address: url });
  const from = navigation.getCurrentRoute()?.key;
  try {
    if (reachable?.client.getStatus() !== 'CONNECTED') reportNotice({ message: t('server.reconnecting') });
    if (reachable) await reachable.connected();
    const session = reachable ?? (known?.saved ? await monky.reconnect(known.saved) : undefined);
    // The person may have gone elsewhere while the server was connecting.
    if (session && navigation.getCurrentRoute()?.key === from) showLinkedChannel(session, invite.channelId);
  } catch (error) {
    reportError(error, t('server.offline'));
  }
}

export default function App() {
  const [fontsLoaded] = useFonts({ Inter_400Regular, Inter_500Medium, Inter_600SemiBold, Inter_700Bold, [OUTLINED_ICONS]: MaterialSymbols_400Regular });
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
    const camera = monky.bus.on('call.camera_failed', ({ error }) => reportCameraError(error));
    const notices = bindLiveNotices(() => { if (navigation.isReady()) navigation.navigate('Call'); });
    // The chosen server's sounds stay on the phone, ready before a cue needs them.
    const pack = serverSoundPack.start();
    return () => { ended(); microphone(); camera(); notices(); pack(); };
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
        else announceDirectMessage(peerName(dms, event.peer), event.message.content, event.message.attachments.length, event.message.concealed);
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
    const subscription = Linking.addEventListener('url', event => { void openInvite(event.url); });
    const stopHandling = handleInvites(link => { void openInvite(link); });
    return () => { subscription.remove(); stopHandling(); };
  }, [ready]);

  if (!ready) return null;
  const signedIn = monky.identity.kind === 'ready';
  return (
    <SafeAreaProvider>
      <StatusBar style="light" />
      <BehindMiniapps>
      <NavigationContainer ref={navigation} theme={theme}>
        <Stack.Navigator
          initialRouteName={!signedIn ? 'Welcome' : monky.nickname ? 'Home' : 'Nickname'}
          screenOptions={{
            header: props => <CompactHeader {...props} />,
            contentStyle: { backgroundColor: colors.bgApp },
            animation: 'slide_from_right',
          }}
        >
          <Stack.Screen name="Welcome" component={WelcomeScreen} options={{ headerShown: false }} />
          <Stack.Screen name="ImportIdentity" component={ImportIdentityScreen} options={{ title: t('identity.importTitle') }} />
          <Stack.Screen name="Nickname" component={NicknameScreen} options={{ headerShown: false }} />
          <Stack.Screen name="Home" component={HomeScreen} options={{ headerShown: false }} />
          <Stack.Screen name="AddServer" component={AddServerScreen} options={{ title: t('addServer.title'), presentation: 'modal' }} />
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
          <Stack.Screen name="PollForm" component={PollFormScreen} />
          <Stack.Screen name="Call" component={CallScreen} options={{ title: t('call.title') }} />
          <Stack.Screen name="Screen" component={ScreenScreen} />
          <Stack.Screen name="Friends" component={FriendsScreen} options={{ title: t('home.friendsTitle') }} />
          <Stack.Screen name="Dm" component={DmScreen} />
          <Stack.Group screenOptions={{ header: SettingsHeader }}>
            <Stack.Screen name="Settings" component={SettingsScreen} options={{ title: t('settings.title') }} />
            <Stack.Screen name="Profile" component={ProfileScreen} options={{ title: t('settings.tabAccount') }} />
            <Stack.Screen name="VoiceSettings" component={VoiceSettingsScreen} options={{ title: t('settings.tabVoiceVideo') }} />
            <Stack.Screen name="CameraEffects" component={CameraEffectsScreen} options={{ title: t('cameraEffects.title') }} />
            <Stack.Screen name="Notifications" component={NotificationsScreen} options={{ title: t('settings.tabNotifications') }} />
            <Stack.Screen name="Soundboard" component={SoundboardScreen} options={{ title: t('settings.tabSoundboard') }} />
            <Stack.Screen name="RecentSounds" component={RecentSoundsScreen} options={{ title: t('recentSounds.title') }} />
            <Stack.Screen name="Stickers" component={StickersScreen} options={{ title: t('settings.tabStickers') }} />
            <Stack.Screen name="Quality" component={QualityScreen} options={{ title: t('settings.tabQuality') }} />
            <Stack.Screen name="Accessibility" component={AccessibilityScreen} options={{ title: t('settings.tabAccessibility') }} />
            <Stack.Screen name="Language" component={LanguageScreen} options={{ title: t('settings.languageSection') }} />
            <Stack.Screen name="Servers" component={ServersScreen} options={{ title: t('settings.pageServers') }} />
            <Stack.Screen name="BotData" component={BotDataScreen} options={{ title: t('botStorage.localTitle') }} />
            <Stack.Screen name="Identity" component={IdentityScreen} options={{ title: t('identity.sectionTitle') }} />
            <Stack.Screen name="RestoreIdentity" component={ImportIdentityScreen} options={{ title: t('identity.restoreTitle') }} />
            <Stack.Screen name="Devices" component={DevicesScreen} options={{ title: t('identity.sessionsTitle') }} />
            <Stack.Screen name="Logs" component={LogsScreen} options={{ title: t('settings.tabLogs') }} />
            <Stack.Screen name="About" component={AboutScreen} options={{ title: t('settings.tabAbout') }} />
            <Stack.Screen name="WhatsNew" component={WhatsNewScreen} options={{ title: t('changelog.title') }} />
            <Stack.Screen name="ServerSettings" component={ServerSettingsScreen} options={{ title: t('serverSettings.title') }} />
            <Stack.Screen name="RoleEdit" component={RoleEditScreen} />
            <Stack.Screen name="IdentityBans" component={IdentityBansScreen} options={{ title: t('identity.bansTitle') }} />
          </Stack.Group>
          <Stack.Screen name="ChannelForm" component={ChannelFormScreen} />
          <Stack.Screen name="Invite" component={InviteScreen} options={{ title: t('invite.title') }} />
          <Stack.Screen name="ServerAudit" component={ServerAuditScreen} options={{ title: t('serverAudit.title') }} />
          <Stack.Screen name="ServerMonitor" component={ServerMonitorScreen} options={{ title: t('serverMonitor.title') }} />
        </Stack.Navigator>
      </NavigationContainer>
      </BehindMiniapps>
      <MiniappLayer onOpenBotStorage={(key, botId) => navigation.navigate('BotSettings', { key, botId, scope: 'storage' })} />
      <Dialogs />
      <Toasts />
    </SafeAreaProvider>
  );
}
