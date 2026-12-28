import { app } from 'electron';
import { isReleaseVersion } from '@monky/shared';

/**
 * The version this app runs. TEST-ONLY: a development build takes
 * MONKY_SIM_VERSION instead, so the update flows, going back to a previous
 * release included, can be tried locally against the real published releases.
 */
export function appVersion(): string {
  if (app.isPackaged) return app.getVersion();
  const simulated = process.env.MONKY_SIM_VERSION;
  return simulated && isReleaseVersion(simulated) ? simulated : app.getVersion();
}
