import * as Clipboard from 'expo-clipboard';
import { useEffect, useLayoutEffect, useState } from 'react';
import { Image, ScrollView, StyleSheet, Text, View } from 'react-native';
import { AFK_TIMEOUT_OPTIONS_SECONDS, LIMITS, MessageType, Permission, type ServerUpdateSettingsPayload } from '@monky/shared';
import {
  afkChannelIdOf, afkChannelName, afkTimeoutLabel, canOpenServerSettings, chatSoundChoices, formatBytes, megabytesToBytes,
  memberLimitPatch, memberLimitValue, messageLengthPatch, registeredMemberCount, resolveImageUrl, serverSettingsTabVisible,
  serverSettingsValidationError, storageLimitsMb, turnBlockedReason, turnInstallNotice,
  type ServerSettingsOperations, type ServerSettingsTab,
} from '@monky/client-core';
import { monky, type MobileSession } from '../../app/monky';
import { chatSoundOverride, preferenceEvents, setChatSoundOverride } from '../../app/preferences';
import { SETTINGS_TIMEOUT_MS, applySettings, pickServerImage, useLeave, useSettingsOperations } from '../../app/serverAdmin';
import { useBus } from '../../app/useBus';
import { reportError, reportSuccess } from '../../components/feedback';
import { Avatar, Button, Card, ChoiceCards, Field, Icon, KeyboardScreen, PillChoices, Section, Toggle, type IconName } from '../../components/ui';
import { i18nEvents, t, type TranslationKey } from '../../i18n';
import type { ScreenProps } from '../../navigation';
import { colors, fontSize, fonts, radius, spacing } from '../../theme';
import { MembersTab } from './MembersTab';
import { RolesTab } from './RolesTab';
import { PendingNotice, ReadOnlyNotice, SettingInput } from './settingControls';
import { ServerSoundsSection } from './ServerSoundsSection';

/** The tabs the phone has, in the desktop's order. The server's bots are managed from the computer for now. */
export type PhoneSettingsTab = Exclude<ServerSettingsTab, 'bots'>;

const TABS: ReadonlyArray<{ id: PhoneSettingsTab; icon: IconName; label: TranslationKey }> = [
  { id: 'general', icon: 'tune', label: 'serverSettings.tabGeneral' },
  { id: 'security', icon: 'lock', label: 'serverSettings.tabSecurity' },
  { id: 'voice_video', icon: 'music-note', label: 'serverSettings.tabVoiceVideo' },
  { id: 'storage', icon: 'cloud', label: 'serverSettings.tabStorage' },
  { id: 'notifications', icon: 'notifications', label: 'serverSettings.tabNotifications' },
  { id: 'members', icon: 'group', label: 'serverSettings.tabMembers' },
  { id: 'roles', icon: 'admin-panel-settings', label: 'serverSettings.tabRoles' },
];

const CHAT_SOUND_ICONS = { inherit: 'settings-backup-restore', all: 'notifications-active', mentions: 'alternate-email', none: 'notifications-off' } as const;
/** The server icon and banner as the desktop's crop saves them. */
const ICON_SIZE = { width: 512, height: 512 };
const BANNER_SIZE = { width: 1000, height: 400 };

interface TabProps {
  session: MobileSession;
  operations: ServerSettingsOperations;
  /** Holding Manage server: without it the page is shown, but nothing on it changes. */
  canManage: boolean;
}

function GeneralTab({ session, operations, canManage }: TabProps) {
  const { server } = session.stores;
  const [, redraw] = useState(0);
  useEffect(() => session.community.subscribe(() => redraw(version => version + 1)), [session]);
  const details = server.serverDetails;
  if (!details) return null;
  const base = session.client.getHttpBaseUrl();
  const features = details.protocol?.features ?? [];
  const community = session.community.snapshot;
  const messageLimitSupported = features.includes('message-length-setting');
  const messageLimitOn = (details.maxMessageLength ?? LIMITS.MAX_MESSAGE_LENGTH) > 0;
  const memberLimitOn = (details.maxUsers ?? LIMITS.MAX_USERS_UNLIMITED) > LIMITS.MAX_USERS_UNLIMITED;
  const members = registeredMemberCount(server);
  const apply = (key: string, label: TranslationKey, patch: ServerUpdateSettingsPayload) => {
    void applySettings(session, operations, key, t(label), patch);
  };
  const changeImage = (key: 'icon' | 'banner', remove: boolean) => {
    if (operations.isPending(key)) return;
    void operations.run(key, t(key === 'icon' ? 'serverSettings.iconAlt' : 'community.banner'), Permission.MANAGE_SERVER, async () => {
      const image = remove ? null : await pickServerImage(key === 'icon' ? ICON_SIZE : BANNER_SIZE);
      if (!remove && !image) return;
      if (key === 'icon') await session.client.sendRequest(MessageType.SERVER_UPDATE_SETTINGS, { iconBase64: image }, undefined, SETTINGS_TIMEOUT_MS);
      else await session.client.sendRequest(MessageType.COMMUNITY_UPDATE_SETTINGS, { bannerBase64: image });
    });
  };
  const banner = community?.settings.bannerUrl ? resolveImageUrl(community.settings.bannerUrl, base) : null;
  const icon = resolveImageUrl(details.iconUrl, base);
  const locked = !canManage;

  return (
    <>
      <Section icon="dns" title={t('serverSettings.nameLabel')}>
        <Card title={t('serverSettings.iconAlt')}>
          <Avatar name={details.name} uri={icon} size={56} />
        </Card>
        <View style={styles.row}>
          <Button label={t('settings.avatarChange')} icon="photo-camera" variant="secondary" style={styles.grow}
            disabled={locked} busy={operations.isPending('icon')} onPress={() => changeImage('icon', false)} />
          {details.iconUrl ? (
            <Button label={t('settings.avatarRemove')} icon="delete" variant="danger" style={styles.grow}
              disabled={locked || operations.isPending('icon')} onPress={() => changeImage('icon', true)} />
          ) : null}
        </View>
        <SettingInput label={t('serverSettings.nameLabel')} persisted={details.name} pending={operations.isPending('name')}
          disabled={locked} maxLength={50} onCommit={value => apply('name', 'serverSettings.nameLabel', { name: value.trim() })} />
        <Text style={styles.label}>{t('community.banner').toUpperCase()}</Text>
        {banner ? <Image source={{ uri: banner }} style={styles.banner} accessibilityIgnoresInvertColors accessibilityLabel={t('community.banner')} /> : null}
        <View style={styles.row}>
          <Button label={t('community.chooseImage')} icon="image" variant="secondary" style={styles.grow}
            disabled={locked || !community} busy={operations.isPending('banner')} onPress={() => changeImage('banner', false)} />
          {banner ? (
            <Button label={t('community.removeImage')} icon="delete" variant="danger" style={styles.grow}
              disabled={locked || operations.isPending('banner')} onPress={() => changeImage('banner', true)} />
          ) : null}
        </View>
      </Section>

      <Section icon="event" title={t('community.events')}>
        <Card title={t('community.enabled')} description={t('community.enabledHint')}>
          <Toggle value={community?.settings.eventsEnabled ?? false} label={t('community.enabled')}
            disabled={locked || !community || operations.isPending('community-events')}
            onChange={eventsEnabled => {
              void operations.run('community-events', t('community.eventsAndLiveActions'), Permission.MANAGE_SERVER, async () => {
                await session.client.sendRequest(MessageType.COMMUNITY_UPDATE_SETTINGS, { eventsEnabled });
              });
            }} />
        </Card>
      </Section>

      <Section icon="chat" title={t('serverSettings.messageLimit')}>
        <Card title={t('serverSettings.messageLimit')} description={t(messageLimitSupported ? 'serverSettings.messageLimitHint' : 'chat.featureUpdateRequired')}>
          <Toggle value={messageLimitOn} label={t('serverSettings.messageLimit')} disabled={locked || !messageLimitSupported || operations.isPending('messageLength')}
            onChange={value => apply('messageLength', 'serverSettings.messageLimit',
              messageLengthPatch(value, String(details.maxMessageLength || LIMITS.MAX_MESSAGE_LENGTH)))} />
        </Card>
        {messageLimitOn ? (
          <SettingInput label={t('serverSettings.messageLimit')} keyboardType="number-pad" persisted={String(details.maxMessageLength || LIMITS.MAX_MESSAGE_LENGTH)}
            pending={operations.isPending('messageLength')} disabled={locked || !messageLimitSupported}
            onCommit={value => apply('messageLength', 'serverSettings.messageLimit', messageLengthPatch(true, value))} />
        ) : null}
      </Section>

      <Section icon="group" title={t('serverSettings.memberLimitLabel')}>
        <Card title={t('serverSettings.memberLimitLabel')} description={t('serverSettings.memberLimitDesc')}>
          <Toggle value={memberLimitOn} label={t('serverSettings.memberLimitLabel')} disabled={locked || operations.isPending('maxUsers')}
            onChange={value => apply('maxUsers', 'serverSettings.memberLimitLabel', memberLimitPatch(value, String(memberLimitValue(server))))} />
        </Card>
        {memberLimitOn ? (
          <SettingInput label={t('serverSettings.memberLimitValueLabel')} keyboardType="number-pad" persisted={String(memberLimitValue(server))}
            hint={t('serverSettings.memberLimitHint', { count: members })} pending={operations.isPending('maxUsers')} disabled={locked}
            onCommit={value => apply('maxUsers', 'serverSettings.memberLimitLabel', memberLimitPatch(true, value))} />
        ) : null}
      </Section>

      <Section icon="hub" title={t('serverSettings.voiceModeLabel')} description={t('serverSettings.voiceModeDesc')}>
        <ChoiceCards value={details.voiceMode === 'sfu' ? 'sfu' : 'p2p'}
          onChange={voiceMode => apply('voiceMode', 'serverSettings.voiceModeLabel', { voiceMode })}
          options={[
            { value: 'p2p', icon: 'wifi-tethering', label: t('serverSettings.voiceModeP2pTitle'), description: t('serverSettings.voiceModeP2pDesc'),
              disabled: locked || operations.isPending('voiceMode') },
            { value: 'sfu', icon: 'hub', label: t('serverSettings.voiceModeSfuTitle'), description: t('serverSettings.voiceModeSfuDesc'),
              disabled: locked || operations.isPending('voiceMode') },
          ]} />
      </Section>

      <Section icon="info-outline" title={t('serverSettings.generalInfo')}>
        <Card title={t('serverSettings.serverVersion')} description={details.serverVersion ?? t('serverSettings.serverVersionUnavailable')}
          onPress={details.serverVersion ? () => {
            const version = details.serverVersion ?? '';
            void Clipboard.setStringAsync(version).then(() => reportSuccess(t('common.copied')));
          } : undefined}>
          {details.serverVersion ? <Icon name="content-copy" /> : null}
        </Card>
        <Text style={styles.info}>{t('serverSettings.channelsCount', { count: details.channels.length })}</Text>
        <Text style={styles.info}>{t('serverSettings.membersCount', { count: members })}</Text>
        <Text style={styles.info} selectable>ID: {details.id}</Text>
      </Section>
    </>
  );
}

const MASK = '••••••••';

function SecurityTab({ session, operations, canManage }: TabProps) {
  const details = session.stores.server.serverDetails;
  const [revealed, setRevealed] = useState(false);
  const [editing, setEditing] = useState(false);
  const [next, setNext] = useState('');
  const [confirm, setConfirm] = useState('');
  if (!details) return null;
  const hasPassword = !!details.hasPassword;
  // The server only says whether there is a password; this phone shows the one it signed in with.
  const known = hasPassword ? monky.findServer(session.address)?.password : undefined;
  const pending = operations.isPending('password');
  const locked = !canManage;
  const close = () => {
    setEditing(false);
    setNext('');
    setConfirm('');
  };
  const save = async () => {
    if (pending) return;
    if (!next) return reportError(null, t('serverSettings.passwordInvalid'));
    const invalid = serverSettingsValidationError({ password: next }, details);
    if (invalid) return reportError(null, t(invalid));
    if (confirm !== next) return reportError(null, t('serverSettings.passwordMismatch'));
    const password = next;
    if (!await applySettings(session, operations, 'password', t('serverSettings.passwordSection'), { password })) return;
    monky.rememberPassword(session.address, password);
    close();
  };
  const remove = async () => {
    if (!await applySettings(session, operations, 'password', t('serverSettings.passwordSection'), { password: null })) return;
    if (!session.stores.server.serverDetails?.hasPassword) monky.rememberPassword(session.address, undefined);
    close();
  };
  return (
    <Section icon={hasPassword ? 'lock' : 'lock-open'} title={t('serverSettings.passwordSection')}>
      <Card title={t(hasPassword ? 'serverSettings.statusProtected' : 'serverSettings.statusOpen')}
        description={t(hasPassword ? 'serverSettings.statusProtectedDesc' : 'serverSettings.statusOpenDesc')}>
        <Icon name={hasPassword ? 'lock' : 'lock-open'} color={hasPassword ? colors.success : colors.textMuted} />
      </Card>
      {hasPassword ? (
        <>
          <Text style={styles.password} selectable={revealed && !!known}>{revealed && known ? known : MASK}</Text>
          {!known ? <Text style={styles.hint}>{t('serverSettings.passwordUnknown')}</Text> : null}
          <View style={styles.row}>
            <Button label={t(revealed ? 'serverSettings.passwordHide' : 'serverSettings.passwordShow')} icon={revealed ? 'visibility-off' : 'visibility'}
              variant="secondary" style={styles.grow} disabled={!known} onPress={() => setRevealed(!revealed)} />
            <Button label={t('serverSettings.passwordCopy')} icon="content-copy" variant="secondary" style={styles.grow} disabled={!known}
              onPress={() => {
                if (!known) return;
                void Clipboard.setStringAsync(known).then(() => reportSuccess(t('serverSettings.passwordCopied')),
                  (error: unknown) => reportError(error, t('serverSettings.passwordCopyFailed')));
              }} />
          </View>
          <View style={styles.row}>
            <Button label={t('serverSettings.passwordChange')} icon="edit" variant="secondary" style={styles.grow}
              disabled={locked || pending} onPress={() => setEditing(!editing)} />
            <Button label={t('common.remove')} icon="delete" variant="danger" style={styles.grow}
              disabled={locked || pending} onPress={() => void remove()} />
          </View>
        </>
      ) : (
        <Button label={t('serverSettings.passwordSet')} icon="key" disabled={locked || pending} onPress={() => setEditing(!editing)} />
      )}
      {editing ? (
        <View style={styles.form}>
          <Field label={t('serverSettings.passwordNew')} value={next} onChangeText={setNext} secureTextEntry autoCapitalize="none" autoFocus />
          <Field label={t('serverSettings.passwordConfirm')} value={confirm} onChangeText={setConfirm} secureTextEntry autoCapitalize="none"
            onSubmitEditing={() => void save()} />
          <View style={styles.row}>
            <Button label={t('common.cancel')} variant="secondary" style={styles.grow} onPress={close} />
            <Button label={t('serverSettings.passwordSave')} style={styles.grow} busy={pending} onPress={() => void save()} />
          </View>
        </View>
      ) : null}
    </Section>
  );
}

function VoiceVideoTab({ session, operations, canManage }: TabProps) {
  const { server } = session.stores;
  const [progress, setProgress] = useState<number | null>(null);
  // Switching the relay on may install it first: its progress comes while the change is applied.
  useEffect(() => session.client.onEvent((event, value) => {
    if (event !== `message.${MessageType.TURN_INSTALL_PROGRESS}`) return;
    if (typeof value === 'object' && value !== null && 'percent' in value && typeof value.percent === 'number') {
      setProgress(Math.max(0, Math.min(100, value.percent)));
    }
  }), [session]);
  const pendingTurn = operations.isPending('turn');
  useEffect(() => { if (!pendingTurn) setProgress(null); }, [pendingTurn]);
  const details = server.serverDetails;
  if (!details) return null;
  const features = details.protocol?.features ?? [];
  const locked = !canManage;
  const apply = (key: string, label: TranslationKey, patch: ServerUpdateSettingsPayload) => {
    void applySettings(session, operations, key, t(label), patch);
  };
  const soundboard = details.allowSoundboard !== false;
  const afkOn = !!afkChannelIdOf(details);
  const afkTimeout = details.afkTimeoutSeconds ?? LIMITS.AFK_TIMEOUT_DEFAULT_SECONDS;
  const blocked = turnBlockedReason(details);
  const notice = blocked ?? turnInstallNotice(details);
  return (
    <>
      <Section icon="music-note" title={t('serverSettings.allowSoundboard')}>
        <Card title={t('serverSettings.allowSoundboard')} description={t('serverSettings.allowSoundboardDesc')}>
          <Toggle value={soundboard} label={t('serverSettings.allowSoundboard')} disabled={locked || operations.isPending('soundboard')}
            onChange={allowSoundboard => apply('soundboard', 'serverSettings.allowSoundboard', { allowSoundboard })} />
        </Card>
        {features.includes('recent-sounds') ? (
          <>
            <Card title={t('serverSettings.recentSounds')} description={t('serverSettings.recentSoundsDesc')}>
              <Toggle value={!!details.recentSoundCacheEnabled} label={t('serverSettings.recentSounds')}
                disabled={locked || !soundboard || operations.isPending('recentSounds')}
                onChange={recentSoundCacheEnabled => apply('recentSounds', 'serverSettings.recentSounds', { recentSoundCacheEnabled })} />
            </Card>
            <SettingInput label={t('serverSettings.recentSoundsLimit')} keyboardType="number-pad" hint={t('serverSettings.recentSoundsClearHint')}
              persisted={String(details.recentSoundCacheLimit ?? LIMITS.RECENT_SOUND_CACHE_DEFAULT_LIMIT)} pending={operations.isPending('recentSoundsLimit')}
              disabled={locked || !soundboard || !details.recentSoundCacheEnabled}
              onCommit={value => apply('recentSoundsLimit', 'serverSettings.recentSoundsLimit', { recentSoundCacheLimit: Number(value) })} />
          </>
        ) : null}
      </Section>

      {features.includes('dm-relay') ? (
        <Section icon="enhanced-encryption" title={t('serverSettings.dmRelayEnabled')}>
          <Card title={t('serverSettings.dmRelayEnabled')} description={t('serverSettings.dmRelayEnabledDesc')}>
            <Toggle value={details.dmRelayEnabled !== false} label={t('serverSettings.dmRelayEnabled')} disabled={locked || operations.isPending('dmRelay')}
              onChange={dmRelayEnabled => apply('dmRelay', 'serverSettings.dmRelayEnabled', { dmRelayEnabled })} />
          </Card>
        </Section>
      ) : null}

      {features.includes('afk-channel') ? (
        <Section icon="bedtime" title={t('serverSettings.afkChannel')}>
          <Card title={t('serverSettings.afkChannel')} description={t('serverSettings.afkChannelDesc')}>
            <Toggle value={afkOn} label={t('serverSettings.afkChannel')} disabled={locked || operations.isPending('afkChannel')}
              onChange={enabled => apply('afkChannel', 'serverSettings.afkChannel', enabled
                ? { afkChannelEnabled: true, afkChannelName: afkChannelName(server) } : { afkChannelEnabled: false })} />
          </Card>
          {afkOn ? (
            <>
              <SettingInput label={t('serverSettings.afkChannelName')} persisted={afkChannelName(server)} pending={operations.isPending('afkChannelName')}
                disabled={locked} maxLength={LIMITS.MAX_CHANNEL_NAME_LENGTH}
                onCommit={value => apply('afkChannelName', 'serverSettings.afkChannelName', { afkChannelName: value.trim() })} />
              <Text style={styles.label}>{t('serverSettings.afkTimeout').toUpperCase()}</Text>
              <PillChoices label={t('serverSettings.afkTimeout')} value={String(afkTimeout)} disabled={locked || operations.isPending('afkTimeout')}
                onChange={value => apply('afkTimeout', 'serverSettings.afkTimeout', { afkTimeoutSeconds: Number(value) })}
                options={AFK_TIMEOUT_OPTIONS_SECONDS.map(seconds => ({ value: String(seconds), label: afkTimeoutLabel(seconds) }))} />
              <Text style={styles.hint}>{t('serverSettings.afkTimeoutHint')}</Text>
            </>
          ) : null}
        </Section>
      ) : null}

      <Section icon="swap-horiz" title={t('serverSettings.turnEnabled')}>
        <Card title={t('serverSettings.turnEnabled')} description={[t('serverSettings.turnEnabledDesc'), notice ? t(notice) : ''].filter(Boolean).join('\n\n')}>
          <Toggle value={!!details.turnEnabled} label={t('serverSettings.turnEnabled')} disabled={locked || pendingTurn || (!!blocked && !details.turnEnabled)}
            onChange={turnEnabled => apply('turn', 'serverSettings.turnEnabled', { turnEnabled })} />
        </Card>
        {pendingTurn && progress !== null ? (
          <View style={styles.progress} accessibilityRole="progressbar" accessibilityValue={{ min: 0, max: 100, now: progress }}>
            <Text style={styles.hint}>{t('serverSettings.turnInstallTitle')} — {progress}%</Text>
            <View style={styles.track}><View style={[styles.fill, { width: `${progress}%` }]} /></View>
          </View>
        ) : null}
      </Section>
    </>
  );
}

function StorageTab({ session, operations, canManage }: TabProps) {
  const details = session.stores.server.serverDetails;
  if (!details) return null;
  const used = details.attachmentStorage?.usedBytes ?? 0;
  const total = details.attachmentStorage?.maxTotalBytes ?? LIMITS.MAX_ATTACHMENT_STORAGE_TOTAL_DEFAULT;
  const percent = total > 0 ? Math.max(0, Math.min(100, Math.round(used / total * 100))) : 0;
  const tone = percent >= 90 ? colors.danger : percent >= 75 ? colors.warning : colors.accentPrimary;
  const limits = storageLimitsMb(details);
  const apply = (key: string, label: TranslationKey, patch: ServerUpdateSettingsPayload) => {
    void applySettings(session, operations, key, t(label), patch);
  };
  return (
    <Section icon="cloud" title={t('serverSettings.storageSection')} description={t('serverSettings.storageHint')}>
      <View style={styles.progress} accessibilityRole="progressbar" accessibilityValue={{ min: 0, max: 100, now: percent }}>
        <View style={styles.usage}>
          <Text style={styles.hint}>{t('serverSettings.storageUsed', { used: formatBytes(used), total: formatBytes(total) })}</Text>
          <Text style={[styles.percent, { color: tone }]}>{percent}%</Text>
        </View>
        <View style={styles.track}><View style={[styles.fill, { width: `${percent}%`, backgroundColor: tone }]} /></View>
      </View>
      <SettingInput label={t('serverSettings.limitPerFile')} keyboardType="number-pad" persisted={String(limits.file)}
        pending={operations.isPending('fileLimit')} disabled={!canManage}
        onCommit={value => apply('fileLimit', 'serverSettings.limitPerFile', { maxAttachmentFileBytes: megabytesToBytes(value) })} />
      <SettingInput label={t('serverSettings.limitTotal')} keyboardType="number-pad" persisted={String(limits.total)}
        pending={operations.isPending('storageLimit')} disabled={!canManage}
        onCommit={value => apply('storageLimit', 'serverSettings.limitTotal', { maxAttachmentStorageBytes: megabytesToBytes(value) })} />
    </Section>
  );
}

function NotificationsTab({ session, operations, canManage }: TabProps) {
  useBus(preferenceEvents, ['changed']);
  const details = session.stores.server.serverDetails;
  if (!details) return null;
  const undoSupported = details.protocol?.features.includes('message-delete-undo') === true;
  const locked = !canManage;
  const apply = (key: string, label: TranslationKey, patch: ServerUpdateSettingsPayload) => {
    void applySettings(session, operations, key, t(label), patch);
  };
  return (
    <>
      <Section icon="chat" title={t('serverSettings.chatRulesSection')} description={t('serverSettings.chatRulesSectionDesc')}>
        <Card title={t('serverSettings.allowEveryoneMention')} description={t('serverSettings.allowEveryoneMentionDesc')}>
          <Toggle value={details.allowEveryoneMention !== false} label={t('serverSettings.allowEveryoneMention')} disabled={locked || operations.isPending('everyone')}
            onChange={allowEveryoneMention => apply('everyone', 'serverSettings.allowEveryoneMention', { allowEveryoneMention })} />
        </Card>
        <Card title={t('serverSettings.allowMessageEdit')} description={t('serverSettings.allowMessageEditDesc')}>
          <Toggle value={details.allowMessageEdit !== false} label={t('serverSettings.allowMessageEdit')} disabled={locked || operations.isPending('messageEdit')}
            onChange={allowMessageEdit => apply('messageEdit', 'serverSettings.allowMessageEdit', { allowMessageEdit })} />
        </Card>
        <SettingInput label={t('serverSettings.deleteUndo')} keyboardType="number-pad"
          hint={t(undoSupported ? 'serverSettings.deleteUndoHint' : 'chat.featureUpdateRequired')}
          persisted={String(details.messageDeleteUndoSeconds ?? LIMITS.MESSAGE_DELETE_UNDO_SECONDS)} pending={operations.isPending('deleteUndo')}
          disabled={locked || !undoSupported}
          onCommit={value => apply('deleteUndo', 'serverSettings.deleteUndo', { messageDeleteUndoSeconds: Number(value) })} />
      </Section>
      <Section icon="notifications" title={t('serverRail.notifications')}>
        <ChoiceCards value={chatSoundOverride('server', details.id)} onChange={mode => setChatSoundOverride('server', details.id, mode)}
          options={chatSoundChoices('server').map(choice => ({ value: choice.mode, label: choice.label, icon: CHAT_SOUND_ICONS[choice.mode] }))} />
      </Section>
      <ServerSoundsSection session={session} operations={operations} canManage={canManage} />
    </>
  );
}

/**
 * The server's settings, the desktop's tabs one page each. Every change applies
 * at once, one after the other, as on the desktop; a refusal is told in a balloon.
 */
export function ServerSettingsScreen({ navigation, route }: ScreenProps<'ServerSettings'>) {
  const { key, tab } = route.params;
  const session = monky.session(key);
  useBus(session?.bus, ['server.updated', 'server.roles_updated', 'server.members_updated', 'user.updated']);
  useBus(session?.events, ['network.status']);
  useBus(i18nEvents, ['language.changed']);
  const operations = useSettingsOperations(session);
  const server = session?.stores.server;
  const connected = session?.client.getStatus() === 'CONNECTED';
  const allowed = !!server && canOpenServerSettings(server) && (!tab || serverSettingsTabVisible(server, tab));
  const leave = useLeave(navigation);
  // Losing the connection or the permission ends the page once nothing is being applied.
  useEffect(() => {
    if ((!session || !connected || !allowed) && !operations?.pendingCount) leave();
  });
  useLayoutEffect(() => {
    const entry = TABS.find(item => item.id === tab);
    navigation.setOptions({ title: t(entry ? entry.label : 'serverSettings.title') });
  });
  if (!session || !server || !operations || !connected || !allowed) return null;
  const canManage = server.hasPermission(Permission.MANAGE_SERVER);

  if (!tab) {
    return (
      <ScrollView style={styles.screen} contentContainerStyle={styles.content}>
        <Section icon="settings" title={server.serverDetails?.name ?? t('serverSettings.title')}>
          {TABS.filter(item => serverSettingsTabVisible(server, item.id)).map(item => (
            <Card key={item.id} title={t(item.label)} onPress={() => navigation.push('ServerSettings', { key, tab: item.id })}>
              <View style={styles.row}>
                <Icon name={item.icon} />
                <Icon name="chevron-right" />
              </View>
            </Card>
          ))}
        </Section>
      </ScrollView>
    );
  }

  const props = { session, operations, canManage };
  if (tab === 'members') {
    return <MembersTab {...props} onBans={() => navigation.navigate('IdentityBans', { key })}
      onMessage={peer => navigation.navigate('Dm', { peer })} onEditProfile={() => navigation.navigate('Profile')} />;
  }
  if (tab === 'roles') return <RolesTab {...props} onEdit={roleId => navigation.navigate('RoleEdit', { key, roleId })} />;
  return (
    <KeyboardScreen style={styles.screen}>
      <ScrollView contentContainerStyle={styles.content} keyboardShouldPersistTaps="handled">
        {!canManage ? <ReadOnlyNotice text={t('serverAdmin.readOnly')} /> : null}
        <PendingNotice count={operations.pendingCount} />
        {tab === 'general' ? <GeneralTab {...props} /> : null}
        {tab === 'security' ? <SecurityTab {...props} /> : null}
        {tab === 'voice_video' ? <VoiceVideoTab {...props} /> : null}
        {tab === 'storage' ? <StorageTab {...props} /> : null}
        {tab === 'notifications' ? <NotificationsTab {...props} /> : null}
      </ScrollView>
    </KeyboardScreen>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: colors.bgApp },
  content: { padding: spacing.lg, gap: spacing.xl, paddingBottom: spacing.xl * 2 },
  row: { flexDirection: 'row', alignItems: 'center', gap: spacing.sm },
  grow: { flex: 1 },
  form: { gap: spacing.md },
  label: { fontFamily: fonts.semibold, fontSize: fontSize.sm, color: colors.textSecondary },
  hint: { fontFamily: fonts.regular, fontSize: fontSize.sm, color: colors.textSecondary },
  info: { fontFamily: fonts.regular, fontSize: fontSize.md, color: colors.textSecondary },
  banner: { width: '100%', aspectRatio: 5 / 2, borderRadius: radius.md, backgroundColor: colors.bgCard },
  password: {
    fontFamily: fonts.semibold, fontSize: fontSize.title, color: colors.textPrimary, padding: spacing.md,
    borderRadius: radius.md, backgroundColor: colors.bgInput, borderWidth: 1, borderColor: colors.borderColor,
  },
  progress: { gap: spacing.xs },
  usage: { flexDirection: 'row', justifyContent: 'space-between', gap: spacing.sm },
  percent: { fontFamily: fonts.semibold, fontSize: fontSize.sm },
  track: { height: 8, borderRadius: radius.full, backgroundColor: colors.bgInput, overflow: 'hidden' },
  fill: { height: '100%', borderRadius: radius.full, backgroundColor: colors.accentPrimary },
});
