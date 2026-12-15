import { nativeScreenIceServersSchema, type NativeScreenCall } from '@monky/shared';

export interface ScreenCallIceServer {
  urls: string | readonly string[];
  username?: string;
  credential?: string;
}

/**
 * The call a screen Watch or publication runs in. Screens take at most four URLs per ICE
 * server, so a relay that lists more is split into several with the same credentials.
 */
export function screenCallConfig(call: {
  callId: string; sessionId: string; channelId: string; mode: 'p2p' | 'sfu'; iceServers: readonly ScreenCallIceServer[];
}): NativeScreenCall {
  return {
    callId: call.callId, sessionId: call.sessionId, channelId: call.channelId, mode: call.mode,
    iceServers: nativeScreenIceServersSchema.parse(call.iceServers.flatMap(server => {
      const urls = typeof server.urls === 'string' ? [server.urls] : [...server.urls];
      if (!urls.length) throw new Error('An ICE server must contain at least one URL.');
      return Array.from({ length: Math.ceil(urls.length / 4) }, (_, index) => ({
        urls: urls.slice(index * 4, index * 4 + 4),
        ...(server.username === undefined ? {} : { username: server.username }),
        ...(server.credential === undefined ? {} : { credential: server.credential }),
      }));
    })),
  };
}
