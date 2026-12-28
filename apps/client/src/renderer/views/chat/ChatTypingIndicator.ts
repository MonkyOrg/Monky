import { channelTypingText } from '@monky/client-core';
import { Permission } from '@monky/shared';
import { appEvents } from '../../core/EventBus';
import type { ChatContext } from './chatContext';
import { TypingIndicator } from './TypingIndicator';

export function bindChatTypingIndicator(ctx: ChatContext): () => void {
  const element = ctx.container.querySelector<HTMLElement>('[data-channel-typing]');
  const feed = ctx.feed.list;
  if (!element || !feed) return () => {};
  const indicator = new TypingIndicator(element, feed);
  const render = () => {
    const channelId = ctx.channelId;
    if (!ctx.isCurrentSession() || !channelId || !ctx.server.hasPermission(Permission.READ_MESSAGES, channelId)) {
      indicator.clear();
      return;
    }
    const people = ctx.store.typing.users(channelId).flatMap(id => {
      const member = ctx.server.knownMembers.get(id);
      return member ? [{ name: member.nickname, avatarUrl: member.avatarUrl }] : [];
    });
    indicator.update(people, channelTypingText(people.map(person => person.name)));
  };
  const off = [
    ctx.store.bus.on('chat.typing_updated', event => { if (event.channelId === ctx.channelId) render(); }),
    appEvents.on('server.members_updated', render),
    appEvents.on('i18n.language_changed', render),
  ];
  render();
  return () => {
    off.forEach(stop => stop());
    indicator.destroy();
  };
}
