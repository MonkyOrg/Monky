import type { AuthSuccessPayload, ServerInvite, VoiceUserJoinedPayload } from '@monky/shared';
import { MessageType, ProtocolErrorCode } from '@monky/shared';
import { findInviteAddress, inviteTargets, isVoiceAdmissionFor, type InviteTarget } from '@monky/client-core';
import { ProtocolRequestError, RequestTimeoutError, type NetworkClient } from './NetworkClient';
import { sessionManager, sessionKeyFor, type ServerSession } from './SessionManager';
import { webRtcManager } from './WebRtcManager';
import { connectionStore } from '../stores/connectionStore';
import { voiceStore } from '../stores/voiceStore';
import { clientLog } from './ClientLogService';
import { audioProcessor } from './AudioProcessor';
import { applyLocalAudioState } from './localAudioState';
import { appEvents } from './EventBus';
import { t } from '../i18n';
import { videoService } from './VideoService';
import { currentEventOrigin } from './sessionRouting';
import { stopLocalScreenShares } from './screenShareControls';
import { needsSecureConnection, toHttpBase } from '../utils/serverAddress';
import { afkChannelIdOf } from '../utils/voiceRooms';
import { showInfoToast } from '../views/CopyToast';
import { announceCallJoined, announceCallLeft } from './callCues';
import { microphoneFailureReason } from './AudioDeviceService';

interface ClientIdentity {
  guest?: boolean;
  publicKey: string;
  clientId: string;
}

interface VoiceReconnectAdmission {
  transitionId: string;
  isCurrent: () => boolean;
}

let voiceAdmissionGeneration = 0;
let serverNavigationGeneration = 0;
const pendingServerOpens = new Map<string, {
  session: ServerSession;
  previous: ServerSession | null;
  promise: Promise<AuthSuccessPayload>;
}>();
const pendingVoiceAdmissions = new WeakMap<NetworkClient, Promise<void>>();
let activeVoiceAdmission: { generation: number; sessionKey: string; channelId: string } | null = null;

export function isVoiceAdmissionPending(sessionKey: string, channelId: string): boolean {
  return activeVoiceAdmission?.sessionKey === sessionKey && activeVoiceAdmission.channelId === channelId;
}

export function getServerSessionForAddress(host: string, port: number): ServerSession | undefined {
  return sessionManager.get(sessionKeyFor(host, port));
}

/**
 * Which address of an invitation this app uses. One already in use for that
 * server wins without asking; otherwise the one that proves to be the server.
 */
export async function chooseInviteAddress(invite: ServerInvite, signal: AbortSignal): Promise<InviteTarget> {
  const isKnown = (target: InviteTarget, serverKey: string): boolean => connectionStore.serverKeyExpectation(target).pinned === serverKey;
  const { serverKey } = invite;
  const connected = serverKey && !invite.ownerClaim ? inviteTargets(invite).find(target =>
    getServerSessionForAddress(target.host, target.port)?.client.getStatus() === 'CONNECTED' && isKnown(target, serverKey)) : undefined;
  return connected ?? findInviteAddress(invite, {
    httpBase: toHttpBase,
    canReach: target => target.secure || !needsSecureConnection(target.host),
    isKnown,
    signal,
  });
}

export function assertServerBrowseAvailable(host: string, port: number): void {
  const session = getServerSessionForAddress(host, port);
  const key = session?.key ?? sessionKeyFor(host, port);
  if (voiceStore.voiceSessionKey === key && session?.client.getStatus() !== 'CONNECTED') {
    throw new Error(t('navigation.sessionReconnecting'));
  }
}

export async function updateSessionAvatar(host: string, port: number, avatar: string): Promise<void> {
  const session = getServerSessionForAddress(host, port);
  if (!avatar || !session || session.client.getStatus() !== 'CONNECTED') return;
  try {
    await session.client.sendRequest(MessageType.USER_UPDATE_AVATAR, { avatarBase64: avatar, mimeType: 'image/png' });
  } catch (error: unknown) {
    clientLog.warn('CONNECTION', 'Could not update the avatar on the opened server session', {
      error: error instanceof Error ? error.message : String(error),
    });
  }
}

export function captureServerBrowseIntent(): () => boolean {
  const generation = serverNavigationGeneration;
  const previous = sessionManager.getActive();
  const wasHome = sessionManager.isHome();
  return () => generation === serverNavigationGeneration && sessionManager.getActive() === previous
    && sessionManager.isHome() === wasHome;
}

export function showHome(): void {
  serverNavigationGeneration++;
  sessionManager.showHome();
}

async function connectServerSession(
  session: ServerSession,
  identity: ClientIdentity,
  nickname: string,
  password: string | undefined,
  timeoutMs?: number,
): Promise<AuthSuccessPayload> {
  let offDisconnected: (() => void) | undefined;
  let timeout: ReturnType<typeof setTimeout> | undefined;
  const interrupted = new Promise<never>((_resolve, reject) => {
    offDisconnected = appEvents.on('network.disconnected', () => {
      if (currentEventOrigin() === session.key) reject(new DOMException('Server entry was cancelled', 'AbortError'));
    });
    if (timeoutMs !== undefined) timeout = setTimeout(() => reject(new Error(t('network.timeout'))), timeoutMs);
  });
  try {
    return await Promise.race([
      session.client.connect(session.host, session.port, identity, nickname, password),
      interrupted,
    ]);
  } finally {
    offDisconnected?.();
    if (timeout !== undefined) clearTimeout(timeout);
  }
}

/**
 * Connects to a server and puts it on screen, keeping every server already
 * connected alive in the background (#400).
 *
 * Before this, entering a server tore the previous connection down, which
 * dropped the call and every unread message with it. Now walking into another
 * server is like opening another window on it: the previous one stays
 * connected, still receiving messages, and coming back to it is instant.
 */
export async function openServerSession(
  host: string,
  port: number,
  identity: ClientIdentity,
  nickname: string,
  password?: string,
  options: { background?: boolean; timeoutMs?: number } = {},
): Promise<AuthSuccessPayload> {
  clientLog.info('CONNECTION', `Opening server session: ${host}:${port}`, { nickname });
  const foreground = !options.background;
  const existing = getServerSessionForAddress(host, port);
  const key = existing?.key ?? sessionKeyFor(host, port);
  if (existing?.client.getStatus() === 'CONNECTED') {
    const { serverDetails, currentUser, voiceRestrictions } = existing.serverStore;
    if (!serverDetails || !currentUser) throw new Error(t('navigation.sessionNotReady'));
    if (foreground) {
      serverNavigationGeneration++;
      sessionManager.activate(key);
    }
    // Browsing an existing session is not another authentication handshake.
    return { server: serverDetails, currentUser, voiceRestrictions };
  }
  if (voiceStore.voiceSessionKey === key) {
    // Its own recovery owns the socket and voice admission. A navigation click
    // must not replace either while that call is reconnecting.
    assertServerBrowseAvailable(host, port);
  }

  const generation = foreground ? ++serverNavigationGeneration : serverNavigationGeneration;
  const previousHome = sessionManager.isHome();
  const pending = pendingServerOpens.get(key);
  const reusable = pending && pending.session === existing ? pending : undefined;
  const active = sessionManager.getActive();
  const activeAttempt = active ? pendingServerOpens.get(active.key) : undefined;
  const previous = active && active.client.getStatus() !== 'CONNECTED' && activeAttempt?.session === active
    ? activeAttempt.previous
    : active;
  const session = reusable?.session
    ?? sessionManager.create(existing?.host ?? host, existing?.port ?? port, nickname, password);
  if (foreground) sessionManager.activate(session.key);
  else sessionManager.primeBackground(session.key);
  const operation = reusable ?? {
    session,
    previous,
    promise: connectServerSession(session, identity, nickname, password, options.timeoutMs),
  };
  pendingServerOpens.set(key, operation);

  try {
    return await operation.promise;
  } catch (err) {
    clientLog.error('CONNECTION', `Failed to open session ${host}:${port}`, {
      error: err instanceof Error ? err.message : String(err),
    });
    // Only dispose our failed attempt, never a replacement or the call's socket.
    if (sessionManager.get(key) === session && voiceStore.voiceSessionKey !== key
      && session.client.getStatus() !== 'CONNECTED') {
      sessionManager.remove(key);
    }
    // A late failure must not take the screen back from a newer navigation.
    if (foreground && generation === serverNavigationGeneration) {
      const previousSurvives = previous && sessionManager.get(previous.key) === previous
        && (previous.client.getStatus() === 'CONNECTED' || previous.serverStore.serverDetails);
      const fallback = previousSurvives ? previous : sessionManager.getAll()
        .find(candidate => candidate.client.getStatus() === 'CONNECTED');
      if (fallback) {
        sessionManager.activate(fallback.key);
        if (previousHome) sessionManager.showHome();
      }
    }
    throw err;
  } finally {
    if (pendingServerOpens.get(key) === operation) pendingServerOpens.delete(key);
  }
}

/** An explicit leave is local intent, not something that waits for a server echo. */
export function leaveCurrentCall(notifyServer = true): void {
  const sessionKey = voiceStore.voiceSessionKey;
  const channelId = voiceStore.currentVoiceChannelId;
  const session = sessionKey ? sessionManager.get(sessionKey) : undefined;
  voiceAdmissionGeneration++;
  activeVoiceAdmission = null;
  if (channelId && notifyServer && session?.client.getStatus() === 'CONNECTED') {
    session.client.send(MessageType.VOICE_LEAVE, { channelId });
  }
  const sessionId = session?.serverStore.currentUser?.sessionId;
  if (sessionId) session.participants.removeVoiceState(sessionId);
  audioProcessor.stopMicrophone();
  videoService.stopCamera();
  void stopLocalScreenShares({ teardown: true }).catch((error: unknown) => {
    clientLog.error('SCREEN_SHARE', 'Failed to stop screen sharing after leaving voice', {
      error: error instanceof Error ? error.message : String(error),
    });
  });
  webRtcManager.closeAllPeers();
  voiceStore.reset();
}

/** Signalling recovery owns admission; media must not race it with SFU rejoins. */
export function suspendCallForNetworkLoss(sessionKey: string): void {
  if (voiceStore.voiceSessionKey !== sessionKey || !voiceStore.currentVoiceChannelId) return;
  // The server dropped this session from the room (a restart drops everyone):
  // the user is out until the reconnection admits them again.
  announceCallLeft();
  voiceAdmissionGeneration++;
  activeVoiceAdmission = null;
  webRtcManager.suspendForVoiceReconnect(true);
  audioProcessor.stopMicrophone();
  voiceStore.setSpeaking(false);
  voiceStore.setReconnecting(true);
}

/**
 * Rejoins a captured server session, even when another server is on screen.
 * Admission and moderation must be confirmed before acquiring/publishing the
 * microphone; async continuations never resolve the visible server's proxies.
 */
export async function rejoinCallOnSession(
  sessionKey: string,
  channelId: string,
  reconnect?: VoiceReconnectAdmission,
  moveId?: string,
): Promise<void> {
  if (!reconnect && voiceStore.voiceSessionKey !== sessionKey) return;
  try {
    await joinCallOnSession(sessionKey, channelId, reconnect, moveId);
  } catch (error) {
    if (reconnect) throw error;
    if (error instanceof Error && error.name === 'AbortError') return;
    appEvents.emit('voice.rejoin_failed', { error: error instanceof Error ? error.message : String(error) });
  }
}

/**
 * Initial joins, moves and reconnects share one admission boundary. A requested
 * channel is only an intention until its own correlated response is accepted.
 * `moveId` is the server move this join follows (`voice-move-id`).
 */
export async function joinCallOnSession(
  sessionKey: string,
  channelId: string,
  reconnect?: VoiceReconnectAdmission,
  moveId?: string,
  options?: { signal?: AbortSignal; deferMicrophone?: boolean },
): Promise<void> {
  const signal = options?.signal;
  if (signal?.aborted) throw new DOMException('Voice admission was cancelled', 'AbortError');
  clientLog.info('CONNECTION', `Requesting voice admission on session ${sessionKey}`, { channelId });
  const session = sessionManager.get(sessionKey);
  if (!session || session.client.getStatus() !== 'CONNECTED') throw new Error(t('voiceReconnect.unavailable'));
  const mySessionId = session.serverStore.currentUser?.sessionId;
  const myUserId = session.serverStore.currentUser?.id;
  if (!mySessionId || !myUserId) throw new Error(t('voiceReconnect.invalidResponse'));
  const cancelled = () => new DOMException('Voice admission was cancelled', 'AbortError');
  if (reconnect && (!reconnect.isCurrent() || voiceStore.voiceSessionKey !== sessionKey
    || voiceStore.currentVoiceChannelId !== channelId)) throw cancelled();
  if (options?.deferMicrophone) {
    voiceStore.setMuted(true);
    voiceStore.microphoneCaptureDeferred = true;
  }

  const previousKey = voiceStore.voiceSessionKey;
  const previousChannelId = voiceStore.currentVoiceChannelId;
  const changingChannel = previousKey !== sessionKey || previousChannelId !== channelId;
  // Leaving the AFK room, whether pulled out or by oneself, trades its server
  // mute for an ordinary one that only the member undoes: the microphone of
  // someone who was away never opens by itself on arrival.
  const previousAfkChannelId = previousKey ? afkChannelIdOf(sessionManager.get(previousKey)?.serverStore.serverDetails) : null;
  const leavingAfk = !reconnect && changingChannel && !!previousChannelId && previousChannelId === previousAfkChannelId;
  if (!reconnect) appEvents.emit('voice.join_requested');
  const generation = ++voiceAdmissionGeneration;
  const ownsSession = () => sessionManager.get(sessionKey) === session
    && session.client.getStatus() === 'CONNECTED'
    && session.serverStore.currentUser?.sessionId === mySessionId;
  const isCurrent = () => generation === voiceAdmissionGeneration && ownsSession()
    && voiceStore.voiceSessionKey === sessionKey
    && voiceStore.currentVoiceChannelId === channelId
    && (!reconnect || reconnect.isCurrent());
  const assertCurrent = () => {
    if (!isCurrent()) throw cancelled();
  };

  // Stop the old physical input before clearing server A's restrictions for B.
  // Store/UI/PTT updates cannot reopen an ended track, and incoming peer
  // announcements cannot publish anything while the transports are suspended.
  audioProcessor.setMuted(true);
  audioProcessor.stopMicrophone();
  webRtcManager.suspendForVoiceReconnect(true);
  const stoppedScreens = changingChannel ? stopLocalScreenShares({ teardown: true }) : null;
  // The camera belongs to the room it was turned on in. Stopping it while the
  // old call is still current lets the publication binding announce it off to
  // that room before the departure, and drops the cached track so admission
  // into the destination cannot republish it.
  if (changingChannel && previousChannelId) videoService.stopCamera();
  if (previousKey && previousKey !== sessionKey && previousChannelId) {
    sessionManager.get(previousKey)?.client.send(MessageType.VOICE_LEAVE, { channelId: previousChannelId });
  }
  voiceStore.setChannel(channelId, sessionKey);
  voiceStore.setConnectionHealth('connecting');
  activeVoiceAdmission = { generation, sessionKey, channelId };
  let admitted = false;
  const cancelAdmission = (): void => {
    if (generation === voiceAdmissionGeneration && isCurrent()) leaveCurrentCall();
  };
  signal?.addEventListener('abort', cancelAdmission, { once: true });
  if (signal?.aborted) cancelAdmission();

  try {
    if (stoppedScreens) await stoppedScreens;
    assertCurrent();
    // Two requests on one socket must not race the server's async admission.
    // Other servers remain independent, and a superseded queued join never
    // reaches the wire. Cleanup of a late admission precedes its successor.
    const preceding = pendingVoiceAdmissions.get(session.client);
    const admission = (async () => {
      if (preceding) await preceding;
      assertCurrent();
      const payload = {
        channelId, isMuted: voiceStore.isMuted || leavingAfk, isDeafened: voiceStore.isDeafened,
        ...(moveId !== undefined && !reconnect ? { moveId } : {}),
      };
      try {
        const joined = await (reconnect
          ? session.client.sendRequest<VoiceUserJoinedPayload>(MessageType.VOICE_RECONNECT, { ...payload, transitionId: reconnect.transitionId })
          : session.client.sendRequest<VoiceUserJoinedPayload>(MessageType.VOICE_JOIN, payload));
        assertCurrent();
        if (!isVoiceAdmissionFor(joined, { sessionId: mySessionId, userId: myUserId }, channelId)) {
          throw new Error(t('voiceReconnect.invalidResponse'));
        }
        return joined;
      } catch (error) {
        if (!isCurrent()) {
          // A join a later move overtook was refused without moving anyone: there is nothing to leave.
          const superseded = error instanceof ProtocolRequestError && error.code === ProtocolErrorCode.VOICE_MOVE_SUPERSEDED;
          if (ownsSession() && !superseded) session.client.send(MessageType.VOICE_LEAVE, { channelId });
          throw cancelled();
        }
        if (error instanceof RequestTimeoutError) {
          throw new Error(t(reconnect ? 'voiceReconnect.timeout' : 'voiceJoin.timeout'));
        }
        throw error;
      }
    })();
    const settled = admission.then(() => {}, () => {});
    pendingVoiceAdmissions.set(session.client, settled);
    void settled.then(() => {
      if (pendingVoiceAdmissions.get(session.client) === settled) pendingVoiceAdmissions.delete(session.client);
    });
    const joined = await admission;
    assertCurrent();
    admitted = true;
    if (leavingAfk && !voiceStore.isMuted) {
      voiceStore.setMuted(true);
      showInfoToast(t('afk.leftMutedToast'), 6000);
    }
    if (joined.participants) session.participants.reconcileVoiceChannel(channelId, joined.participants);
    webRtcManager.reconcileScreenSources();
    session.participants.updateVoiceState({
      ...joined.voiceState, isMuted: voiceStore.isMuted, isDeafened: voiceStore.isDeafened,
    });
    voiceStore.applyModeration({
      serverMuted: joined.voiceState.serverMuted,
      serverDeafened: joined.voiceState.serverDeafened,
      permissionMuted: !!joined.voiceState.permissionMuted,
    });
    if (joined.voiceState.isMuted !== voiceStore.isMuted || joined.voiceState.isDeafened !== voiceStore.isDeafened) {
      session.client.send(MessageType.VOICE_STATE_UPDATE, {
        isMuted: voiceStore.isMuted, isDeafened: voiceStore.isDeafened,
      });
    }
    applyLocalAudioState();
    webRtcManager.setCurrentSessionId(mySessionId);

    let audioTrack: MediaStreamTrack | null = null;
    let microphoneError: string | null = null;
    try {
      const stream = voiceStore.microphoneCaptureDeferred ? null : await audioProcessor.startMicrophone();
      if (!isCurrent()) {
        stream?.getTracks().forEach((track) => track.stop());
        assertCurrent();
      }
      audioTrack = stream?.getAudioTracks()[0] ?? null;
      if (stream && (!audioTrack || audioTrack.readyState !== 'live')) {
        audioTrack = null;
        audioProcessor.stopMicrophone();
        microphoneError = t('voiceJoin.noAudioTrack');
        clientLog.warn('AUDIO', 'Admitted to voice without a microphone', { error: 'no live audio track' });
      }
    } catch (error) {
      assertCurrent();
      if (error instanceof Error && error.name === 'AbortError') {
        // A device selection can supersede capture without cancelling admission.
        audioTrack = audioProcessor.getLocalAudioStream()?.getAudioTracks().find(track => track.readyState === 'live') ?? null;
      } else {
        audioTrack = null;
        audioProcessor.stopMicrophone();
        microphoneError = microphoneFailureReason(error);
        clientLog.warn('AUDIO', 'Admitted to voice without a microphone', { error: error instanceof Error ? `${error.name}: ${error.message}` : String(error) });
      }
    }
    webRtcManager.resumeAfterVoiceReconnect();
    // A retained camera needs a fresh announcement even when its local state never changed.
    if (voiceStore.isCameraOn) session.client.send(MessageType.VOICE_STATE_UPDATE, { isCameraOn: true });
    await webRtcManager.setLocalAudioTrack(audioTrack);
    assertCurrent();
    if (webRtcManager.isSfuMode()) {
      await webRtcManager.initSfuForCurrentChannel();
    } else {
      for (const peer of session.participants.getInVoiceChannel(channelId)) {
        assertCurrent();
        if (session.serverStore.isMySession(peer.user.sessionId)) continue;
        await webRtcManager.connectToPeer(peer.user.sessionId || peer.user.id, true);
      }
      voiceStore.setReconnecting(false);
    }
    assertCurrent();
    announceCallJoined(sessionKey, channelId);
    if (microphoneError) appEvents.emit('voice.microphone_failed', { error: microphoneError });
    if (reconnect) appEvents.emit('voice.mode_switched', { mode: 'p2p' });
  } catch (error) {
    if (!isCurrent()) throw cancelled();
    if (reconnect) throw error;
    // The server answered and turned the new room away (full, the AFK room,
    // hidden or deleted meanwhile), so it still holds this session in the room
    // it came from. Going back there keeps the call that leaving would drop;
    // only if even that is refused does the call end, as below.
    if (!admitted && error instanceof ProtocolRequestError && previousKey === sessionKey && previousChannelId && changingChannel) {
      voiceStore.setChannel(previousChannelId, sessionKey);
      await joinCallOnSession(sessionKey, previousChannelId).catch(() => undefined);
      throw error;
    }
    session.client.send(MessageType.VOICE_LEAVE, { channelId });
    session.participants.removeVoiceState(mySessionId);
    audioProcessor.stopMicrophone();
    const stoppedScreens = stopLocalScreenShares({ teardown: true });
    videoService.stopCamera();
    webRtcManager.closeAllPeers();
    voiceStore.reset();
    await stoppedScreens.catch((stopError: unknown) => {
      clientLog.error('SCREEN_SHARE', 'Failed to stop screen sharing after rejected admission', {
        error: stopError instanceof Error ? stopError.message : String(stopError),
      });
    });
    if (generation !== voiceAdmissionGeneration) throw cancelled();
    throw error;
  } finally {
    signal?.removeEventListener('abort', cancelAdmission);
    if (activeVoiceAdmission?.generation === generation) activeVoiceAdmission = null;
  }
}

/**
 * Brings an already-connected server back on screen without touching the
 * network: its socket and state were kept while it was in the background.
 *
 * A session that is merely present but not connected (it dropped and is
 * retrying) is refused, so the caller falls back to a real connection attempt
 * instead of showing an empty server.
 */
export function showServerSession(key: string): boolean {
  const session = sessionManager.get(key);
  if (!session || session.client.getStatus() !== 'CONNECTED') {
    clientLog.warn('CONNECTION', `Cannot show session ${key} — not connected`);
    return false;
  }
  clientLog.info('CONNECTION', `Showing server session: ${key}`);
  serverNavigationGeneration++;
  sessionManager.activate(key);
  return true;
}
