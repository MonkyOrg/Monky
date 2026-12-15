import { DmTransport as CoreDmTransport, type DmRelayApi, type DmTransportHost } from '@monky/client-core';
import { clientLog } from './ClientLogService';
import { sessionManager } from './SessionManager';

export type { DmRelayApi };

/** The DMs travel over the app's server connections, as `sessionManager` keeps them. */
export const rendererDmRelay: DmTransportHost = {
  sessions: () => sessionManager.getAll(),
  session: key => sessionManager.get(key),
  log: clientLog,
};

/** The shared DM transport (#743), over this app's connections. */
export class DmTransport extends CoreDmTransport {
  constructor(api: DmRelayApi) {
    super(api, rendererDmRelay);
  }
}
