/**
 * The page that holds a miniapp inside the phone's WebView, in place of the desktop's own window: the bot's
 * document runs in an iframe of an opaque origin, and only this page talks to the app. Serialized into the page
 * by `buildMiniappBridge.mjs`, so it must stay self-contained: no imports or module-level references.
 *
 * The WebView offers its native channel to every frame, the bot's included. What tells this page apart is
 * `config.secret`, new for each view and out of the iframe's reach: the app ignores a message without it.
 */
export function miniappHostPage(scope, config) {
  const { document } = scope;
  let port = null;
  let loaded = false;

  const encode = buffer => {
    const bytes = new Uint8Array(buffer);
    let binary = '';
    for (let at = 0; at < bytes.length; at += 8192) binary += String.fromCharCode(...bytes.subarray(at, at + 8192));
    return scope.btoa(binary);
  };
  const decode = text => Uint8Array.from(scope.atob(text), char => char.charCodeAt(0)).buffer;

  const send = message => {
    let text;
    // The document may post anything a structured clone carries, cycles included; only JSON goes on.
    try { text = config.secret + JSON.stringify(message); } catch { return; }
    if (text.length <= config.maxLength) scope.ReactNativeWebView.postMessage(text);
  };
  const forward = data => {
    if (typeof data !== 'object' || data === null) return;
    // Bytes only travel as the value of a storage request.
    if (typeof data.value === 'object' && data.value !== null && data.value.bytes instanceof ArrayBuffer) {
      const { bytes, ...value } = data.value;
      send({ kind: 'message', data: { ...data, value }, bytes: encode(bytes) });
    } else send({ kind: 'message', data });
  };

  scope.monkyMiniappReceive = message => {
    if (!port) return;
    const { data, bytes } = message;
    if (typeof bytes !== 'string') return port.postMessage(data);
    const buffer = decode(bytes);
    port.postMessage({ ...data, value: { ...data.value, bytes: buffer } }, [buffer]);
  };

  const frame = document.createElement('iframe');
  frame.title = config.title;
  frame.setAttribute('sandbox', config.sandbox);
  frame.setAttribute('allow', config.allow);
  frame.setAttribute('referrerpolicy', 'no-referrer');
  frame.addEventListener('load', () => {
    if (loaded) {
      // The document went elsewhere: the new page never gets the bridge.
      port?.close();
      port = null;
      send({ kind: 'navigated' });
      return;
    }
    loaded = true;
    const channel = new scope.MessageChannel();
    port = channel.port1;
    port.onmessage = event => forward(event.data);
    frame.contentWindow.postMessage('monky-screen-connect', '*', [channel.port2]);
    send({ kind: 'connected' });
  });
  scope.addEventListener('message', event => {
    if (event.source === frame.contentWindow) send({ kind: 'handoff', data: event.data });
  });
  // Before it enters the page, so the document is the frame's first and only load.
  frame.srcdoc = config.document;
  document.body.append(frame);
}
