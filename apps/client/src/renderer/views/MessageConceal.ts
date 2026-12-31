import {
  CONCEAL_CHOICES, concealChoiceOf, concealChoiceText, concealFromChoice, concealReasonOf, concealedMessageText,
  concealedTextShape, type ConcealChoice,
} from '@monky/client-core';
import { MESSAGE_CONCEAL_TEXT_MAX_LENGTH, type MessageConceal, type MessageConcealReason, type MessageConcealRequest } from '@monky/shared';
import { t } from '../i18n';
import { renderChoiceCards, selectChoiceCard } from '../utils/formControls';
import { html, type SafeHtml } from '../utils/html';
import { openModal } from '../utils/modalShell';
import { setSurfaceVisible } from '../utils/surfaceVisibility';
import type { ContextMenuEntry } from './ContextMenu';
import { showInfoToast } from './CopyToast';

/** On every control that opens or covers a hidden message; the feed listens for it. */
export const CONCEAL_TOGGLE = '[data-conceal-toggle]';
const SWITCH = ':is(#btn-conceal, .chat-format-conceal, [data-conceal-switch])';
const CHOICE = 'data-conceal-choice';

const CHOICE_ICONS: Record<'none' | MessageConcealReason | 'other', string> = {
  none: 'visibility_off',
  spoiler: 'theaters',
  surprise: 'celebration',
  sensitive: 'warning',
  other: 'edit',
};

/** Where each piece of confetti lands, as a share of half the cover, and how much it spins. */
const CONFETTI = [
  [-0.9, -0.5, -320], [-0.7, 0.3, 260], [-0.62, -0.95, 420], [-0.45, -0.35, -200], [-0.34, 0.6, 300], [-0.22, -0.8, -380],
  [-0.08, -1, 240], [0.1, -0.6, -280], [0.24, -0.95, 360], [0.32, 0.55, -240], [0.46, -0.4, 320], [0.58, -0.85, -420],
  [0.72, 0.25, 220], [0.88, -0.6, -300],
] as const;
/** Where each question mark rises, in percent of the width, and when, in milliseconds. */
const QUESTIONS = [[8, 120], [26, 420], [50, 0], [72, 300], [90, 560]] as const;

/** The little scene a cover plays while pointed at or focused, one for each reason. Decorative. */
function renderConcealScene(choice: ConcealChoice): SafeHtml | '' {
  const pieces: Partial<Record<ConcealChoice, SafeHtml[]>> = {
    spoiler: [html`<i></i><i></i><i></i>`],
    surprise: CONFETTI.map(([x, y, turn]) => html`<i style="--x:${x};--y:${y};--turn:${turn}deg"></i>`),
    sensitive: [html`<i></i><i></i>`],
    other: QUESTIONS.map(([left, delay]) => html`<i style="left:${left}%;animation-delay:${delay}ms"></i>`),
  };
  const scene = pieces[choice];
  return scene ? html`<span class="chat-conceal-scene" aria-hidden="true">${scene}</span>` : '';
}

function renderSealIcon(choice: ConcealChoice): SafeHtml {
  const peeks = choice === 'none' || choice === 'other';
  return html`<span class="chat-conceal-icon" aria-hidden="true">
    <span class="material-symbols-outlined md-20" aria-hidden="true">${peeks ? 'visibility_off' : CHOICE_ICONS[choice]}</span>${
    peeks ? html`<span class="material-symbols-outlined md-20" aria-hidden="true">visibility</span>` : ''}
  </span>`;
}

export interface ConcealedMedia {
  kind: 'image' | 'video' | 'sticker';
  src?: string;
  /** A direct message's file, whose picture is read from the device once it is in the page. */
  direct?: { messageId: string; fileId: string };
}

/** What a hidden message is made of, so that its cover takes the room and the look of the content. */
export interface ConcealedContent {
  text?: string;
  media?: readonly ConcealedMedia[];
  /** The media share the box of the carousel; the cover shows the first. */
  album?: boolean;
  /** Files, audios, polls: anything drawn as a card. */
  cards?: number;
}

function renderConcealedMedia({ kind, src, direct }: ConcealedMedia): SafeHtml {
  // Its own classes: the viewer, "Copy image" and the image menu look for those of the open picture.
  const picture = kind === 'video'
    ? html`<video src="${src ?? ''}" preload="metadata" muted playsinline tabindex="-1"></video>`
    : html`<img alt="" draggable="false"${src ? html` src="${src}"` : ''}${
      direct ? html` data-dm-image="${direct.messageId}:${direct.fileId}"` : ''}>`;
  return html`<span class="chat-conceal-media chat-conceal-media--${kind}"${
    direct ? html` data-dm-message="${direct.messageId}" data-dm-file="${direct.fileId}"` : ''}>${picture}</span>`;
}

/**
 * What a hidden message shows until the reader opens it: its pictures blurred beyond recognition, at
 * their own size, and bars in place of words and cards. No text or file name of it is in here.
 */
export function renderConcealCover(conceal: MessageConceal, { text = '', media = [], album = false, cards = 0 }: ConcealedContent): SafeHtml {
  const touch = window.matchMedia('(hover: none) and (pointer: coarse)').matches;
  const pictures = album ? media.slice(0, 1) : media;
  const choice = concealChoiceOf(conceal);
  const classes = `chat-conceal-cover chat-conceal-cover--${choice}${media.length ? ' chat-conceal-cover--media' : ''}${album ? ' chat-conceal-cover--album' : ''}`;
  return html`<button type="button" class="${classes}" data-conceal-toggle aria-expanded="false">
    <span class="chat-conceal-shape" aria-hidden="true">
      ${concealedTextShape(text).map(words => html`<span class="chat-conceal-line">${
        words.map(width => html`<span class="chat-conceal-bar" style="width:${width}ch"></span>`)}</span>`)}
      ${pictures.length ? html`<span class="chat-conceal-pictures">${pictures.map(renderConcealedMedia)}</span>` : ''}
      ${Array.from({ length: Math.min(cards, 3) }, () => html`<span class="chat-conceal-card">
        <span class="chat-conceal-bar"></span><span class="chat-conceal-bar"></span></span>`)}
    </span>
    <span class="chat-conceal-seal">
      ${renderSealIcon(choice)}
      <span class="chat-conceal-cover-text">
        <span class="chat-conceal-cover-title">${concealedMessageText(conceal)}</span>
        <span class="chat-conceal-cover-hint">${conceal.byModerator ? html`${t('chat.concealByModerator')} ` : ''}${
          t(touch ? 'chat.concealTapHint' : 'chat.concealClickHint')}</span>
      </span>
    </span>
    ${renderConcealScene(choice)}
  </button>`;
}

/** Keeps focus on the control after the reader opened or covered a message, and sharpens what was opened. */
export function settleConcealToggle(row: HTMLElement | undefined | null): void {
  const toggle = row?.querySelector<HTMLElement>(CONCEAL_TOGGLE);
  toggle?.focus({ preventScroll: true });
  // Set on the element, not in its markup: a later redraw of the row must not play it again.
  if (toggle?.getAttribute('aria-expanded') === 'true') row?.classList.add('chat-message-row--unveiling');
}

/** Goes under the content of a hidden message the reader opened. */
export function renderConcealCollapse(conceal: MessageConceal): SafeHtml {
  const reason = concealReasonOf(conceal);
  return html`<button type="button" class="chat-conceal-collapse" data-conceal-toggle aria-expanded="true">
    <span class="material-symbols-outlined md-14" aria-hidden="true">visibility_off</span>
    <span>${t('chat.concealCollapse')}</span>${reason ? html`<span class="chat-conceal-collapse-reason">${reason}</span>` : ''}
  </button>`;
}

function renderReasonPicker(prefix: string, conceal: MessageConcealRequest | null): SafeHtml {
  const choice = concealChoiceOf(conceal);
  return html`${renderChoiceCards({
    id: `${prefix}-choices`,
    label: t('chat.concealReasonTitle'),
    attribute: CHOICE,
    choices: CONCEAL_CHOICES.map(value => ({ value, title: concealChoiceText(value), icon: CHOICE_ICONS[value] })),
    selected: choice,
  })}
  <div class="form-group chat-conceal-text"${choice === 'other' ? '' : html` hidden`}>
    <label for="${prefix}-text">${t('chat.concealTextLabel')}</label>
    <input type="text" id="${prefix}-text" maxlength="${MESSAGE_CONCEAL_TEXT_MAX_LENGTH}" autocomplete="off"
      placeholder="${t('chat.concealTextPlaceholder')}" value="${conceal?.text ?? ''}">
  </div>`;
}

interface ReasonPicker {
  read(): MessageConcealRequest;
  show(conceal: MessageConcealRequest): void;
}

function bindReasonPicker(root: HTMLElement, prefix: string, conceal: MessageConcealRequest | null, signal: AbortSignal,
  onChange?: () => void): ReasonPicker {
  const group = root.querySelector<HTMLElement>(`#${prefix}-choices`);
  const text = root.querySelector<HTMLInputElement>(`#${prefix}-text`);
  const field = text?.closest<HTMLElement>('.chat-conceal-text') ?? null;
  let choice = concealChoiceOf(conceal);
  const select = (next: ConcealChoice) => {
    choice = next;
    if (group) selectChoiceCard(group, CHOICE, next);
    if (field) setSurfaceVisible(field, next === 'other');
  };
  group?.addEventListener('click', (event) => {
    const value = event.target instanceof Element ? event.target.closest(`[${CHOICE}]`)?.getAttribute(CHOICE) : null;
    const next = CONCEAL_CHOICES.find(entry => entry === value);
    if (!next) return;
    select(next);
    if (next === 'other') text?.focus({ preventScroll: true });
    onChange?.();
  }, { signal });
  text?.addEventListener('input', () => onChange?.(), { signal });
  return {
    read: () => concealFromChoice(choice, text?.value ?? ''),
    show: (next) => {
      if (text) text.value = next.text ?? '';
      select(concealChoiceOf(next));
    },
  };
}

/** The panel over the text box that says the next message goes out hidden, and why; `prefix` keeps ids apart on one page. */
export function renderConcealComposer(prefix = 'chat-conceal'): string {
  return html`<div id="${prefix}-panel" class="chat-conceal-panel" role="group" aria-labelledby="${prefix}-title" hidden>
    <div class="chat-conceal-heading">
      <span class="material-symbols-outlined md-18" aria-hidden="true">visibility_off</span>
      <strong id="${prefix}-title">${t('chat.concealToggle')}</strong>
      <span class="chat-conceal-hint">${t('chat.concealToggleHint')}</span>
      <button type="button" class="btn btn-icon" data-conceal-close title="${t('common.cancel')}" aria-label="${t('common.cancel')}">
        <span class="material-symbols-outlined md-18" aria-hidden="true">close</span>
      </button>
    </div>
    ${renderReasonPicker(prefix, null)}
  </div>`.toString();
}

export interface ConcealComposerOptions {
  /** The choice kept with the draft, so leaving the conversation never sends a spoiler in the open. */
  get(): MessageConcealRequest | undefined;
  set(conceal: MessageConcealRequest | undefined): void;
  focusInput(): void;
  /** The prefix given to `renderConcealComposer`, when it is not the chat's. */
  prefix?: string;
}

export interface ConcealComposerState {
  /** Nothing can be written right now. */
  readOnly: boolean;
  editing: boolean;
  /** Why messages cannot be hidden here; the button says it when used. */
  blocker: string | null;
}

/**
 * The switch of the composer (`#btn-conceal`, the one narrow
 * conversations keep in the formatting bar, `[data-conceal-switch]`) and its
 * panel, in channels, forum posts and direct messages: the panel is open
 * exactly while the next message will go out hidden.
 */
export class ConcealComposer {
  private readonly controller = new AbortController();
  private readonly picker: ReasonPicker | null;
  private readonly panel: HTMLElement | null;
  private state: ConcealComposerState = { readOnly: false, editing: false, blocker: null };

  constructor(private readonly root: HTMLElement, private readonly options: ConcealComposerOptions) {
    const { signal } = this.controller;
    const prefix = options.prefix ?? 'chat-conceal';
    this.panel = root.querySelector<HTMLElement>(`#${prefix}-panel`);
    const marked = options.get() ?? null;
    this.picker = this.panel && bindReasonPicker(this.panel, prefix, marked, signal, () => {
      if (this.picker && options.get()) options.set(this.picker.read());
    });
    if (marked) this.picker?.show(marked);
    for (const button of root.querySelectorAll(SWITCH)) button.addEventListener('click', () => this.toggle(), { signal });
    this.panel?.querySelector('[data-conceal-close]')?.addEventListener('click', () => {
      this.clear();
      options.focusInput();
    }, { signal });
    this.panel?.querySelector(`#${prefix}-text`)?.addEventListener('keydown', (event) => {
      if (!(event instanceof KeyboardEvent) || event.key !== 'Enter' || event.isComposing) return;
      event.preventDefault();
      options.focusInput();
    }, { signal });
    this.draw();
  }

  /** The conversation, the edit in progress or the permissions changed. */
  public sync(state: ConcealComposerState): void {
    this.state = state;
    this.draw();
  }

  /** The message left, or the reader changed their mind. */
  public clear(): void {
    this.options.set(undefined);
    this.picker?.show({});
    this.draw();
  }

  public destroy(): void {
    this.controller.abort();
  }

  private toggle(): void {
    const explanation = this.explanation();
    if (explanation) showInfoToast(explanation);
    else if (this.options.get()) this.clear();
    else {
      this.options.set({});
      this.picker?.show({});
      this.draw();
    }
  }

  /** A message already marked can always be unmarked, even where hiding stopped being possible. */
  private explanation(): string | null {
    if (this.state.editing) return t('chat.concealNotWhileEditing');
    return this.options.get() ? null : this.state.blocker;
  }

  private draw(): void {
    const marked = !!this.options.get() && !this.state.editing;
    const explanation = this.explanation();
    const label = explanation ?? t('chat.concealToggle');
    for (const button of this.root.querySelectorAll<HTMLButtonElement>(`${SWITCH}, [data-chat-create="conceal"]`)) {
      button.disabled = this.state.readOnly;
      button.setAttribute('aria-disabled', String(!!explanation));
      button.title = label;
    }
    for (const button of this.root.querySelectorAll(SWITCH)) button.setAttribute('aria-pressed', String(marked));
    if (this.panel) setSurfaceVisible(this.panel, marked);
  }
}

/** The entries of a message's menu that hide it or show it again; shared by channels and direct messages. */
export function concealMenuItems(conceal: MessageConceal | null | undefined, blocker: string | null,
  actions: { ask(): void; reveal(): void }): ContextMenuEntry[] {
  const state = { disabled: !!blocker, hint: blocker ?? undefined };
  if (!conceal) return [{ label: t('chat.concealMessage'), icon: 'visibility_off', ...state, onClick: actions.ask }];
  return [
    { label: t('chat.concealChange'), icon: 'edit_note', ...state, onClick: actions.ask },
    { label: t('chat.concealReveal'), icon: 'visibility', ...state, onClick: actions.reveal },
  ];
}

let modals = 0;

/** Asks why a message already sent should be hidden; null when the person gave up. */
export function askConcealReason(current: MessageConcealRequest | null, signal?: AbortSignal): Promise<MessageConcealRequest | null> {
  const prefix = `conceal-reason-${++modals}`;
  return new Promise((resolve) => {
    let answer: MessageConcealRequest | null = null;
    const shell = openModal({
      card: html`<div class="modal-card modal-sheet">
        <div class="modal-header">
          <div class="modal-title">${t(current ? 'chat.concealChange' : 'chat.concealMessage')}</div>
          <button type="button" class="modal-close-btn" data-modal-close aria-label="${t('common.close')}">&times;</button>
        </div>
        <div class="modal-body chat-conceal-modal">
          <p class="chat-conceal-modal-hint">${t('chat.concealMessageHint')}</p>
          ${renderReasonPicker(prefix, current)}
        </div>
        <div class="modal-footer">
          <button type="button" class="btn btn-secondary" data-modal-close>${t('common.cancel')}</button>
          <button type="button" class="btn btn-primary" data-conceal-confirm>${t(current ? 'common.save' : 'chat.concealAction')}</button>
        </div>
      </div>`,
      initialFocus: `[${CHOICE}][aria-pressed="true"]`,
      closeWithSession: true,
      signal,
      onClose: () => resolve(answer),
    });
    const picker = bindReasonPicker(shell.card, prefix, current, shell.signal);
    const confirm = () => {
      answer = picker.read();
      shell.close();
    };
    shell.card.querySelector('[data-conceal-confirm]')?.addEventListener('click', confirm, { signal: shell.signal });
    shell.card.querySelector(`#${prefix}-text`)?.addEventListener('keydown', (event) => {
      if (!(event instanceof KeyboardEvent) || event.key !== 'Enter' || event.isComposing) return;
      event.preventDefault();
      confirm();
    }, { signal: shell.signal });
  });
}
