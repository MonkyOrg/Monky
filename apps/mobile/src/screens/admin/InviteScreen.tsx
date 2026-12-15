import * as Clipboard from 'expo-clipboard';
import { useCallback, useEffect, useRef, useState } from 'react';
import { ActivityIndicator, ScrollView, Share, StyleSheet, Text, View } from 'react-native';
import { MessageType, createServerInviteLink, type ServerInviteInfoPayload, type ServerNetworkInterface } from '@monky/shared';
import { describeServerInterface, inviteTipKey, parseInviteInfo } from '@monky/client-core';
import { monky, type MobileSession } from '../../app/monky';
import { bindSession } from '../../app/serverAdmin';
import { useBus } from '../../app/useBus';
import { reportError, reportSuccess } from '../../components/feedback';
import { RichText } from '../../components/RichText';
import { Button, Card, ChoiceCards, Field, Icon, KeyboardScreen, Section, Toggle, type IconName } from '../../components/ui';
import { getLanguage, i18nEvents, t } from '../../i18n';
import type { ScreenProps } from '../../navigation';
import { colors, fontSize, fonts, radius, spacing, translucent } from '../../theme';

/** How long the server gets to say where it can be reached, as on the desktop. */
const DISCOVERY_TIMEOUT_MS = 4000;
const TLS = '__tls__';
const CUSTOM = '__custom__';
const TYPE_ICONS: Record<ServerNetworkInterface['type'], IconName> = { public: 'public', vpn: 'vpn-lock', lan: 'home', loopback: 'computer' };

/** The addresses the server reports, or, when it cannot tell, the one this phone reached it by. */
async function discover(session: MobileSession): Promise<{ info: ServerInviteInfoPayload; discovered: boolean }> {
  try {
    return { info: parseInviteInfo(await session.client.sendRequest<unknown>(MessageType.SERVER_GET_INVITE_INFO, {}, undefined, DISCOVERY_TIMEOUT_MS)), discovered: true };
  } catch {
    // Older servers answer the same over HTTP.
    const base = session.client.getHttpBaseUrl();
    if (base) {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), DISCOVERY_TIMEOUT_MS);
      try {
        const response = await fetch(`${base}/invite-info`, { signal: controller.signal });
        if (response.ok) return { info: parseInviteInfo(await response.json()), discovered: true };
      } catch {
        // The connected address below still makes a working invitation.
      } finally {
        clearTimeout(timer);
      }
    }
  }
  const host = session.address.host;
  return {
    discovered: false,
    info: {
      port: session.address.port, serverName: session.stores.server.serverDetails?.name ?? '',
      networkInterfaces: [{
        name: t('invite.connectedServer'), address: host, family: 'IPv4',
        type: host === '127.0.0.1' || host === 'localhost' ? 'loopback' : 'lan', description: t('invite.connectedIpDesc', { host }),
      }],
    },
  };
}

/**
 * Inviting people, as the desktop's "Convidar amigos": the server tells where
 * it can be reached, the person picks the address that suits who they invite,
 * and the link goes out through the phone's share sheet or the clipboard.
 */
export function InviteScreen({ route }: ScreenProps<'Invite'>) {
  const session = monky.session(route.params.key);
  useBus(session?.events, ['network.status']);
  useBus(i18nEvents, ['language.changed']);
  const [info, setInfo] = useState<ServerInviteInfoPayload | null>(null);
  const [discovered, setDiscovered] = useState(true);
  const [choice, setChoice] = useState('');
  const [custom, setCustom] = useState('');
  const [withPassword, setWithPassword] = useState(false);
  const loads = useRef(0);

  const load = useCallback(() => {
    if (!session) return;
    const load = ++loads.current;
    const binding = bindSession(session);
    setInfo(null);
    void discover(session).then(result => {
      if (load !== loads.current || binding.failure()) return;
      const interfaces = result.info.networkInterfaces.map(iface => ({ ...iface, description: describeServerInterface(iface) }));
      setInfo({ ...result.info, networkInterfaces: interfaces });
      setDiscovered(result.discovered);
      setChoice(session.client.getCurrentServerUrl().startsWith('wss://') ? TLS : interfaces[0]?.address ?? CUSTOM);
    });
  }, [session]);
  useEffect(() => {
    load();
    return () => { loads.current += 1; };
  }, [load]);

  if (!session) return null;
  const saved = monky.findServer(session.address);
  const password = session.stores.server.serverDetails?.hasPassword ? saved?.password : undefined;
  // Over TLS the invitation carries the address this phone used: the proxy's, which the server's own interfaces are not.
  const tls = session.client.getCurrentServerUrl().startsWith('wss://') ? { host: session.address.host, port: session.address.port } : null;
  const interfaces = info?.networkInterfaces ?? [];
  const chosen = interfaces.find(iface => iface.address === choice);
  const host = choice === TLS ? tls?.host ?? '' : choice === CUSTOM ? custom.trim() : choice;
  const port = choice === TLS && tls ? tls.port : info?.port ?? session.address.port;
  const tip = t(choice === TLS ? inviteTipKey({ tls: true }) : inviteTipKey({ type: chosen?.type ?? 'custom', secure: chosen?.secure }), { port });

  const link = (): string | null => {
    if (!info || !host) return null;
    try {
      const secure = choice === TLS ? tls : chosen?.secure ? { host, port } : null;
      return createServerInviteLink({
        v: 1, name: info.serverName || session.stores.server.serverDetails?.name || '', host: secure?.host ?? host, port: secure?.port ?? port,
        ...(secure ? { tls: true as const } : {}),
        ...(withPassword && password ? { password } : {}),
        ...(saved?.serverKey ? { serverKey: saved.serverKey } : {}),
      }, getLanguage());
    } catch {
      return null;
    }
  };
  const share = () => {
    const value = link();
    if (!value) return reportError(null, t('invite.copyFailed'));
    void Share.share({ message: value }).catch((error: unknown) => reportError(error, t('invite.copyFailed')));
  };
  const copy = () => {
    const value = link();
    if (!value) return reportError(null, t('invite.copyFailed'));
    void Clipboard.setStringAsync(value).then(() => reportSuccess(t('invite.copied')), (error: unknown) => reportError(error, t('invite.copyFailed')));
  };

  return (
    <KeyboardScreen style={styles.screen}>
      <ScrollView contentContainerStyle={styles.content} keyboardShouldPersistTaps="handled">
        <RichText style={styles.intro} text={t('invite.intro', { join: t('addServer.joinTitle') })} />
        <Section icon="dns" title={info?.serverName || session.stores.server.serverDetails?.name || ''}>
          <Text style={styles.label}>{t('invite.ipLabel').toUpperCase()}</Text>
          {!info ? (
            <View style={styles.loading}>
              <ActivityIndicator color={colors.accentPrimary} />
              <Text style={styles.hint}>{t('invite.loadingIps')}</Text>
            </View>
          ) : (
            <ChoiceCards value={choice} onChange={setChoice} options={[
              ...(tls ? [{ value: TLS, label: `wss://${tls.host}`, description: t('invite.ifaceTls'), icon: 'lock' as const }] : []),
              ...interfaces.map(iface => ({
                value: iface.address, label: iface.secure ? `wss://${iface.address}` : iface.address, description: iface.description,
                icon: iface.secure ? 'lock' as const : TYPE_ICONS[iface.type],
              })),
              { value: CUSTOM, label: t('invite.customOption'), icon: 'edit' as const },
            ]} />
          )}
          {info && !discovered ? (
            <Card title={t('invite.discoveryUnavailable')}>
              <Button label={t('common.retry')} variant="secondary" icon="refresh" onPress={load} />
            </Card>
          ) : null}
          {choice === CUSTOM ? (
            <Field label={t('invite.customOption')} value={custom} onChangeText={setCustom} placeholder={t('invite.customIpPlaceholder')}
              autoCapitalize="none" autoCorrect={false} keyboardType="url" />
          ) : null}
          <Card title={t('invite.portLabel')}>
            <Text style={styles.port}>{port}</Text>
          </Card>
          <Card title={t('invite.includePassword')} description={t(password ? 'invite.passwordSharingWarning' : 'invite.passwordUnavailable')}>
            <Toggle value={withPassword && !!password} onChange={setWithPassword} label={t('invite.includePassword')} disabled={!password} />
          </Card>
        </Section>
        <View style={styles.tip}>
          <Icon name="info-outline" size={18} color={colors.accentPrimary} />
          <RichText style={styles.tipText} text={tip} />
        </View>
        <RichText style={styles.notice} text={t('invite.notice')} />
        <Button label={t('invite.share')} icon="share" disabled={!info || !host} onPress={share} />
        <Button label={t('invite.copyButton')} icon="content-copy" variant="secondary" disabled={!info || !host} onPress={copy} />
      </ScrollView>
    </KeyboardScreen>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: colors.bgApp },
  content: { padding: spacing.lg, gap: spacing.lg, paddingBottom: spacing.xl * 2 },
  intro: { fontFamily: fonts.regular, fontSize: fontSize.md, color: colors.textSecondary },
  label: { fontFamily: fonts.semibold, fontSize: fontSize.sm, color: colors.textSecondary },
  loading: { flexDirection: 'row', alignItems: 'center', gap: spacing.sm, padding: spacing.md },
  hint: { fontFamily: fonts.regular, fontSize: fontSize.sm, color: colors.textSecondary },
  port: { fontFamily: fonts.bold, fontSize: fontSize.lg, color: colors.accentPrimary },
  tip: {
    flexDirection: 'row', gap: spacing.sm, padding: spacing.md, borderRadius: radius.md, borderWidth: 1,
    borderColor: translucent(colors.accentPrimary, 30), backgroundColor: translucent(colors.accentPrimary, 10),
  },
  tipText: { flex: 1, fontFamily: fonts.regular, fontSize: fontSize.sm, color: colors.textSecondary },
  notice: {
    fontFamily: fonts.regular, fontSize: fontSize.xs, color: colors.textMuted, padding: spacing.md,
    borderRadius: radius.md, borderWidth: 1, borderColor: colors.borderColor,
  },
});
