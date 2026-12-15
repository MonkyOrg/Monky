import type { ProtocolErrorCode } from '@monky/shared';

/**
 * Errors of the client core. Cancellations are `AbortError`s, as the platform
 * names them: a `DOMException` where the runtime has one (browsers, Electron,
 * Node), a plain `Error` with that name where it has none (React Native).
 */
export function abortError(message: string): Error {
  if (typeof DOMException === 'function') return new DOMException(message, 'AbortError');
  const error = new Error(message);
  error.name = 'AbortError';
  return error;
}

export function isAbortError(error: unknown): boolean {
  return error instanceof Error && error.name === 'AbortError';
}

/** A request the server did not answer in time. */
export class RequestTimeoutError extends Error {
  constructor(public readonly messageType: string) {
    super(`Timeout aguardando resposta para ${messageType}`);
    this.name = 'RequestTimeoutError';
  }
}

/** A request, the sign-in included, that the server answered with a protocol error; keeps the code callers branch on. */
export class ProtocolRequestError extends Error {
  constructor(message: string, public readonly code: ProtocolErrorCode) {
    super(message);
    this.name = 'ProtocolRequestError';
  }
}

/** An identifier no other request, connection or device shares. */
export function randomId(): string {
  const crypto: Crypto | undefined = globalThis.crypto;
  if (crypto && typeof crypto.randomUUID === 'function') return crypto.randomUUID();
  if (crypto && typeof crypto.getRandomValues === 'function') {
    const bytes = crypto.getRandomValues(new Uint8Array(16));
    bytes[6] = (bytes[6] & 0x0f) | 0x40;
    bytes[8] = (bytes[8] & 0x3f) | 0x80;
    const hex = Array.from(bytes, byte => byte.toString(16).padStart(2, '0')).join('');
    return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
  }
  throw new Error('No secure random source is available.');
}
