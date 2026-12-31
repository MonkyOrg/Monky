import {
  MINIAPP_DOCUMENTS, MiniappSession, miniappConsentMatches, miniappDocument, type MiniappStorageState,
} from '@monky/client-core';
import type {
  BotScreen, BotScreenAction, BotScreenBeforeCloseReason, BotScreenCloseReason, BotScreenDocumentConsent, BotScreenViewer,
} from '@monky/shared';
import type { SupportedLanguage } from '../i18n';
import type { BotScreenDocumentHost } from '../platform/api';
import { screenBootstrap } from './botScreenBootstrap';
import { installMiniappStorage } from './botScreenStorage';
import { installMiniappVolume } from './botScreenVolume';

export function botScreenDocument(screen: BotScreen, viewer: BotScreenViewer, volume = 1, visible = true): string {
  return miniappDocument(screen, viewer, {
    bootstrap: screenBootstrap.toString(), volume: installMiniappVolume.toString(), storage: installMiniappStorage.toString(),
  }, volume, visible);
}

const offStageAreas = new Map<string, HTMLElement>();

/** A hidden, inert container outside the stage that miniapp documents can wait in. */
export function offStageArea(className: string): HTMLElement {
  let area = offStageAreas.get(className);
  if (!area?.isConnected) {
    area = document.createElement('div');
    area.className = className;
    area.hidden = true;
    area.inert = true;
    area.setAttribute('aria-hidden', 'true');
    document.body.append(area);
    offStageAreas.set(className, area);
  }
  return area;
}

/**
 * `moveBefore()` keeps a browsing context alive, where `append()` would reload it. False when the
 * node cannot be moved that way: either side is disconnected or the engine lacks `moveBefore()`.
 */
export function moveWithoutReload(node: Element, parent: Element): boolean {
  const host: Element & { moveBefore?: (node: Node, child: Node | null) => void } = parent;
  if (!node.isConnected || !parent.isConnected || typeof host.moveBefore !== 'function') return false;
  try {
    host.moveBefore(node, null);
    return true;
  } catch (error: unknown) {
    console.warn('[Bot screens] Could not move a live miniapp.', error);
    return false;
  }
}

/** Parks a closing frame off stage, so re-rendering or leaving the stage cannot cut its onClose short. */
function park(element: HTMLIFrameElement): boolean {
  return element.isConnected && moveWithoutReload(element, offStageArea('bot-screen-holding'));
}

/** One port is bound to one isolated origin and one captured server/channel/screen. */
export class BotScreenFrame {
  private static active = new Set<BotScreenFrame>();
  /** Closing frames still own one of the window's documents until their onClose ends. */
  private static retiring = new Set<BotScreenFrame>();
  readonly element: HTMLIFrameElement;
  private readonly session: MiniappSession;
  private channel = new MessageChannel();
  private destroyed = false;
  private connected = false;
  private documentUrl: string | null = null;
  private host!: BotScreenDocumentHost;
  /** Loads of the page that receives the document, which come before the miniapp's own. */
  private loaderLoads = 0;
  private stopStorageUpdates: (() => void) | null = null;

  constructor(screen: BotScreen, viewer: BotScreenViewer, private consent: BotScreenDocumentConsent,
    onAction: (action: BotScreenAction) => void,
    private onError: (error: unknown) => void, volume = 1,
    onStorage: (state: MiniappStorageState) => void = () => undefined, visible = true) {
    const refusal = screen.kind === 'browser' ? 'A native browser cannot become an HTML miniapp frame.'
      : !miniappConsentMatches(screen, consent) ? 'Miniapp consent does not match this instance.'
        : BotScreenFrame.active.size >= MINIAPP_DOCUMENTS ? 'Close another active miniapp first.' : null;
    if (refusal) {
      this.channel.port1.close();
      this.channel.port2.close();
      throw new Error(refusal);
    }
    // A closing view gives way to one being opened, within the window's two documents.
    for (const frame of BotScreenFrame.retiring) {
      if (BotScreenFrame.active.size + BotScreenFrame.retiring.size < MINIAPP_DOCUMENTS) break;
      frame.destroy();
    }
    BotScreenFrame.active.add(this);
    this.host = window.api.botScreenDocuments;
    this.loaderLoads = this.host.loaderLoads;
    this.session = new MiniappSession(screen, viewer.locale, volume, visible, {
      post: (message, transfer) => this.channel.port1.postMessage(message, transfer),
      onAction, onStorage, onClosed: () => this.destroy(),
    });
    this.element = document.createElement('iframe');
    this.element.className = 'bot-screen-frame';
    this.element.name = `monky-bot-screen-${crypto.randomUUID()}`;
    this.element.title = screen.title;
    // Without an origin of its own, the document must not share the site's: each frame gets an opaque one.
    this.element.setAttribute('sandbox', `allow-scripts${this.host.isolation === 'origin' ? ' allow-same-origin' : ''} allow-forms allow-modals allow-pointer-lock allow-downloads allow-presentation`);
    this.element.setAttribute('referrerpolicy', 'no-referrer');
    this.element.setAttribute('allow', "camera 'none'; microphone 'none'; geolocation 'none'; display-capture 'none'; clipboard-read 'none'; clipboard-write 'none'; fullscreen *; autoplay *; encrypted-media *; gamepad *; usb 'none'; serial 'none'; hid 'none'");
    this.channel.port1.onmessage = (event: MessageEvent<unknown>) => this.session.receive(event.data);
    this.channel.port1.start();
    void this.loadDocument(botScreenDocument(screen, viewer, volume, visible)).catch(error => {
      if (!this.destroyed) this.onError(error);
    });
  }

  private async loadDocument(html: string): Promise<void> {
    const url = await window.api.createBotScreenDocument(html, this.consent);
    if (this.destroyed) {
      await window.api.removeBotScreenDocument(url);
      return;
    }
    this.documentUrl = url;
    this.session.attachStorage({
      state: () => window.api.botStorage.documentState(url),
      request: (request) => window.api.botStorage.documentRequest(url, request),
    });
    if (this.consent.storage) {
      this.stopStorageUpdates = window.api.botStorage.onChanged((scopeId) => this.session.storageChanged(scopeId));
      await this.session.refreshStorage();
      if (this.destroyed) return;
    }
    this.element.addEventListener('load', this.onLoad);
    this.element.src = url;
  }

  update(screen: BotScreen): void { this.session.update(screen); }

  setLocale(locale: SupportedLanguage): void { this.session.setLocale(locale); }

  setVolume(volume: number): void { this.session.setVolume(volume); }

  /** Whether the view is on screen: on stage, not cut off by the layout, in a window that is shown. */
  setVisible(visible: boolean): void { this.session.setVisible(visible); }

  /** Whether a close this person asks for must first wait for the miniapp's onBeforeClose. */
  get asksBeforeClose(): boolean { return this.session.asksBeforeClose; }

  async requestBeforeClose(reason: BotScreenBeforeCloseReason): Promise<boolean> {
    if (this.session.isConfirmingClose) return false;
    window.addEventListener('message', this.onHandOff);
    try {
      return await this.session.requestBeforeClose(reason);
    } finally {
      window.removeEventListener('message', this.onHandOff);
    }
  }

  /** **Close now**: stops waiting for the miniapp's answer. */
  forceClose(): void { this.session.forceClose(); }

  /**
   * Two-phase close. At once, as any revocation requires: no bridge, no sound and nothing on
   * screen. Then, only for a document with onClose hooks, its grace period off stage.
   */
  retire(reason: BotScreenCloseReason): void {
    if (this.destroyed || this.session.isClosing) return;
    this.session.forceClose();
    if (!this.session.runsOnClose) {
      this.destroy();
      return;
    }
    if (document.fullscreenElement === this.element) {
      void document.exitFullscreen().catch((error: unknown) => { console.warn('[Bot screens] Could not exit miniapp fullscreen.', error); });
    }
    if (!park(this.element)) {
      this.destroy();
      return;
    }
    BotScreenFrame.active.delete(this);
    BotScreenFrame.retiring.add(this);
    this.session.close(reason);
  }

  destroy(): void {
    if (this.destroyed) return;
    this.destroyed = true;
    BotScreenFrame.active.delete(this);
    BotScreenFrame.retiring.delete(this);
    this.session.dispose();
    this.element.removeEventListener('load', this.onLoad);
    this.stopStorageUpdates?.();
    this.stopStorageUpdates = null;
    this.channel.port1.onmessage = null;
    this.channel.port1.close();
    this.channel.port2.close();
    this.element.remove();
    if (this.documentUrl) {
      void window.api.removeBotScreenDocument(this.documentUrl).catch(error => {
        console.error('[Bot screens] Could not release miniapp document.', error);
      });
      this.documentUrl = null;
    }
  }

  private onLoad = (): void => {
    // Navigation is allowed, but the new page cannot inherit the authenticated bridge.
    if (this.destroyed || !this.documentUrl) return;
    if (this.loaderLoads > 0) {
      this.loaderLoads--;
      return;
    }
    if (this.connected) {
      this.channel.port1.onmessage = null;
      this.channel.port1.close();
      this.element.removeEventListener('load', this.onLoad);
      if (!this.session.disconnect()) this.destroy();
      return;
    }
    this.connected = true;
    // A document that navigated before its own load makes this the destination's load: only the
    // miniapp's own origin may receive the port, so such a page is left without the bridge. An
    // opaque origin cannot be named; there, only a page the miniapp itself went to could receive it.
    const target = this.host.isolation === 'origin' ? new URL(this.documentUrl).origin : '*';
    this.element.contentWindow?.postMessage('monky-screen-connect', target, [this.channel.port2]);
    this.session.connect();
  };

  /** Window messages come from anything in the window; only this frame's own count. */
  private onHandOff = (event: MessageEvent<unknown>): void => {
    if (event.source === this.element.contentWindow) this.session.receiveHandOff(event.data);
  };
}
