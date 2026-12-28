import { html, type SafeHtml } from './html';

export function renderAvatarStack(avatars: readonly string[]): SafeHtml {
  return html`<span class="avatar-stack" aria-hidden="true">
    <span class="avatar-stack-pictures">${avatars.slice(0, 2).map(src =>
      html`<img src="${src}" alt="" data-fallback="avatar">`)}</span>
    ${avatars.length > 2 ? html`<span class="avatar-stack-more">+${avatars.length - 2}</span>` : ''}
  </span>`;
}
