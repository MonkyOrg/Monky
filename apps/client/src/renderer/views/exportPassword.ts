import { secretPasswordHint, secretPasswordMessage } from '@monky/client-core';
import { showErrorToast } from './CopyToast';

/** Explains, under the field, the policy that protects an exported identity or backup (#490). */
export function exportPasswordHint(): string {
  return secretPasswordHint();
}

/**
 * Applies the policy the main process enforces before the password reaches it:
 * marks the field and explains in a toast when the password does not pass.
 */
export function acceptExportPassword(input: HTMLInputElement): boolean {
  const problem = secretPasswordMessage(input.value);
  if (!problem) {
    input.removeAttribute('aria-invalid');
    return true;
  }
  input.setAttribute('aria-invalid', 'true');
  input.focus();
  showErrorToast(problem);
  return false;
}