import { getNicknameIssue, normalizeNickname } from '@monky/shared';
import { clientLog } from './ClientLogService';
import { ensureHostedServerStarted, findOwnedServer, knownServerPassword } from './hostedServerStart';
import { getServerSessionForAddress, openServerSession } from './serverConnection';
import { sessionKeyFor } from './SessionManager';
import { takeCallAfterUpdate } from './updateCallNote';
import { connectionStore } from '../stores/connectionStore';
import { voiceStore } from '../stores/voiceStore';
import { errorMessage, reportError } from '../utils/feedback';
import { showInfoToast } from '../views/CopyToast';
import { t } from '../i18n';

export interface UpdateCallResumeHost {
  /** Joins the room, showing its stage when its server is on screen. Resolves whether the call is there. */
  enterVoiceChannel(sessionKey: string, channelId: string): Promise<boolean>;
}

/**
 * Returns to the call an update interrupted: starts the server again when this
 * app hosts it, connects to it with it on screen and joins the same room, with
 * the microphone and the sound as they were. Camera and screen sharing wait
 * for the person, who has to consent to them again.
 */
export async function resumeCallAfterUpdate(host: UpdateCallResumeHost): Promise<void> {
  const call = takeCallAfterUpdate();
  if (!call) return;
  const { clientId, publicKey } = connectionStore;
  const nickname = normalizeNickname(connectionStore.savedNickname);
  if (!connectionStore.hasIdentity || !clientId || !publicKey || getNicknameIssue(nickname) !== null) return;
  clientLog.info('CONNECTION', `Returning to the call interrupted by the update on ${call.host}:${call.port}`);

  try {
    const owned = findOwnedServer(call.host, call.port);
    if (owned?.id === call.serverId) await ensureHostedServerStarted(owned);
    const key = sessionKeyFor(call.host, call.port);
    const saved = connectionStore.savedServers.find(server => sessionKeyFor(server.host, server.port) === key);
    const password = saved?.password || knownServerPassword({ host: call.host, port: call.port });
    const result = await openServerSession(call.host, call.port, { clientId, publicKey }, nickname, password);
    if (result.server.id !== call.serverId) {
      clientLog.warn('CONNECTION', 'Another server answers at the address of the interrupted call');
      return;
    }
    const session = getServerSessionForAddress(call.host, call.port);
    // The person may have entered a call of their own while this one connected.
    if (!session || voiceStore.currentVoiceChannelId) return;
    const channel = session.serverStore.getChannel(call.channelId);
    if (channel?.type !== 'VOICE') {
      reportError(t('updateCall.channelGone'));
      return;
    }
    if (await host.enterVoiceChannel(session.key, call.channelId)) {
      showInfoToast(t('updateCall.rejoined', { channel: channel.name }), 5000);
    }
  } catch (error: unknown) {
    if (error instanceof Error && error.name === 'AbortError') return;
    reportError(t('updateCall.failed', { reason: errorMessage(error, t('connection.connectError')) }), { log: 'CONNECTION', error });
  }
}
