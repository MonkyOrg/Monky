import { recentEmojis } from '../../emoji/recentEmojis';
import { t } from '../../i18n';
import { html } from '../../utils/html';
import { openModal, type ModalShell } from '../../utils/modalShell';
import { PHONE_PAGE_QUERY } from '../../utils/viewport';
import type { ContextMenuEntry } from '../ContextMenu';

/** The entry that opens the emoji picker: in the sheet it becomes the row of reactions. */
const REACT_ICON = 'add_reaction';

/**
 * What holding a message offers on a phone, in the sheet the mobile app opens: the reactions one tap away,
 * then each action. Owned by the conversation on screen, which closes it when it leaves.
 */
export class MessageActionSheet {
  private shell: ModalShell | null = null;

  /** False when this is not a phone, where the same entries belong in a menu at the pointer. */
  public open(title: string, entries: ContextMenuEntry[], onReact: (emoji: string) => void): boolean {
    if (!window.matchMedia(PHONE_PAGE_QUERY).matches) return false;
    this.close();
    const more = entries.find((entry) => entry.icon === REACT_ICON);
    const actions = entries.filter((entry) => entry !== more);
    const emojis = more ? recentEmojis.quick() : [];
    const sheet = openModal({
      backdropClass: 'compact-call-sheet',
      label: title,
      closeWithSession: true,
      initialFocus: '.modal-card',
      card: html`<div class="modal-card modal-sheet" tabindex="-1">
        <div class="compact-sheet-grabber" aria-hidden="true"></div>
        <div class="modal-header"><h2 class="modal-title">${title}</h2>
          <button type="button" class="btn btn-icon" data-modal-close aria-label="${t('common.close')}">
            <span class="material-symbols-outlined" aria-hidden="true">close</span>
          </button></div>
        ${more ? html`<div class="message-sheet-reactions">
          ${emojis.map((emoji, index) => html`<button type="button" class="message-sheet-reaction" data-sheet-reaction="${index}"
            aria-label="${t('chat.addReaction')} ${emoji}">${emoji}</button>`)}
          <button type="button" class="message-sheet-reaction" data-sheet-more aria-label="${t('chat.addReaction')}">
            <span class="material-symbols-outlined" aria-hidden="true">${REACT_ICON}</span></button></div>` : null}
        <div class="compact-call-action-list">${actions.map((entry, index) => {
          const disabled = 'disabled' in entry && !!entry.disabled;
          const danger = 'danger' in entry && !!entry.danger;
          const reason = 'hint' in entry ? entry.hint : undefined;
          return html`<button type="button" class="compact-call-action ${danger ? 'compact-call-action--danger' : ''}" data-sheet-action="${index}"
            ${disabled ? html`aria-disabled="true"` : null} ${reason ? html`aria-describedby="message-sheet-reason-${index}"` : null}>
            <span class="material-symbols-outlined" aria-hidden="true">${entry.icon}</span>
            <span class="compact-call-action__text"><span>${entry.label}</span>
              ${reason ? html`<span class="compact-call-action__reason" id="message-sheet-reason-${index}">${reason}</span>` : null}</span>
          </button>`;
        })}</div></div>`,
    });
    this.shell = sheet;
    sheet.card.addEventListener('click', (event) => {
      const button = event.target instanceof Element ? event.target.closest<HTMLElement>('.message-sheet-reaction, .compact-call-action') : null;
      if (!button || button.getAttribute('aria-disabled') === 'true') return;
      sheet.close('button');
      const { sheetReaction, sheetAction } = button.dataset;
      if (sheetReaction !== undefined) onReact(emojis[Number(sheetReaction)]);
      else if (sheetAction !== undefined) actions[Number(sheetAction)]?.onClick?.();
      else more?.onClick?.();
    }, { signal: sheet.signal });
    return true;
  }

  public close(): void {
    this.shell?.close(undefined, true);
    this.shell = null;
  }
}
