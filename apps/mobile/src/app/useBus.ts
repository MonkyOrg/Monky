import { useEffect, useReducer } from 'react';
import type { EventChannel, EventName } from '@monky/client-core';

/**
 * Re-renders the component whenever one of `events` is emitted on `bus`. The
 * stores keep the state; screens read them directly and only need to know when
 * to read again. Listeners go with the component.
 */
export function useBus<M extends object>(bus: EventChannel<M> | null | undefined, events: readonly EventName<M>[]): void {
  const [, bump] = useReducer((count: number) => count + 1, 0);
  const key = events.join('|');
  useEffect(() => {
    if (!bus) return undefined;
    const off = events.map(event => bus.on(event, () => bump()));
    return () => off.forEach(stop => stop());
    // `events` is compared by its names (`key`): a new array of the same events must not resubscribe.
  }, [bus, key]);
}
