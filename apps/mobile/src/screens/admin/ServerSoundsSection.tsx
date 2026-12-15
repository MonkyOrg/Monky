import * as DocumentPicker from 'expo-document-picker';
import { File } from 'expo-file-system';
import { StyleSheet, Text, View } from 'react-native';
import { APP_SOUND_KEYS, LIMITS, MessageType, Permission, type AppSoundKey } from '@monky/shared';
import { SOUND_LABEL_KEYS, packSounds, type ServerSettingsOperations } from '@monky/client-core';
import type { MobileSession } from '../../app/monky';
import { assertAllowed } from '../../app/serverAdmin';
import { checkPackSound, fetchPackSound } from '../../app/serverSoundPack';
import { playAppCue, playPreview } from '../../app/sounds';
import { reportError } from '../../components/feedback';
import { Card, IconButton, Section } from '../../components/ui';
import { t } from '../../i18n';
import { colors, fontSize, fonts, spacing } from '../../theme';

/** Uploading a sound carries the whole file. */
const UPLOAD_TIMEOUT_MS = 60_000;

const operationKey = (key: AppSoundKey) => `serverSound:${key}`;

/**
 * The server's sound pack (server-sound-pack), as the desktop's section: each app sound, the
 * one the server plays for its members or the app's own, with a preview, a file to replace it
 * and the way back to the app's sound. Without Manage server it is shown, read-only.
 */
export function ServerSoundsSection({ session, operations, canManage }: {
  session: MobileSession; operations: ServerSettingsOperations; canManage: boolean;
}) {
  const details = session.stores.server.serverDetails;
  if (!details) return null;
  const supported = details.protocol?.features.includes('server-sound-pack') === true;

  /** What members hear for this sound on this server: its pack sound, or the app's own. */
  const preview = async (key: AppSoundKey) => {
    const url = packSounds(details.soundPack, session.client.getHttpBaseUrl())[key];
    if (!url) {
      playAppCue(key);
      return;
    }
    const sound = await fetchPackSound(url);
    if (sound.ok) playPreview({ uri: sound.uri }, sound.gain);
    else reportError(null, t('serverSounds.previewFailed'));
  };

  const upload = (key: AppSoundKey) => {
    if (operations.isPending(operationKey(key))) return;
    void operations.run(operationKey(key), t(SOUND_LABEL_KEYS[key]), Permission.MANAGE_SERVER, async () => {
      const picked = await DocumentPicker.getDocumentAsync({ type: 'audio/*', copyToCacheDirectory: true, multiple: false });
      const asset = picked.canceled ? undefined : picked.assets[0];
      if (!asset) return;
      const file = new File(asset.uri);
      try {
        if ((asset.size ?? 0) > LIMITS.MAX_SERVER_SOUND_SIZE) throw new Error(t('serverSounds.invalidFile'));
        const checked = await checkPackSound(file.uri, await file.bytes());
        if (!checked) throw new Error(t('serverSounds.invalidFile'));
        const audioBase64 = await file.base64();
        // The picker over the app can cost it the connection; the upload waits for it to come back.
        await session.connected();
        assertAllowed(session, Permission.MANAGE_SERVER);
        await session.client.sendRequest(MessageType.SERVER_SOUND_SET, { sound: key, mimeType: checked.mimeType, audioBase64 }, undefined, UPLOAD_TIMEOUT_MS);
      } finally {
        if (file.exists) file.delete();
      }
    });
  };

  const remove = (key: AppSoundKey) => {
    if (operations.isPending(operationKey(key))) return;
    void operations.run(operationKey(key), t(SOUND_LABEL_KEYS[key]), Permission.MANAGE_SERVER, async () => {
      await session.client.sendRequest(MessageType.SERVER_SOUND_REMOVE, { sound: key });
    });
  };

  return (
    <Section icon="graphic-eq" title={t('serverSounds.section')} description={t('serverSounds.sectionDesc')}>
      {supported ? APP_SOUND_KEYS.map(key => {
        const label = t(SOUND_LABEL_KEYS[key]);
        const custom = Boolean(details.soundPack?.[key]);
        const pending = operations.isPending(operationKey(key));
        return (
          <Card key={key} title={label} description={t(custom ? 'serverSounds.fromServer' : 'serverSounds.appDefault')}>
            <View style={styles.actions}>
              <IconButton icon="play-arrow" label={`${t('serverSounds.play')}: ${label}`} onPress={() => { void preview(key); }} />
              <IconButton icon="upload" label={`${t('serverSounds.upload')}: ${label}`} busy={pending} disabled={!canManage}
                onPress={() => upload(key)} />
              <IconButton icon="restart-alt" label={`${t('serverSounds.remove')}: ${label}`} disabled={!canManage || pending || !custom}
                onPress={() => remove(key)} />
            </View>
          </Card>
        );
      }) : <Text style={styles.info}>{t('serverSounds.unsupported')}</Text>}
    </Section>
  );
}

const styles = StyleSheet.create({
  actions: { flexDirection: 'row', gap: spacing.xs },
  info: { fontFamily: fonts.regular, fontSize: fontSize.md, color: colors.textSecondary },
});
