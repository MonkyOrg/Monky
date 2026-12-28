import { compareReleaseVersions, isReleaseVersion, pickNewestRelease, type HostedUpdateServer, type PreviousVersion } from '@monky/shared';

/**
 * Version arithmetic and release selection for the in-app updater, kept free of
 * any Electron import so it can be unit tested (#354). Versions are ordered by
 * `compareReleaseVersions`, the same order the server CLI and the bot SDK use.
 */

const GITHUB_REPO = 'MonkyOrg/Monky';

export interface GithubRelease {
  tag_name?: string;
  draft?: boolean;
  prerelease?: boolean;
  published_at?: string | null;
  assets?: Array<{ name: string; browser_download_url: string }>;
}

export function cleanVer(v?: string): string {
  return String(v ?? '')
    .replace(/^v/i, '')
    .trim();
}

export function isNewer(latest: string, current: string): boolean {
  return compareReleaseVersions(latest, current) > 0;
}

/**
 * Highest-versioned release of a GitHub listing, ignoring drafts and untagged
 * entries; anything that is not a list has none.
 */
export function pickBestRelease(list: unknown): GithubRelease | null {
  return Array.isArray(list) ? pickNewestRelease<GithubRelease>(list) : null;
}

/** A published release of the GitHub API, keeping only well-formed fields; null for drafts and odd tags. */
export function parseGithubRelease(value: unknown): GithubRelease | null {
  if (!value || typeof value !== 'object' || !('tag_name' in value) || typeof value.tag_name !== 'string') return null;
  const version = cleanVer(value.tag_name);
  if (value.tag_name !== `v${version}` || !isReleaseVersion(version) || ('draft' in value && value.draft === true)) return null;
  const assets: NonNullable<GithubRelease['assets']> = [];
  if ('assets' in value && Array.isArray(value.assets)) {
    for (const asset of value.assets as unknown[]) {
      if (asset && typeof asset === 'object' && 'name' in asset && typeof asset.name === 'string' &&
          'browser_download_url' in asset && typeof asset.browser_download_url === 'string') {
        assets.push({ name: asset.name, browser_download_url: asset.browser_download_url });
      }
    }
  }
  const publishedAt = 'published_at' in value && typeof value.published_at === 'string' &&
    !Number.isNaN(Date.parse(value.published_at)) ? value.published_at : null;
  return {
    tag_name: value.tag_name,
    prerelease: 'prerelease' in value && value.prerelease === true,
    published_at: publishedAt,
    assets,
  };
}

/** The .dmg built for this Mac's processor, or the only one there is. */
export function pickMacDmg(release: GithubRelease, arch: string): { name: string; browser_download_url: string } | null {
  const wantArm = arch === 'arm64';
  const dmgs = (release.assets ?? []).filter((asset) => asset.name.endsWith('.dmg'));
  const asset = dmgs.find((a) => (wantArm ? /arm64/i.test(a.name) : !/arm64/i.test(a.name))) ?? dmgs[0];
  return asset && !/[\\/]/.test(asset.name) ? asset : null;
}

/** Whether a release carries what the updater installs on this system; Monky publishes no Linux build. */
export function hasInstaller(release: GithubRelease, platform: string, arch: string): boolean {
  if (platform === 'darwin') return pickMacDmg(release, arch) !== null;
  const names = (release.assets ?? []).map((asset) => asset.name);
  return platform === 'win32' && names.includes('latest.yml') && names.some((name) => name.endsWith('-setup.exe'));
}

/**
 * Every release older than `current`, newest first and each version once,
 * with the reason it cannot be installed here when it cannot: no installer
 * for this system, older than `oldest` (the first release current servers
 * accept), or older than `hostedDataFrom`, the first version that opens the
 * data of every server hosted here (null: none does; undefined: not known).
 */
export function previousReleases(
  releases: readonly GithubRelease[], current: string,
  rules: { oldest: string; installable: (release: GithubRelease) => boolean; hostedDataFrom?: string | null },
): PreviousVersion[] {
  const versions = new Map<string, PreviousVersion>();
  for (const release of releases) {
    const version = cleanVer(release.tag_name);
    if (compareReleaseVersions(version, current) >= 0 || versions.has(version)) continue;
    const unavailable = !rules.installable(release) ? 'installer'
      : compareReleaseVersions(version, rules.oldest) < 0 ? 'protocol'
        : rules.hostedDataFrom !== undefined &&
          (rules.hostedDataFrom === null || compareReleaseVersions(version, rules.hostedDataFrom) < 0) ? 'hosted-data'
          : undefined;
    versions.set(version, { version, publishedAt: release.published_at ?? null, ...(unavailable ? { unavailable } : {}) });
  }
  return [...versions.values()].sort((a, b) => compareReleaseVersions(b.version, a.version));
}

/**
 * The oldest of `versions` (oldest first) that `accepts`, or null. Once a
 * version accepts every newer one does, since a migration stays in every
 * later version, so only about log2(n) versions are asked.
 */
export async function oldestAccepted(versions: readonly string[], accepts: (version: string) => Promise<boolean>): Promise<string | null> {
  let low = 0;
  let high = versions.length;
  while (low < high) {
    const middle = Math.floor((low + high) / 2);
    if (await accepts(versions[middle])) high = middle;
    else low = middle + 1;
  }
  return versions[low] ?? null;
}

/** Whether a GitHub listing has another page after this one, as its `Link` header says. */
export function hasNextListingPage(link: string | null): boolean {
  return /<[^>]*>;\s*rel="next"/.test(link ?? '');
}

/**
 * What the probes so far tell about the hosted servers' data: the oldest
 * version known to open it and the newest known not to. Versions in between
 * are still unknown; a version at or above `opensFrom` opens it, one at or
 * below `refusesThrough` does not.
 */
export function knownHostedDataBounds(
  probes: Iterable<[version: string, opens: boolean]>,
): { opensFrom: string | null; refusesThrough: string | null } {
  let opensFrom: string | null = null;
  let refusesThrough: string | null = null;
  for (const [version, opens] of probes) {
    if (opens) {
      if (!opensFrom || compareReleaseVersions(version, opensFrom) < 0) opensFrom = version;
    } else if (!refusesThrough || compareReleaseVersions(version, refusesThrough) > 0) refusesThrough = version;
  }
  return { opensFrom, refusesThrough };
}

/** What each update channel offers now: the stable channel only stable releases, the beta channel any. */
export function newestReleases(releases: readonly GithubRelease[]): { stable: string | null; beta: string | null } {
  const version = (release: GithubRelease | null) => release ? cleanVer(release.tag_name) : null;
  return {
    stable: version(pickNewestRelease(releases.filter((release) => !release.prerelease))),
    beta: version(pickNewestRelease(releases)),
  };
}

/**
 * Hosted servers whose database already went through a migration the chosen
 * version does not ship. That version would run them on a schema it does not
 * know, so going back to it is refused instead.
 */
export function serversBlockingVersion(servers: readonly HostedUpdateServer[], knownMigrations: ReadonlySet<string>): string[] {
  return servers
    .filter((server) => server.migrations.some((migration) => !knownMigrations.has(migration)))
    .map((server) => server.serverName);
}

/**
 * Update feed for one release. Its assets are published side by side under a
 * per-tag path, so that folder works as a "generic" electron-updater feed:
 * `latest.yml` sits next to the installer it describes, and the manifest
 * references the installer by a relative name.
 */
export function feedUrlForTag(tag: string): string {
  return `https://github.com/${GITHUB_REPO}/releases/download/${tag}`;
}
