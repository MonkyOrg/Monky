import type { VoiceEnv } from '@monky/client-core';
import { clientLog } from '../ClientLogService';
import { appEvents } from '../EventBus';
import { currentEventOrigin } from '../sessionRouting';

/**
 * The renderer around the call's transports: they log to the app log and
 * report on the app bus, which carries every connected server's messages, so
 * a message counts for the call only when it came from the call's server (#400).
 */
export const rendererVoiceEnv: VoiceEnv = {
  log: clientLog,
  events: appEvents,
  fromClient: client => {
    const origin = currentEventOrigin();
    return !origin || origin === client.sessionKey;
  },
};
