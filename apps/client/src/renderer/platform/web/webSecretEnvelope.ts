import { openSecretEnvelope } from '@monky/shared';
import { secretEnvelopeError } from '@monky/client-core';

/**
 * The web side of the password-sealed envelope (#472): the format, KDF and
 * password policy are the shared ones, so a code sealed here opens on the
 * desktop and in `monky create`, and the other way round. The wording of the
 * failures is the client core's, as `main/secretEnvelope.ts` has its own for the desktop.
 */
export async function openWebBackup(payload: string, password: string): Promise<string> {
  try {
    return await openSecretEnvelope(payload, password, 'backup');
  } catch (error) {
    throw secretEnvelopeError(error, 'backup');
  }
}