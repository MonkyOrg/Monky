import {
  MessageType, nativeScreenProducerSchema, nativeScreenSignalAckSchema, nativeScreenSignalSchema,
  type BotScreen, type NativeScreenRpcMethod, type NativeScreenSignalPayload, type NativeScreenSource,
} from '@monky/shared';
import { BrowserScreenSubscription, screenCallConfig } from '@monky/client-core';
import { mobileLog } from '../../platform/log';
import { MAIN_UNDER_BASELINE } from '../call/screenWatches';
import type { MiniappBroadcast, MiniappBroadcastEvents, MiniappRoom } from './Miniapps';

interface Watch {
  readonly instanceId: string;
  readonly mode: 'p2p' | 'sfu';
  readonly subscription: BrowserScreenSubscription;
  track: MediaStreamTrack | null;
}

/**
 * Watches the site someone opened as a browser miniapp: the pixels its computer sends, with no address bar and no
 * control. It is the same subscription as a shared screen, but not one of the room's shares, so it runs apart from them.
 */
export function watchMiniappBrowser(
  room: MiniappRoom, screen: Extract<BotScreen, { kind: 'browser' }>, events: MiniappBroadcastEvents,
): MiniappBroadcast {
  const { session, channelId, sessionId } = room;
  const publisherSessionId = screen.hostSessionId;
  let watch: Watch | null = null;
  let closed = false;

  const warn = (message: string, error: unknown) => mobileLog.warn('VIDEO', message, {
    screenId: screen.id, error: error instanceof Error ? error.message : String(error),
  });

  const retire = (notify: boolean) => {
    const current = watch;
    if (!current) return;
    watch = null;
    current.track?.stop();
    events.onStream(null);
    current.subscription.close(notify).catch(error => warn('The miniapp browser did not close cleanly', error));
  };

  const stop = (error: unknown, notify: boolean) => {
    if (closed) return;
    retire(notify);
    events.onStopped(error);
  };

  const start = (source: NativeScreenSource, mode: 'p2p' | 'sfu') => {
    const current = () => !closed && watch?.subscription === subscription;
    const failed = (error: unknown) => { if (current()) stop(error, true); };
    const subscription: BrowserScreenSubscription = new BrowserScreenSubscription({
      call: screenCallConfig({ callId: crypto.randomUUID(), sessionId, channelId, mode, iceServers: session.iceServers ?? [] }),
      publisherSessionId, source, quality: 'source', muted: true, mainUnderBaseline: MAIN_UNDER_BASELINE,
      decodes: async () => true,
      send: async (signal: NativeScreenSignalPayload) => {
        const ack = nativeScreenSignalAckSchema.parse(await session.client.sendRequest<unknown>(MessageType.NATIVE_SCREEN_SIGNAL, signal));
        if (ack.subscriptionId !== signal.subscriptionId) throw new Error('Screen signaling acknowledged another subscription.');
      },
      rpc: async <T,>(method: NativeScreenRpcMethod, payload: Record<string, unknown>) => {
        const answer = await session.client.relayRequest<T>(method, payload);
        if (answer === undefined) throw new Error(`The server did not answer ${method}.`);
        return answer;
      },
      onTrack: track => {
        if (!current() || !watch) return track.stop();
        if (track.kind !== 'video') {
          track.stop();
          return failed(new Error('A miniapp browser only sends video.'));
        }
        watch.track = track;
        events.onStream(new MediaStream([track]));
        subscription.playing();
      },
      onCaptureMode: () => {},
      onUnavailable: reason => {
        // Whoever hosts it closed it; its removal from the room may still be on the way.
        if (current()) stop(reason === 'source-unavailable' ? null : new Error(`Miniapp browser unavailable: ${reason}`), false);
      },
      onError: error => warn('The miniapp browser failed', error),
    });
    watch = { instanceId: source.instanceId, mode, subscription, track: null };
    subscription.start().catch(failed);
  };

  const stops = [
    session.events.on(`message.${MessageType.NATIVE_SCREEN_SIGNAL}`, (payload: unknown) => {
      const parsed = nativeScreenSignalSchema.safeParse(payload);
      const current = watch;
      if (!current || !parsed.success || parsed.data.channelId !== channelId || parsed.data.targetSessionId !== sessionId
        || parsed.data.publisherSessionId !== publisherSessionId || parsed.data.subscriptionId !== current.subscription.subscriptionId) return;
      current.subscription.receive(parsed.data).catch(error => { if (watch === current) stop(error, true); });
    }),
    session.events.on(`message.${MessageType.SFU_NEW_PRODUCER}`, (payload: unknown) => {
      const parsed = nativeScreenProducerSchema.safeParse(payload);
      const current = watch;
      if (!current || !parsed.success || parsed.data.channelId !== channelId) return;
      current.subscription.addProducer(parsed.data).catch(error => { if (watch === current) stop(error, true); });
    }),
    session.events.on(`message.${MessageType.SFU_PRODUCER_CLOSED}`, payload => {
      const current = watch;
      if (!current || payload.channelId !== channelId) return;
      current.subscription.removeProducer(payload.producerId).catch(error => { if (watch === current) stop(error, true); });
    }),
  ];

  return {
    sync(source, mode) {
      if (closed) return;
      if (watch && (!source || !mode || watch.instanceId !== source.instanceId || watch.mode !== mode)) retire(mode !== null);
      if (!watch && source && mode) start(source, mode);
    },
    close() {
      if (closed) return;
      closed = true;
      stops.forEach(off => off());
      retire(true);
    },
  };
}
