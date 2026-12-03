import type { ClientLogOwner } from '@monky/shared';
import type { ClientLogger } from '../clientLogger';
import { isRecord } from './guards';
import type { IpcRegistry } from './registry';

/** Whose logs: text the page chose, kept short; the shared header keeps it on one line. */
function logOwner(value: unknown): ClientLogOwner {
  const field = (key: string, max: number): string => {
    const text = isRecord(value) ? value[key] : undefined;
    return typeof text === 'string' ? text.slice(0, max) : '';
  };
  return { nickname: field('nickname', 64), publicKey: field('publicKey', 256) };
}

/** The client log (#444): what the renderer writes to it, its settings, export (to a file or a channel) and clearing. */
export function registerClientLogIpc(registry: IpcRegistry, logger: ClientLogger): void {
  registry.handle('client-log:write', 'main', (_event, entry) => {
    logger.write(entry);
  });
  registry.handle('client-log:get-config', 'main', () => logger.getConfig());
  registry.handle('client-log:set-config', 'main', (_event, config) => {
    logger.setConfig(config);
  });
  registry.handle('client-log:export', 'main', (_event, owner) => logger.exportLogs(logOwner(owner)));
  registry.handle('client-log:bundle', 'main', (_event, maxBytes, owner) =>
    Number.isSafeInteger(maxBytes) && maxBytes > 0
      ? logger.bundleLogs(maxBytes, logOwner(owner))
      : { success: false, error: 'failed' });
  registry.handle('client-log:get-size', 'main', () => logger.getTotalSize());
  registry.handle('client-log:clear', 'main', () => {
    logger.clearLogs();
  });
}
