import * as Clipboard from 'expo-clipboard';
import { useCallback, useEffect, useRef, useState } from 'react';
import { ActivityIndicator, Linking, Pressable, ScrollView, Share, StyleSheet, Text, View } from 'react-native';
import { MessageType, createServerInviteLink, type ServerInviteInfoPayload } from '@monky/shared';
import {
  addInviteAddress, draftServerInvite, inviteAddresses, inviteAddressText, inviteAudience, inviteServerPort, inviteTakesSeveralAddresses,
  parseInviteInfo, setInviteAddress,
  type InviteAddress, type InviteAddressKind, type InviteAudienceKind, type InviteDraft, type InviteSource,
} from '@monky/client-core';
import { monky, type MobileSession } from '../../app/monky';
import { bindSession } from '../../app/serverAdmin';
import { useBus } from '../../app/useBus';
import { reportError, reportSuccess } from '../../components/feedback';
import { Button, Card, ChoiceCards, Field, Icon, KeyboardScreen, Toggle, type IconName } from '../../components/ui';
import { getLanguage, i18nEvents, t } from '../../i18n';
import type { ScreenProps } from '../../navigation';
import { colors, fontSize, fonts, spacing } from '../../theme';

/** How long the server gets to say where it can be reached, as on the desktop. */
const DISCOVERY_TIMEOUT_MS = 4000;
const KIND_ICONS: Readonly<Record<InviteAudienceKind | InviteAddressKind, IconName>> = {
  home: 'home', lan: 'home', vpn: 'group', internet: 'public', public: 'public', virtual: 'dns', loopback: 'computer', custom: 'link',
};
const OPEN_PORT_HELP = {
  'pt-BR': 'https://monkyorg.github.io/Monky/faq#o-que-e-liberar-uma-porta',
  en: 'https://monkyorg.github.io/Monky/en/faq#what-does-opening-a-port-mean',
} as const;

/** The addresses the server reports; `null` when it cannot tell, and the invitation carries the one of this connection. */
async function discover(session: MobileSession): Promise<ServerInviteInfoPayload | null> {
  try {
    return parseInviteInfo(await session.client.sendRequest<unknown>(MessageType.SERVER_GET_INVITE_INFO, {}, undefined, DISCOVERY_TIMEOUT_MS));
  } catch {
    // Older servers answer the same over HTTP.
    const base = session.client.getHttpBaseUrl();
    if (!base) return null;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), DISCOVERY_TIMEOUT_MS);
    try {
      const response = await fetch(`${base}/invite-info`, { signal: controller.signal });
      return response.ok ? parseInviteInfo(await response.json()) : null;
    } catch {
      return null;
    } finally {
      clearTimeout(timer);
    }
  }
}

/**
 * Inviting people, as the desktop's "Convidar amigos": one invitation carries
 * every useful address of the server and goes out through the phone's share
 * sheet or the clipboard. The addresses are in the advanced options.
 */
export function InviteScreen({ route }: ScreenProps<'Invite'>) {
  const session = monky.session(route.params.key);
  useBus(session?.events, ['network.status']);
  useBus(i18nEvents, ['language.changed']);
  const [source, setSource] = useState<InviteSource | null>(null);
  const [addresses, setAddresses] = useState<InviteAddress[]>([]);
  const [withPassword, setWithPassword] = useState(true);
  const [advanced, setAdvanced] = useState(false);
  const [adding, setAdding] = useState(false);
  const [typed, setTyped] = useState('');
  const [typedInvalid, setTypedInvalid] = useState(false);
  const loads = useRef(0);

  const load = useCallback(() => {
    if (!session) return;
    const load = ++loads.current;
    const binding = bindSession(session);
    setSource(null);
    void discover(session).then(info => {
      if (load !== loads.current || binding.failure()) return;
      const { host, port } = session.address;
      const found = { info, connection: { host, port, secure: session.client.getCurrentServerUrl().startsWith('wss://') } };
      setSource(found);
      setAddresses(inviteAddresses(found, inviteTakesSeveralAddresses(info, monky.findServer(session.address)?.serverKey)));
    });
  }, [session]);
  useEffect(() => {
    load();
    return () => { loads.current += 1; };
  }, [load]);

  if (!session) return null;
  const saved = monky.findServer(session.address);
  const details = session.stores.server.serverDetails;
  const several = inviteTakesSeveralAddresses(source?.info ?? null, saved?.serverKey);
  const password = details?.hasPassword !== false ? saved?.password : undefined;
  const passwordHint = details?.hasPassword === false ? 'invite.passwordNotNeeded' : password ? 'invite.passwordHint' : 'invite.passwordUnavailable';

  const write = (): InviteDraft | null => {
    if (!source) return null;
    try {
      return draftServerInvite({
        name: source.info?.serverName || details?.name || '', addresses, serverPort: inviteServerPort(source),
        password: withPassword ? password : undefined, serverKey: saved?.serverKey,
      });
    } catch {
      return null;
    }
  };
  const draft = write();
  const problem = draft && !draft.ok ? draft.reason : null;
  const unavailable = !source || problem !== null;
  const link = (): string | null => draft?.ok ? createServerInviteLink(draft.invite, getLanguage()) : null;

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
  const include = (id: string, included: boolean) => setAddresses(current => setInviteAddress(current, id, included, several));
  const add = () => {
    if (!source) return;
    const added = addInviteAddress(addresses, typed, inviteServerPort(source), several);
    setTypedInvalid(!added);
    if (!added) return reportError(null, t('invite.addressInvalid'));
    setAddresses(added);
    setTyped('');
    setAdding(false);
  };
  const openPortHelp = () => {
    const url = OPEN_PORT_HELP[getLanguage()];
    void Linking.openURL(url).catch((error: unknown) => reportError(error, url));
  };
  const addressesHint = several ? 'invite.addressesHint' : source?.info && !source.info.identityProof ? 'invite.addressHint' : 'invite.addressOnlyHint';

  return (
    <KeyboardScreen style={styles.screen}>
      <ScrollView contentContainerStyle={styles.content} keyboardShouldPersistTaps="handled">
        <Text style={styles.intro}>{t('invite.intro')}</Text>
        <View style={styles.actions}>
          <Button label={t('invite.share')} icon="share" disabled={unavailable} onPress={share} />
          <Button label={t('invite.copyButton')} icon="content-copy" variant="secondary" disabled={unavailable} onPress={copy} />
        </View>

        {!source ? (
          <View style={styles.loading}>
            <ActivityIndicator color={colors.accentPrimary} />
            <Text style={styles.hint}>{t('invite.loadingAddresses')}</Text>
          </View>
        ) : problem ? (
          <Text style={styles.problem} accessibilityLiveRegion="polite">{t(problem === 'none' ? 'invite.addressNone' : 'invite.addressTooMany')}</Text>
        ) : (
          <View style={styles.audience} accessibilityLiveRegion="polite">
            <Text style={styles.title}>{t('invite.audienceTitle')}</Text>
            {inviteAudience(addresses).map(audience => (
              <View key={`${audience.kind}:${audience.title}`} style={styles.audienceItem}>
                <Icon name={KIND_ICONS[audience.kind]} size={20} color={colors.accentPrimary} />
                <View style={styles.audienceText}>
                  <Text style={styles.audienceTitle}>{audience.title}</Text>
                  <Text style={styles.hint}>{audience.hint}</Text>
                  {audience.needsOpenPort ? (
                    <Pressable accessibilityRole="link" onPress={openPortHelp} hitSlop={spacing.sm} style={styles.help}>
                      <Text style={styles.helpText}>{t('invite.openPortHelp')}</Text>
                    </Pressable>
                  ) : null}
                </View>
              </View>
            ))}
          </View>
        )}
        {source && !source.info ? (
          <Card title={t('invite.discoveryUnavailable')}>
            <Button label={t('common.retry')} variant="secondary" icon="refresh" onPress={load} />
          </Card>
        ) : null}

        <Card title={t('invite.passwordTitle')} description={t(passwordHint)} leading={<Icon name="lock" color={colors.accentPrimary} />}>
          <Toggle value={withPassword && !!password} onChange={setWithPassword} label={t('invite.passwordTitle')} disabled={!password} />
        </Card>

        <View style={styles.advanced}>
          <Pressable accessibilityRole="button" accessibilityLabel={t('invite.advanced')} accessibilityState={{ expanded: advanced }}
            onPress={() => setAdvanced(open => !open)} style={({ pressed }) => [styles.advancedToggle, pressed && styles.pressed]}>
            <Icon name="tune" size={18} color={colors.textSecondary} />
            <Text style={styles.advancedText}>{t('invite.advanced')}</Text>
            <Icon name={advanced ? 'expand-less' : 'expand-more'} size={20} />
          </Pressable>
          {advanced ? (
            <View style={styles.addresses}>
              <Text style={styles.title}>{t(several ? 'invite.addressesTitle' : 'invite.addressTitle')}</Text>
              <Text style={styles.hint}>{t(source ? addressesHint : 'invite.loadingAddresses')}</Text>
              {source && several ? addresses.map(address => (
                <Card key={address.id} title={address.label} description={inviteAddressText(address)}
                  leading={<Icon name={KIND_ICONS[address.kind]} color={colors.accentPrimary} />}>
                  <Toggle value={address.included} onChange={included => include(address.id, included)} label={`${address.label}, ${inviteAddressText(address)}`} />
                </Card>
              )) : null}
              {source && !several ? (
                <ChoiceCards value={addresses.find(address => address.included)?.id ?? ''} onChange={id => include(id, true)}
                  options={addresses.map(address => ({
                    value: address.id, label: address.label, description: inviteAddressText(address), icon: KIND_ICONS[address.kind],
                  }))} />
              ) : null}
              {adding ? (
                <>
                  <Field label={t('invite.addAddressLabel')} value={typed} invalid={typedInvalid}
                    onChangeText={value => { setTyped(value); setTypedInvalid(false); }} placeholder={t('invite.customIpPlaceholder')}
                    autoCapitalize="none" autoCorrect={false} autoFocus keyboardType="url" returnKeyType="done" onSubmitEditing={add} />
                  <Button label={t('invite.addAddressButton')} icon="add" disabled={!typed.trim()} onPress={add} />
                </>
              ) : (
                <Button label={t('invite.addAddress')} icon="add" variant="secondary" disabled={!source} onPress={() => setAdding(true)} />
              )}
            </View>
          ) : null}
        </View>
      </ScrollView>
    </KeyboardScreen>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: colors.bgApp },
  content: { padding: spacing.lg, gap: spacing.lg, paddingBottom: spacing.xl * 2 },
  intro: { fontFamily: fonts.regular, fontSize: fontSize.md, color: colors.textSecondary },
  actions: { gap: spacing.sm },
  title: { fontFamily: fonts.semibold, fontSize: fontSize.md, color: colors.textPrimary },
  hint: { fontFamily: fonts.regular, fontSize: fontSize.sm, color: colors.textSecondary },
  problem: { fontFamily: fonts.medium, fontSize: fontSize.md, color: colors.textSecondary },
  loading: { flexDirection: 'row', alignItems: 'center', gap: spacing.sm },
  audience: { gap: spacing.md },
  audienceItem: { flexDirection: 'row', alignItems: 'center', gap: spacing.md },
  audienceText: { flex: 1 },
  audienceTitle: { fontFamily: fonts.semibold, fontSize: fontSize.md, color: colors.textPrimary },
  help: { alignSelf: 'flex-start' },
  helpText: { fontFamily: fonts.medium, fontSize: fontSize.sm, color: colors.accentPrimary, textDecorationLine: 'underline' },
  advanced: { borderTopWidth: 1, borderTopColor: colors.borderColor, paddingTop: spacing.sm, gap: spacing.sm },
  advancedToggle: { flexDirection: 'row', alignItems: 'center', gap: spacing.sm, minHeight: 44 },
  advancedText: { flex: 1, fontFamily: fonts.semibold, fontSize: fontSize.md, color: colors.textSecondary },
  addresses: { gap: spacing.md },
  pressed: { opacity: 0.7 },
});
