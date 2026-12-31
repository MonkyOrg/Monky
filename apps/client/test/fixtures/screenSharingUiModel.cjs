'use strict';

// Device-free DOM/event model. Real layout and pixel checks remain in the
// Electron smokes; this fixture exercises production UI logic and markup.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { setMaxListeners } = require('node:events');
const ts = require('typescript');
const shared = require('@monky/shared');
const MONITOR_SOURCE_ID = `native-monitor:${'1'.repeat(64)}`;

const renderer = path.resolve(__dirname, '..', '..', 'src', 'renderer');
// The app's notices (toasts and dialogs it shows on its own) live in one module.
const noticesModule = path.join(renderer, 'core', 'userNotices.ts');
const compiled = new Map();
function appEventHandlerSource(eventName) {
  const filename = noticesModule;
  const cacheKey = `${filename}:${eventName}`;
  if (!compiled.has(cacheKey)) {
    const source = ts.createSourceFile(filename, fs.readFileSync(filename, 'utf8'), ts.ScriptTarget.ES2022, true);
    const handlers = [];
    const visit = node => {
      if (ts.isCallExpression(node) && node.expression.getText(source) === 'appEvents.on'
        && ts.isStringLiteral(node.arguments[0]) && node.arguments[0].text === eventName) {
        handlers.push(node.arguments[1]);
      }
      ts.forEachChild(node, visit);
    };
    visit(source);
    assert.equal(handlers.length, 1, `Exercise the actual unique ${eventName} UI handler without bootstrapping the app`);
    compiled.set(cacheKey, ts.transpileModule(`exports.notify = ${handlers[0].getText(source)};`, {
      fileName: filename, compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS },
    }).outputText);
  }
  return compiled.get(cacheKey);
}

function appEventHandler(eventName, globals) {
  const exports = {};
  vm.runInNewContext(appEventHandlerSource(eventName), { exports, ...globals }, { filename: noticesModule });
  return exports.notify;
}

const decode = text => text.replace(/&(?:amp|lt|gt|quot|#039);/g, entity => ({
  '&amp;': '&', '&lt;': '<', '&gt;': '>', '&quot;': '"', '&#039;': "'",
})[entity]);
const dataName = key => `data-${key.replace(/[A-Z]/g, value => `-${value.toLowerCase()}`)}`;
const deferred = () => {
  let resolve, reject;
  const promise = new Promise((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
};
const flush = async () => { for (let turn = 0; turn < 200; turn++) await Promise.resolve(); };

class ModelElement {
  constructor(document, tag = 'div') {
    this.ownerDocument = document;
    this.tagName = tag.toUpperCase();
    this.attributes = new Map();
    this.children = [];
    this.listeners = new Map();
    this.parentElement = null;
    this.style = {};
    this.scrollTop = 0;
    this.scrollHeight = 2000;
    this.clientHeight = 400;
    this.clientTop = 0;
    this.top = 0;
    this.checked = false;
    this.dataset = new Proxy({}, {
      get: (_, key) => this.getAttribute(dataName(key)) ?? undefined,
      set: (_, key, value) => { this.setAttribute(dataName(key), String(value)); return true; },
      deleteProperty: (_, key) => { this.removeAttribute(dataName(key)); return true; },
    });
    this.classList = {
      contains: name => this.className.split(/\s+/).includes(name),
      add: (...names) => { this.className = [...new Set([...this.className.split(/\s+/).filter(Boolean), ...names])].join(' '); },
      remove: (...names) => { this.className = this.className.split(/\s+/).filter(name => !names.includes(name)).join(' '); },
      toggle: (name, force) => {
        const selected = force ?? !this.classList.contains(name);
        this.classList[selected ? 'add' : 'remove'](name);
        return selected;
      },
    };
  }
  get id() { return this.getAttribute('id') ?? ''; }
  set id(value) { this.setAttribute('id', value); }
  get className() { return this.getAttribute('class') ?? ''; }
  set className(value) { this.setAttribute('class', value); }
  get disabled() { return this.hasAttribute('disabled'); }
  set disabled(value) { if (value) this.setAttribute('disabled', ''); else this.removeAttribute('disabled'); }
  get hidden() { return this.hasAttribute('hidden'); }
  set hidden(value) { if (value) this.setAttribute('hidden', ''); else this.removeAttribute('hidden'); }
  get inert() { return this.hasAttribute('inert'); }
  set inert(value) { if (value) this.setAttribute('inert', ''); else this.removeAttribute('inert'); }
  get tabIndex() { return Number(this.getAttribute('tabindex') ?? 0); }
  set tabIndex(value) { this.setAttribute('tabindex', String(value)); }
  get title() { return this.getAttribute('title') ?? ''; }
  set title(value) { this.setAttribute('title', value); }
  get type() { return this.getAttribute('type') ?? ''; }
  set type(value) { this.setAttribute('type', value); }
  get isConnected() { return this === this.ownerDocument.body || !!this.parentElement?.isConnected; }
  get value() {
    if (this.tagName !== 'SELECT') return this.currentValue ?? this.getAttribute('value') ?? '';
    const options = this.querySelectorAll('option');
    if (this.currentValue !== undefined) return options.some(option => option.value === this.currentValue) ? this.currentValue : '';
    return (options.find(option => option.hasAttribute('selected')) ?? options.find(option => !option.disabled))?.value ?? '';
  }
  set value(value) { this.currentValue = String(value); }
  get valueAsNumber() { return this.value === '' ? NaN : Number(this.value); }
  get innerHTML() {
    const escape = value => String(value).replace(/[&<>"]/g, char => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[char]);
    return this.markup ?? this.children.map(child => {
      if (typeof child === 'string') return escape(child);
      const tag = child.tagName.toLowerCase();
      const attributes = [...child.attributes].map(([name, value]) => ` ${name}="${escape(value)}"`).join('');
      return `<${tag}${attributes}>` + (['input', 'img', 'br', 'hr', 'meta', 'link'].includes(tag) ? '' : `${child.innerHTML}</${tag}>`);
    }).join('');
  }
  set innerHTML(value) {
    this.markup = value;
    this.replaceChildren();
    const stack = [this];
    for (const token of value.match(/<!--[\s\S]*?-->|<\/?[^>]+>|[^<]+/g) ?? []) {
      if (token.startsWith('<!--')) continue;
      if (token.startsWith('</')) {
        const closed = stack.pop();
        assert.equal(closed.tagName.toLowerCase(), token.slice(2, -1).trim(), 'Model input must use balanced HTML');
      } else if (token.startsWith('<')) {
        const [, tag, rest] = /^<([\w-]+)([\s\S]*?)\/?>$/.exec(token) ?? [];
        assert.ok(tag, `Unsupported model markup: ${token}`);
        const element = this.ownerDocument.createElement(tag);
        for (const [, name, quoted, single, bare] of rest.matchAll(/([^\s=/]+)(?:="([^"]*)"|='([^']*)'|=([^\s>]+))?/g)) {
          element.setAttribute(name, decode(quoted ?? single ?? bare ?? ''));
        }
        stack.at(-1).appendChild(element);
        if (!['input', 'img', 'br', 'hr', 'meta', 'link'].includes(tag) && !token.endsWith('/>')) stack.push(element);
      } else stack.at(-1).children.push(decode(token));
    }
    assert.equal(stack.length, 1, 'Model input must close its elements');
  }
  get textContent() { return this.children.map(child => typeof child === 'string' ? child : child.textContent).join(''); }
  set textContent(value) { this.replaceChildren(String(value)); }
  setAttribute(name, value) {
    this.attributes.set(name, String(value));
    if (name === 'checked') this.checked = true;
    if (name === 'style') {
      for (const part of value.split(';')) {
        const separator = part.indexOf(':');
        if (separator !== -1) this.style[part.slice(0, separator).trim()] = part.slice(separator + 1).trim();
      }
    }
  }
  getAttribute(name) { return this.attributes.get(name) ?? null; }
  hasAttribute(name) { return this.attributes.has(name); }
  removeAttribute(name) { this.attributes.delete(name); }
  toggleAttribute(name, force = !this.hasAttribute(name)) {
    if (force) this.setAttribute(name, ''); else this.removeAttribute(name);
    return force;
  }
  appendChild(child) {
    child.remove();
    this.children.push(child);
    child.parentElement = this;
    return child;
  }
  append(...children) { for (const child of children) this.appendChild(child); }
  prepend(...children) {
    for (const child of [...children].reverse()) {
      child.remove();
      this.children.unshift(child);
      child.parentElement = this;
    }
  }
  replaceChildren(...children) {
    for (const child of this.children) if (typeof child !== 'string') child.parentElement = null;
    this.children = [];
    for (const child of children) {
      if (typeof child === 'string') this.children.push(child);
      else this.appendChild(child);
    }
  }
  after(element) {
    const parent = this.parentElement;
    element.remove();
    parent.children.splice(parent.children.indexOf(this) + 1, 0, element);
    element.parentElement = parent;
  }
  remove() {
    if (this.parentElement) this.parentElement.children = this.parentElement.children.filter(child => child !== this);
    this.parentElement = null;
  }
  contains(element) { return element === this || this.children.some(child => typeof child !== 'string' && child.contains(element)); }
  matches(selector) {
    // Of the pseudo-classes, only the disabled state is modeled.
    if (selector.includes(':not(:disabled)') && this.disabled) return false;
    if (/(^|[^(]):disabled/.test(selector) && !this.disabled) return false;
    selector = selector.replace(/:not\(:disabled\)|:disabled/g, '');
    const tag = /^[\w-]+/.exec(selector)?.[0];
    if (tag && tag.toUpperCase() !== this.tagName) return false;
    const rest = selector.replace(/^[\w-]+/, '');
    for (const [, id, className, attribute, value] of rest.matchAll(/#([\w-]+)|\.([\w-]+)|\[([\w-]+)(?:="([^"]*)")?\]/g)) {
      if (id && this.id !== id || className && !this.classList.contains(className)) return false;
      if (attribute && (value === undefined ? !this.hasAttribute(attribute) : this.getAttribute(attribute) !== value)) return false;
    }
    return true;
  }
  querySelectorAll(selector) {
    const selectors = selector.split(',').map(value => value.trim());
    const result = [];
    const visit = node => {
      for (const child of node.children) {
        if (typeof child === 'string') continue;
        if (selectors.some(value => {
          const pieces = value.match(/(?:\[[^\]]*\]|[^\s])+/g);
          if (!child.matches(pieces.pop())) return false;
          let parent = child.parentElement;
          while (pieces.length && parent) {
            if (parent.matches(pieces.at(-1))) pieces.pop();
            parent = parent.parentElement;
          }
          return pieces.length === 0;
        })) result.push(child);
        visit(child);
      }
    };
    visit(this);
    return result;
  }
  querySelector(selector) { return this.querySelectorAll(selector)[0] ?? null; }
  closest(selector) { return this.matches(selector) ? this : this.parentElement?.closest(selector) ?? null; }
  addEventListener(type, callback, options = {}) {
    if (options.signal?.aborted) return;
    const listeners = this.listeners.get(type) ?? new Set();
    listeners.add(callback);
    this.listeners.set(type, listeners);
    options.signal?.addEventListener('abort', () => this.removeEventListener(type, callback), { once: true });
  }
  removeEventListener(type, callback) { this.listeners.get(type)?.delete(callback); }
  dispatchEvent(event) {
    Object.defineProperty(event, 'target', { configurable: true, value: this });
    // Document listeners see events of connected elements: capture ones first, bubbling ones last.
    const document = this.isConnected ? this.ownerDocument : null;
    document?.dispatchToDocument?.(event, true);
    let current = this;
    while (current) {
      Object.defineProperty(event, 'currentTarget', { configurable: true, value: current });
      for (const listener of [...(current.listeners.get(event.type) ?? [])]) listener(event);
      current = event.bubbles && !event.cancelBubble ? current.parentElement : null;
    }
    if (event.bubbles && !event.cancelBubble) document?.dispatchToDocument?.(event, false);
    return !event.defaultPrevented;
  }
  click() { if (!this.disabled && !this.closest('[inert]')) this.dispatchEvent(new Event('click', { bubbles: true, cancelable: true })); }
  focus() { if (!this.disabled && !this.closest('[inert]')) this.ownerDocument.activeElement = this; }
  checkVisibility() { return !this.hidden && this.style.display !== 'none' && (!this.parentElement || this.parentElement.checkVisibility()); }
  getBoundingClientRect() { return { top: this.top, left: 0, width: 600, height: 50, right: 600, bottom: this.top + 50 }; }
  scrollTo({ top }) { this.scrollTop = top; }
  scrollIntoView(options) { this.lastScrollIntoView = options; }
}

function fixture(language = 'en') {
  const document = { documentElement: { lang: language }, createElement: tag => new ModelElement(document, tag) };
  document.body = document.createElement('body');
  document.activeElement = document.body;
  document.querySelector = selector => document.body.querySelector(selector);
  document.querySelectorAll = selector => document.body.querySelectorAll(selector);
  const documentListeners = { true: new Map(), false: new Map() };
  document.addEventListener = (type, callback, options = {}) => {
    if (options.signal?.aborted) return;
    const phase = documentListeners[options === true || options.capture === true];
    const listeners = phase.get(type) ?? new Set();
    listeners.add(callback);
    phase.set(type, listeners);
    options.signal?.addEventListener('abort', () => listeners.delete(callback), { once: true });
  };
  document.removeEventListener = (type, callback, options = {}) => {
    documentListeners[options === true || options.capture === true].get(type)?.delete(callback);
  };
  document.dispatchToDocument = (event, capture) => {
    for (const listener of [...(documentListeners[capture].get(event.type) ?? [])]) listener(event);
  };
  const storage = new Map(), modules = new Map(), traces = [], alerts = [], warnings = [], events = [], observers = [];
  const captures = new Map(), streams = new Map(), labels = new Map();
  // Stands in for the share dropdown: tests decide what the user picks.
  const chooser = { result: null, calls: [], closed: 0, openAnchor: null };
  const source = (id, type, name = id) => ({ id, type, name, thumbnailDataUrl: '', appIconDataUrl: null });
  const sources = [source(MONITOR_SOURCE_ID, 'screen'), source('window:101:0', 'window'), source('window:202:0', 'window')];
  const capabilities = { capture: true, captureAudio: true, receive: true, captureKinds: ['window', 'monitor', 'game'], backend: 'libobs-amf', reason: null };
  const controls = {
    capabilities: async () => capabilities, sources: async () => sources,
    current: true, confirm: true, settingsError: null, appliedShares: 0, screenPermission: async () => true,
    start: null, stop: null,
    openExternal: async () => ({ success: true }),
    encoding: async input => ({
      selection: { mode: input.encodingStrategy === 'automatic' ? 'hardware' : input.encodingMode,
        codec: input.encodingStrategy === 'automatic' ? 'av1' : input.codec,
        encoder: input.encodingStrategy === 'automatic' ? 'av1_texture_amf'
          : input.encodingMode === 'software' ? input.codec === 'av1' ? 'monky_aom_av1' : 'obs_x264'
            : input.codec === 'av1' ? 'av1_texture_amf' : 'h264_texture_amf' },
      hardware: { available: true, reason: null }, fallback: false,
    }),
  };
  let saves = 0, enumerations = 0, sequence = 0, permissionChecks = 0;
  const listeners = new Map();
  const appEvents = {
    on(event, listener) {
      const handlers = listeners.get(event) ?? new Set();
      handlers.add(listener); listeners.set(event, handlers);
      return () => handlers.delete(listener);
    },
    emit(...value) { events.push(value); for (const listener of [...(listeners.get(value[0]) ?? [])]) listener(value[1]); },
  };
  const settingsStore = {
    screenShareReceiver: 'native',
    getScreenShareReceiver() { return this.screenShareReceiver; },
    setScreenShareReceiver(value) {
      if (!['native', 'chromium'].includes(value)) throw new Error('Invalid receiver preference');
      this.screenShareReceiver = value;
      this.save();
    },
    qualityPreset: 'NORMAL', customProfile: { ...shared.QUALITY_PRESETS.NORMAL },
    preferredScreenCodec: 'h264', screenEncodingMode: 'hardware', screenEncodingStrategy: 'automatic',
    screenSharePreviewPauseWhenUnfocused: true,
    screenShareTelemetryEnabled: false, screenShareTelemetryPosition: 'top-right', screenShareTelemetryMode: 'simple',
    screenAudioHandoff: 'ask',
    save() { saves++; appEvents.emit('settings.updated'); },
  };
  const voiceStore = {
    screenShareIds: [], screenAudioShareIds: [], camera: 'preserved-camera', voice: 'preserved-call',
    voiceSessionKey: 'server-a', currentVoiceChannelId: 'room',
    get isScreenSharing() { return this.screenShareIds.length > 0; },
    get hasScreenAudio() { return this.screenAudioShareIds.length > 0; },
    canAddScreenShare(limit) { return this.screenShareIds.length < limit; },
    addScreenShare(id) { this.screenShareIds.push(id); },
    addScreenAudioShare(id) { if (!this.screenAudioShareIds.includes(id)) this.screenAudioShareIds.push(id); },
    removeScreenAudioShare(id) { this.screenAudioShareIds = this.screenAudioShareIds.filter(value => value !== id); },
  };
  const videoService = {
    getActiveSourceIds: () => new Set([...captures.values()].map(capture => capture.desktopSourceId)),
    getProfile: () => settingsStore.qualityPreset === 'CUSTOM' ? settingsStore.customProfile : shared.QUALITY_PRESETS[settingsStore.qualityPreset],
    getScreenStream: id => streams.get(id),
    getNativeScreenCapture: id => captures.get(id),
    getNativeScreenCaptures: () => [...captures.values()],
    stopScreenShare: id => { traces.push(['video-stop', id]); streams.delete(id); captures.delete(id); labels.delete(id); },
    setScreenShareLabel: (id, label) => { if (streams.has(id)) labels.set(id, label); },
    getScreenShareLabel: id => labels.get(id) ?? null,
  };
  const createStream = (desktopSourceId = 'window:101:0', captureKind = desktopSourceId.startsWith('native-monitor:') ? 'monitor' : 'window') => {
    const stream = { id: `stream-${++sequence}`, getVideoTracks: () => [] };
    streams.set(stream.id, stream);
    captures.set(stream.id, { desktopSourceId, captureKind, source: { shareId: stream.id } });
    return stream;
  };
  const webRtcManager = {
    getNativeScreenCapabilities: () => controls.capabilities(),
    async startNativeScreenShare(id, audio, isWanted, kind, preserveAspectRatio, audioReplacement, audience) {
      traces.push(['native-start', id, audio, kind, preserveAspectRatio, ...(audience ? [audience] : [])]);
      if (controls.start) return controls.start({ id, audio, isWanted, kind, preserveAspectRatio, audioReplacement });
      if (audioReplacement) {
        traces.push(['audio-replacement', [...audioReplacement.shareIds]]);
        await audioReplacement.retirePrevious();
        if (!isWanted()) throw new DOMException('Cancelled selection', 'AbortError');
      }
      const stream = createStream(id, kind);
      if (audience) captures.get(stream.id).source.audience = audience;
      return stream;
    },
    async withdrawScreenAudio(shareId) {
      traces.push(['withdraw-audio', shareId]);
      voiceStore.removeScreenAudioShare(shareId);
    },
    async grantScreenAudio(shareId) {
      traces.push(['grant-audio', shareId]);
      if (controls.grantError) throw controls.grantError;
      captures.get(shareId).source.audio = true;
      voiceStore.addScreenAudioShare(shareId);
    },
    assertScreenSharingSettings(profile, codec) {
      traces.push(['assert-settings', profile, codec]);
      if (controls.settingsError) throw controls.settingsError;
    },
    setQualityPreset: value => { traces.push(['preset', value]); return Promise.resolve(controls.appliedShares); },
  };
  const stopLocalScreenShares = async ({ shareIds, notify }) => {
    traces.push(['stop-shares', [...shareIds], notify]);
    if (controls.stop) await controls.stop(shareIds);
    for (const id of shareIds) {
      streams.delete(id); captures.delete(id);
      voiceStore.screenShareIds = voiceStore.screenShareIds.filter(value => value !== id);
      voiceStore.removeScreenAudioShare(id);
    }
  };
  // Popups registered as surfaces of a control inside a modal: the shell leaves Escape to them.
  const ownedSurfaces = new Map();
  const modalBackdrops = () => document.querySelectorAll('.modal-backdrop').filter(element => !element.hidden);
  // utils/modalShell on the model DOM. Its contract: the topmost modal owns Escape and Tab unless a popup it
  // owns is open, [data-modal-close] and a press on the backdrop close it, the modal below stays inert while
  // a child is open, focus starts inside and goes back on close, and `signal` ends every listener. The model
  // has no capture phase, so the keyboard is read as it bubbles up to the backdrop, after the content.
  const openModal = options => {
    const element = document.createElement('div');
    element.className = `modal-backdrop${options.backdropClass ? ` ${options.backdropClass}` : ''}`;
    element.innerHTML = String(options.card);
    const card = element.children.find(child => typeof child !== 'string');
    const controller = new Controller();
    const signal = controller.signal;
    const parent = modalBackdrops().at(-1) ?? null;
    const parentInert = parent?.inert ?? false;
    const returnFocus = options.returnFocus === undefined ? document.activeElement : options.returnFocus;
    const tabbable = () => card.querySelectorAll('button, input, a[href], [tabindex]').filter(control =>
      !control.disabled && control.tabIndex >= 0 && control.checkVisibility() && !control.closest('[inert]'));
    let closed = false;
    const close = (reason = 'api', immediate = false) => {
      if (closed) return true;
      if (reason !== 'owner' && options.canClose && !options.canClose(reason)) return false;
      closed = true;
      controller.abort();
      element.remove();
      if (parent) parent.inert = parentInert;
      if (returnFocus?.isConnected && !returnFocus.closest('[inert], [hidden]')) returnFocus.focus();
      options.onClose?.(reason);
      return true;
    };
    element.addEventListener('keydown', event => {
      const ownsPopup = [...ownedSurfaces].some(([surface, anchor]) => surface.isConnected && !surface.hidden && element.contains(anchor));
      if (event.defaultPrevented || modalBackdrops().at(-1) !== element || ownsPopup) return;
      if (event.key === 'Escape') {
        event.preventDefault();
        if (options.closeOnEscape !== false) close('escape');
      } else if (event.key === 'Tab') {
        const controls = tabbable();
        const index = controls.indexOf(document.activeElement);
        if (index !== -1 && index !== (event.shiftKey ? 0 : controls.length - 1)) return;
        event.preventDefault();
        controls[event.shiftKey ? controls.length - 1 : 0]?.focus();
      } else options.onKeydown?.(event);
    }, { signal });
    element.addEventListener('mousedown', event => {
      if (event.target === element && options.closeOnBackdrop !== false) close('backdrop');
    }, { signal });
    card.addEventListener('click', event => {
      const button = event.target.closest('[data-modal-close]');
      if (button && card.contains(button) && !button.disabled) close('button');
    }, { signal });
    if (options.closeWithSession) {
      const off = appEvents.on('session.changed', () => close('session', true));
      signal.addEventListener('abort', off, { once: true });
    }
    document.body.appendChild(element);
    if (parent) parent.inert = true;
    if (options.signal?.aborted) close('owner', true);
    else options.signal?.addEventListener('abort', () => close('owner', true), { once: true });
    if (!closed && options.initialFocus !== false) {
      const preferred = typeof options.initialFocus === 'string' ? card.querySelector(options.initialFocus)
        : options.initialFocus instanceof ModelElement ? options.initialFocus : null;
      preferred?.focus();
      if (!preferred || document.activeElement !== preferred) {
        const controls = tabbable();
        (controls.find(control => !control.closest('.modal-header')) ?? controls[0] ?? card).focus();
      }
    }
    return { element, card, signal, close, get closed() { return closed; } };
  };
  class Controller extends AbortController {
    constructor() { super(); setMaxListeners(0, this.signal); }
  }
  class Observer {
    constructor(callback) { this.callback = callback; this.disconnected = false; observers.push(this); }
    observe() {}
    unobserve() {}
    disconnect() { this.disconnected = true; }
  }
  const mediaQuery = new ModelElement(document);
  mediaQuery.matches = true;
  const compactViewport = new ModelElement(document);
  compactViewport.matches = false;
  const api = {
    platform: 'win32', nativeScreenCommand: async command => {
      if (command.action === 'probe-encoding') return { kind: 'encoding', availability: await controls.encoding(command) };
      if (command.action === 'cancel-encoding-probe') { traces.push(['cancel-encoding', command.probeId]); return { kind: 'ok' }; }
      throw new Error('Model must not perform other native IPC');
    },
    getDesktopSources: options => {
      enumerations++;
      return Promise.resolve(controls.sources(options)).then(list => Array.isArray(list) ? { sources: list, failedTypes: [] } : list);
    },
    ensureScreenPermission: () => { permissionChecks++; return controls.screenPermission(); },
    getDesktopSourcePreviews: request => controls.previews ? controls.previews(request) : Promise.resolve([]),
    cancelDesktopSourcePreviews: async () => { traces.push(['cancel-previews']); },
    prepareScreenShareWindow: async id => { traces.push(['prepare-window', id]); return false; },
    openExternal: url => { traces.push(['open-external', url]); return controls.openExternal(url); },
  };
  const serverStore = {
    currentUser: { id: 'self' }, roles: [{ id: 'friends', name: 'Friends' }, { id: 'admin', name: 'Admin' }],
    knownMembers: new Map([['allowed', { id: 'allowed', nickname: 'Alice' }], ['outsider', { id: 'outsider', nickname: 'Bob' }]]),
    serverDetails: { protocol: { version: 38, minimumVersion: 35, features: ['screen-shares-8'] } },
  };
  const confirms = [];
  const stubs = {
    'core/NetworkClient': { networkClient: { getHttpBaseUrl: () => 'http://127.0.0.1:9999' } },
    'core/EventBus': { appEvents },
    'core/VideoService': { videoService },
    'core/WebRtcManager': { webRtcManager },
    'stores/settingsStore': { settingsStore, SCREEN_AUDIO_HANDOFFS: ['ask', 'always', 'never'] },
    'stores/voiceStore': { voiceStore },
    'core/screenShareControls': {
      captureScreenShareCall: () => ({ isCurrent: () => controls.current, serverStore }),
      screenShareLimit: call => call.serverStore?.serverDetails?.protocol?.features.includes('screen-shares-8')
        ? shared.SCREEN_SHARE_LIMITS.maximum : shared.SCREEN_SHARE_LIMITS.legacy,
      notifyScreenShareState: () => traces.push(['notify', [...voiceStore.screenShareIds]]),
      stopLocalScreenShares,
      async discardUnpublishedScreen(call, stream) {
        if (streams.get(stream.id) !== stream) return;
        try {
          if (call.isCurrent()) await stopLocalScreenShares({ shareIds: [stream.id] });
          else videoService.stopScreenShare(stream.id);
        } catch (cleanupError) {
          warnings.push(['[ScreenShare] Failed to finish cancelled screen cleanup', cleanupError]);
        }
      },
    },
    'core/webrtc/NativeScreenController': {
      nativeScreenProfile(profile) {
        const parsed = shared.nativeScreenVideoProfileSchema.safeParse({
          width: profile.screenWidth, height: profile.screenHeight, fps: profile.screenFps, maxBitrateKbps: profile.screenBitrateKbps,
        });
        return parsed.success ? parsed.data : null;
      },
    },
    'views/Dialog': {
      showAlert: async value => alerts.push(value),
      showConfirm: async value => {
        confirms.push(value);
        return typeof controls.confirm === 'function' ? controls.confirm(value) : controls.confirm;
      },
      showConfirmWithOption: async value => {
        confirms.push(value);
        return typeof controls.confirm === 'function' ? controls.confirm(value) : controls.confirm;
      },
    },
    'views/ScreenShareChooser': {
      screenShareChooser: {
        isOpenFor: anchor => chooser.openAnchor === anchor,
        isOpenWithin: root => chooser.openAnchor !== null && root.contains(chooser.openAnchor),
        choose: async (anchor, purpose) => { chooser.calls.push([anchor.id, purpose]); return chooser.result; },
        close: () => { chooser.closed++; chooser.openAnchor = null; },
      },
    },
    'utils/scroll': {
      smoothScrollIntoView(target, options) {
        target.scrollIntoView({ ...options, behavior: 'smooth' });
      },
      smoothScrollTo(container, options) {
        if (typeof options.top === 'number') container.scrollTop = options.top;
      },
      scrollWithin(body, target, offset) {
        body.scrollTop = target.top - offset;
        return body.scrollTop;
      },
    },
    'utils/modalSurface': {
      enterModal() {},
      exitModal(element) { element.remove(); },
      handlesModalKey(_element, event) { return !event.defaultPrevented; },
    },
    'utils/surfaceVisibility': {
      setSurfaceVisible(element, visible) { element.hidden = !visible; },
    },
    'utils/surfaceMotion': {
      animateEnter() {},
      cancelSurfaceMotion() {},
      cancelCompactPageTransition() {},
      transitionCompactPage(_root, update) { update(); },
      removeWithMotion(element) { element.remove(); },
      hideWithMotion(element, _kind, onHidden) { element.hidden = true; onHidden?.(); },
      ownSurface(surface, anchor) {
        ownedSurfaces.set(surface, anchor);
        return () => ownedSurfaces.delete(surface);
      },
    },
    'utils/modalShell': { openModal },
    'utils/haptics': { haptic() {} },
  };
  const allowed = new Set([
    'views/ScreenSharePickerModal', 'views/GameCaptureGuideModal', 'views/CopyToast', 'views/settings/tabs/QualityTab', 'views/settings/qualityOptions',
    'views/ScreenEncodingControls', 'core/screenEncoding', 'core/screenShareStart', 'views/screenShare/captureRules',
    'views/screenShare/extraScreens', 'views/screenShare/screenFormatChoices', 'views/screenShare/liveScreens',
    'views/screenShare/audioHandoff', 'utils/formControls',
    'views/ResourceAudiencePicker',
    'utils/feedback', 'utils/screenShareFailure', 'core/ClientLogService',
    'views/settings/SettingsSectionNavigation', 'views/settings/CompactSettingsNavigation', 'views/settings/settingsLayout', 'utils/viewport',
    'i18n/index', 'i18n/locales/en', 'i18n/locales/pt-BR',
    'i18n/locales/browserHome', 'i18n/locales/discordWeb', 'i18n/locales/automation',
    'utils/html', 'utils/buttonLoading', 'utils/loadingSkeleton', 'utils/qualityProfileLimits', 'utils/avatar', 'utils/colors',
    'utils/serverAddress', 'utils/rovingFocus', 'utils/motionPreference', 'platform/capabilities', 'utils/desktopOnly',
  ]);
  function load(name) {
    if (Object.hasOwn(stubs, name)) return stubs[name];
    if (modules.has(name)) return modules.get(name);
    assert.ok(allowed.has(name), `Unexpected UI model dependency: ${name}`);
    const filename = path.join(renderer, ...name.split('/')) + '.ts';
    if (!compiled.has(filename)) compiled.set(filename, ts.transpileModule(fs.readFileSync(filename, 'utf8'), {
      fileName: filename, compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS },
    }).outputText);
    const module = { exports: {} };
    modules.set(name, module.exports);
    vm.runInNewContext(compiled.get(filename), {
      module, exports: module.exports, document, window: {
        api, matchMedia: query => query.includes('max-width') ? compactViewport : mediaQuery,
        setTimeout, clearTimeout, innerWidth: 1280, innerHeight: 800,
        addEventListener() {}, removeEventListener() {},
      },
      localStorage: { getItem: key => storage.get(key) ?? null, setItem: (key, value) => storage.set(key, value) },
      navigator: { language, languages: [language] },
      Node: ModelElement, Element: ModelElement, HTMLElement: ModelElement, HTMLButtonElement: ModelElement, HTMLInputElement: ModelElement,
      Event, DOMException, Error, crypto, btoa, AbortController: Controller, MutationObserver: Observer, ResizeObserver: Observer,
      CSS: { escape: value => value }, getComputedStyle: () => ({ rowGap: '8', opacity: '1', marginTop: '0', marginBottom: '0' }),
      requestAnimationFrame: callback => setImmediate(callback), cancelAnimationFrame: clearImmediate,
      setTimeout, clearTimeout, console: { warn: (...value) => warnings.push(value), error: (...value) => warnings.push(value) },
      require(request) {
        if (request === '@monky/shared') return shared;
        if (request === '@monky/client-core') return require('@monky/client-core');
        if (request.endsWith('.css')) return {};
        assert.ok(request.startsWith('.'), `Unexpected network/device dependency: ${request}`);
        let resolved = path.posix.normalize(path.posix.join(path.posix.dirname(name), request));
        if (resolved === 'i18n') resolved = 'i18n/index';
        return load(resolved);
      },
    }, { filename });
    return module.exports;
  }
  const { ScreenSharePickerModal } = load('views/ScreenSharePickerModal');
  const { QualityTab } = load('views/settings/tabs/QualityTab');
  const { SettingsSectionNavigation } = load('views/settings/SettingsSectionNavigation');
  const i18n = load('i18n/index');
  i18n.setLanguage(language);
  const picker = new ScreenSharePickerModal(), quality = new QualityTab();
  const mountQuality = ({ active = true } = {}) => {
    const root = document.createElement('main');
    root.innerHTML = quality.renderHtml();
    document.body.appendChild(root);
    quality.attachEvents(root);
    // Settings activates the tab only while it is shown; encoder checks wait for that.
    if (active) quality.activate();
    return root;
  };
  return {
    picker, quality, SettingsSectionNavigation, i18n, load, mountQuality, document, api, controls, sources, source,
    notifyNativeFailure: appEventHandler('native_screen.source_failed', {
      t: i18n.t, showAlert: stubs['views/Dialog'].showAlert,
      // On the desktop a terminal failure stays in a dialog; a phone's toast is checked in shellNavigationDom.
      mediaFailure: (title, message) => stubs['views/Dialog'].showAlert({ title, message, variant: 'danger' }),
      showInfoToast: (message, durationMs) => traces.push(['info-toast', message, durationMs]),
    }),
    notifyCaptureFallback: appEventHandler('native_screen.capture_fallback', {
      t: i18n.t, showWarningToast: (message, durationMs) => traces.push(['warning-toast', message, durationMs]),
      showAlert: stubs['views/Dialog'].showAlert,
    }),
    settingsStore, serverStore, voiceStore, streams, captures, labels, chooser, capabilities, createStream, traces, alerts, confirms, warnings, events, observers, mediaQuery,
    get saves() { return saves; }, get enumerations() { return enumerations; },
    get permissionChecks() { return permissionChecks; },
    close() { picker.close(); quality.cleanup(); document.body.replaceChildren(); },
  };
}

module.exports = { fixture, deferred, flush, MONITOR_SOURCE_ID, appEventHandlerSource };
