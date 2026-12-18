import { compareReleaseVersions, isPrereleaseVersion, type PreviousVersionsResult } from '@monky/shared';

/** What changes when the app goes back to an older version, decided before it installs. */
export interface DowngradePlan {
  /** The version left: nothing up to it is offered again on its own. */
  skipThrough: string;
  /** The update channel afterwards: leaving a beta for a stable version turns the beta channel off. */
  betaChannel: boolean;
  /**
   * What the installed version would offer right away, when that is not newer
   * than the version left. Versions before this feature only skip the one
   * version dismissed in the banner, so this is the one they are handed.
   */
  dismissVersion: string | null;
}

export function planDowngrade(options: {
  current: string;
  target: string;
  betaChannel: boolean;
  newest: PreviousVersionsResult['newest'];
}): DowngradePlan {
  const betaChannel = options.betaChannel && !(isPrereleaseVersion(options.current) && !isPrereleaseVersion(options.target));
  const offered = (betaChannel ? options.newest?.beta : options.newest?.stable) ?? null;
  return {
    skipThrough: options.current,
    betaChannel,
    dismissVersion: offered && compareReleaseVersions(offered, options.current) <= 0 ? offered : null,
  };
}

/** Whether the automatic check keeps quiet about `version`: the user dismissed it, or went back from it or a newer one. */
export function skipsAutomaticOffer(version: string, dismissed: string | null, skipThrough: string | null): boolean {
  return version === dismissed || (skipThrough !== null && compareReleaseVersions(version, skipThrough) <= 0);
}
