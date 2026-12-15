import { EventBus, setEventHandlerFailureReporter } from '@monky/client-core';
import { clientLog } from './ClientLogService';
import type { AppEvents } from './appEventMap';

export { EventBus, type EventArgs, type EventArgsMap, type EventCallback, type EventName } from '@monky/client-core';

setEventHandlerFailureReporter((event, error, skipped) => {
  clientLog.error('APP', 'Event handler failed', {
    event,
    error: error instanceof Error ? error.message : String(error),
    ...(error instanceof Error && error.stack ? { stack: error.stack } : {}),
    ...(skipped ? { skipped } : {}),
  });
});

export type AppEventBus = EventBus<AppEvents>;

export const appEvents: AppEventBus = new EventBus<AppEvents>();
