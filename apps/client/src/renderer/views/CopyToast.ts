import { escapeHtml } from '../utils/html';
import { animateEnter, cancelSurfaceMotion, removeWithMotion } from '../utils/surfaceMotion';
import { t } from '../i18n';
import { haptic } from '../utils/haptics';

let clearActiveToast: (() => void) | null = null;

export interface ToastAction {
  label: string;
  run(): void;
}

type ToastIcon = 'check_circle' | 'info' | 'warning' | 'error' | 'notifications_active' | 'mic_off' | 'headset_off';

/**
 * Feedback shares one slot; never stack toasts. Every toast can be closed before it expires,
 * since it may cover what the user wants to click; the rest of it still lets clicks through.
 */
function showToast(
  message: string,
  icon: ToastIcon,
  durationMs: number | null,
  variant: 'default' | 'warning' | 'danger' | 'attention' = 'default',
  notice?: { title: string; action?: ToastAction; actions?: readonly ToastAction[] },
): () => void {
  const actions = notice?.actions ?? (notice?.action ? [notice.action] : []);
  clearActiveToast?.();
  for (const closing of document.querySelectorAll<HTMLElement>('.chat-copy-toast[data-ui-closing]')) {
    cancelSurfaceMotion(closing);
    closing.remove();
  }
  const toast = document.createElement('div');
  toast.className = `chat-copy-toast${variant === 'default' ? '' : ` chat-copy-toast--${variant}`}${notice ? ' chat-copy-toast--notice' : ''}`;
  toast.setAttribute('role', variant === 'danger' ? 'alert' : 'status');
  toast.setAttribute('aria-atomic', 'true');
  const dismiss = escapeHtml(t('toast.dismiss'));
  const label = `<span class="chat-copy-toast-label">${escapeHtml(message)}</span>`;
  const buttons = actions.map((action, index) =>
    `<button type="button" class="chat-copy-toast-action" data-toast-action="${index}">${escapeHtml(action.label)}</button>`).join('');
  toast.innerHTML = `
    <span class="material-symbols-outlined md-18" aria-hidden="true">${icon}</span>
    ${notice ? `<span class="chat-copy-toast-text">
      <strong class="chat-copy-toast-title">${escapeHtml(notice.title)}</strong>${label}
      ${actions.length > 1 ? `<span class="chat-copy-toast-actions">${buttons}</span>` : ''}
    </span>${actions.length === 1 ? buttons : ''}` : label}
    <button type="button" class="chat-copy-toast-close" aria-label="${dismiss}" title="${dismiss}">
      <span class="material-symbols-outlined md-16" aria-hidden="true">close</span>
    </button>
  `;
  // Closing from the keyboard returns focus to where it was when the toast appeared.
  const previousFocus = document.activeElement instanceof HTMLElement && document.activeElement !== document.body
    ? document.activeElement : null;
  document.body.appendChild(toast);
  animateEnter(toast, 'notice');
  if (variant === 'danger') haptic('error');
  let closed = false;
  const clear = (): void => {
    if (closed) return;
    closed = true;
    if (timeout !== undefined) window.clearTimeout(timeout);
    if (toast.contains(document.activeElement) && previousFocus?.isConnected) previousFocus.focus({ preventScroll: true });
    removeWithMotion(toast, 'notice');
    if (clearActiveToast === clear) clearActiveToast = null;
  };
  toast.querySelector('.chat-copy-toast-close')?.addEventListener('click', clear);
  toast.querySelectorAll<HTMLButtonElement>('[data-toast-action]').forEach((button) => {
    button.addEventListener('click', () => {
      clear();
      actions[Number(button.dataset.toastAction)]?.run();
    });
  });
  const timeout = durationMs === null ? undefined : window.setTimeout(clear, durationMs);
  clearActiveToast = clear;
  return clear;
}

export function showCopyToast(message: string): () => void {
  return showToast(message, 'check_circle', 1600);
}

/** A null duration disables automatic dismissal; another toast can still replace this one. */
export function showInfoToast(message: string, durationMs: number | null = 3200): () => void {
  return showToast(message, 'info', durationMs);
}

export function showWarningToast(message: string, durationMs: number | null = 5000): () => void {
  return showToast(message, 'warning', durationMs, 'warning');
}

export function showSuccessToast(message: string, durationMs = 3200): () => void {
  return showToast(message, 'check_circle', durationMs);
}

export function showErrorToast(message: string, durationMs = 5000): () => void {
  return showToast(message, 'error', durationMs, 'danger');
}

/**
 * A failure the person should notice without it covering what they are doing
 * (the call's stage on a phone): a titled alert toast, optionally with the
 * one action that fixes it.
 */
export function showErrorNotice(
  notice: { title: string; message: string; action?: ToastAction },
  durationMs = 10000,
): () => void {
  return showToast(notice.message, 'error', durationMs, 'danger', { title: notice.title, action: notice.action });
}

/** Someone wants the person's attention: a titled toast in the accent colour, optionally with what answers it. */
export function showAttentionNotice(
  notice: { title: string; message: string; action?: ToastAction },
  durationMs = 8000,
): () => void {
  return showToast(notice.message, 'notifications_active', durationMs, 'attention', { title: notice.title, action: notice.action });
}

/** A moderator turned the person's microphone or audio off: a titled toast with the action that turns it back on. */
export function showSoftMuteNotice(
  notice: { title: string; message: string; action?: ToastAction; icon: 'mic_off' | 'headset_off' },
  durationMs = 8000,
): () => void {
  return showToast(notice.message, notice.icon, durationMs, 'default', { title: notice.title, action: notice.action });
}

/** A choice offered to the person: a titled toast with its answers, which stays long enough to be read and decided. */
export function showOfferNotice(
  notice: { title: string; message: string; actions: readonly ToastAction[]; icon?: 'notifications_active' },
  durationMs = 20000,
): () => void {
  return showToast(notice.message, notice.icon ?? 'info', durationMs, notice.icon ? 'attention' : 'default', { title: notice.title, actions: notice.actions });
}
