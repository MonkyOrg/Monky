import type { ClientLogCategory } from '@monky/shared';

type LogData = Record<string, unknown>;

/**
 * Where the core writes what happened. Each app sends it to its own log (the
 * desktop's rotating files, the browser's buffer, the phone's). Secrets never
 * go in: callers leave passwords, tokens and keys out of `data`.
 */
export interface CoreLogger {
  info(category: ClientLogCategory, message: string, data?: LogData): void;
  warn(category: ClientLogCategory, message: string, data?: LogData): void;
  error(category: ClientLogCategory, message: string, data?: LogData): void;
}

/** For hosts and tests that keep nothing. */
export const silentLogger: CoreLogger = {
  info() {},
  warn() {},
  error() {},
};
