import { reportError } from '../components/feedback';
import { t } from '../i18n';
import { deleteIdentity } from '../platform/identity';
import { wipeDirectMessages } from './directMessages';
import { monky } from './monky';
import { confirmDialog } from '../components/Dialog';

/**
 * Asks, then erases this phone's identity and what belongs to it; `done` leaves for the welcome
 * screen and `exportFirst` opens where the identity is saved.
 */
export async function signOut(done: () => void, exportFirst: () => void): Promise<void> {
  const agreed = await confirmDialog({
    title: t('settings.logoutTitle'), message: t('settings.logoutMessage'), note: t('settings.logoutKeeps'),
    confirm: t('settings.logoutConfirm'), destructive: true, icon: 'logout',
    extra: { label: t('settings.logoutExport'), icon: 'qr-code-2', run: exportFirst },
  });
  if (!agreed) return;
  try {
    await deleteIdentity();
    await wipeDirectMessages();
    monky.signOut();
    monky.setIdentity({ kind: 'missing' });
    done();
  } catch (error: unknown) {
    reportError(null, t('settings.logoutFailed', { error: error instanceof Error ? error.message : String(error) }));
  }
}
