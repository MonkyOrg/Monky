import { useEffect, useRef, useState, type ReactNode } from 'react';
import {
  ActivityIndicator, Animated, BackHandler, KeyboardAvoidingView, Platform, ScrollView, StyleSheet, Text, View,
} from 'react-native';
import { fromByteArray, toByteArray } from 'react-native-quick-base64';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { WebView } from 'react-native-webview';
import { RTCView } from 'react-native-webrtc';
import { botScreenPlatformSupport, type BotDeviceStorageGrant, type BotStorageUsage } from '@monky/shared';
import { formatBytes, randomId } from '@monky/client-core';
import { volumeOf } from '../app/call/volumes';
import { bindMiniapps, miniapps } from '../app/miniapps';
import { MINIAPP_HOST_PAGE } from '../app/miniapps/bridge.generated';
import type { MiniappReview, MiniappView } from '../app/miniapps/Miniapps';
import {
  MINIAPP_PAGE_URL, miniappMayLoad, miniappPage, miniappPageScript, readMiniappPageMessage, type BytesCodec,
} from '../app/miniapps/page';
import { preferenceEvents, preferences, setPersonVolume } from '../app/preferences';
import { useBus } from '../app/useBus';
import { i18nEvents, t } from '../i18n';
import { streamUrl } from '../screens/CallScreen';
import { colors, fontSize, fonts, spacing } from '../theme';
import { Sheet, SheetAction } from './Sheet';
import { Button, ChoiceCards, Icon, IconButton } from './ui';
import { VolumeControl } from './VolumeControl';

const FADE_MS = 180;
const codec: BytesCodec = { encode: bytes => fromByteArray(bytes), decode: text => toByteArray(text) };

/**
 * The miniapps this person has open, over every screen of the app. They live here and not in the call's screen
 * because one keeps running while the person goes to a chat and comes back; what is not in front stays mounted, unseen.
 */
export function MiniappLayer({ onOpenBotStorage }: { onOpenBotStorage: (key: string, botId: string) => void }) {
  useBus(miniapps.bus, ['changed']);
  useBus(i18nEvents, ['language.changed']);
  useEffect(() => bindMiniapps(), []);
  return (
    <>
      {miniapps.running().map(view => <MiniappFrame key={view.id} view={view} onOpenBotStorage={onOpenBotStorage} />)}
      <MiniappConsent />
    </>
  );
}

/** The app under the miniapps: a screen reader leaves it alone while one covers it. */
export function BehindMiniapps({ children }: { children: ReactNode }) {
  useBus(miniapps.bus, ['changed']);
  const covered = miniapps.shown !== null;
  return (
    <View
      style={styles.fill}
      // Always a view of its own: flattening it back and forth would move every screen to another parent.
      collapsable={false}
      accessibilityElementsHidden={covered}
      importantForAccessibility={covered ? 'no-hide-descendants' : 'auto'}
    >
      {children}
    </View>
  );
}

function MiniappFrame({ view, onOpenBotStorage }: { view: MiniappView; onOpenBotStorage: (key: string, botId: string) => void }) {
  const insets = useSafeAreaInsets();
  const visible = miniapps.shown === view;
  const [options, setOptions] = useState(false);
  const opacity = useRef(new Animated.Value(0)).current;

  useEffect(() => {
    if (view.retiring) {
      // Revoked or left: out of sight at once, whatever its page still has to finish.
      opacity.setValue(0);
      return undefined;
    }
    const fade = Animated.timing(opacity, { toValue: visible ? 1 : 0, duration: FADE_MS, useNativeDriver: true });
    fade.start();
    return () => fade.stop();
  }, [opacity, view.retiring, visible]);

  useEffect(() => {
    if (!visible) {
      setOptions(false);
      return undefined;
    }
    const back = BackHandler.addEventListener('hardwareBackPress', () => {
      miniapps.putAside();
      return true;
    });
    return () => back.remove();
  }, [visible]);

  const { screen, confirming } = view;
  const warning = storageWarning(view);
  return (
    <Animated.View
      style={[StyleSheet.absoluteFill, styles.root, { opacity }]}
      pointerEvents={visible ? 'auto' : 'none'}
      accessibilityViewIsModal={visible}
      accessibilityElementsHidden={!visible}
      importantForAccessibility={visible ? 'yes' : 'no-hide-descendants'}
    >
      <KeyboardAvoidingView behavior="padding" enabled={visible} style={[styles.fill, {
        paddingTop: insets.top, paddingBottom: insets.bottom, paddingLeft: insets.left, paddingRight: insets.right,
      }]}>
        <View style={styles.header}>
          <IconButton icon="expand-more" label={t('botScreen.minimize')} onPress={() => miniapps.putAside()} />
          <Text style={styles.title} accessibilityRole="header" numberOfLines={1}>{screen.title}</Text>
          {warning ? <IconButton icon="sd-card-alert" label={warning} onPress={() => setOptions(true)} /> : null}
          <IconButton icon="more-vert" label={t('botScreen.options')} onPress={() => setOptions(true)} />
          <IconButton icon="close" label={t('botScreen.close')} disabled={confirming !== null} onPress={() => void miniapps.leave(view)} />
        </View>
        {confirming ? (
          <View style={styles.notice} accessibilityLiveRegion="polite">
            <Text style={styles.noticeText}>{t('botScreen.confirmingClose', { title: screen.title })}</Text>
            <Button variant="danger" label={t(confirming === 'end' ? 'botScreen.endNow' : 'botScreen.closeNow')}
              onPress={() => void (confirming === 'end' ? miniapps.end(view) : miniapps.leave(view))} />
          </View>
        ) : null}
        <View style={styles.fill}>
          {view.page ? <MiniappPage view={view} page={view.page} /> : <MiniappBroadcast stream={view.stream} />}
        </View>
      </KeyboardAvoidingView>
      <Sheet visible={options && visible} onClose={() => setOptions(false)} title={screen.title}>
        <MiniappOptions view={view} warning={warning}
          onClose={() => setOptions(false)}
          onManageStorage={() => {
            setOptions(false);
            miniapps.putAside();
            onOpenBotStorage(view.room.session.key, screen.botId);
          }} />
      </Sheet>
    </Animated.View>
  );
}

function storageWarning(view: MiniappView): string | null {
  const levels = [view.deviceStorage?.level, view.serverStorage?.level];
  if (levels.includes('full')) return t('botScreen.storageFull');
  return levels.includes('near_full') ? t('botScreen.storageNearFull') : null;
}

const usageText = (usage: BotStorageUsage) => ({ used: formatBytes(usage.usedBytes), total: formatBytes(usage.maxBytes) });

function MiniappOptions({ view, warning, onClose, onManageStorage }: {
  view: MiniappView; warning: string | null; onClose: () => void; onManageStorage: () => void;
}) {
  useBus(preferenceEvents, ['changed']);
  const { screen, deviceStorage, serverStorage } = view;
  const ending = miniapps.isEnding(screen);
  const storage = [
    warning,
    deviceStorage && t('botScreen.storageDeviceDetail', usageText(deviceStorage)),
    serverStorage && t('botScreen.storageServerDetail', usageText(serverStorage)),
    warning && t('botScreen.storageBadgeHint'),
  ].filter(Boolean).join(' ');
  return (
    <ScrollView contentContainerStyle={styles.options}>
      <View style={styles.optionsBody}>
        <Text style={styles.note}>{t(view.page ? 'botScreen.publicNotice' : 'botScreen.browserHint')}</Text>
        {view.page ? (
          <VolumeControl label={t('botScreen.volume')} value={volumeOf(preferences().miniappVolumes, screen.botId)}
            onChange={volume => setPersonVolume('miniappVolumes', screen.botId, volume)} />
        ) : null}
        {storage ? <Text style={styles.note}>{storage}</Text> : null}
      </View>
      {storage ? <SheetAction icon="storage" label={t('botScreen.manageStorage')} onPress={onManageStorage} /> : null}
      <SheetAction icon="expand-more" label={t('botScreen.minimize')} onPress={() => { onClose(); miniapps.putAside(); }} />
      <SheetAction icon="close" label={t('botScreen.close')} onPress={() => { onClose(); void miniapps.leave(view); }} />
      <SheetAction icon="stop-circle" danger label={t('botScreen.end')}
        disabledReason={ending ? t('botScreen.ending') : miniapps.canEnd(screen) ? undefined : t('botScreen.endDenied')}
        onPress={() => { onClose(); void miniapps.end(view); }} />
    </ScrollView>
  );
}

/**
 * The bot's page. The WebView is given nothing of the app: its page has an address of its own, an ephemeral store and
 * no access to files, and what the page says is only believed with this view's secret. The bot's document runs in a
 * sandboxed frame inside it, so it can neither leave the page nor read the secret.
 */
function MiniappPage({ view, page }: { view: MiniappView; page: NonNullable<MiniappView['page']> }) {
  const web = useRef<WebView<object>>(null);
  const [secret] = useState(randomId);
  const [source] = useState(() => ({
    html: miniappPage({ screen: view.screen, document: page.document, hostPage: MINIAPP_HOST_PAGE, secret, background: colors.bgApp }),
    baseUrl: MINIAPP_PAGE_URL,
  }));

  useEffect(() => {
    page.post = message => web.current?.injectJavaScript(miniappPageScript(message, codec));
    return () => { page.post = null; };
  }, [page]);

  const receive = (text: string) => {
    const message = readMiniappPageMessage(text, secret, codec);
    if (message?.kind === 'connected') miniapps.pageConnected(view);
    else if (message?.kind === 'navigated') miniapps.pageNavigated(view);
    else if (message?.kind === 'message') page.session.receive(message.data);
    else if (message?.kind === 'handoff') page.session.receiveHandOff(message.data);
  };

  return (
    <WebView<object>
      ref={web}
      style={styles.page}
      source={source}
      // Everything matches here because the library opens whatever does not in another app (`Linking.openURL`).
      // The addresses are decided below, and refused ones go nowhere.
      originWhitelist={['*']}
      onShouldStartLoadWithRequest={request => miniappMayLoad(request, Platform.OS)}
      onMessage={event => receive(event.nativeEvent.data)}
      incognito
      cacheEnabled={false}
      sharedCookiesEnabled={false}
      thirdPartyCookiesEnabled={false}
      allowFileAccess={false}
      allowFileAccessFromFileURLs={false}
      allowUniversalAccessFromFileURLs={false}
      geolocationEnabled={false}
      // On Android the frame's own policy denies them (page.ts): the library grants what the app already holds.
      mediaCapturePermissionGrantType="deny"
      setSupportMultipleWindows={false}
      javaScriptCanOpenWindowsAutomatically={false}
      allowsLinkPreview={false}
      // A list, never the bare word the library's type also takes: Android casts it and brings the app down.
      dataDetectorTypes={['none']}
      mediaPlaybackRequiresUserAction={false}
      allowsInlineMediaPlayback
      allowsFullscreenVideo
      setBuiltInZoomControls={false}
      overScrollMode="never"
      bounces={false}
      webviewDebuggingEnabled={__DEV__}
      onError={event => miniapps.pageFailed(view, new Error(event.nativeEvent.description))}
      onRenderProcessGone={() => miniapps.pageFailed(view, new Error('The WebView process ended.'))}
      onContentProcessDidTerminate={() => miniapps.pageFailed(view, new Error('The WebView process ended.'))}
    />
  );
}

/** A site someone else opened: its picture, and nothing to touch. */
function MiniappBroadcast({ stream }: { stream: MediaStream | null }) {
  const url = streamUrl(stream);
  if (url) {
    return (
      <View style={styles.fill} accessible accessibilityRole="image" accessibilityLabel={t('browser.viewer')}>
        <RTCView streamURL={url} style={styles.fill} objectFit="contain" />
      </View>
    );
  }
  return (
    <View style={styles.waiting} accessibilityLiveRegion="polite">
      <ActivityIndicator color={colors.accentPrimary} />
      <Text style={styles.note}>{t('botScreen.browserConnecting')}</Text>
    </View>
  );
}

/** Asked at every opening, about this very page of the bot. */
function MiniappConsent() {
  const { review } = miniapps;
  const [last, setLast] = useState<MiniappReview | null>(review);
  if (review && review !== last) setLast(review);
  // What was asked stays in place while the sheet slides out.
  const shown = review ?? last;
  return (
    <Sheet visible={review !== null} onClose={() => miniapps.decline()} title={shown ? t('botScreen.permissionTitle', { title: shown.screen.title }) : undefined}>
      {shown ? <ConsentContent key={shown.screen.instanceId} review={shown} active={review !== null} /> : null}
    </Sheet>
  );
}

function ConsentContent({ review: { screen, offer }, active }: { review: MiniappReview; active: boolean }) {
  const [grant, setGrant] = useState<BotDeviceStorageGrant>('none');
  const about = offer ? { bot: offer.scope.botName, limit: formatBytes(offer.maxBytes) } : null;
  return (
    <>
      <ScrollView style={styles.consent} contentContainerStyle={styles.consentBody}>
        {botScreenPlatformSupport(screen, 'mobile') === 'undeclared' ? (
          <View style={styles.adapt}>
            <Icon name="smartphone" size={18} color={colors.warning} />
            <Text style={[styles.note, styles.grow]}>{t('botScreen.platformUndeclared')}</Text>
          </View>
        ) : null}
        <Text style={styles.message}>{t('botScreen.permissionMessage')}</Text>
        {offer && about && offer.decision === 'ask' ? (
          <>
            <Text style={styles.legend} accessibilityRole="header">{t('botScreen.storageTitle')}</Text>
            <Text style={styles.note}>{t('botScreen.storageDescription', about)}</Text>
            <ChoiceCards value={grant} onChange={setGrant} options={[
              { value: 'none', icon: 'block', label: t('botScreen.storageNone'), description: t('botScreen.storageNoneHint') },
              { value: 'session', icon: 'schedule', label: t('botScreen.storageSession'), description: t('botScreen.storageSessionHint') },
              { value: 'always', icon: 'save', label: t('botScreen.storageAlways'), description: t('botScreen.storageAlwaysHint') },
            ]} />
          </>
        ) : null}
        {offer && about && offer.decision !== 'ask' ? (
          <Text style={styles.note}>{t(offer.decision === 'always' ? 'botScreen.storageAlwaysNotice' : 'botScreen.storageNeverNotice', about)}</Text>
        ) : null}
      </ScrollView>
      <View style={styles.buttons}>
        <Button variant="secondary" style={styles.grow} label={t('botScreen.permissionDeny')} disabled={!active} onPress={() => miniapps.decline()} />
        <Button style={styles.grow} label={t('botScreen.permissionAllow')} disabled={!active}
          onPress={() => void miniapps.accept(offer?.decision === 'ask' ? grant : 'none')} />
      </View>
    </>
  );
}

const styles = StyleSheet.create({
  root: { backgroundColor: colors.bgApp },
  fill: { flex: 1 },
  grow: { flex: 1 },
  header: {
    flexDirection: 'row', alignItems: 'center', gap: spacing.sm, paddingHorizontal: spacing.md, paddingVertical: spacing.xs,
    backgroundColor: colors.bgPanel, borderBottomWidth: 1, borderColor: colors.borderColor,
  },
  title: { flex: 1, fontFamily: fonts.semibold, fontSize: fontSize.lg, color: colors.textPrimary },
  notice: {
    flexDirection: 'row', alignItems: 'center', gap: spacing.md, paddingHorizontal: spacing.md, paddingVertical: spacing.sm,
    backgroundColor: colors.bgCard, borderBottomWidth: 1, borderColor: colors.borderColor,
  },
  noticeText: { flex: 1, fontFamily: fonts.regular, fontSize: fontSize.md, color: colors.textSecondary },
  page: { flex: 1, backgroundColor: colors.bgApp },
  waiting: { flex: 1, alignItems: 'center', justifyContent: 'center', gap: spacing.md, padding: spacing.lg },
  options: { paddingBottom: spacing.sm },
  optionsBody: { gap: spacing.md, paddingHorizontal: spacing.lg, paddingBottom: spacing.sm },
  note: { fontFamily: fonts.regular, fontSize: fontSize.sm, color: colors.textMuted },
  consent: { flexShrink: 1 },
  consentBody: { gap: spacing.md, paddingHorizontal: spacing.lg, paddingBottom: spacing.md },
  adapt: { flexDirection: 'row', alignItems: 'center', gap: spacing.sm },
  message: { fontFamily: fonts.regular, fontSize: fontSize.md, color: colors.textSecondary },
  legend: { fontFamily: fonts.semibold, fontSize: fontSize.md, color: colors.textPrimary },
  buttons: { flexDirection: 'row', gap: spacing.sm, paddingHorizontal: spacing.lg, paddingTop: spacing.sm },
});
