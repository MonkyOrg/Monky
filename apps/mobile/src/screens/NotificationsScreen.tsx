import { useState } from 'react';
import { ScrollView, StyleSheet, Text, View } from 'react-native';
import { APP_SOUND_KEYS, type AppSoundKey } from '@monky/shared';
import { SOUND_LABEL_KEYS, type ServerSoundPackMode } from '@monky/client-core';
import { CustomSoundError, chooseCustomSound, customSoundUri, resetAllCustomSounds, resetCustomSound } from '../app/customSounds';
import { monky } from '../app/monky';
import { preferenceEvents, preferences, updatePreferences } from '../app/preferences';
import { serverSoundPack } from '../app/serverSoundPack';
import { playCue } from '../app/sounds';
import { useBus } from '../app/useBus';
import { sendVoiceAttentionPreference } from '../app/voiceActions';
import { reportError } from '../components/feedback';
import { Button, Card, ChoiceCards, IconButton, Section, Toggle } from '../components/ui';
import { i18nEvents, t } from '../i18n';
import type { ScreenProps } from '../navigation';
import { mobileLog } from '../platform/log';
import { colors, fontSize, fonts, spacing } from '../theme';

/**
 * The desktop's "Notificações e Sons" tab: how messages call for attention, whose sounds play
 * (Monky's own or a chosen server's pack) and the person's own sound for each cue, which always
 * wins over the others.
 */
export function NotificationsScreen(_props: ScreenProps<'Notifications'>) {
  useBus(i18nEvents, ['language.changed']);
  useBus(preferenceEvents, ['changed']);
  useBus(monky.bus, ['sessions.changed', 'server.signed_in', 'server.sound_pack_updated']);
  const [changing, setChanging] = useState<AppSoundKey | null>(null);
  const prefs = preferences();
  const mode = prefs.serverSoundPackMode;
  const servers = serverSoundPack.pinnableServers();
  const pinnedKey = prefs.serverSoundPackPinned?.sessionKey ?? '';

  const chooseMode = (next: ServerSoundPackMode) => {
    if (next === 'off') serverSoundPack.useAppSounds();
    else if (!serverSoundPack.pinDefault()) reportError(null, t('settings.serverSoundPackNoServers'));
  };
  const change = async (key: AppSoundKey) => {
    if (changing) return;
    setChanging(key);
    try {
      await chooseCustomSound(key);
    } catch (error) {
      mobileLog.warn('AUDIO', 'Could not update a custom sound', { error: error instanceof Error ? error.message : String(error) });
      reportError(error instanceof CustomSoundError ? error : null, t('settings.customSoundFailed'));
    } finally {
      setChanging(null);
    }
  };
  const reset = (run: () => void) => {
    try {
      run();
    } catch (error) {
      mobileLog.warn('AUDIO', 'Could not reset a custom sound', { error: error instanceof Error ? error.message : String(error) });
      reportError(null, t('settings.customSoundFailed'));
    }
  };

  return (
    <ScrollView style={styles.screen} contentContainerStyle={styles.content}>
      <Section icon="notifications" title={t('settings.chatNotifications')} description={t('settings.chatNotificationsDesc')}>
        <Card title={t('settings.chatSoundEnabled')} description={t('settings.chatSoundEnabledDesc')}>
          <Toggle value={prefs.chatSound} label={t('settings.chatSoundEnabled')} onChange={chatSound => updatePreferences({ chatSound })} />
        </Card>
        <Card title={t('settings.chatSoundMentionsOnly')} description={t('settings.chatSoundMentionsDesc')}>
          <Toggle value={prefs.chatSoundMentionsOnly} label={t('settings.chatSoundMentionsOnly')} disabled={!prefs.chatSound}
            onChange={chatSoundMentionsOnly => updatePreferences({ chatSoundMentionsOnly })} />
        </Card>
        <Card title={t('settings.voiceAttentionEnabled')} description={t('settings.voiceAttentionEnabledDesc')}>
          <Toggle value={prefs.voiceAttention} label={t('settings.voiceAttentionEnabled')} onChange={voiceAttention => {
            updatePreferences({ voiceAttention });
            sendVoiceAttentionPreference(monky, voiceAttention);
          }} />
        </Card>
        <Card title={t('settings.haptics')} description={t('settings.hapticsDesc')}>
          <Toggle value={prefs.haptics} label={t('settings.haptics')} onChange={haptics => updatePreferences({ haptics })} />
        </Card>
      </Section>

      <Section icon="graphic-eq" title={t('settings.serverSoundPack')} description={t('settings.serverSoundPackDesc')}>
        <ChoiceCards<ServerSoundPackMode> value={mode} onChange={chooseMode} options={[
          { value: 'off', icon: 'music-note', label: t('settings.serverSoundPackOff'), description: t('settings.serverSoundPackOffDesc') },
          { value: 'pinned', icon: 'dns', label: t('settings.serverSoundPackPinned'), description: t('settings.serverSoundPackPinnedDesc') },
        ]} />
        {mode === 'pinned' ? (
          <View style={styles.servers}>
            <Text style={styles.label}>{t('settings.serverSoundPackServer')}</Text>
            <ChoiceCards value={pinnedKey} onChange={key => { if (!serverSoundPack.pin(key)) reportError(null, t('settings.serverSoundPackNoServers')); }}
              options={servers.map(server => ({ value: server.key, label: server.name, avatar: { name: server.name, uri: server.icon } }))} />
          </View>
        ) : null}
      </Section>

      <Section icon="music-note" title={t('settings.customSounds')}>
        {APP_SOUND_KEYS.map(key => {
          const label = t(SOUND_LABEL_KEYS[key]);
          const custom = customSoundUri(key) !== null;
          const fromServer = !custom && serverSoundPack.soundUrl(key) !== null;
          return (
            <Card key={key} title={label}
              description={custom ? t('settings.customBadge') : fromServer ? t('settings.serverSoundBadge') : undefined}>
              <View style={styles.actions}>
                <IconButton icon="play-arrow" label={`${t('settings.playSound')}: ${label}`} onPress={() => playCue(key)} />
                <IconButton icon="folder-open" label={`${t('settings.changeSound')}: ${label}`} busy={changing === key}
                  disabled={changing !== null} onPress={() => { void change(key); }} />
                <IconButton icon="restart-alt" label={`${t('settings.resetSound')}: ${label}`} disabled={!custom}
                  onPress={() => reset(() => resetCustomSound(key))} />
              </View>
            </Card>
          );
        })}
        <Button label={t('settings.resetAllSounds')} icon="restart-alt" variant="secondary"
          disabled={!Object.keys(prefs.customSounds).length} onPress={() => reset(resetAllCustomSounds)} />
      </Section>
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: colors.bgApp },
  content: { gap: spacing.xl, padding: spacing.lg, paddingBottom: spacing.xl * 2 },
  servers: { gap: spacing.sm },
  label: { fontFamily: fonts.semibold, fontSize: fontSize.sm, color: colors.textSecondary },
  actions: { flexDirection: 'row', gap: spacing.xs },
});
