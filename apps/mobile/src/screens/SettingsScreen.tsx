import { useEffect, useState } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import { OwnIdentitySessions, SETTINGS_INDEX, type SettingsPageId } from '@monky/client-core';
import { installedVersion } from '../app/appUpdates';
import { monky, type MobileSession } from '../app/monky';
import { ownAvatar, ownProfileEvents } from '../app/ownProfile';
import { signOut } from '../app/signOut';
import { useBus } from '../app/useBus';
import { useOnScreen } from '../app/useOnScreen';
import { PresenceDot, ownPresenceView } from '../components/MemberPresence';
import { SettingsHint, SettingsPage } from '../components/SettingsPage';
import { reportError } from '../components/feedback';
import { Avatar, Group, Icon, LinkRow, Section, type IconName } from '../components/ui';
import { SUPPORTED_LANGUAGES, getLanguage, i18nEvents, t } from '../i18n';
import type { RootStackParams, ScreenProps } from '../navigation';
import { colors, fontSize, fonts, radius, spacing } from '../theme';

/** The screens that open with nothing to say. */
type PlainRoute = { [Name in keyof RootStackParams]: undefined extends RootStackParams[Name] ? Name : never }[keyof RootStackParams];

/** Where each page of the shared index opens on the phone; one without a screen belongs to the computer. */
const PAGE_ROUTES: Partial<Record<SettingsPageId, PlainRoute>> = {
  profile: 'Profile', voice: 'VoiceSettings', notifications: 'Notifications', stickers: 'Stickers', quality: 'Quality',
  accessibility: 'Accessibility', language: 'Language', servers: 'Servers', identity: 'Identity', devices: 'Devices',
  logs: 'Logs', about: 'About',
};

/** How many devices use this identity, read once each time the index shows. */
function useDeviceCount(publicKey: string | null): number | null {
  const onScreen = useOnScreen();
  const [count, setCount] = useState<number | null>(null);
  useEffect(() => {
    if (!publicKey || !onScreen) return undefined;
    let current = true;
    const own = new OwnIdentitySessions<MobileSession>({
      publicKey,
      servers: () => monky.allSessions(),
      failed: (_action, error) => console.warn('[Settings] Could not count the connected devices', error),
    });
    void own.read().then(read => { if (current && read) setCount(read.consulted ? read.devices.length : null); });
    return () => { current = false; own.cancel(); };
  }, [publicKey, onScreen]);
  return publicKey ? count : null;
}

/** The settings' index, the same list the web version shows on a phone: the person first, then the pages in groups. */
export function SettingsScreen({ navigation }: ScreenProps<'Settings'>) {
  useBus(i18nEvents, ['language.changed']);
  useBus(monky.bus, ['identity.changed']);
  useBus(ownProfileEvents, ['changed']);
  const identity = monky.identity.kind === 'ready' ? monky.identity.identity : null;
  const devices = useDeviceCount(identity?.publicKey ?? null);
  const values: Partial<Record<SettingsPageId, string>> = {
    language: SUPPORTED_LANGUAGES.find(language => language.code === getLanguage())?.label,
    devices: devices === null ? undefined : String(devices),
    about: `v${installedVersion}`,
  };

  const open = (id: SettingsPageId, label: string) => {
    if (id === 'soundboard') return navigation.navigate('Soundboard', {});
    if (id === 'devices' && !identity) return reportError(null, t('settings.devicesNeedIdentity'));
    const route = PAGE_ROUTES[id];
    if (route) navigation.navigate(route);
    else reportError(null, t('desktopOnly.message', { feature: label }));
  };

  return (
    <SettingsPage>
      <Group>
        <Pressable accessibilityRole="button" accessibilityLabel={`${monky.nickname}, ${t('settings.editProfile')}`}
          onPress={() => navigation.navigate('Profile')} style={({ pressed }) => [styles.profile, pressed && styles.pressed]}>
          <View>
            <Avatar uri={ownAvatar()} size={48} />
            <View style={styles.dot}><PresenceDot presence={ownPresenceView()} /></View>
          </View>
          <View style={styles.person}>
            <Text style={styles.name} numberOfLines={1}>{monky.nickname}</Text>
            <Text style={styles.edit}>{t('settings.editProfile')}</Text>
          </View>
          <Icon name="chevron-right" color={colors.textMuted} />
        </Pressable>
      </Group>

      {SETTINGS_INDEX.map(group => (
        <Section key={group.label} title={t(group.label)}>
          {group.pages.map(page => (
            <LinkRow key={page.id} icon={page.icon.replaceAll('_', '-') as IconName} title={t(page.label)} value={values[page.id]}
              locked={page.id !== 'soundboard' && !PAGE_ROUTES[page.id]} onPress={() => open(page.id, t(page.label))} />
          ))}
          {group.hint ? <SettingsHint>{t(group.hint)}</SettingsHint> : null}
        </Section>
      ))}

      <Section>
        <LinkRow icon="logout" title={t('settings.logout')} danger
          onPress={() => void signOut(() => navigation.reset({ index: 0, routes: [{ name: 'Welcome' }] }), () => navigation.navigate('Identity'))} />
      </Section>
    </SettingsPage>
  );
}

const styles = StyleSheet.create({
  profile: { flexDirection: 'row', alignItems: 'center', gap: spacing.row, minHeight: 72, paddingHorizontal: spacing.row, paddingVertical: spacing.md },
  pressed: { backgroundColor: colors.bgCardHover },
  dot: { position: 'absolute', right: 0, bottom: 0, padding: 2, borderRadius: radius.full, backgroundColor: colors.bgPanel },
  person: { flex: 1, gap: 2 },
  name: { fontFamily: fonts.semibold, fontSize: fontSize.title, color: colors.textPrimary },
  edit: { fontFamily: fonts.regular, fontSize: fontSize.sm, color: colors.textSecondary },
});
