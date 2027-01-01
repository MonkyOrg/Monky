import { t } from '../../i18n';
import { appEvents } from '../../core/EventBus';
import { voiceStore } from '../../stores/voiceStore';
import { html } from '../../utils/html';
import { openModal, type ModalShell } from '../../utils/modalShell';
import { cancelCompactPageTransition, cancelSurfaceMotion, hasOwnedSurface, topModal, transitionCompactPage } from '../../utils/surfaceMotion';
import { COMPACT_VIEWPORT_QUERY, PHONE_LANDSCAPE_QUERY } from '../../utils/viewport';
import { settingsModal } from '../SettingsModal';
import { ImmersiveStageChrome } from './ImmersiveStageChrome';

type Panel = 'content' | 'navigation' | 'members';

let nextReasonId = 0;

/** One row of the call's "More options" sheet. */
interface CallAction {
  icon: string;
  label: string;
  run: () => void;
  disabled?: boolean;
  /** The desktop-only feature that locks this row, and why it cannot be used here. */
  desktopOnly?: string;
  reason?: string;
}

/** The row that stands for a button the compact call bar has no room for. */
function buttonAction(button: HTMLButtonElement | null): CallAction | null {
  if (!button || button.hidden) return null;
  const { desktopOnly, tooltip } = button.dataset;
  return {
    icon: button.querySelector('.material-symbols-outlined')?.textContent ?? 'settings',
    label: button.title || button.getAttribute('aria-label') || '',
    run: () => { if (button.isConnected && !button.disabled) button.click(); },
    disabled: button.disabled,
    desktopOnly,
    // Touch never shows a tooltip, so a locked action explains itself on its own line.
    reason: desktopOnly ? tooltip : undefined,
  };
}

/** Compact navigation is transient: it never changes the saved desktop sidebar preferences. */
export class ResponsiveShell {
  private panel: Panel = 'navigation';
  /** Where the members' back arrow leads: the page they were opened from. */
  private beforeMembers: Panel = 'content';
  private show: ((panel: Panel, focus: boolean) => void) | null = null;

  public showContent(): void {
    if (this.show) this.show('content', true);
    else this.panel = 'content';
  }

  public showMembers(): void {
    this.show?.('members', true);
  }

  public toggle(sidebar: 'navigation' | 'members'): boolean {
    if (!this.show || !window.matchMedia(COMPACT_VIEWPORT_QUERY).matches) return false;
    this.show(this.panel === sidebar ? 'content' : sidebar, true);
    return true;
  }

  public bind(layout: HTMLElement): () => void {
    const lifetime = new AbortController();
    const { signal } = lifetime;
    let callOptions: ModalShell | null = null;
    let callOptionsSource: Element | null = null;
    let pagePending = false;
    const compact = window.matchMedia(COMPACT_VIEWPORT_QUERY);
    // On a phone on its side, navigation and content share the screen instead of taking turns.
    const landscape = window.matchMedia(PHONE_LANDSCAPE_QUERY);
    const isSplit = (): boolean => compact.matches && landscape.matches;
    const center = layout.querySelector<HTMLElement>(':scope > .main-center-column');
    const rail = layout.querySelector<HTMLElement>(':scope > .server-rail');
    const navigation = layout.querySelector<HTMLElement>(':scope > .channels-sidebar, :scope > .home-sidebar-shell');
    const members = layout.querySelector<HTMLElement>(':scope > .members-sidebar');
    const voiceChat = layout.querySelector<HTMLElement>(':scope > .voice-channel-chat-panel');
    const footer = layout.querySelector<HTMLElement>('.user-control-bar');
    if (!center || !rail || !navigation || !footer) return () => lifetime.abort();

    const stageChrome = new ImmersiveStageChrome(layout, signal);
    const toolbar = document.createElement('nav');
    toolbar.className = 'compact-navigation';
    toolbar.setAttribute('aria-label', t('responsive.navigation'));
    toolbar.innerHTML = String(html`
      <button type="button" class="btn btn-icon compact-back-button" data-compact-back
        aria-label="${t('main.showNavigationSidebar')}" aria-controls="server-rail compact-navigation-panel" aria-expanded="false">
        <span class="material-symbols-outlined" aria-hidden="true">arrow_back</span>
      </button>
      <button type="button" class="btn btn-icon compact-search-button" data-compact-search
        aria-label="${t('messageSearch.title')}" aria-expanded="false">
        <span class="material-symbols-outlined" aria-hidden="true">search</span>
      </button>
      ${members ? html`<button type="button" class="btn btn-icon" data-compact-toggle="members"
        aria-label="${t('main.showMembersSidebar')}" aria-controls="compact-members-panel" aria-expanded="false">
        <span class="material-symbols-outlined" aria-hidden="true">group</span>
      </button>` : null}
    `);
    const footerSlot = document.createElement('div');
    footerSlot.className = 'compact-footer';
    // Move the existing controls, not a second copy: listeners, media and notices keep their owner.
    const footerPlace = document.createComment('user controls');
    footer.before(footerPlace);
    layout.prepend(toolbar);
    layout.append(footerSlot);
    const panels = [
      { element: center, panel: 'content', id: 'compact-content-panel' },
      { element: rail, panel: 'navigation', id: rail.id },
      { element: navigation, panel: 'navigation', id: 'compact-navigation-panel' },
      ...members ? [{ element: members, panel: 'members', id: 'compact-members-panel' }] : [],
      ...voiceChat ? [{ element: voiceChat, panel: 'content', id: voiceChat.id }] : [],
    ].map(entry => ({ ...entry, inert: entry.element.inert, originalId: entry.element.id }));
    panels.forEach(({ element, id }) => { element.id = id; });

    const apply = (panel: Panel, focus: boolean): void => {
      const previous = this.panel;
      this.panel = panel === 'members' && !members ? 'content' : panel;
      const active = document.activeElement;
      const split = isSplit();
      const stage = !!center.querySelector('.voice-stage-container');
      const chatOpen = !!voiceChat && !voiceChat.hidden;
      // The call chat never hides the stage: beside it on a split screen, below it in portrait.
      const chatBeside = chatOpen && stage && compact.matches;
      const coveredByChat = chatOpen && !chatBeside;
      if (compact.matches) {
        if (footer.parentElement !== footerSlot) footerSlot.append(footer);
      } else if (footer.previousSibling !== footerPlace) footerPlace.after(footer);
      layout.toggleAttribute('data-compact', compact.matches);
      layout.toggleAttribute('data-compact-split', split);
      layout.dataset.compactPanel = this.panel;
      layout.toggleAttribute('data-compact-call', !!voiceStore.currentVoiceChannelId);
      layout.toggleAttribute('data-compact-stage', stage && !coveredByChat);
      layout.toggleAttribute('data-compact-chat-beside', chatBeside);
      // Its stage-over-chat rows belong to the call panel: the channel list or members keep the whole screen.
      layout.toggleAttribute('data-compact-chat-below', chatBeside && !split && this.panel === 'content');
      const immersive = split && this.panel === 'content' && stage && !coveredByChat;
      layout.toggleAttribute('data-compact-immersive', immersive && !chatBeside);
      stageChrome.setActive(immersive && !chatBeside);
      if (layout.hasAttribute('data-compact-stage') && !chatBeside || !layout.querySelector('.message-search-launch')) {
        layout.removeAttribute('data-compact-search-open');
        toolbar.querySelector('[data-compact-search]')?.setAttribute('aria-expanded', 'false');
      }
      for (const controls of center.querySelectorAll<HTMLElement>('.stage-call-controls')) {
        if (controls.querySelector('[data-compact-call-options]')) continue;
        const more = document.createElement('button');
        more.type = 'button';
        more.className = 'btn btn-icon compact-call-options';
        more.dataset.compactCallOptions = '';
        more.setAttribute('aria-label', t('chat.moreActions'));
        more.innerHTML = '<span class="material-symbols-outlined" aria-hidden="true">more_horiz</span>';
        controls.querySelector('#stage-btn-leave')?.before(more);
      }
      panels.forEach(({ element, panel: owned, inert }) => {
        if (!compact.matches) element.inert = inert;
        else if (element === center && coveredByChat) element.inert = true;
        else if (!split) element.inert = owned !== this.panel;
        else if (owned === 'members') element.inert = this.panel !== 'members';
        else element.inert = owned === 'navigation' && immersive;
      });
      for (const button of toolbar.querySelectorAll<HTMLButtonElement>('[data-compact-toggle]')) {
        const selected = button.dataset.compactToggle === this.panel;
        if (button.dataset.compactToggle !== 'content') button.setAttribute('aria-expanded', String(selected));
      }
      const navButton = toolbar.querySelector<HTMLButtonElement>('[data-compact-back]')!;
      navButton.setAttribute('aria-label', t(this.panel === 'members' && this.beforeMembers === 'content' ? 'responsive.content' : 'main.showNavigationSidebar'));
      const membersButton = toolbar.querySelector<HTMLButtonElement>('[data-compact-toggle="members"]');
      membersButton?.setAttribute('aria-label', t(this.panel === 'members' ? 'main.hideMembersSidebar' : 'main.showMembersSidebar'));
      if (split) {
        // Both columns stay on screen, so focus only moves into the drawer or off what just disappeared.
        const lost = !(active instanceof HTMLElement) || active === document.body
          || !!active.closest('[inert]') || active.getClientRects().length === 0;
        const target = focus && this.panel === 'members'
          ? members?.querySelector<HTMLElement>('button:not([disabled]), [tabindex="0"]')
          : !lost ? null
          : previous === 'members' ? membersButton
          : immersive ? navButton
          : navigation.querySelector<HTMLElement>('button:not([disabled]), [tabindex="0"]');
        target?.focus({ preventScroll: true });
      } else if (focus || (active instanceof HTMLElement && (active.closest('[inert]') || toolbar.contains(active)))) {
        // Never autofocus the composer on a phone: opening a channel must not summon the keyboard.
        if (compact.matches) {
          const target = this.panel === 'navigation'
            ? navigation.querySelector<HTMLElement>('button:not([disabled]), [tabindex="0"]')
            : navButton;
          target?.focus({ preventScroll: true });
        } else if (active instanceof HTMLElement && toolbar.contains(active)) {
          const target = center.querySelector<HTMLElement>('button, [tabindex="0"], input, textarea');
          target?.focus({ preventScroll: true });
        }
      }
    };
    const show = (panel: Panel, focus: boolean): void => {
      if (!compact.matches) { this.panel = panel; return; }
      if (isSplit()) {
        cancelCompactPageTransition(layout);
        pagePending = false;
        apply(panel, focus);
        return;
      }
      const changed = this.panel !== panel;
      if (changed && panel === 'members') this.beforeMembers = this.panel;
      this.panel = panel;
      if (changed) {
        // The page snapshot replaces surface motion; staying on the page keeps a chat that is still opening.
        panels.forEach(({ element }) => cancelSurfaceMotion(element));
        pagePending = true;
        transitionCompactPage(layout, () => {
          pagePending = false;
          apply(panel, focus);
        }, panel === 'navigation' ? -1 : 1);
      } else {
        cancelCompactPageTransition(layout);
        pagePending = false;
        apply(panel, focus);
      }
    };
    this.show = show;
    toolbar.addEventListener('click', event => {
      if (!(event.target instanceof Element)) return;
      if (event.target.closest('[data-compact-back]')) {
        show(this.panel === 'members' && !isSplit() ? this.beforeMembers : this.panel === 'members' ? 'content' : 'navigation', true);
        return;
      }
      if (event.target.closest('[data-compact-search]')) {
        const open = !layout.hasAttribute('data-compact-search-open');
        layout.toggleAttribute('data-compact-search-open', open);
        toolbar.querySelector('[data-compact-search]')?.setAttribute('aria-expanded', String(open));
        const searchHost = voiceChat && !voiceChat.hidden ? voiceChat : center;
        if (open) searchHost.querySelector<HTMLInputElement>('.message-search-launch')?.focus();
        return;
      }
      const panel = event.target instanceof Element
        ? event.target.closest<HTMLElement>('[data-compact-toggle]')?.dataset.compactToggle : undefined;
      if (panel === 'content' || panel === 'navigation' || panel === 'members') {
        show(panel === this.panel ? 'content' : panel, true);
      }
    }, { signal });
    layout.addEventListener('click', event => {
      if (!(event.target instanceof Element) || !event.target.closest('[data-compact-call-options]')) return;
      const source = event.target.closest('.stage-call-controls');
      if (!source) return;
      callOptions?.close('owner', true);
      callOptionsSource = source;
      const stageAction = (id: string) => buttonAction(source.querySelector<HTMLButtonElement>(id));
      const actions = [
        { icon: 'auto_awesome', label: t('cameraEffects.title'), run: () => void settingsModal.open('voice_video', 'camera') },
        stageAction('#stage-btn-screen'),
        stageAction('#stage-btn-overlay'),
        { icon: 'volume_up', label: t('callAudio.title'), run: () => void settingsModal.open('voice_video') },
        stageAction('#stage-btn-soundboard'),
        buttonAction(footer.querySelector<HTMLButtonElement>('#bar-btn-settings')),
      ].filter((action): action is CallAction => action !== null);
      const sheet = openModal({
        backdropClass: 'compact-call-sheet',
        label: t('chat.moreActions'),
        signal,
        closeWithSession: true,
        initialFocus: '.modal-card',
        onClose: () => { if (callOptions === sheet) callOptions = null; },
        card: html`<div class="modal-card modal-sheet" tabindex="-1">
          <div class="compact-sheet-grabber" aria-hidden="true"></div>
          <div class="modal-header"><h2 class="modal-title">${t('chat.moreActions')}</h2>
            <button type="button" class="btn btn-icon" data-modal-close aria-label="${t('common.close')}">
              <span class="material-symbols-outlined" aria-hidden="true">close</span>
            </button></div>
          <div class="compact-call-action-list">${actions.map(({ icon, label, disabled, desktopOnly, reason }, index) => {
            const reasonId = `compact-call-reason-${++nextReasonId}`;
            return html`
            <button type="button" class="compact-call-action" data-call-action="${index}" ${disabled ? html`disabled` : null}
              ${desktopOnly ? html`aria-disabled="true" data-desktop-only="${desktopOnly}"` : null}
              ${reason ? html`aria-describedby="${reasonId}"` : null}>
              <span class="material-symbols-outlined" aria-hidden="true">${icon}</span>
              <span class="compact-call-action__text"><span>${label}</span>
                ${reason ? html`<span class="compact-call-action__reason" id="${reasonId}">${reason}</span>` : null}</span>
            </button>`;
          })}</div></div>`,
      });
      callOptions = sheet;
      sheet.card.addEventListener('click', event => {
        const action = event.target instanceof Element ? event.target.closest<HTMLElement>('[data-call-action]') : null;
        if (!action) return;
        sheet.close('button');
        actions[Number(action.dataset.callAction)]?.run();
      }, { signal: sheet.signal });
    }, { signal });
    // The members drawer covers the conversation; touching anything outside it puts it away.
    layout.addEventListener('pointerdown', event => {
      if (this.panel !== 'members' || !isSplit() || !(event.target instanceof Element)
        || members?.contains(event.target) || event.target.closest('[data-compact-toggle="members"]')) return;
      show('content', false);
    }, { signal });
    document.addEventListener('keydown', event => {
      if (event.key !== 'Escape' || event.defaultPrevented || !compact.matches || this.panel === 'navigation'
        || topModal() || hasOwnedSurface(layout)) return;
      // Side by side, leaving a plain conversation for navigation would change nothing on screen.
      if (isSplit() && this.panel === 'content' && !layout.hasAttribute('data-compact-stage')
        && !layout.hasAttribute('data-compact-search-open')) return;
      event.preventDefault();
      if (layout.hasAttribute('data-compact-search-open')) {
        layout.removeAttribute('data-compact-search-open');
        const search = toolbar.querySelector<HTMLButtonElement>('[data-compact-search]');
        search?.setAttribute('aria-expanded', 'false');
        search?.focus({ preventScroll: true });
      } else show(this.panel === 'members' ? 'content' : 'navigation', true);
    }, { signal });
    const relayout = (): void => {
      cancelCompactPageTransition(layout);
      pagePending = false;
      apply(this.panel, false);
    };
    compact.addEventListener('change', relayout, { signal });
    landscape.addEventListener('change', relayout, { signal });
    const observer = new MutationObserver(records => {
      if (callOptions && !callOptionsSource?.isConnected) callOptions.close('owner', true);
      if (!pagePending && records.some(record => record.target === voiceChat || [...record.addedNodes, ...record.removedNodes]
        .some(node => node instanceof Element && (node.matches('.voice-stage-container, .stage-call-controls')
          || node.querySelector('.voice-stage-container, .stage-call-controls'))))) apply(this.panel, false);
    });
    if (voiceChat) observer.observe(voiceChat, { attributes: true, attributeFilter: ['hidden'] });
    observer.observe(center, { childList: true, subtree: true });
    const unbindVoice = appEvents.on('voice.channel_changed', () => {
      callOptions?.close('owner', true);
      if (!pagePending) apply(this.panel, false);
    });
    apply(this.panel, false);

    return () => {
      cancelCompactPageTransition(layout);
      lifetime.abort();
      observer.disconnect();
      unbindVoice();
      if (this.show === show) this.show = null;
      panels.forEach(({ element, inert, originalId }) => {
        cancelSurfaceMotion(element);
        element.inert = inert;
        element.id = originalId;
      });
      footerPlace.after(footer);
      footerPlace.remove();
      toolbar.remove();
      footerSlot.remove();
      layout.removeAttribute('data-compact');
      layout.removeAttribute('data-compact-split');
      layout.removeAttribute('data-compact-call');
      layout.removeAttribute('data-compact-stage');
      layout.removeAttribute('data-compact-chat-beside');
      layout.removeAttribute('data-compact-chat-below');
      layout.removeAttribute('data-compact-immersive');
      layout.removeAttribute('data-compact-search-open');
      center.querySelectorAll('[data-compact-call-options]').forEach(button => button.remove());
      delete layout.dataset.compactPanel;
    };
  }
}
