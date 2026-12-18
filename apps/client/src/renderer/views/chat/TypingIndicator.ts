import { getAvatarUrl } from '../../utils/avatar';
import { renderAvatarStack } from '../../utils/avatarStack';
import { html } from '../../utils/html';
import { onReducedMotionChange, prefersReducedMotion } from '../../utils/motionPreference';
import { cancelVisibilityMotion, setSurfaceVisible } from '../../utils/surfaceVisibility';
import type { MessageFeed } from './MessageFeed';

export interface TypingPerson {
  readonly name: string;
  readonly avatarUrl?: string | null;
}

export class TypingIndicator {
  private readonly lifetime = new AbortController();
  private readonly offMotion: () => void;
  private people: readonly TypingPerson[] = [];
  private text = '';
  private signature = '';

  constructor(private readonly element: HTMLElement, private readonly feed: MessageFeed) {
    element.classList.add('typing-indicator');
    feed.setFooter(element);
    const motion = (reduced: boolean) => element.toggleAttribute('data-typing-still', reduced);
    motion(prefersReducedMotion());
    this.offMotion = onReducedMotionChange(motion);
    feed.element.addEventListener('scroll', () => this.render(), { passive: true, signal: this.lifetime.signal });
  }

  update(people: readonly TypingPerson[], text: string): void {
    this.people = people;
    this.text = text;
    this.render();
  }

  clear(): void {
    this.people = [];
    this.text = '';
    cancelVisibilityMotion(this.element);
    this.element.hidden = true;
    this.clearContent();
  }

  destroy(): void {
    this.lifetime.abort();
    this.offMotion();
    this.clear();
    this.feed.setFooter(null);
  }

  private render(): void {
    const element = this.element;
    const visible = this.people.length > 0 && !this.feed.showsState && this.feed.followsEnd();
    const opening = visible && (element.hidden || element.hasAttribute('data-ui-closing'));
    if (visible) {
      const signature = JSON.stringify([this.people, this.text]);
      if (signature !== this.signature) {
        element.innerHTML = html`${renderAvatarStack(this.people.map(person => getAvatarUrl(person.avatarUrl)))}
          <span class="typing-indicator-label">${this.text}</span>
          <span class="typing-indicator-dots" aria-hidden="true">
            <span class="typing-indicator-dot"></span><span class="typing-indicator-dot"></span><span class="typing-indicator-dot"></span>
          </span>`.toString();
        this.signature = signature;
      }
    }
    setSurfaceVisible(element, visible, 'panel', undefined, () => this.clearContent());
    // The feed observes the footer's expansion without shrinking its viewport.
    if (opening) this.feed.scrollToEnd({ reveal: true });
  }

  private clearContent(): void {
    this.element.replaceChildren();
    this.signature = '';
  }
}
