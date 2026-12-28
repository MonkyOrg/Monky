/** What `emit` takes after the event name: nothing for `void` events, optional when `undefined` is allowed. */
export type EventArgs<T> = undefined extends T ? [data?: T] : [data: T];
/**
 * The arguments of every event of a map, as one type. Typed through it, a bus
 * of a wider map (the app's) can stand in for a narrower one (a store's).
 */
export type EventArgsMap<M> = { [K in keyof M]: EventArgs<M[K]> };
export type EventCallback<T> = (...args: EventArgs<T>) => void;
export type EventName<M> = keyof M & string;

/** The contract of a bus, as stores and connections take it. */
export interface EventChannel<M extends object> {
  on<K extends EventName<M>>(event: K, callback: (...args: EventArgsMap<M>[K]) => void): () => void;
  off<K extends EventName<M>>(event: K, callback: (...args: EventArgsMap<M>[K]) => void): void;
  emit<K extends EventName<M>>(event: K, ...args: EventArgsMap<M>[K]): void;
}

/** Told about a handler that threw, at most a few times per event and window; `skipped` counts the ones left out since. */
export type EventHandlerFailureReporter = (event: string, error: unknown, skipped: number) => void;

interface HandlerFailures {
  since: number;
  logged: number;
  /** Failures left out of the report since the last one reported. */
  skipped: number;
}

let reportFailure: EventHandlerFailureReporter | null = null;

/** Where handler failures go (the app's log). Without one, only the console hears of them. */
export function setEventHandlerFailureReporter(reporter: EventHandlerFailureReporter | null): void {
  reportFailure = reporter;
}

/**
 * Publish/subscribe bus typed by an event map. An event name or payload that
 * disagrees with the map does not compile.
 */
export class EventBus<M extends object> implements EventChannel<M> {
  /**
   * How many failures of one event's handlers are reported per window. The
   * console still gets every one; the log only needs the first few, and a
   * handler that throws on a frequent event would otherwise flood it.
   */
  static HANDLER_ERROR_LOG_LIMIT = 3;
  static HANDLER_ERROR_LOG_WINDOW_MS = 60_000;
  private static readonly handlerFailures = new Map<string, HandlerFailures>();

  private listeners = new Map<string, Set<(...args: never) => void>>();

  public on<K extends EventName<M>>(event: K, callback: (...args: EventArgsMap<M>[K]) => void): () => void {
    let set = this.listeners.get(event);
    if (!set) {
      set = new Set();
      this.listeners.set(event, set);
    }
    set.add(callback);
    return () => {
      this.off(event, callback);
    };
  }

  public off<K extends EventName<M>>(event: K, callback: (...args: EventArgsMap<M>[K]) => void): void {
    const set = this.listeners.get(event);
    if (set) {
      set.delete(callback);
      if (set.size === 0) this.listeners.delete(event);
    }
  }

  public emit<K extends EventName<M>>(event: K, ...args: EventArgsMap<M>[K]): void {
    // `on` files each listener under its own event, so this set only holds listeners of `K`.
    const set = this.listeners.get(event) as Set<(...args: EventArgsMap<M>[K]) => void> | undefined;
    if (!set) return;
    // Rebinding a view during dispatch must not replay the same event forever.
    for (const cb of [...set]) {
      if (!set.has(cb)) continue;
      try {
        cb(...args);
      } catch (err) {
        console.error(`Error in event handler for "${event}":`, err);
        EventBus.reportHandlerFailure(event, err);
      }
    }
  }

  public clear(): void {
    this.listeners.clear();
  }

  private static reportHandlerFailure(event: string, error: unknown): void {
    if (!reportFailure) return;
    const now = Date.now();
    let failures = EventBus.handlerFailures.get(event);
    if (!failures || now - failures.since >= EventBus.HANDLER_ERROR_LOG_WINDOW_MS) {
      failures = { since: now, logged: 0, skipped: failures?.skipped ?? 0 };
      EventBus.handlerFailures.set(event, failures);
    }
    if (failures.logged >= EventBus.HANDLER_ERROR_LOG_LIMIT) {
      failures.skipped++;
      return;
    }
    failures.logged++;
    const skipped = failures.skipped;
    failures.skipped = 0;
    reportFailure(event, error, skipped);
  }
}
