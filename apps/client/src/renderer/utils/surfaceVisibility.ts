import { cancelSurfaceMotion, hideWithMotion, motionDuration, reducedMotion, showWithMotion, type SurfaceKind } from './surfaceMotion';
import { revealWithin, scrollParentOf } from './scroll';
import { onReducedMotionChange } from './motionPreference';

const expansions = new Map<HTMLElement, () => void>();
let watchingPreference = false;

/**
 * A panel the user just opened inside a modal, or a device menu, must not unfold below the fold.
 * Only user-driven openings move the view: a panel appearing because data
 * arrived (a list loading, a status changing) never scrolls on its own.
 */
function revealTarget(element: HTMLElement): HTMLElement | null {
  const modal = element.closest<HTMLElement>('.modal-backdrop, .audio-device-popover');
  if (!modal || !navigator.userActivation?.isActive) return null;
  return modal;
}

function reveal(element: HTMLElement, modal: HTMLElement | null): void {
  if (!modal || !element.isConnected || element.hidden || modal.hasAttribute('data-ui-closing')) return;
  const container = scrollParentOf(element, modal);
  if (container) revealWithin(container, element);
}

/**
 * The same reveal for a panel that unfolds through its own CSS transition (the
 * soundboard's grid rows): once it has unfolded, the modal scrolls the least
 * needed to show it, and only when the person opened it.
 */
export function revealWhenUnfolded(element: HTMLElement): void {
  const modal = revealTarget(element);
  if (!modal) return;
  const animated = getComputedStyle(element).transitionDuration.split(',').some((duration) => parseFloat(duration) > 0);
  if (reducedMotion() || !animated) {
    reveal(element, modal);
    return;
  }
  const stop = (): void => {
    element.removeEventListener('transitionend', unfolded);
    element.removeEventListener('transitioncancel', stop);
  };
  // Folding again before the end cancels the transition, and with it the reveal.
  const unfolded = (event: TransitionEvent): void => {
    if (event.target !== element || event.propertyName !== 'grid-template-rows') return;
    stop();
    reveal(element, modal);
  };
  element.addEventListener('transitionend', unfolded);
  element.addEventListener('transitioncancel', stop);
}

export function cancelVisibilityMotion(element: HTMLElement): void {
  expansions.get(element)?.();
  cancelSurfaceMotion(element);
}

/** Data refreshes must not restart an already-visible panel's entrance. */
export function setSurfaceVisible(
  element: HTMLElement, visible: boolean, kind: SurfaceKind = 'panel', display?: string, onHidden?: () => void,
): void {
  const closing = element.hasAttribute('data-ui-closing');
  const wasVisible = !element.hidden && element.style.display !== 'none' && !closing;
  if (visible === wasVisible) return;
  const style = getComputedStyle(element);
  const from = {
    height: element.hidden || element.style.display === 'none' ? '0px' : `${element.getBoundingClientRect().height}px`,
    paddingTop: style.paddingTop, paddingBottom: style.paddingBottom,
    marginTop: style.marginTop, marginBottom: style.marginBottom,
  };
  expansions.get(element)?.();
  const revealIn = visible ? revealTarget(element) : null;
  if (visible) {
    if (display !== undefined || element.style.display === 'none') element.style.display = display ?? '';
    showWithMotion(element, kind);
  } else if (!closing) hideWithMotion(element, kind, onHidden);
  if (kind !== 'panel' || reducedMotion() || !element.isConnected || element.hidden) {
    reveal(element, revealIn);
    return;
  }
  if (!watchingPreference) {
    watchingPreference = true;
    onReducedMotionChange(reduced => {
      if (reduced) for (const finish of [...expansions.values()]) finish();
    });
  }
  const overflow = element.style.overflow;
  element.style.overflow = 'hidden';
  const natural = getComputedStyle(element);
  const expanded = { height: `${element.getBoundingClientRect().height}px`, paddingTop: natural.paddingTop,
    paddingBottom: natural.paddingBottom, marginTop: natural.marginTop, marginBottom: natural.marginBottom };
  const collapsed = { height: '0px', paddingTop: '0px', paddingBottom: '0px', marginTop: '0px', marginBottom: '0px' };
  const animation = element.animate([
    from.height === '0px' ? collapsed : from, visible ? expanded : collapsed,
  ], { duration: motionDuration('panel'), easing: 'cubic-bezier(0.2, 0, 0, 1)', fill: 'both' });
  // Interruptions (closing again, reduced motion) call this without settling.
  const finish = (settled = false) => {
    if (expansions.get(element) !== finish) return;
    expansions.delete(element);
    animation.cancel();
    element.style.overflow = overflow;
    // Measured at its final size, and only when the opening actually completed.
    if (settled) reveal(element, revealIn);
  };
  expansions.set(element, finish);
  void animation.finished.then(() => finish(true), () => finish());
}
