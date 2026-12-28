import type { DmEvents, EventName } from '@monky/client-core';
import { directMessages, type MobileDmStore } from './directMessages';
import { monky } from './monky';
import { useBus } from './useBus';

/** The DM store, re-rendering on `events` and when DMs start or stop; null before the identity is ready. */
export function useDirectMessages(events: readonly EventName<DmEvents>[]): MobileDmStore | null {
  useBus(monky.bus, ['dm.changed']);
  const store = directMessages();
  useBus(store?.bus, events);
  return store;
}
