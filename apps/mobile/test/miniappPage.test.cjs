const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { test } = require('node:test');
const vm = require('node:vm');
const page = require('../src/app/miniapps/page.ts');
const { MINIAPP_HOST_PAGE } = require('../src/app/miniapps/bridge.generated.ts');

const SECRET = 'a-secret-of-this-view';
const codec = {
  encode: bytes => Buffer.from(bytes).toString('base64'),
  decode: text => new Uint8Array(Buffer.from(text, 'base64')),
};
const read = text => page.readMiniappPageMessage(text, SECRET, codec);
const tick = () => new Promise(resolve => setImmediate(resolve));

/** The host page as the WebView would run it, with just the pieces of a browser it touches. */
function openPage() {
  const sent = [];
  const listeners = {};
  const frame = {
    attributes: {}, appended: false,
    setAttribute(name, value) { this.attributes[name] = value; },
    addEventListener(_name, listener) { this.load = listener; },
    contentWindow: { postMessage(message, _origin, [port]) { this.received = message; this.port = port; } },
  };
  const window = {
    MessageChannel, btoa, atob,
    ReactNativeWebView: { postMessage: text => sent.push(text) },
    addEventListener: (name, listener) => { listeners[name] = listener; },
    document: { createElement: () => frame, body: { append: () => { frame.appended = frame.srcdoc !== undefined; } } },
  };
  const html = page.miniappPage({
    screen: { title: 'Xadrez </script>' }, document: '<p></script><script>alert(1)</script>', hostPage: MINIAPP_HOST_PAGE, secret: SECRET, background: '#000',
  });
  const script = html.slice(html.indexOf('<script>') + 8, html.lastIndexOf('</script>'));
  vm.runInThisContext(`(window => { ${script} })`)(window);
  return { html, sent, frame, window, windowMessage: event => listeners.message(event) };
}

test('the generated bridge is the one the desktop runs', async () => {
  const { BRIDGE_FILE, bridgeModule } = await import('../scripts/buildMiniappBridge.mjs');
  assert.equal(readFileSync(BRIDGE_FILE, 'utf8').replace(/\r\n/g, '\n'), bridgeModule(), 'run node apps/mobile/scripts/buildMiniappBridge.mjs');
});

test('the document runs in an opaque frame without devices, windows or downloads', () => {
  const { html, frame } = openPage();
  assert.equal(html.split('</script>').length, 2, 'the document cannot close the page script');
  assert.equal(frame.srcdoc, '<p></script><script>alert(1)</script>');
  assert.equal(frame.appended, true, 'the document is set before the frame enters the page');
  assert.doesNotMatch(frame.attributes.sandbox, /same-origin|popups|downloads|top-navigation/);
  for (const feature of ['camera', 'microphone', 'geolocation', 'display-capture', 'clipboard-read']) {
    assert.match(frame.attributes.allow, new RegExp(`${feature} 'none'`));
  }
});

test('the bridge opens on the first load and is cut when the document goes elsewhere', async () => {
  const { sent, frame, window } = openPage();
  frame.load();
  assert.equal(frame.contentWindow.received, 'monky-screen-connect');
  assert.deepEqual(read(sent.shift()), { kind: 'connected' });
  const { port } = frame.contentWindow;
  const received = [];
  port.on('message', data => received.push(data));

  port.postMessage({ type: 'action', action: 'move' });
  port.postMessage('not an object');
  const cycle = { type: 'action' };
  cycle.self = cycle;
  port.postMessage(cycle);
  await tick(); await tick();
  assert.deepEqual(sent.splice(0).map(read), [{ kind: 'message', data: { type: 'action', action: 'move' } }]);

  frame.load();
  assert.deepEqual(read(sent.shift()), { kind: 'navigated' });
  window.monkyMiniappReceive({ data: { type: 'state' } });
  await tick();
  assert.deepEqual(received, []);
  port.close();
});

test('bytes cross both ways as an ArrayBuffer', async () => {
  const { sent, frame, window } = openPage();
  frame.load();
  sent.length = 0;
  const { port } = frame.contentWindow;
  const bytes = new Uint8Array(20_000).map((_, at) => at % 256);
  port.postMessage({ type: 'storage', id: 1, value: { kind: 'bytes', bytes: bytes.slice().buffer } });
  await tick(); await tick();
  const { data } = read(sent.shift());
  assert.equal(data.id, 1);
  assert.ok(data.value.bytes instanceof ArrayBuffer);
  assert.deepEqual(new Uint8Array(data.value.bytes), bytes);

  const answer = new Promise(resolve => port.once('message', resolve));
  vm.runInThisContext(`(window => { ${page.miniappPageScript({ type: 'storage', id: 1, value: { kind: 'bytes', bytes: bytes.slice().buffer } }, codec)} })`)(window);
  const result = await answer;
  assert.deepEqual(new Uint8Array(result.value.bytes), bytes);
  assert.equal(result.value.kind, 'bytes');
  port.close();
});

test('only the frame hands the closing over, and only the page is believed', () => {
  const { sent, frame, windowMessage } = openPage();
  windowMessage({ source: {}, data: { type: 'monky-screen-handoff', id: 1 } });
  assert.equal(sent.length, 0);
  windowMessage({ source: frame.contentWindow, data: { type: 'monky-screen-handoff', id: 1 } });
  assert.deepEqual(read(sent[0]), { kind: 'handoff', data: { type: 'monky-screen-handoff', id: 1 } });

  assert.equal(read(JSON.stringify({ kind: 'connected' })), null, 'the bot document speaking straight to the app');
  assert.equal(read(`another-secret${JSON.stringify({ kind: 'connected' })}`), null);
  assert.equal(read(`${SECRET}{`), null);
  assert.equal(read(`${SECRET}${JSON.stringify({ kind: 'eval', data: {} })}`), null);
  assert.equal(read(`${SECRET}${JSON.stringify({ kind: 'message', data: {}, bytes: 'AA==' })}`), null);
});

test('the page never leaves its address nor opens other apps', () => {
  const may = (url, isTopFrame, platform) => page.miniappMayLoad({ url, isTopFrame }, platform);
  for (const url of ['https://evil.example/', 'http://evil.example/', 'tel:123', 'intent://x#Intent;end', 'file:///data/x', 'javascript:1']) {
    assert.equal(may(url, undefined, 'android'), false, url);
    assert.equal(may(url, true, 'ios'), false, url);
  }
  assert.equal(may(page.MINIAPP_PAGE_URL, true, 'ios'), true);
  assert.equal(may('https://game.example/', false, 'ios'), true, 'a frame inside the miniapp');
  assert.equal(may('tel:123', false, 'ios'), false);
  assert.equal(may('about:srcdoc', false, 'ios'), true);
  assert.equal(may('about:blank', undefined, 'android'), true);
});
