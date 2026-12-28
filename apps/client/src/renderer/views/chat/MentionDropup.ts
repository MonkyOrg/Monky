import { applyMention, mentionCandidates, mentionQueryAt, type MentionCandidate, type MentionQuery } from '@monky/client-core';
import { t } from '../../i18n';
import { serverStore } from '../../stores/serverStore';
import { getAvatarUrl } from '../../utils/avatar';
import { html } from '../../utils/html';
import { setSurfaceVisible } from '../../utils/surfaceVisibility';
import type { MarkdownInput } from '../MarkdownInput';
import type { ChatContext } from './chatContext';

/**
 * The @-mention autocomplete of a channel composer (#14): it follows the
 * nickname being typed after an "@", offers the matching members (humans
 * only) and the channel-wide token, and inserts the full name on selection.
 */
export class MentionDropup {
  private active = false;
  private matches: MentionCandidate[] = [];
  private activeIndex = 0;
  /** The mention being typed in the composer text. */
  private mention: MentionQuery | null = null;

  constructor(private readonly ctx: ChatContext) {}

  public get isOpen(): boolean {
    return this.active;
  }

  public update(input: MarkdownInput): void {
    const channelId = this.ctx.channelId;
    if (!channelId) {
      this.close();
      return;
    }
    const mention = mentionQueryAt(input.value, input.selectionStart ?? input.value.length);
    if (!mention) {
      this.close();
      return;
    }
    this.mention = mention;
    const matches = mentionCandidates(serverStore, channelId, mention.query, t('chat.everyoneMentionToken'));

    if (matches.length === 0) {
      this.close();
      return;
    }

    this.matches = matches;
    this.active = true;
    if (this.activeIndex >= matches.length || this.activeIndex < 0) {
      this.activeIndex = 0;
    }
    this.render();
  }

  /** While the dropup is open, arrows, Enter, Tab and Escape drive it (#14). Returns whether the key was taken. */
  public handleKey(event: KeyboardEvent): boolean {
    if (!this.active || this.matches.length === 0) return false;
    if (event.key === 'ArrowDown') {
      event.preventDefault();
      this.activeIndex = (this.activeIndex + 1) % this.matches.length;
      this.render();
      return true;
    }
    if (event.key === 'ArrowUp') {
      event.preventDefault();
      this.activeIndex = (this.activeIndex - 1 + this.matches.length) % this.matches.length;
      this.render();
      return true;
    }
    if (event.key === 'Enter' || event.key === 'Tab') {
      event.preventDefault();
      this.apply(this.activeIndex);
      return true;
    }
    if (event.key === 'Escape') {
      event.preventDefault();
      this.close();
      return true;
    }
    return false;
  }

  public render(): void {
    const el = this.ctx.container.querySelector<HTMLElement>('#mention-dropup');
    if (!el) return;
    el.innerHTML = this.matches
      .map((candidate, i) => {
        const active = i === this.activeIndex ? 'active' : '';
        if (candidate.kind === 'everyone') {
          return html`
            <div class="mention-item ${active}" data-mention-index="${i}">
              <span class="material-symbols-outlined md-18 mention-everyone-icon" aria-hidden="true">campaign</span>
              <span class="mention-nick">@${candidate.token}</span>
              <span class="mention-everyone-hint">${t('chat.everyoneMentionHint')}</span>
            </div>
          `;
        }
        const u = candidate.user;
        const online = u.status !== 'DISCONNECTED';
        return html`
          <div class="mention-item ${active}" data-mention-index="${i}">
            <img class="mention-avatar" src="${getAvatarUrl(u.avatarUrl)}" alt="" data-fallback="avatar">
            <span class="mention-nick">${u.nickname}</span>
            <span class="mention-status-dot ${online ? 'online' : 'offline'}"></span>
          </div>
        `;
      })
      .join('');
    setSurfaceVisible(el, true, 'popover', 'block');

    el.querySelectorAll('.mention-item').forEach((item) => {
      item.addEventListener('mouseenter', () => {
        const idx = parseInt((item as HTMLElement).getAttribute('data-mention-index') || '0', 10);
        this.activeIndex = idx;
        el.querySelectorAll('.mention-item').forEach((el, i) => {
          el.classList.toggle('active', i === idx);
        });
      });
      // mousedown (not click) + preventDefault keeps focus in the textarea.
      item.addEventListener('mousedown', (e) => {
        e.preventDefault();
        const idx = parseInt((item as HTMLElement).getAttribute('data-mention-index') || '0', 10);
        this.apply(idx);
      });
    });
  }

  public close(): void {
    this.active = false;
    this.matches = [];
    this.activeIndex = 0;
    this.mention = null;
    const el = this.ctx.container.querySelector<HTMLElement>('#mention-dropup');
    if (el) {
      setSurfaceVisible(el, false, 'popover', undefined, () => el.replaceChildren());
    }
  }

  private apply(index: number): void {
    const input = this.ctx.container.querySelector<MarkdownInput>('#chat-message-input');
    const candidate = this.matches[index];
    const mention = this.mention;
    if (!input || !candidate || !mention) {
      this.close();
      return;
    }
    const applied = applyMention(input.value, input.selectionStart ?? input.value.length, mention, candidate);
    input.value = applied.text;
    input.setSelectionRange(applied.caret, applied.caret);
    this.close();
    input.focus();
    this.ctx.composer.textInserted(input);
  }
}
