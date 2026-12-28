import {
  AUTOMATION_TOOLS, AutomationError, Permission, ProtocolErrorCode, automationCapabilitiesFor, isReadOnlyAutomationTool,
  type AutomationData, type AutomationGrant, type AutomationRequest, type AutomationResult,
} from '@monky/shared';
import { sessionManager, type ServerSession } from '../SessionManager';
import { BoundRequests } from '../sessionBinding';
import { voiceStore } from '../../stores/voiceStore';
import { isVoiceAdmissionPending, joinCallOnSession, leaveCurrentCall } from '../serverConnection';
import { ProtocolRequestError, RequestTimeoutError } from '../NetworkClient';
import { AutomationSession } from './automationSession';
import { isChatCommand, runChatTool } from './automationChatTools';
import { isCommunityCommand, runCommunityTool } from './automationCommunityTools';
import { isPersonalCommand, runPersonalTool } from './automationPersonalTools';

function authorized(grant: AutomationGrant): ServerSession[] {
  return sessionManager.getAll().filter(session => !!session.serverStore.currentUser && !!session.serverStore.serverDetails
    && grant.serverIds.includes(session.serverStore.serverDetails.id));
}

function connected(grant: AutomationGrant): ServerSession[] {
  return authorized(grant).filter(session => session.client.getStatus() === 'CONNECTED');
}

function currentCall(grant: AutomationGrant) {
  const session = authorized(grant).find(item => item.key === voiceStore.voiceSessionKey);
  return AUTOMATION_TOOLS.get_call_state.output.parse({ call: session && voiceStore.currentVoiceChannelId ? {
    sessionRef: session.client.getConnectionId(), channelId: voiceStore.currentVoiceChannelId,
    isMuted: voiceStore.isMuted, health: voiceStore.isConnecting ? 'connecting' : voiceStore.isReconnecting ? 'reconnecting' : 'connected',
  } : null });
}

/** A ServerSession contains passwords: only explicitly projected DTOs cross this boundary. */
export async function executeAutomation(request: AutomationRequest, signal: AbortSignal): Promise<AutomationResult> {
  const { command, grant } = request;
  const files = request.files ?? [];
  let target: ServerSession | undefined;
  const requests = new BoundRequests({ cancelRequest: id => target?.client.cancelRequest(id) ?? false });
  const cancel = (): void => requests.cancel();
  signal.addEventListener('abort', cancel, { once: true });
  try {
    if (signal.aborted) throw new AutomationError('cancelled');
    if (!automationCapabilitiesFor(command).every(capability => grant.capabilities.includes(capability))) throw new AutomationError('not_authorized');
    if (isPersonalCommand(command)) return { ok: true, data: await runPersonalTool(command, files) };
    const sessions = connected(grant);
    if (command.tool === 'get_state') return { ok: true, data: { connectedServers: sessions.length } };
    if (command.tool === 'list_servers') return { ok: true, data: { servers: sessions.flatMap(session => {
      const server = session.serverStore.serverDetails;
      return server ? [{ sessionRef: session.client.getConnectionId(), serverId: server.id, name: server.name, nickname: session.nickname }] : [];
    }) } };
    if (command.tool === 'get_call_state') return { ok: true, data: currentCall(grant) };
    // Attachments of DMs are read by the main process; this answers only if a renderer is asked anyway.
    if (command.tool === 'read_dm_attachment' || command.tool === 'save_dm_attachment') throw new AutomationError('invalid_input');
    target = (command.tool === 'leave_call' ? authorized(grant) : sessions)
      .find(session => session.client.getConnectionId() === command.args.sessionRef);
    if (!target) throw new AutomationError('disconnected');
    const session = target;
    // Leaving owns local resources and must remain possible during network recovery.
    if (command.tool === 'leave_call') {
      if (voiceStore.currentVoiceChannelId && (voiceStore.voiceSessionKey !== session.key || voiceStore.currentVoiceChannelId !== command.args.channelId)) {
        throw new AutomationError('call_conflict');
      }
      if (voiceStore.currentVoiceChannelId) leaveCurrentCall();
      return { ok: true, data: { left: true } };
    }
    const call = new AutomationSession(session, requests, signal, files);
    let data: AutomationData;
    if (isChatCommand(command)) data = await runChatTool(call, command);
    else if (isCommunityCommand(command)) data = await runCommunityTool(call, command);
    else {
      const channelId = command.args.channelId;
      call.requireChannel(channelId, 'VOICE');
      call.requirePermission(Permission.VIEW_CHANNEL, channelId);
      if (voiceStore.currentVoiceChannelId) {
        if (voiceStore.voiceSessionKey !== session.key || voiceStore.currentVoiceChannelId !== channelId) throw new AutomationError('call_conflict');
        if (isVoiceAdmissionPending(session.key, channelId)) throw new AutomationError('call_conflict');
      } else {
        await joinCallOnSession(session.key, channelId, undefined, undefined, { signal, deferMicrophone: true });
      }
      data = currentCall(grant);
    }
    call.ensureCurrent();
    return { ok: true, data };
  } catch (error) {
    if (signal.aborted) return { ok: false, code: 'cancelled' };
    if (error instanceof AutomationError) return { ok: false, code: error.code };
    if (error instanceof RequestTimeoutError) return { ok: false, code: isReadOnlyAutomationTool(command.tool) ? 'disconnected' : 'unknown_outcome' };
    if (error instanceof ProtocolRequestError) return { ok: false, code: error.code === ProtocolErrorCode.PERMISSION_DENIED ? 'not_authorized'
      : error.code === ProtocolErrorCode.BAD_REQUEST ? 'invalid_input' : 'failed' };
    return { ok: false, code: 'failed' };
  } finally {
    signal.removeEventListener('abort', cancel);
    requests.cancel();
  }
}