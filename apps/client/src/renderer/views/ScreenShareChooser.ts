import type { NativeScreenCaptureKind } from '@monky/shared';
import { appEvents } from '../core/EventBus';
import { stopLocalScreenShares } from '../core/screenShareControls';
import { videoService } from '../core/VideoService';
import { t } from '../i18n';
import { voiceStore } from '../stores/voiceStore';
import { nextIndex } from '../utils/rovingFocus';
import { animateEnter, ownSurface, positionAnchoredSurface, removeWithMotion } from '../utils/surfaceMotion';
import { stopShareHandingOffAudio } from './screenShare/audioHandoff';

export type ScreenSharePurpose = 'stop' | 'switch';
export type ScreenShareSelection = { readonly all: true } | { readonly shareId: string };

/** One screen the dropdown offers, described by whoever lists it. */
export interface ScreenChoice {
  readonly shareId: string;
  /** Whose screen it is, when someone else shares it. */
  readonly sessionId?: string;
  readonly name: string;
  readonly audio: boolean;
  readonly stream: MediaStream | null;
  /** Stands in for the preview while the stream has no live picture. */
  readonly icon: string;
}

/** What the dropdown asks: which of these screens a control acts on. */
export interface ScreenChoiceMenu {
  readonly purpose: ScreenSharePurpose;
  readonly title: string;
  readonly choices: readonly ScreenChoice[];
  readonly itemLabel: (name: string) => string;
  readonly actionIcon: string;
  /** A last item that acts on every listed screen. */
  readonly all?: { readonly label: string; readonly icon: string };
  /** Subscribes to whatever makes the list stale; a stale list closes instead of acting on the wrong screen. */
  readonly watchStale: (dismiss: () => void) => ReadonlyArray<() => void>;
}

export type ScreenChoiceResult = ScreenChoice | 'all' | null;

const KIND_ICONS: Readonly<Record<NativeScreenCaptureKind, string>> = {
  monitor: 'desktop_windows', window: 'web_asset', game: 'sports_esports',
};

/**
 * Dropdown that asks which screen a control acts on, showing a live preview of
 * each one. With several screens, "stop", "switch source" or "stop watching"
 * is ambiguous: acting on all of them at once used to stop both screens when
 * the user only meant one.
 */
class ScreenShareChooser {
  private surface: HTMLElement | null = null;
  private anchor: HTMLElement | null = null;
  private resolve: ((choice: ScreenChoiceResult) => void) | null = null;
  private readonly teardown: Array<() => void> = [];

  public isOpenFor(anchor: HTMLElement): boolean {
    return this.surface !== null && this.anchor === anchor;
  }

  /** Whether the open dropdown was opened from inside `root`, e.g. a modal that is closing. */
  public isOpenWithin(root: HTMLElement): boolean {
    return this.surface !== null && this.anchor !== null && root.contains(this.anchor);
  }

  /** Resolves with the picked local share, every share (stop only) or null when dismissed. */
  public async choose(anchor: HTMLElement, purpose: ScreenSharePurpose): Promise<ScreenShareSelection | null> {
    this.close();
    const shareIds = listedScreenShares();
    const stop = purpose === 'stop';
    const choice = await this.chooseFrom(anchor, {
      purpose,
      title: t(stop ? 'screenShare.chooseStopTitle' : 'screenShare.chooseSwitchTitle'),
      choices: shareIds.map((shareId, index) => ({
        shareId,
        name: videoService.getScreenShareLabel(shareId) ?? t('screenShare.screenNumber', { number: index + 1 }),
        audio: voiceStore.screenAudioShareIds.includes(shareId),
        stream: videoService.getScreenStream(shareId),
        icon: KIND_ICONS[kindOf(shareId)],
      })),
      itemLabel: name => t(stop ? 'screenShare.chooseStopItem' : 'screenShare.chooseSwitchItem', { name }),
      actionIcon: stop ? 'stop_circle' : 'swap_horiz',
      all: stop ? { label: t('screenShare.stopAllScreens'), icon: 'stop_screen_share' } : undefined,
      watchStale: dismiss => [
        appEvents.on('local.screen_stopped', (shareId: unknown) => {
          if (typeof shareId !== 'string' || shareIds.includes(shareId)) dismiss();
        }),
        appEvents.on('local.screen_started', dismiss),
      ],
    });
    if (choice === null) return null;
    return choice === 'all' ? { all: true } : { shareId: choice.shareId };
  }

  /** Resolves with the picked screen, "all" when the menu offers it, or null when dismissed. */
  public chooseFrom(anchor: HTMLElement, menu: ScreenChoiceMenu): Promise<ScreenChoiceResult> {
    this.close();
    if (menu.choices.length === 0) return Promise.resolve(null);
    const result = new Promise<ScreenChoiceResult>(resolve => { this.resolve = resolve; });
    const surface = this.render(menu);
    document.body.appendChild(surface);
    this.surface = surface;
    this.anchor = anchor;
    anchor.setAttribute('aria-expanded', 'true');
    positionAnchoredSurface(surface, anchor, {
      matchWidth: false, maxHeight: 440, minimumHeight: surface.scrollHeight,
    });
    this.teardown.push(ownSurface(surface, anchor));
    animateEnter(surface, 'popover');
    this.bindDismiss(surface, anchor, menu);
    surface.querySelector<HTMLButtonElement>('[role="menuitem"]')?.focus({ preventScroll: true });
    return result;
  }

  public close(): void {
    this.finish(null, false);
  }

  private finish(choice: ScreenChoiceResult, restoreFocus: boolean): void {
    const { surface, anchor, resolve } = this;
    this.surface = null;
    this.anchor = null;
    this.resolve = null;
    for (const off of this.teardown.splice(0)) off();
    if (surface) {
      // The previews let go of the screens' streams right away; only the box animates out.
      for (const video of surface.querySelectorAll('video')) {
        video.pause();
        video.srcObject = null;
      }
      removeWithMotion(surface, 'popover');
    }
    anchor?.setAttribute('aria-expanded', 'false');
    if (restoreFocus && anchor?.isConnected) anchor.focus({ preventScroll: true });
    resolve?.(choice);
  }

  private render(menu: ScreenChoiceMenu): HTMLElement {
    const surface = document.createElement('div');
    surface.className = 'screen-share-chooser';
    surface.dataset.purpose = menu.purpose;
    surface.setAttribute('role', 'menu');
    surface.setAttribute('aria-label', menu.title);
    const heading = document.createElement('div');
    heading.className = 'screen-share-chooser-title';
    heading.setAttribute('aria-hidden', 'true');
    heading.textContent = menu.title;
    surface.append(heading, ...menu.choices.map(choice => this.renderChoice(choice, menu)));
    if (menu.all) {
      const separator = document.createElement('div');
      separator.className = 'screen-share-chooser-separator';
      separator.setAttribute('role', 'separator');
      const all = this.menuItem('screen-share-choice screen-share-choice--all');
      all.append(icon(menu.all.icon, 'md-18'), text('span', '', menu.all.label));
      all.addEventListener('click', event => this.finish('all', event.detail === 0));
      surface.append(separator, all);
    }
    return surface;
  }

  private renderChoice(choice: ScreenChoice, menu: ScreenChoiceMenu): HTMLButtonElement {
    const button = this.menuItem('screen-share-choice');
    button.dataset.shareId = choice.shareId;
    if (choice.sessionId !== undefined) button.dataset.sessionId = choice.sessionId;
    const audio = t(choice.audio ? 'screenShare.withAudio' : 'screenShare.withoutAudio');
    button.setAttribute('aria-label', `${menu.itemLabel(choice.name)}, ${audio}`);
    const details = text('span', 'screen-share-choice-text', '');
    const label = text('span', 'screen-share-choice-name', choice.name);
    label.title = choice.name;
    const meta = text('span', 'screen-share-choice-meta', '');
    if (choice.audio) meta.dataset.audio = '';
    meta.append(icon(choice.audio ? 'volume_up' : 'volume_off', 'md-14'), text('span', '', audio));
    details.append(label, meta);
    button.append(this.renderPreview(choice), details, icon(menu.actionIcon, 'md-20 screen-share-choice-action'));
    button.addEventListener('click', event => this.finish(choice, event.detail === 0));
    return button;
  }

  private renderPreview(choice: ScreenChoice): HTMLElement {
    const frame = text('span', 'screen-share-choice-preview', '');
    const { stream } = choice;
    if (stream?.getVideoTracks().some(track => track.readyState === 'live')) {
      const video = document.createElement('video');
      video.muted = true;
      video.autoplay = true;
      video.playsInline = true;
      video.setAttribute('aria-hidden', 'true');
      video.srcObject = stream;
      frame.append(video);
      void video.play().catch(() => {});
    } else {
      frame.dataset.unavailable = '';
      frame.title = t('screenShare.previewUnavailable');
      frame.append(icon(choice.icon, 'md-24'));
    }
    return frame;
  }

  private menuItem(className: string): HTMLButtonElement {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = className;
    button.tabIndex = -1;
    button.setAttribute('role', 'menuitem');
    return button;
  }

  private bindDismiss(surface: HTMLElement, anchor: HTMLElement, menu: ScreenChoiceMenu): void {
    const dismiss = () => this.finish(null, false);
    const outside = (event: Event) => {
      // The trigger toggles the dropdown itself, so pressing it must not reopen it.
      if (event.target instanceof Node && !surface.contains(event.target) && !anchor.contains(event.target)) dismiss();
    };
    const scrolled = (event: Event) => {
      if (!(event.target instanceof Node && surface.contains(event.target))) dismiss();
    };
    const keydown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        event.stopPropagation();
        this.finish(null, true);
        return;
      }
      if (event.key === 'Tab') {
        dismiss();
        return;
      }
      const items = [...surface.querySelectorAll<HTMLButtonElement>('[role="menuitem"]')];
      const next = nextIndex(event.key, items.findIndex(item => item === document.activeElement), items.length);
      if (next === null) return;
      event.preventDefault();
      items[next].focus({ preventScroll: true });
    };
    document.addEventListener('pointerdown', outside, true);
    window.addEventListener('keydown', keydown, true);
    window.addEventListener('resize', dismiss);
    window.addEventListener('scroll', scrolled, true);
    this.teardown.push(
      () => {
        document.removeEventListener('pointerdown', outside, true);
        window.removeEventListener('keydown', keydown, true);
        window.removeEventListener('resize', dismiss);
        window.removeEventListener('scroll', scrolled, true);
      },
      ...menu.watchStale(dismiss),
      appEvents.on('voice.channel_changed', dismiss),
    );
  }
}

function kindOf(shareId: string): NativeScreenCaptureKind {
  const native = videoService.getNativeScreenCapture(shareId);
  if (native?.captureKind) return native.captureKind;
  const sourceId = native?.desktopSourceId ?? videoService.getScreenSourceId(shareId);
  return sourceId?.startsWith('window:') ? 'window' : 'monitor';
}

function icon(name: string, size: string): HTMLElement {
  const element = text('span', `material-symbols-outlined ${size}`, name);
  element.setAttribute('aria-hidden', 'true');
  return element;
}

function text(tag: 'span' | 'div', className: string, content: string): HTMLElement {
  const element = document.createElement(tag);
  if (className) element.className = className;
  element.textContent = content;
  return element;
}

export const screenShareChooser = new ScreenShareChooser();

/** Local shares that can be told apart: ids whose capture stream is still live. */
export function listedScreenShares(): string[] {
  return voiceStore.screenShareIds.filter(shareId => videoService.getScreenStream(shareId) !== null);
}

/**
 * Which shares a stop control ends. A single share stops right away, as
 * before; with several, the user picks one (or all) from the dropdown. A stop
 * control must never be a no-op, so anything short of two listable shares
 * stops everything.
 */
export function chooseSharesToStop(anchor: HTMLElement): Promise<ScreenShareSelection | null> {
  if (listedScreenShares().length < 2) return Promise.resolve({ all: true });
  return screenShareChooser.choose(anchor, 'stop');
}

export function stopChosenShares(selection: ScreenShareSelection): Promise<void> {
  return 'shareId' in selection ? stopShareHandingOffAudio(selection.shareId) : stopLocalScreenShares();
}
