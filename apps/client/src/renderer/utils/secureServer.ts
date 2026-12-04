import { t } from '../i18n';

/**
 * The web version only reaches servers with a secure connection (wss://), and
 * this one did not answer over it (#858). Its owner has to turn the secure
 * connection on, so the app explains that and links the docs (#874).
 */
export class SecureServerRequiredError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'SecureServerRequiredError';
  }
}

/** The error for a server the web version could not reach over its secure connection. */
export function secureConnectionFailed(host: string, port: number): SecureServerRequiredError {
  return new SecureServerRequiredError(t('network.webSecureFailed', { host, port }));
}
