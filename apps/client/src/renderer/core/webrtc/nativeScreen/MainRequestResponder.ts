import { MessageType, ProtocolErrorCode, type NativeScreenRpcMethod } from '@monky/shared';
import { messageOf, type Call, type NativeScreenCalls, type NativeScreenRequest } from './NativeScreenCall';

/** Requests that only give back media the server handed this connection; the server echoes them as their acknowledgement. */
const RELEASE_METHODS: ReadonlySet<NativeScreenRpcMethod> = new Set([
  MessageType.SFU_CLOSE_WEBRTC_TRANSPORT, MessageType.SFU_PRODUCER_CLOSED, MessageType.SFU_CONSUMER_CLOSED,
]);

/**
 * Leaving or switching voice rooms releases everything the connection held in the SFU, and the server then
 * answers a late release of those ids as not belonging to this session. The native runtime only releases ids
 * the server gave this very connection, so that refusal proves the media is already gone, not a lack of permission.
 */
async function relayRequest(call: Call, method: NativeScreenRpcMethod, payload: Readonly<Record<string, unknown>>): Promise<unknown> {
  try {
    return await call.context.client.relayRequest(method, payload);
  } catch (error) {
    if (RELEASE_METHODS.has(method) && error instanceof Error && 'code' in error
      && error.code === ProtocolErrorCode.PERMISSION_DENIED) return { ...payload };
    throw error;
  }
}

/**
 * Main asks the renderer to carry the call's signaling, an SFU request or a presentation stop, and waits
 * for the reply. The reply always goes back, with the failure when there was one: Main never waits forever.
 */
export async function answerMainRequest(
  calls: NativeScreenCalls, call: Call, request: NativeScreenRequest,
  stopPresentation: (presentationId: string) => Promise<void>,
): Promise<void> {
  // Replies must run independently of the command awaiting this request.
  try {
    let value: unknown = null;
    if (request.type === 'presentation-stop') {
      await stopPresentation(request.presentationId);
    } else {
      if (!calls.networkCurrent(call)) throw new Error('The original signaling connection is unavailable.');
      if (request.type === 'signal') {
        await calls.sendSignal(call, request.signal);
      } else {
        value = await relayRequest(call, request.method, request.payload);
        if (value === undefined) throw new Error('Native SFU RPC returned no acknowledgement.');
      }
    }
    await call.api.nativeScreenReply({ callId: request.callId, requestId: request.requestId, ok: true, value });
  } catch (error) {
    await call.api.nativeScreenReply({
      callId: request.callId, requestId: request.requestId, ok: false,
      error: messageOf(error).slice(0, 4096) || 'Native screen request failed.',
    });
  }
}
