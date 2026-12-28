import type { MobileSession } from '../../app/monky';
import { t } from '../../i18n';

/** What the app says about a server's connection, and the tone of its dot. */
export function sessionStatus(session: MobileSession | undefined): { label: string; tone: 'online' | 'pending' | 'offline' } {
  switch (session?.client.getStatus()) {
    case 'CONNECTED': return { label: t('status.connected'), tone: 'online' };
    case 'CONNECTING': return { label: t('status.connecting'), tone: 'pending' };
    case 'RECONNECTING': return { label: t('status.reconnecting'), tone: 'pending' };
    default: return { label: t('status.offline'), tone: 'offline' };
  }
}
