import type { CoreLogger } from '@monky/client-core';

/** The app's log, in the console the system keeps (logcat, the Xcode console). */
export const mobileLog: CoreLogger = {
  info: (category, message) => console.log(`[${category}] ${message}`),
  warn: (category, message, data) => console.warn(`[${category}] ${message}`, data ?? ''),
  error: (category, message, data) => console.error(`[${category}] ${message}`, data ?? ''),
};
