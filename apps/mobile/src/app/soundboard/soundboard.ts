import { MessageType, type SoundboardPlayedPayload } from '@monky/shared';
import { EventBus, recordsLocalPreview, soundboardRestriction, type SoundboardRestriction } from '@monky/client-core';
import { t } from '../../i18n';
import { monky } from '../monky';
import { readSound, type PhoneSound } from './library';
import { soundboardPlayer } from './playback';

/**
 * Safety net for a sound sent to the call. The server always answers, with the broadcast itself
 * or an error, and a dropped connection rejects the request at once; this only bounds a server
 * that never replies. It is generous because the reply carries the whole clip back.
 */
const PLAY_REQUEST_TIMEOUT_MS = 60_000;

/** The previews only this person hears, apart from the call's sounds. */
export const LOCAL_PREVIEW = 'local';
export const RECENT_PREVIEW = 'recent-preview';

/** Sounds this phone sent to its call that are not audible yet: the whole clip makes a round trip through the server first. */
const sending = new Set<string>();
export const soundboardEvents = new EventBus<{ sending: void }>();

export function isSending(sound: PhoneSound): boolean {
  return sending.has(sound.fileName);
}

/** Why this phone's sounds do not reach its call (or the server it is on), as the soundboard tells it; null when they do. */
export function currentRestriction(serverKey: string | null): SoundboardRestriction | null {
  const call = monky.call;
  if (call) {
    return soundboardRestriction(call.session.stores.server, { channelId: call.channelId, permissionMuted: call.moderation.permissionMuted });
  }
  const session = serverKey ? monky.session(serverKey) : undefined;
  return session ? soundboardRestriction(session.stores.server, null) : null;
}

/**
 * Plays a sound of this phone: to the call when in one, which every participant (this phone
 * included) then plays on their own; otherwise as a preview only this person hears, kept among
 * the server's recent sounds as on the desktop.
 */
export async function playSound(sound: PhoneSound, serverKey: string | null): Promise<void> {
  const call = monky.call;
  if (!call) {
    soundboardPlayer.play({ userId: LOCAL_PREVIEW, userName: t('common.you'), soundName: sound.name, uri: sound.uri });
    const session = serverKey ? monky.session(serverKey) : undefined;
    if (session?.client.getStatus() === 'CONNECTED' && recordsLocalPreview(session.stores.server)) {
      const data = await readSound(sound);
      if (data) session.client.send(MessageType.RECENT_SOUND_RECORD, { soundName: data.soundName, audioBase64: data.base64, mimeType: data.mimeType });
    }
    return;
  }
  const restriction = currentRestriction(call.session.key);
  if (restriction) throw new Error(t(restriction));
  sending.add(sound.fileName);
  soundboardEvents.emit('sending');
  try {
    const data = await readSound(sound);
    if (!data) throw new Error(t('soundboard.playFailed', { name: sound.name }));
    await call.session.client.sendRequest<SoundboardPlayedPayload>(MessageType.SOUNDBOARD_PLAY, {
      channelId: call.channelId, soundName: data.soundName, audioBase64: data.base64, mimeType: data.mimeType,
    }, undefined, PLAY_REQUEST_TIMEOUT_MS);
  } catch (error) {
    throw new Error(error instanceof Error && error.message
      ? t('soundboard.playFailedReason', { name: sound.name, reason: error.message })
      : t('soundboard.playFailed', { name: sound.name }));
  } finally {
    sending.delete(sound.fileName);
    soundboardEvents.emit('sending');
  }
}

/** Whether a clip that plays is this person's: their sound in the call, or one of their previews. */
export function isOwnPlayback(userId: string): boolean {
  if (userId === LOCAL_PREVIEW || userId === RECENT_PREVIEW) return true;
  return monky.call?.session.stores.server.currentUser?.id === userId;
}

/**
 * Stops a clip. Each listener plays the call's clips on their own, so stopping one's own sound
 * is told to the call, or only this phone would fall silent (#499); stopping someone else's is
 * a personal "I don't want to hear this".
 */
export function stopPlayback(userId: string): void {
  const call = monky.call;
  if (call && userId !== LOCAL_PREVIEW && userId !== RECENT_PREVIEW && isOwnPlayback(userId)
    && call.session.client.getStatus() === 'CONNECTED') {
    call.session.client.send(MessageType.SOUNDBOARD_STOP, { channelId: call.channelId });
  }
  soundboardPlayer.stop(userId);
}
