import { MessageType, ProtocolErrorCode, type ServerErrorPayload } from '@monky/shared';
import type { NativeScreenFailureNotice } from './appEventMap';
import { appEvents } from './EventBus';
import type { LocalExecutionTaskNotice } from './LocalExecutionController';
import { presentServerShutdownNotice } from './serverShutdownNotice';
import { sessionManager } from './SessionManager';
import { soundEffects } from './SoundEffects';
import { translateProtocolError } from '@monky/client-core';
import { cameraEffectErrorMessage } from '../utils/cameraEffectErrors';
import { showErrorNotice, showInfoToast, showWarningToast, type ToastAction } from '../views/CopyToast';
import { showAlert } from '../views/Dialog';
import { reportError } from '../utils/feedback';
import { COMPACT_VIEWPORT_QUERY } from '../utils/viewport';
import { settingsStore } from '../stores/settingsStore';
import { microphoneFailureReason, selectAudioDevice } from './AudioDeviceService';
import { t } from '../i18n';

/**
 * What the app tells the person on its own, with no action of theirs to answer.
 * A terminal media failure (reconnection, microphone, camera, screen capture)
 * stays in a dialog so it is not missed; passing news goes to a toast. On a
 * phone that dialog would be a sheet over the call, so there the failure is an
 * alert toast in the corner, carrying the action that fixes it.
 */
export function bindUserNotices(): () => void {
  const compact = window.matchMedia(COMPACT_VIEWPORT_QUERY);
  const mediaFailure = (title: string, message: string, action?: ToastAction): void => {
    if (compact.matches) showErrorNotice({ title, message, action });
    else void showAlert({ title, message, variant: 'danger' });
  };
  const retryMicrophone: ToastAction = {
    label: t('voiceJoin.microphoneRetry'),
    run: () => {
      selectAudioDevice('input', settingsStore.selectedMicrophoneId)
        .catch((error: unknown) => reportError(microphoneFailureReason(error), { log: 'AUDIO', error }));
    },
  };
  const unbind = [
    appEvents.on('community.event_started', notice => {
      soundEffects.play('chat_message');
      showInfoToast(t('community.started', { event: notice.title, server: notice.serverName }), 7000);
    }),

    appEvents.on('localExecution.task_failed', (notice: LocalExecutionTaskNotice) => {
      if (!sessionManager.get(notice.sessionKey)) return;
      void showAlert({
        title: t('settings.tabLocalTools'),
        message: t('localExecution.taskFailed', {
          bot: notice.botName, server: notice.serverName, error: t(`localExecution.failure.${notice.reason}`),
        }),
        variant: 'danger',
      });
    }),

    appEvents.on('camera.error_notice', (error) => {
      mediaFailure(t('stage.cameraErrorTitle'), cameraEffectErrorMessage(error));
    }),

    appEvents.on('voice.rejoin_failed', (payload: { error: string }) => {
      mediaFailure(t('voiceReconnect.failedTitle'), t('voiceReconnect.failed', { error: payload.error }));
    }),

    appEvents.on('voice.microphone_failed', (payload: { error: string }) => {
      if (compact.matches) {
        // The toast is short: only the reason, the title already says the call goes on without a microphone.
        mediaFailure(t('voiceJoin.microphoneTitle'), payload.error, retryMicrophone);
      } else {
        mediaFailure(t('voiceJoin.microphoneTitle'), t('voiceJoin.microphoneUnavailable', { error: payload.error }));
      }
    }),

    appEvents.on('voice.microphone_fallback', () => {
      showInfoToast(t('voiceJoin.microphoneFallback'), 8000);
    }),

    appEvents.on('audio.output_fallback', () => {
      showInfoToast(t('audioDevices.outputFallback'), 8000);
    }),

    appEvents.on('camera.device_fallback', () => {
      showInfoToast(t('stage.cameraFallback'), 8000);
    }),

    appEvents.on('voice.microphone_disconnected', () => {
      mediaFailure(t('voiceJoin.microphoneLostTitle'), t('voiceJoin.microphoneDisconnected'), retryMicrophone);
    }),

    appEvents.on('audio.processing_error', () => {
      mediaFailure(t('audioNoise.title'), t('audioNoise.processingFailed'));
    }),

    appEvents.on('voice.microphone_recovered', ({ outcome }: { outcome: 'fallback' | 'restored' | 'returned' }) => {
      const messages = {
        fallback: 'voiceJoin.microphoneFallback', restored: 'voiceJoin.microphoneRestored', returned: 'voiceJoin.microphoneReturned',
      } as const;
      showInfoToast(t(messages[outcome]), 8000);
    }),

    appEvents.on('native_screen.capture_fallback', (_payload: { shareId: string }) => {
      showWarningToast(t('screenShare.gameFallback'), 10000);
    }),
    appEvents.on('native_screen.source_failed', (payload: NativeScreenFailureNotice) => {
      if (payload.reason === 'source-unavailable') {
        showInfoToast(t('screenShare.sourceStopping'), 8000);
        return;
      }
      if (payload.reason === 'connection-failed') {
        showInfoToast(t('screenShare.nativeFailure.connection-failed'), 8000);
        return;
      }
      mediaFailure(t('screenShare.errorTitle'), payload.code === 'ERR_SCREEN_CAPTURE_GAME_UNAVAILABLE'
        ? t('screenShare.gameCaptureUnavailable')
        : payload.category === 'encoder' ? t('screenShare.failure.encoder') : t(`screenShare.nativeFailure.${payload.reason}`));
    }),

    // A server ended the session on purpose (closed, updating or removed us).
    // The server in use gets a modal; one kept in the background, a toast.
    appEvents.on('network.server_shutdown', presentServerShutdownNotice),

    // The SFU refusing to start after an admin switched the server to it
    // arrives as an error with no requestId, which `NetworkClient` cannot
    // correlate to anything and therefore only re-emits — so without a
    // listener the admin would never hear about it.
    //
    // The server's own message is preferred over the code's canned text: it
    // carries what actually failed (the worker error and the port preflight),
    // while the canned string only describes the port conflict. Uncorrelated
    // errors are otherwise left alone, since fire-and-forget requests fail
    // this way too and have always been silent here.
    appEvents.on(`message.${MessageType.SERVER_ERROR}`, (payload: ServerErrorPayload) => {
      if (payload?.code !== ProtocolErrorCode.SFU_UNAVAILABLE) return;
      void showAlert({
        title: t('sfu.unavailableTitle'),
        message: payload.message || translateProtocolError(payload.code, payload.message),
        variant: 'warning',
      });
    }),
  ];
  return () => unbind.forEach(off => off());
}
