import { t } from '../i18n';
import { html, type SafeHtml } from './html';

/** Whether a drag carries files from outside the app, and not text or a dragged element. */
function carriesFiles(event: DragEvent): boolean {
  return !!event.dataTransfer && [...event.dataTransfer.types].includes('Files');
}

export interface FileDropOptions {
  /** Whether this surface is the one on screen; while not, drags pass through untouched. */
  isActive(): boolean;
  /** Whether a drop would be taken now. A refused drag shows the "not allowed" cursor and no drop area. */
  canAccept(): boolean;
  accept(files: FileList): void;
  /** Element marked with `chat-drag-over` while files are over the surface: its drop area shows. */
  highlight: HTMLElement | null;
}

/**
 * Takes files dropped anywhere on `root`, showing the drop area while they are over
 * it. The chat, direct messages and the forum all receive files this way.
 */
export function bindFileDrop(root: HTMLElement, { isActive, canAccept, accept, highlight }: FileDropOptions): () => void {
  const listeners = new AbortController();
  const { signal } = listeners;
  // Entering a child element leaves its parent, so the drop area follows how deep the drag is.
  let depth = 0;
  const reset = () => {
    depth = 0;
    highlight?.classList.remove('chat-drag-over');
  };
  root.addEventListener('dragenter', (event) => {
    if (!isActive() || !carriesFiles(event)) return;
    event.preventDefault();
    depth++;
    if (canAccept()) highlight?.classList.add('chat-drag-over');
  }, { signal });
  root.addEventListener('dragover', (event) => {
    if (!isActive() || !carriesFiles(event) || !event.dataTransfer) return;
    event.preventDefault();
    event.dataTransfer.dropEffect = canAccept() ? 'copy' : 'none';
  }, { signal });
  root.addEventListener('dragleave', (event) => {
    if (!carriesFiles(event)) return;
    depth = Math.max(0, depth - 1);
    if (depth === 0) reset();
  }, { signal });
  root.addEventListener('drop', (event) => {
    reset();
    const files = event.dataTransfer?.files;
    if (!isActive() || !files?.length) return;
    // Taken or not, a file dropped here must never make the page open it.
    event.preventDefault();
    if (canAccept()) accept(files);
  }, { signal });
  return () => {
    listeners.abort();
    reset();
  };
}

/** What shows over a surface while files are dragged on it. Its container needs `position: relative`. */
export function renderDropOverlay(): SafeHtml {
  return html`<div class="chat-drop-overlay">
    <div class="drop-inner">
      <span class="material-symbols-outlined" style="font-size: 48px;" aria-hidden="true">upload_file</span>
      <div class="drop-title">${t('chat.dropTitle')}</div>
      <div class="drop-sub">${t('chat.dropSubtitle')}</div>
    </div>
  </div>`;
}
