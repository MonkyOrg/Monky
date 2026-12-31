import type { MiniappControl, MiniappHandOff, MiniappSeed, MiniappUpdate } from '@monky/client-core';
import type { BotScreenBeforeCloseReason, BotScreenBridge, BotScreenCloseReason, BotScreenJson } from '@monky/shared';
import type { installMiniappStorage } from './botScreenStorage';
import type { installMiniappVolume } from './botScreenVolume';

type BeforeCloseHandler = Parameters<BotScreenBridge['onBeforeClose']>[0];
type CloseHandler = Parameters<BotScreenBridge['onClose']>[0];
type VisibilityHandler = Parameters<BotScreenBridge['onVisibilityChange']>[0];

/**
 * `window.monkyScreen` inside the miniapp. Self-contained because its source executes in a separate, unprivileged
 * origin; only `import type` here, since phones serialize it from this file (`apps/mobile/scripts/buildMiniappBridge.mjs`).
 */
export function screenBootstrap(seed: MiniappSeed, installVolume: typeof installMiniappVolume, installStorage: typeof installMiniappStorage): void {
  let setVolume: ((volume: number) => void) | null = null;
  try { setVolume = installVolume(window, seed.volume); }
  catch (error: unknown) { console.warn('[Monky] The miniapp volume control is unavailable.', error); }
  // Captured before the bot's scripts run: they can replace `window.parent`, not this reference.
  const host = parent;
  const storage = installStorage(seed.storageBytes);
  let state = seed.state;
  let revision = seed.revision;
  let port: MessagePort | null = null;
  const listeners = new Set<(state: BotScreenJson, revision: number) => void>();
  const beforeCloseHandlers = new Set<BeforeCloseHandler>();
  const closeHandlers = new Set<CloseHandler>();
  const visibilityHandlers = new Set<VisibilityHandler>();
  // The parent knows whether the view is on stage; the page knows whether it is shown at all.
  let shown = seed.visible;
  const isVisible = (): boolean => shown && document.visibilityState === 'visible';
  let visible = isVisible();
  // The parent only waits for the hooks it was told about.
  let announced = 'false,false';
  let closing = false;
  let locale = seed.viewer.locale;
  const viewer = Object.freeze({ id: seed.viewer.id, nickname: seed.viewer.nickname, get locale() { return locale; } });
  let start = 0;
  let sent = 0;
  const announce = (): void => {
    const beforeClose = beforeCloseHandlers.size > 0;
    const close = closeHandlers.size > 0;
    if (!port || closing || `${beforeClose},${close}` === announced) return;
    announced = `${beforeClose},${close}`;
    port.postMessage({ type: 'hooks', beforeClose, close } satisfies MiniappControl);
  };
  // A closing view is already hidden: onClose says so, so visibility goes quiet.
  const reportVisibility = (): void => {
    const next = isVisible();
    if (closing || next === visible) return;
    visible = next;
    for (const handler of [...visibilityHandlers]) {
      try { handler(next); } catch (error: unknown) { console.error(error); }
    }
  };
  document.addEventListener('visibilitychange', reportVisibility);
  const runBeforeClose = async (id: string, reason: BotScreenBeforeCloseReason): Promise<void> => {
    if (closing) return;
    // Acknowledge first: the parent tells a stuck document from one asking its person something.
    port?.postMessage({ type: 'beforeCloseAck', id } satisfies MiniappControl);
    const event = Object.freeze({ reason });
    let proceed = true;
    for (const handler of [...beforeCloseHandlers]) {
      try {
        if (await handler(event) === false) {
          proceed = false;
          break;
        }
      } catch (error: unknown) { console.error(error); }
    }
    if (closing) return;
    port?.postMessage({ type: 'beforeCloseResult', id, proceed } satisfies MiniappControl);
    // Downloads started while answering (e.g. "Save") must reach the browser before the parent
    // discards this document; the port alone does not order them.
    if (proceed) host.postMessage({ type: 'monky-screen-handoff', id } satisfies MiniappHandOff, '*');
  };
  const runClose = (reason: BotScreenCloseReason): void => {
    if (closing) return;
    closing = true;
    // The view is already hidden from its person; it must not be heard either.
    setVolume?.(0);
    const event = Object.freeze({ reason });
    void Promise.allSettled([...closeHandlers].map(async (handler) => { await handler(event); })).then((results) => {
      for (const result of results) if (result.status === 'rejected') console.error(result.reason);
      port?.postMessage({ type: 'closed' } satisfies MiniappControl);
    });
  };
  const api: BotScreenBridge = Object.freeze({
    viewer,
    storage: storage.api,
    onState(callback: (state: BotScreenJson, revision: number) => void): () => void {
      if (typeof callback !== 'function') throw new TypeError('Expected a state callback.');
      listeners.add(callback);
      callback(structuredClone(state), revision);
      return () => { listeners.delete(callback); };
    },
    sendAction(action: string, payload: BotScreenJson): boolean {
      if (!port || closing || typeof action !== 'string' || !/^[a-zA-Z][a-zA-Z0-9_.:-]{0,63}$/.test(action)) return false;
      const now = Date.now();
      if (now - start >= 1000) { start = now; sent = 0; }
      if (++sent > 8) return false;
      try {
        const pending = [{ value: payload, depth: 0 }];
        let nodes = 0;
        while (pending.length) {
          const entry = pending.pop()!;
          if (++nodes > 8192 || entry.depth > seed.depth) return false;
          if (entry.value !== null && typeof entry.value === 'object') {
            for (const value of Object.values(entry.value)) pending.push({ value, depth: entry.depth + 1 });
          }
        }
        const json = JSON.stringify(payload);
        if (typeof json !== 'string' || json.length > seed.actionBytes || new TextEncoder().encode(json).byteLength > seed.actionBytes) return false;
        port.postMessage({ action, payload: JSON.parse(json), revision });
        return true;
      } catch { return false; }
    },
    onBeforeClose(handler: BeforeCloseHandler): () => void {
      if (typeof handler !== 'function') throw new TypeError('Expected a before-close handler.');
      beforeCloseHandlers.add(handler);
      announce();
      return () => {
        beforeCloseHandlers.delete(handler);
        announce();
      };
    },
    onClose(handler: CloseHandler): () => void {
      if (typeof handler !== 'function') throw new TypeError('Expected a close handler.');
      closeHandlers.add(handler);
      announce();
      return () => {
        closeHandlers.delete(handler);
        announce();
      };
    },
    onVisibilityChange(handler: VisibilityHandler): () => void {
      if (typeof handler !== 'function') throw new TypeError('Expected a visibility handler.');
      visibilityHandlers.add(handler);
      // At once, like onState: a miniapp opened off screen can start paused.
      if (!closing) handler(visible);
      return () => { visibilityHandlers.delete(handler); };
    },
  });
  Object.defineProperty(window, 'monkyScreen', { value: api, writable: false, configurable: false });
  const connect = (event: MessageEvent<unknown>): void => {
    if (event.source !== host || event.data !== 'monky-screen-connect' || event.ports.length !== 1 || port) return;
    port = event.ports[0]!;
    storage.attach(port);
    window.removeEventListener('message', connect);
    port.onmessage = (event: MessageEvent<MiniappUpdate>) => {
      // Before the closing check: onClose handlers save through these replies.
      if (storage.receive(event.data) || event.data.type === 'storage-status') return;
      if (event.data.type === 'beforeClose') {
        void runBeforeClose(event.data.id, event.data.reason);
        return;
      }
      if (event.data.type === 'close') {
        runClose(event.data.reason);
        return;
      }
      // A closing view stays muted and receives nothing else.
      if (closing) return;
      if (event.data.type === 'volume') {
        setVolume?.(event.data.volume);
        return;
      }
      if (event.data.type === 'visibility') {
        shown = event.data.visible;
        reportVisibility();
        return;
      }
      if (event.data.type === 'locale') {
        if (locale === event.data.locale) return;
        locale = event.data.locale;
      }
      else {
        state = event.data.state;
        revision = event.data.revision;
      }
      for (const callback of listeners) {
        try { callback(structuredClone(state), revision); } catch (error: unknown) { console.error(error); }
      }
    };
    port.start();
    for (const callback of listeners) {
      try { callback(structuredClone(state), revision); } catch (error: unknown) { console.error(error); }
    }
    // Hooks are usually registered while the document loads, before the port arrives.
    announce();
  };
  window.addEventListener('message', connect);
}
