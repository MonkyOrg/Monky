import { serverDate } from '@monky/client-core';
import { html, type SafeHtml } from './html';

export { isServerTime, serverDate } from '@monky/client-core';

/** A server's time as a `<time>` element showing `format(date)`, or nothing when it is not a valid time. */
export function serverTimeHtml(value: unknown, format: (date: Date) => string, className?: string): SafeHtml | '' {
  const date = serverDate(value);
  return date ? html`<time${className ? html` class="${className}"` : ''} datetime="${date.toISOString()}">${format(date)}</time>` : '';
}
