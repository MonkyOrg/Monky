import { createProtocolOffer } from '@monky/shared';
import { ProtocolClient, type ProtocolClientHost } from '@monky/client-core';
import { appEvents } from './EventBus';
import { createActiveProxy } from './activeProxy';
import { emitOutsideRouting, routeSessionEvent } from './sessionRouting';
import { clientLog } from './ClientLogService';
import { t } from '../i18n';
import { runsOnWebKit } from '../utils/browserEngine';
import { settingsStore } from '../stores/settingsStore';
import { connectionStore } from '../stores/connectionStore';
import { localHostedServerKey } from './hostedServerStart';
import { isIpLiteralHost, isLoopbackHost, needsSecureConnection, serverTransports } from '../utils/serverAddress';
import { secureConnectionFailed } from '../utils/secureServer';

export {
  ProtocolRequestError, RequestTimeoutError,
  type ConnectionStatus, type DisconnectCause, type NetworkDisconnectedPayload, type PendingRequest, type ServerShutdownNotice,
} from '@monky/client-core';

const DEVICE_ID_STORAGE_KEY = 'monky_device_id';

function clientProtocolOffer(): ReturnType<typeof createProtocolOffer> {
  const offer = createProtocolOffer('client');
  if (typeof window !== 'undefined' && window.api?.capabilities?.miniappBrowser === false)
    offer.features = offer.features.filter(feature => feature !== 'miniapp-browser-host');
  return offer;
}

/**
 * WebKit 26 (Safari and every iOS browser) leaves a WebSocket to an IP address
 * stuck in CONNECTING without ever sending a TCP SYN, so the web build could
 * not enter servers addressed by IP (#883). A second socket to the same URL,
 * closed right away, releases the first one; being closed before connecting,
 * it sends nothing to the server. Names resolved by DNS and loopback work.
 * https://bugs.webkit.org/show_bug.cgi?id=308073
 * https://developer.apple.com/forums/thread/817697
 */
function needsWebKitIpSocketNudge(host: string): boolean {
  return isIpLiteralHost(host) && !isLoopbackHost(host) && runsOnWebKit();
}

/**
 * Stable id for this installation. It deliberately lives outside the identity
 * file: copying an identity to another machine must still yield two distinct
 * sessions, which is what lets the same person be online twice (#309).
 */
export function getDeviceId(): string {
  try {
    const stored = localStorage.getItem(DEVICE_ID_STORAGE_KEY);
    if (stored) return stored;
    const generated =
      typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
        ? crypto.randomUUID()
        : `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 12)}`;
    localStorage.setItem(DEVICE_ID_STORAGE_KEY, generated);
    return generated;
  } catch {
    return 'default';
  }
}

async function diagnoseConnectionFailure(host: string, port: number): Promise<Error> {
  // On the web every other server is reached over TLS, and the page cannot probe it (#858).
  if (needsSecureConnection(host)) return secureConnectionFailed(host, port);
  // Outside Electron (tests, a page opened without the preload) there is no probe.
  const probe = window.api?.probeServer;
  if (typeof probe !== 'function') return new Error(t('network.genericConnectError'));
  try {
    const result = await probe(host, port);
    switch (result.reason) {
      case 'online':
        return new Error(t('network.notMonkyServer', { host, port }));
      case 'refused':
        return new Error(t('network.portClosed', { host, port }));
      case 'unreachable':
        return new Error(t('network.hostUnreachable', { host, port }));
      case 'timeout':
      default:
        return new Error(t('network.connectionTimeout', { host, port }));
    }
  } catch {
    return new Error(t('network.genericConnectError'));
  }
}

/** The renderer's side of a connection: the desktop or the browser, through `window.api`. */
const rendererHost: ProtocolClientHost = {
  log: clientLog,
  transports: serverTransports,
  serverKeys: {
    expectation: address => connectionStore.serverKeyExpectation(address),
    pinnedElsewhere: (serverKey, address) => connectionStore.isServerKeyPinnedElsewhere(serverKey, address),
    pin: (address, serverKey) => connectionStore.pinServerKey(address, serverKey),
    ownerClaimFor: address => connectionStore.ownerClaimFor(address),
  },
  events: { bus: appEvents, route: routeSessionEvent, outsideRouting: emitOutsideRouting },
  deviceId: getDeviceId,
  protocolOffer: clientProtocolOffer,
  presence: () => ({
    appearOffline: settingsStore.appearOffline || undefined,
    brb: (!settingsStore.appearOffline && settingsStore.brb) || undefined,
    voiceAttentionOff: !settingsStore.voiceAttentionEnabled || undefined,
    customStatus: (!settingsStore.appearOffline && !settingsStore.brb && settingsStore.customStatusActive
      && settingsStore.customStatus) || undefined,
  }),
  isGuestKey: publicKey => publicKey === connectionStore.publicKey && connectionStore.guest,
  localServerKey: localHostedServerKey,
  signChallenge: (nonce, binding) => window.api.signChallenge(nonce, binding),
  diagnoseFailure: diagnoseConnectionFailure,
  createSocket: url => new WebSocket(url),
  needsSocketNudge: needsWebKitIpSocketNudge,
  onOnline: listener => {
    if (typeof window === 'undefined') return () => {};
    const target = window;
    target.addEventListener('online', listener);
    return () => target.removeEventListener('online', listener);
  },
  // Desktop and browser timers keep running, only slower, while the window is hidden.
  onResume: () => () => {},
};

export class NetworkClient extends ProtocolClient {
  constructor() {
    super(rendererHost);
  }
}

export function createNetworkClient(): NetworkClient {
  return new NetworkClient();
}

let activeNetworkClient = createNetworkClient();

export function setActiveNetworkClient(client: NetworkClient): void {
  activeNetworkClient = client;
}

export function getActiveNetworkClient(): NetworkClient {
  return activeNetworkClient;
}

export const networkClient = createActiveProxy<NetworkClient>(() => activeNetworkClient);
