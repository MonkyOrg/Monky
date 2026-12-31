import { appEvents } from '../core/EventBus';
import { isForegroundEvent } from '../core/sessionRouting';
import type { SafeHtml } from '../utils/html';
import { nextIndex } from '../utils/rovingFocus';
import { animateEnter, ownSurface, removeWithMotion, topModal } from '../utils/surfaceMotion';
import { viewportBounds } from '../utils/viewport';

export interface ContextMenuItem {
  label: string;
  icon?: string;
  /** Extra classes for the icon, e.g. to colour a status. */
  iconClass?: string;
  /** Paints the icon, e.g. a custom status dot in the person's colour. */
  iconColor?: string;
  /** Drawn in place of the icon and label, e.g. a role option; the label still names the item. */
  content?: SafeHtml;
  /** Marks the current choice of a single-choice menu (menuitemradio). */
  checked?: boolean;
  /** Marks an item of a multiple-choice menu as on (menuitemcheckbox). */
  toggled?: boolean;
  danger?: boolean;
  shortcut?: string;
  disabled?: boolean;
  /** A line under the label, e.g. why the item cannot be used. */
  hint?: string;
  onClick: () => void;
}

export interface ContextMenuSubmenu {
  label: string;
  icon?: string;
  submenu: ContextMenuItem[];
  onClick?: () => void;
}

export type ContextMenuEntry = ContextMenuItem | ContextMenuSubmenu;

/**
 * Lightweight floating menu anchored at a screen position. Reused for
 * per-channel "more options" (#151) and designed to grow as more actions are
 * added. Dismisses on outside click, Escape, resize or the server on screen
 * dropping.
 */
export class ContextMenu {
  private menuEl: HTMLElement | null = null;
  private submenuEl: HTMLElement | null = null;
  private submenuTrigger: HTMLButtonElement | null = null;
  private unbindGlobalListeners: Array<() => void> = [];
  private returnFocus: HTMLElement | null = null;
  private anchorExpands = true;
  private submenuId = 0;

  /**
   * `anchor` gets focus back when the menu closes from the keyboard. It is
   * marked expanded while the menu is open unless `expands` is false, for an
   * anchor whose aria-expanded already tells something else (a category's
   * collapse button). `cover` is the menu it takes the place of,
   * whose size it keeps.
   */
  public open(x: number, y: number, items: ContextMenuEntry[], anchor?: HTMLElement, { expands = true, cover }: { expands?: boolean; cover?: DOMRect } = {}): void {
    this.close();
    if (!items.length) return;
    this.returnFocus = anchor ?? null;
    this.anchorExpands = expands;
    if (expands) anchor?.setAttribute('aria-expanded', 'true');

    const menu = this.createMenu(items);
    if (cover) {
      menu.style.width = `${cover.width}px`;
      menu.style.minHeight = `${cover.height}px`;
    }
    document.body.appendChild(menu);
    this.menuEl = menu;
    this.positionMenu(menu, x, y);
    const owner = anchor ?? topModal();
    if (owner) this.unbindGlobalListeners.push(ownSurface(menu, owner));
    animateEnter(menu);

    this.attachDismiss();
    menu.querySelector<HTMLButtonElement>('button:not(:disabled)')?.focus({ preventScroll: true });
  }

  private createMenu(items: ContextMenuEntry[]): HTMLElement {
    const menu = document.createElement('div');
    menu.className = 'floating-context-menu';
    menu.setAttribute('role', 'menu');
    for (const item of items) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.tabIndex = -1;
      btn.setAttribute('role', 'menuitem');
      btn.className = 'server-dropdown-item' + ('danger' in item && item.danger ? ' danger' : '');
      btn.disabled = 'disabled' in item && item.disabled === true;
      const checked = 'checked' in item ? item.checked : undefined;
      if (checked !== undefined) {
        btn.setAttribute('role', 'menuitemradio');
        btn.setAttribute('aria-checked', String(checked));
      }
      const toggled = 'toggled' in item ? item.toggled : undefined;
      if (toggled !== undefined) {
        btn.setAttribute('role', 'menuitemcheckbox');
        btn.setAttribute('aria-checked', String(toggled));
      }
      if ('content' in item && item.content) {
        btn.setAttribute('aria-label', item.label);
        btn.innerHTML = item.content.toString();
        this.bindItem(menu, btn, item);
        menu.appendChild(btn);
        continue;
      }
      if (item.icon) {
        const icon = document.createElement('span');
        icon.className = 'material-symbols-outlined md-18' + ('iconClass' in item && item.iconClass ? ` ${item.iconClass}` : '');
        icon.setAttribute('aria-hidden', 'true');
        icon.textContent = item.icon;
        if ('iconColor' in item && item.iconColor) icon.style.color = item.iconColor;
        btn.appendChild(icon);
      }
      const label = document.createElement('span');
      label.textContent = item.label;
      if ('hint' in item && item.hint) {
        const hint = document.createElement('small');
        hint.className = 'context-menu-hint';
        hint.textContent = item.hint;
        label.append(hint);
      }
      btn.appendChild(label);
      if ('submenu' in item) {
        btn.setAttribute('aria-haspopup', 'menu');
        btn.setAttribute('aria-expanded', 'false');
        btn.setAttribute('aria-label', item.label);
        const arrow = document.createElement('span');
        arrow.className = 'material-symbols-outlined md-18 context-menu-trailing';
        arrow.textContent = 'chevron_right';
        arrow.setAttribute('aria-hidden', 'true');
        btn.appendChild(arrow);
        btn.addEventListener('pointerenter', () => this.openSubmenu(btn, item.submenu, false));
        btn.addEventListener('keydown', (event) => {
          if (event.key !== 'ArrowRight') return;
          event.preventDefault();
          this.openSubmenu(btn, item.submenu, true);
        });
      } else if (item.shortcut) {
        const shortcut = document.createElement('kbd');
        shortcut.className = 'context-menu-trailing';
        shortcut.textContent = item.shortcut;
        btn.appendChild(shortcut);
      } else if (checked) {
        const mark = document.createElement('span');
        mark.className = 'material-symbols-outlined md-18 context-menu-trailing';
        mark.setAttribute('aria-hidden', 'true');
        mark.textContent = 'check';
        btn.appendChild(mark);
      }
      this.bindItem(menu, btn, item);
      menu.appendChild(btn);
    }
    return menu;
  }

  private bindItem(menu: HTMLElement, btn: HTMLButtonElement, item: ContextMenuEntry): void {
    btn.addEventListener('pointerenter', () => {
      if (menu === this.menuEl && btn !== this.submenuTrigger) this.closeSubmenu();
    });
    btn.addEventListener('click', (e) => {
      e.stopPropagation();
      if ('submenu' in item && (!item.onClick ||
          (e.target instanceof Element && e.target.closest('.context-menu-trailing')))) {
        this.openSubmenu(btn, item.submenu, true);
        return;
      }
      const anchor = this.returnFocus;
      this.close();
      if (e.detail === 0 && anchor?.isConnected) anchor.focus({ preventScroll: true });
      item.onClick?.();
    });
  }

  private openSubmenu(trigger: HTMLButtonElement, items: ContextMenuItem[], focus: boolean): void {
    if (!this.menuEl || !items.length) return;
    if (this.submenuTrigger !== trigger) {
      this.closeSubmenu();
      const submenu = this.createMenu(items);
      submenu.classList.add('floating-context-submenu');
      submenu.id = `context-submenu-${++this.submenuId}`;
      submenu.setAttribute('aria-label', trigger.getAttribute('aria-label') ?? '');
      document.body.appendChild(submenu);
      this.submenuEl = submenu;
      this.submenuTrigger = trigger;
      trigger.setAttribute('aria-controls', submenu.id);
      trigger.setAttribute('aria-expanded', 'true');
      const parent = this.menuEl.getBoundingClientRect();
      const rect = trigger.getBoundingClientRect();
      const width = submenu.getBoundingClientRect().width;
      const x = parent.right + width > window.innerWidth - 12 ? parent.left - width : parent.right;
      this.positionMenu(submenu, x, rect.top);
      ownSurface(submenu, trigger);
      animateEnter(submenu);
    }
    if (focus) this.submenuEl?.querySelector<HTMLButtonElement>('button:not(:disabled)')?.focus({ preventScroll: true });
  }

  private positionMenu(menu: HTMLElement, x: number, y: number): void {
    // Keep the menu within the viewport.
    const viewport = viewportBounds();
    menu.style.maxWidth = `${Math.max(0, viewport.width - 24)}px`;
    menu.style.maxHeight = `${Math.max(0, viewport.height - 24)}px`;
    const rect = menu.getBoundingClientRect();
    let posX = x;
    let posY = y;
    if (posX + rect.width > viewport.right - 12) posX = viewport.right - rect.width - 12;
    if (posY + rect.height > viewport.bottom - 12) posY = viewport.bottom - rect.height - 12;
    if (posX < viewport.left + 12) posX = viewport.left + 12;
    if (posY < viewport.top + 12) posY = viewport.top + 12;
    menu.style.left = `${posX}px`;
    menu.style.top = `${posY}px`;
  }

  private attachDismiss(): void {
    const handleOutsideClick = (e: Event) => {
      if (e.target instanceof Node && this.menuEl
        && !this.menuEl.contains(e.target) && !this.submenuEl?.contains(e.target)
        && !(this.returnFocus instanceof HTMLButtonElement && this.returnFocus.contains(e.target))) this.close();
    };
    const handleKeyDown = (e: KeyboardEvent) => {
      if ((e.key === 'Escape' || e.key === 'ArrowLeft') && this.submenuEl) {
        e.preventDefault();
        e.stopPropagation();
        const trigger = this.submenuTrigger;
        this.closeSubmenu();
        trigger?.focus({ preventScroll: true });
        return;
      }
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        const anchor = this.returnFocus;
        this.close();
        anchor?.focus({ preventScroll: true });
      }
      if (e.key === 'Tab') this.close();
      if (['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(e.key) && this.menuEl) {
        e.preventDefault();
        const activeMenu = this.submenuEl?.contains(document.activeElement) ? this.submenuEl : this.menuEl;
        if (activeMenu === this.menuEl) this.closeSubmenu();
        const buttons = Array.from(activeMenu.querySelectorAll<HTMLButtonElement>('button:not(:disabled)'));
        const next = nextIndex(e.key, buttons.findIndex((button) => button === document.activeElement), buttons.length);
        if (next !== null) buttons[next].focus({ preventScroll: true });
      }
    };
    const handleResize = () => this.close();
    // A long list scrolling inside the menu or its submenu (many roles) does not move them;
    // the menu's own scroll only takes away a submenu that would drift off its row.
    const handleScroll = (e: Event) => {
      if (e.target instanceof Node && this.submenuEl?.contains(e.target)) return;
      if (e.target instanceof Node && this.menuEl?.contains(e.target)) { this.closeSubmenu(); return; }
      this.close();
    };

    // Opening happens after pointerdown/capture; no delayed callback may
    // install listeners after a menu has already been destroyed.
    document.addEventListener('pointerdown', handleOutsideClick, true);
    document.addEventListener('contextmenu', handleOutsideClick, true);
    window.addEventListener('keydown', handleKeyDown, true);
    window.addEventListener('resize', handleResize);
    window.addEventListener('scroll', handleScroll, true);

    this.unbindGlobalListeners.push(() => {
      document.removeEventListener('pointerdown', handleOutsideClick, true);
      document.removeEventListener('contextmenu', handleOutsideClick, true);
      window.removeEventListener('keydown', handleKeyDown, true);
      window.removeEventListener('resize', handleResize);
      window.removeEventListener('scroll', handleScroll, true);
    },
    appEvents.on('network.disconnected', () => {
      // A server in the background dropping changes nothing on screen.
      if (isForegroundEvent()) this.close();
    }),
    appEvents.on('voice.channel_changed', () => this.close()),
    appEvents.on('session.changed', () => this.close()));
  }

  public isOpenFor(anchor: HTMLElement): boolean {
    return this.menuEl !== null && this.returnFocus === anchor;
  }

  /** Whether the open menu was opened from inside `root`, e.g. a list about to be redrawn. */
  public isOpenWithin(root: HTMLElement): boolean {
    return this.menuEl !== null && this.returnFocus !== null && root.contains(this.returnFocus);
  }

  public isOpen(): boolean {
    return this.menuEl !== null;
  }

  public close(): void {
    this.closeSubmenu();
    if (this.anchorExpands) this.returnFocus?.setAttribute('aria-expanded', 'false');
    this.returnFocus = null;
    this.unbindGlobalListeners.forEach((u) => u());
    this.unbindGlobalListeners = [];
    if (this.menuEl) {
      removeWithMotion(this.menuEl);
      this.menuEl = null;
    }
  }

  private closeSubmenu(): void {
    this.submenuTrigger?.setAttribute('aria-expanded', 'false');
    this.submenuTrigger?.removeAttribute('aria-controls');
    this.submenuTrigger = null;
    if (this.submenuEl) removeWithMotion(this.submenuEl);
    this.submenuEl = null;
  }
}

export const contextMenu = new ContextMenu();
