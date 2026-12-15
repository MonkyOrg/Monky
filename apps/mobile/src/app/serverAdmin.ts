import { useCallback, useEffect, useRef, useState } from 'react';
import { Alert } from 'react-native';
import * as ImagePicker from 'expo-image-picker';
import { SaveFormat, manipulateAsync } from 'expo-image-manipulator';
import { MessageType, Permission, type ServerUpdateSettingsPayload } from '@monky/shared';
import {
  RequestTimeoutError, ServerSettingsOperations, SessionBinding, serverSettingsValidationError, settingsConfirmation,
} from '@monky/client-core';
import { reportError } from '../components/feedback';
import { t } from '../i18n';
import { monky, type MobileSession } from './monky';

/** Settings that install a relay can take minutes on the server, as on the desktop. */
export const SETTINGS_TIMEOUT_MS = 11 * 60 * 1000;

/** Asks before something with consequences; resolves whether the person agreed. Closing the question is a no. */
export function confirmAction(options: { title: string; message: string; confirm: string; destructive?: boolean }): Promise<boolean> {
  return new Promise(resolve => {
    Alert.alert(options.title, options.message, [
      { text: t('common.cancel'), style: 'cancel', onPress: () => resolve(false) },
      { text: options.confirm, style: options.destructive ? 'destructive' : 'default', onPress: () => resolve(true) },
    ], { cancelable: true, onDismiss: () => resolve(false) });
  });
}

/**
 * The server, connection and member a screen acts for. An answer that arrives
 * after any of them changed belongs to another situation and is dropped.
 */
export function bindSession(session: MobileSession): SessionBinding {
  return new SessionBinding(session.client, session.stores.server, () => monky.session(session.key) === session);
}

/**
 * Leaves a screen once: after it saved, or when what it showed went away. A
 * second call while the screen slides out would close the one below it too.
 */
export function useLeave(navigation: { goBack(): void }): () => void {
  const left = useRef(false);
  return useCallback(() => {
    if (left.current) return;
    left.current = true;
    navigation.goBack();
  }, [navigation]);
}

/** Whether the person may still act on this server: connected, and holding `permission` when one is given. */
export function assertAllowed(session: MobileSession, permission?: Permission): void {
  if (monky.session(session.key) !== session || session.client.getStatus() !== 'CONNECTED') {
    throw new Error(t('serverSettings.sessionChanged'));
  }
  if (permission !== undefined && !session.stores.server.hasPermission(permission)) throw new Error(t('protocolError.permissionDenied'));
}

/**
 * The queue of a settings screen, the desktop's: edits apply one after the
 * other, each refusal is told once and the screen redraws as they settle.
 */
export function useSettingsOperations(session: MobileSession | undefined): ServerSettingsOperations | null {
  const [, redraw] = useState(0);
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);
  const [operations] = useState(() => session ? new ServerSettingsOperations({
    validate: permission => assertAllowed(session, permission),
    changed: () => { if (mounted.current) redraw(version => version + 1); },
    errorMessage: error => error instanceof RequestTimeoutError ? t('serverSettings.applyTimeout')
      : error instanceof Error && error.message.trim() ? error.message : t('serverSettings.saveError'),
    failed: failure => { if (mounted.current) reportError(null, `${failure.label}: ${failure.message}`); },
  }) : null);
  return operations;
}

/**
 * Applies one change to the server's settings through the queue: refused here
 * as on the desktop when invalid, asked first when it affects others. Resolves
 * whether it went through.
 */
export async function applySettings(
  session: MobileSession, operations: ServerSettingsOperations, key: string, label: string, patch: ServerUpdateSettingsPayload,
): Promise<boolean> {
  const result = await operations.run(key, label, Permission.MANAGE_SERVER, async () => {
    const { server } = session.stores;
    const persisted = server.serverDetails;
    if (!persisted) throw new Error(t('serverSettings.sessionChanged'));
    const error = serverSettingsValidationError(patch, persisted, server.knownMembers.size);
    if (error) throw new Error(t(error));
    const question = settingsConfirmation(patch, server);
    if (question && !await confirmAction({
      title: t(question.title), message: t(question.message, question.params), confirm: t(question.confirm),
      destructive: question.variant === 'danger',
    })) return false;
    assertAllowed(session, Permission.MANAGE_SERVER);
    await session.client.sendRequest(MessageType.SERVER_UPDATE_SETTINGS, patch, undefined, SETTINGS_TIMEOUT_MS);
    return true;
  });
  return result.ok && result.value;
}

/**
 * A photo from the library, cropped by the system to the shape the server
 * keeps and sent as a PNG, as the desktop's crop does. Null when the person
 * gave up; throws when the library is not available to the app.
 */
export async function pickServerImage(size: { width: number; height: number }): Promise<string | null> {
  const permission = await ImagePicker.requestMediaLibraryPermissionsAsync();
  if (!permission.granted) throw new Error(t('media.photosDenied'));
  const picked = await ImagePicker.launchImageLibraryAsync({
    mediaTypes: ['images'], allowsEditing: true, aspect: [size.width, size.height], quality: 1,
  });
  const asset = picked.canceled ? undefined : picked.assets[0];
  if (!asset) return null;
  const result = await manipulateAsync(asset.uri, [{ resize: size }], { format: SaveFormat.PNG, base64: true });
  if (!result.base64) throw new Error(t('serverSettings.saveError'));
  return `data:image/png;base64,${result.base64}`;
}
