import { isReleaseVersion } from './releaseCompatibility.js';

/** A release of the GitHub API, as the update checks read it. */
export interface GithubRelease {
  tag_name?: string;
  draft?: boolean;
  prerelease?: boolean;
  published_at?: string | null;
  assets?: Array<{ name: string; browser_download_url: string }>;
}

/** A published release of the GitHub API, keeping only well-formed fields; null for drafts and odd tags. */
export function parseGithubRelease(value: unknown): GithubRelease | null {
  if (!value || typeof value !== 'object' || !('tag_name' in value) || typeof value.tag_name !== 'string') return null;
  if (!value.tag_name.startsWith('v') || !isReleaseVersion(value.tag_name.slice(1)) || ('draft' in value && value.draft === true)) return null;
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
