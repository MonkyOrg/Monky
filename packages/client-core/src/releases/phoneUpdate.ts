import { compareReleaseVersions, parseGithubRelease, pickNewestRelease, type GithubRelease, type ReleaseRequest } from '@monky/shared';

const RELEASES_API = 'https://api.github.com/repos/MonkyOrg/Monky/releases';
/** The listing carries every file of every release (about 45 KB each), newest first. */
const BETA_LISTING_SIZE = 10;

export interface PhoneUpdate {
  version: string;
  /** The release's page, where the person downloads it. */
  url: string;
}

export interface PhoneUpdateQuery {
  installed: string;
  /** "Receive beta versions"; without it only stable releases count, as on the desktop. */
  beta: boolean;
  platform: 'android' | 'ios';
}

const FILES: Record<PhoneUpdateQuery['platform'], string> = { android: '-android.apk', ios: '-ios.ipa' };

/** The newest release with a file for this phone, when it is newer than the one installed: a release can go out without one. */
export function choosePhoneUpdate(releases: readonly unknown[], { installed, beta, platform }: PhoneUpdateQuery): PhoneUpdate | null {
  const candidates = releases.flatMap((value): GithubRelease[] => {
    const release = parseGithubRelease(value);
    return release && (beta || !release.prerelease) && release.assets?.some(asset => asset.name.endsWith(FILES[platform])) ? [release] : [];
  });
  const tag = pickNewestRelease(candidates)?.tag_name;
  if (!tag || compareReleaseVersions(tag, installed) <= 0) return null;
  return { version: tag.slice(1), url: `https://github.com/MonkyOrg/Monky/releases/tag/${encodeURIComponent(tag)}` };
}

/** Asks GitHub for a newer version of the phone app; rejects when it could not answer. */
export async function fetchPhoneUpdate(query: PhoneUpdateQuery, request: ReleaseRequest = fetch): Promise<PhoneUpdate | null> {
  const response = await request(query.beta ? `${RELEASES_API}?per_page=${BETA_LISTING_SIZE}` : `${RELEASES_API}/latest`, {
    headers: { Accept: 'application/vnd.github+json', 'User-Agent': 'Monky-App' },
    signal: AbortSignal.timeout(15_000),
  });
  if (!response.ok) throw new Error(`HTTP ${response.status}`);
  const answer: unknown = await response.json();
  return choosePhoneUpdate(Array.isArray(answer) ? answer : [answer], query);
}
