import type { BotScreen } from '@monky/shared';

/** The page that holds the miniapp; nothing answers at this address, so no request ever leaves for it. */
export const MINIAPP_PAGE_URL = 'https://miniapp.monky.invalid/';

/** A storage value of 4 MB in base64, with room for its envelope. */
const MESSAGE_MAX_LENGTH = 6 * 1024 * 1024;

/** The desktop's sandbox without what a phone has no place for: a second window, or files saved without asking. */
const SANDBOX = 'allow-scripts allow-forms allow-modals allow-pointer-lock allow-presentation';
/**
 * The desktop's policy. It is what keeps the camera and the microphone away: the WebView by itself hands them to
 * any page once Monky holds them for a call.
 */
const ALLOW = "camera 'none'; microphone 'none'; geolocation 'none'; display-capture 'none'; clipboard-read 'none'; clipboard-write 'none'; "
  + "fullscreen *; autoplay *; encrypted-media *; gamepad *; usb 'none'; serial 'none'; hid 'none'";

/** Bytes as text and back; the phone's native base64, or Node's in the tests. */
export interface BytesCodec {
  encode(bytes: Uint8Array): string;
  decode(text: string): Uint8Array;
}

export type MiniappPageMessage = { kind: 'connected' | 'navigated' } | { kind: 'message' | 'handoff'; data: unknown };

/** JSON that can sit inside a script of an HTML page. */
function scriptJson(value: unknown): string {
  return JSON.stringify(value).replace(/</g, '\\u003c').replace(/\u2028/g, '\\u2028').replace(/\u2029/g, '\\u2029');
}

export function miniappPage(options: {
  screen: Pick<BotScreen, 'title'>; document: string; hostPage: string; secret: string; background: string;
}): string {
  const config = scriptJson({
    secret: options.secret, document: options.document, title: options.screen.title,
    sandbox: SANDBOX, allow: ALLOW, maxLength: MESSAGE_MAX_LENGTH,
  });
  return '<!doctype html><html><head><meta charset="utf-8">'
    + '<meta name="viewport" content="width=device-width,initial-scale=1,maximum-scale=1,user-scalable=no,viewport-fit=cover">'
    + `<style>html,body,iframe{margin:0;border:0;width:100%;height:100%;display:block;overflow:hidden;background:${options.background}}</style>`
    + `</head><body><script>(${options.hostPage})(window,${config});</script></body></html>`;
}

/** What the page sent, or null for anything else in the WebView that spoke, the bot's document included. */
export function readMiniappPageMessage(text: string, secret: string, codec: BytesCodec): MiniappPageMessage | null {
  if (text.length > MESSAGE_MAX_LENGTH || !text.startsWith(secret)) return null;
  let message: unknown;
  try {
    message = JSON.parse(text.slice(secret.length));
  } catch {
    return null;
  }
  if (typeof message !== 'object' || message === null || !('kind' in message)) return null;
  if (message.kind === 'connected' || message.kind === 'navigated') return { kind: message.kind };
  if ((message.kind !== 'message' && message.kind !== 'handoff') || !('data' in message)) return null;
  const { kind, data } = message;
  if (!('bytes' in message) || typeof message.bytes !== 'string') return { kind, data };
  if (typeof data !== 'object' || data === null || !('value' in data) || typeof data.value !== 'object' || data.value === null) return null;
  try {
    return { kind, data: { ...data, value: { ...data.value, bytes: new Uint8Array(codec.decode(message.bytes)).buffer } } };
  } catch {
    return null;
  }
}

/** The script that hands one of the app's messages to the page. */
export function miniappPageScript(message: object, codec: BytesCodec): string {
  if ('value' in message && typeof message.value === 'object' && message.value !== null
    && 'bytes' in message.value && message.value.bytes instanceof ArrayBuffer) {
    const { bytes, ...value } = message.value;
    return `window.monkyMiniappReceive(${scriptJson({ data: { ...message, value }, bytes: codec.encode(new Uint8Array(message.value.bytes)) })});true;`;
  }
  return `window.monkyMiniappReceive(${scriptJson({ data: message })});true;`;
}

/**
 * Whether the WebView may go to `url`. The page itself never leaves its address; what the miniapp shows in frames
 * is up to its content policy, but nothing there may hand an address to another app (tel:, intent:, file:).
 */
export function miniappMayLoad(request: { url: string; isTopFrame?: boolean }, platform: string): boolean {
  if (/^(about|blob|data):/i.test(request.url)) return true;
  // Android only asks about the page itself; iOS asks about every frame and says which it is.
  if (platform === 'ios' && request.isTopFrame === false) return /^https?:/i.test(request.url);
  return platform === 'ios' && request.url === MINIAPP_PAGE_URL;
}
