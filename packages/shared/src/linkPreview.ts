import type { LinkPreviewData } from './ipc.js';
import { LruCache } from './lruCache.js';
import { isLocalHost } from './publicAddress.js';

type EmbedProvider = 'youtube' | 'spotify';

/** One page to read for a preview; each platform reads it with its own HTTP client. */
export interface LinkPageRequest {
  url: URL;
  /** Checked before every request, redirects included: a URL it refuses is never contacted. */
  allows(url: URL): boolean;
  /** Only a body of this type is read, and only its first `maxBytes`. */
  contentType: string;
  maxBytes: number;
  timeoutMs: number;
  userAgent: string;
}

export interface LinkPageResponse {
  body: string;
  /** The URL that answered, after redirects. */
  url: URL;
}

/** Null when the page did not answer 200 with the asked type; rejects when it could not be reached. */
export type LinkPageReader = (request: LinkPageRequest) => Promise<LinkPageResponse | null>;

const FETCH_TIMEOUT_MS = 5_000;
const MAX_HTML_BYTES = 50 * 1024;
const MAX_OEMBED_BYTES = 64 * 1024;
const USER_AGENT = 'Monky-App';

function detectEmbedProvider(url: string): EmbedProvider | null {
  try {
    const u = new URL(url);
    if (u.hostname.includes('youtube.com') || u.hostname === 'youtu.be') return 'youtube';
    if (u.hostname.includes('spotify.com')) return 'spotify';
  } catch {}
  return null;
}

function extractSpotifyInfo(url: string): { type: string; id: string } | null {
  try {
    const u = new URL(url);
    const match = u.pathname.match(/^\/(track|album|playlist|artist|episode|show)\/([a-zA-Z0-9]+)/);
    if (match) return { type: match[1], id: match[2] };
  } catch {}
  return null;
}

/** The provider's own description of the link. Its JSON comes from outside: only strings are taken from it. */
function parseOEmbed(body: string, rawUrl: string, provider: EmbedProvider): LinkPreviewData | null {
  const data: unknown = JSON.parse(body);
  if (typeof data !== 'object' || data === null) return null;
  const text = (key: string): string | undefined => {
    const value: unknown = Reflect.get(data, key);
    return typeof value === 'string' && value ? value : undefined;
  };
  // YouTube is intentionally not embedded: its player rejects the app's
  // file:// origin (errors 152/153), so YouTube links keep the regular
  // rich preview and open in the default browser like any other link
  // (#266).
  const spotify = provider === 'spotify' ? extractSpotifyInfo(rawUrl) : null;
  return {
    url: rawUrl,
    title: text('title') ?? '',
    description: text('author_name'),
    image: resolveUrl(text('thumbnail_url')) ?? undefined,
    siteName: text('provider_name') ?? (provider === 'youtube' ? 'YouTube' : 'Spotify'),
    embedType: spotify ? provider : undefined,
    embedUrl: spotify ? `https://open.spotify.com/embed/${spotify.type}/${spotify.id}` : undefined,
  };
}

/**
 * Reads what a link shows in the chat: the provider's oEmbed for YouTube and
 * Spotify, the page's Open Graph tags for the rest. Answers are remembered for
 * an hour, empty ones included, and links asked for twice share one request.
 */
export class LinkPreviewLoader {
  private readonly cache = new LruCache<string, LinkPreviewData | null>(200, 1000 * 60 * 60);
  private readonly pending = new Map<string, Promise<LinkPreviewData | null>>();

  constructor(private readonly read: LinkPageReader) {}

  /** The answer already known for a link; undefined when it was not asked for yet. */
  public known(rawUrl: string): LinkPreviewData | null | undefined {
    const url = normalizeHttpUrl(rawUrl);
    if (!url) return null;
    return this.cache.has(url) ? this.cache.get(url) ?? null : undefined;
  }

  public load(rawUrl: string): Promise<LinkPreviewData | null> {
    const url = normalizeHttpUrl(rawUrl);
    if (!url) return Promise.resolve(null);
    if (this.cache.has(url)) return Promise.resolve(this.cache.get(url) ?? null);
    const pending = this.pending.get(url);
    if (pending) return pending;
    const request = this.request(url).catch(() => null).then(preview => {
      this.cache.set(url, preview);
      const canonical = normalizeHttpUrl(preview?.url);
      if (canonical && canonical !== url) this.cache.set(canonical, preview);
      this.pending.delete(url);
      return preview;
    });
    this.pending.set(url, request);
    return request;
  }

  private async request(url: string): Promise<LinkPreviewData | null> {
    const provider = detectEmbedProvider(url);
    const described = provider ? await this.oEmbed(url, provider).catch(() => null) : null;
    if (described) return described;
    const page = await this.read({
      url: new URL(url), allows: target => !isLocalHost(target.hostname), contentType: 'text/html',
      maxBytes: MAX_HTML_BYTES, timeoutMs: FETCH_TIMEOUT_MS, userAgent: USER_AGENT,
    });
    if (!page) return null;
    const finalUrl = new URL(page.url);
    finalUrl.hash = '';
    return parseLinkPreview(page.body, finalUrl.toString());
  }

  private async oEmbed(url: string, provider: EmbedProvider): Promise<LinkPreviewData | null> {
    const endpoint = new URL(provider === 'youtube'
      ? `https://www.youtube.com/oembed?url=${encodeURIComponent(url)}&format=json`
      : `https://open.spotify.com/oembed?url=${encodeURIComponent(url)}`);
    // The provider's own host only, redirects included.
    const page = await this.read({
      url: endpoint, allows: target => target.protocol === 'https:' && target.host === endpoint.host, contentType: 'json',
      maxBytes: MAX_OEMBED_BYTES, timeoutMs: FETCH_TIMEOUT_MS, userAgent: USER_AGENT,
    });
    return page ? parseOEmbed(page.body, url, provider) : null;
  }
}

function parseLinkPreview(html: string, pageUrl: string): LinkPreviewData | null {
  const og = extractOpenGraphData(html);
  if (!og.title && !og.description && !og.image && !og.siteName && !og.url) {
    return null;
  }

  const resolvedUrl = resolveUrl(og.url ?? pageUrl, pageUrl) ?? pageUrl;
  const hostname = safeHostname(resolvedUrl);
  const siteName = og.siteName || hostname;
  const title = og.title || siteName;
  if (!title) return null;

  return {
    url: resolvedUrl,
    title,
    description: og.description || undefined,
    image: resolveUrl(og.image, pageUrl) ?? undefined,
    siteName: siteName || undefined,
    favicon: extractFaviconUrl(html, pageUrl) ?? undefined,
  };
}

function extractOpenGraphData(html: string): Partial<Record<'title' | 'description' | 'image' | 'url' | 'siteName', string>> {
  const preview: Partial<Record<'title' | 'description' | 'image' | 'url' | 'siteName', string>> = {};
  const metaTags = html.match(/<meta\b[^>]*>/gi) ?? [];

  for (const tag of metaTags) {
    const attrs = parseHtmlAttributes(tag);
    const property = (attrs.property || attrs.name || '').toLowerCase();
    const content = cleanHtmlText(attrs.content);
    if (!content) continue;

    switch (property) {
      case 'og:title':
        preview.title ??= content;
        break;
      case 'og:description':
        preview.description ??= content;
        break;
      case 'og:image':
        preview.image ??= content;
        break;
      case 'og:url':
        preview.url ??= content;
        break;
      case 'og:site_name':
        preview.siteName ??= content;
        break;
      default:
        break;
    }
  }

  return preview;
}

function extractFaviconUrl(html: string, pageUrl: string): string | null {
  const linkTags = html.match(/<link\b[^>]*>/gi) ?? [];

  for (const tag of linkTags) {
    const attrs = parseHtmlAttributes(tag);
    const rel = (attrs.rel || '').toLowerCase();
    if (!/\bicon\b/.test(rel)) continue;

    const resolved = resolveUrl(attrs.href, pageUrl);
    if (resolved) return resolved;
  }

  return null;
}

function parseHtmlAttributes(tag: string): Record<string, string> {
  const attrs: Record<string, string> = {};
  const attrRegex = /([^\s=/>]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+)))?/g;
  let match: RegExpExecArray | null;

  while ((match = attrRegex.exec(tag)) !== null) {
    const key = match[1]?.toLowerCase();
    if (!key || key === 'meta' || key === 'link') continue;
    const value = match[2] ?? match[3] ?? match[4] ?? '';
    attrs[key] = decodeHtmlEntities(value.trim());
  }

  return attrs;
}

function cleanHtmlText(value?: string): string | undefined {
  if (!value) return undefined;
  const cleaned = decodeHtmlEntities(value).replace(/\s+/g, ' ').trim();
  return cleaned || undefined;
}

function decodeHtmlEntities(value: string): string {
  return value.replace(/&(#x?[0-9a-f]+|[a-z]+);/gi, (match, entity: string) => {
    const lowered = entity.toLowerCase();
    switch (lowered) {
      case 'amp':
        return '&';
      case 'lt':
        return '<';
      case 'gt':
        return '>';
      case 'quot':
        return '"';
      case 'apos':
      case '#39':
        return '\'';
      default:
        break;
    }

    if (lowered.startsWith('#x')) {
      const codePoint = Number.parseInt(lowered.slice(2), 16);
      return Number.isFinite(codePoint) ? String.fromCodePoint(codePoint) : match;
    }

    if (lowered.startsWith('#')) {
      const codePoint = Number.parseInt(lowered.slice(1), 10);
      return Number.isFinite(codePoint) ? String.fromCodePoint(codePoint) : match;
    }

    return match;
  });
}

/** The http(s) address a link leads to, without its #; null for any other scheme and for a local host. */
export function normalizeHttpUrl(rawUrl: string | null | undefined): string | null {
  return resolveUrl(rawUrl, undefined);
}

function resolveUrl(rawUrl: string | null | undefined, baseUrl?: string): string | null {
  if (!rawUrl) return null;

  try {
    const resolved = baseUrl ? new URL(rawUrl, baseUrl) : new URL(rawUrl);
    if (resolved.protocol !== 'http:' && resolved.protocol !== 'https:') {
      return null;
    }
    // A private IP written in the URL never becomes a request (#372); a name
    // that resolves to an internal address is refused later, on its lookup.
    if (isLocalHost(resolved.hostname)) {
      return null;
    }

    resolved.hash = '';
    return resolved.toString();
  } catch {
    return null;
  }
}

function safeHostname(url: string): string {
  try {
    return new URL(url).hostname.replace(/^www\./i, '');
  } catch {
    return '';
  }
}
