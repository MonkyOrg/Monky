import type { ReleaseHistoryEntry, ReleaseHistoryResult } from '@monky/shared';
import { coreLanguage, coreText, type CoreTextKey } from '../i18n/text';
import { CLIENT_NOTE_GROUPS, parseClientReleaseNotes, type ClientNoteGroup, type ClientReleaseNotes } from './clientReleaseNotes';

export interface PastRelease extends Pick<ReleaseHistoryEntry, 'version' | 'publishedAt'> {
  notes: ClientReleaseNotes;
}

const GROUP_LABELS: Record<ClientNoteGroup, CoreTextKey> = {
  novidades: 'changelog.group.new',
  correcoes: 'changelog.group.fixes',
  outros: 'changelog.group.other',
};

/** What a release changed, in the language in use: only the groups with something to tell. */
export function releaseNoteGroups(notes: ClientReleaseNotes): Array<{ group: ClientNoteGroup; label: string; items: string[] }> {
  if (notes.kind !== 'curated' && notes.kind !== 'legacy') return [];
  return CLIENT_NOTE_GROUPS.flatMap(group => {
    const items = notes.kind === 'curated' ? notes.groups[group].map(note => note[coreLanguage()])
      : notes.counts[group] === 0 ? []
        : [coreText(`changelog.legacy.${group}.${notes.counts[group] === 1 ? 'one' : 'other'}`, { count: notes.counts[group] })];
    return items.length ? [{ group, label: coreText(GROUP_LABELS[group]), items }] : [];
  });
}

const baseVersion = (version: string): string => version.split(/[-+]/)[0];

/** The releases older than the one on screen, one page at a time; a beta and its stable count once. */
export class ReleaseHistory {
  public readonly releases: PastRelease[] = [];
  public state: 'idle' | 'loading' | 'error' | 'done' = 'idle';
  private readonly bases: Set<string>;
  private page = 0;

  constructor(private readonly version: string, private readonly fetchPage: (page: number, before: string) => Promise<ReleaseHistoryResult>) {
    this.bases = new Set([baseVersion(version)]);
  }

  /** The next page's releases, already in `releases`. Rejects when it could not be read; asking again retries it. */
  public async loadMore(): Promise<PastRelease[]> {
    if (this.state === 'loading' || this.state === 'done') return [];
    this.state = 'loading';
    try {
      const result = await this.fetchPage(this.page + 1, this.version);
      if (!result.ok) throw new Error(result.error ?? 'Release history unavailable');
      this.page++;
      const fresh = (result.entries ?? []).filter(entry => {
        const base = baseVersion(entry.version);
        if (this.bases.has(base)) return false;
        this.bases.add(base);
        return true;
      }).map(entry => ({ version: entry.version, publishedAt: entry.publishedAt, notes: parseClientReleaseNotes(entry.body) }));
      this.releases.push(...fresh);
      this.state = result.hasMore ? 'idle' : 'done';
      return fresh;
    } catch (error) {
      this.state = 'error';
      throw error;
    }
  }
}
