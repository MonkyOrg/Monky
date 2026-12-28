import {
  SECRET_PASSWORD_MIN_LENGTH, SecretEnvelopeError, secretPasswordProblem,
  type SecretEnvelopeErrorCode, type SecretEnvelopeKind,
} from '@monky/shared';
import { coreText, type CoreTextKey } from '../i18n/text';

/**
 * The wording of the password-sealed envelope's failures (#472). The format,
 * KDF and password policy are the shared ones, so a code sealed on the phone
 * opens on the desktop and the other way round; this says why one did not.
 */
const MESSAGES: Record<SecretEnvelopeKind, Record<SecretEnvelopeErrorCode, CoreTextKey>> = {
  identity: {
    invalid: 'secret.identityInvalid',
    invalid_content: 'secret.identityInvalid',
    unsupported: 'secret.identityUnsupported',
    wrong_password: 'secret.identityWrongPassword',
    missing_password: 'secret.passwordMissing',
    too_short: 'secret.passwordTooShort',
    too_common: 'secret.passwordTooCommon',
  },
  backup: {
    invalid: 'secret.backupInvalid',
    invalid_content: 'secret.backupInvalid',
    unsupported: 'secret.backupUnsupported',
    wrong_password: 'secret.backupWrongPassword',
    missing_password: 'secret.passwordMissing',
    too_short: 'secret.passwordTooShort',
    too_common: 'secret.passwordTooCommon',
  },
};

function message(code: SecretEnvelopeErrorCode, kind: SecretEnvelopeKind): string {
  return coreText(MESSAGES[kind][code], { min: String(SECRET_PASSWORD_MIN_LENGTH) });
}

/** A sealing or opening failure as the person reads it; any other error passes through. */
export function secretEnvelopeError(error: unknown, kind: SecretEnvelopeKind): Error {
  if (!(error instanceof SecretEnvelopeError)) return error instanceof Error ? error : new Error(String(error));
  return new Error(message(error.code, kind));
}

/** Why `password` cannot seal a secret, worded, or null when it can: checked before the slow key derivation. */
export function secretPasswordMessage(password: string): string | null {
  const problem = secretPasswordProblem(password);
  return problem ? message(problem, 'identity') : null;
}

/** The policy, as shown under the password field of an export. */
export function secretPasswordHint(): string {
  return coreText('secret.passwordHint', { min: String(SECRET_PASSWORD_MIN_LENGTH) });
}
