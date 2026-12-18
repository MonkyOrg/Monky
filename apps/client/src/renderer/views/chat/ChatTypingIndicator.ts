import { channelTypingText } from '@monky/client-core';
import { Permission } from '@monky/shared';
import { appEvents } from '../../core/EventBus';
import type { ChatContext } from './chatContext';

export function bindChatTypingIndicator(ctx: ChatContext): () => void {
  const element = ctx.container.querySelector<HTMLElement>('[data-channel-typing]');
  const render = () => {
    if (!element) return;
    const channelId = ctx.channelId;
    const names = ctx.isCurrentSession() && channelId && ctx.server.hasPermission(Permission.READ_MESSAGES, channelId)
      ? ctx.store.typing.users(channelId).flatMap(id => {
        const member = ctx.server.knownMembers.get(id);
        return member ? [member.nickname] : [];
      }) : [];
    const text = channelTypingText(names);
    if (element.textContent !== text) element.textContent = text;
  };
  const off = [
    ctx.store.bus.on('chat.typing_updated', event => { if (event.channelId === ctx.channelId) render(); }),
    appEvents.on('server.members_updated', render),
    appEvents.on('i18n.language_changed', render),
  ];
  render();
  return () => off.forEach(stop => stop());
}
