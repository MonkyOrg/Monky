/**
 * The Markdown the core renders (`renderMarkdown`) read back as a tree, so the phone draws the very
 * formatting the desktop and the web show. Only that renderer's output comes here: a fixed set of tags
 * over text it already escaped, so this reads it, never anyone's HTML.
 */
export type HtmlNode = HtmlElement | string;

export interface HtmlElement {
  readonly tag: string;
  readonly attrs: Readonly<Record<string, string>>;
  readonly children: HtmlNode[];
}

const VOID = new Set(['br', 'hr', 'img']);
const ENTITY = /&(#x[0-9a-f]+|#\d+|amp|lt|gt|quot|apos|nbsp);/gi;
const NAMED: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: '\u00a0' };

export function decodeEntities(text: string): string {
  return text.replace(ENTITY, (_match, entity: string) => {
    const lower = entity.toLowerCase();
    if (lower.startsWith('#x')) return String.fromCodePoint(Number.parseInt(lower.slice(2), 16));
    if (lower.startsWith('#')) return String.fromCodePoint(Number.parseInt(lower.slice(1), 10));
    return NAMED[lower] ?? `&${entity};`;
  });
}

function attributes(source: string): Record<string, string> {
  const attrs: Record<string, string> = {};
  for (const match of source.matchAll(/([a-zA-Z_:][\w:.-]*)(?:\s*=\s*"([^"]*)")?/g)) {
    attrs[match[1].toLowerCase()] = decodeEntities(match[2] ?? '');
  }
  return attrs;
}

export function parseHtml(html: string): HtmlNode[] {
  const root: HtmlElement = { tag: '#root', attrs: {}, children: [] };
  const stack: HtmlElement[] = [root];
  let index = 0;
  for (const match of html.matchAll(/<(\/?)([a-zA-Z][a-zA-Z0-9]*)([^>]*)>/g)) {
    const top = stack[stack.length - 1];
    if (match.index > index) top.children.push(decodeEntities(html.slice(index, match.index)));
    index = match.index + match[0].length;
    const tag = match[2].toLowerCase();
    if (match[1]) {
      // A closing tag ends the nearest element of its name; a stray one is ignored.
      const at = stack.map(element => element.tag).lastIndexOf(tag);
      if (at > 0) stack.length = at;
      continue;
    }
    const element: HtmlElement = { tag, attrs: attributes(match[3]), children: [] };
    top.children.push(element);
    if (!VOID.has(tag) && !match[3].trim().endsWith('/')) stack.push(element);
  }
  if (index < html.length) stack[stack.length - 1].children.push(decodeEntities(html.slice(index)));
  return root.children;
}

export function classesOf(node: HtmlNode): string[] {
  return typeof node === 'string' ? [] : (node.attrs.class ?? '').split(/\s+/).filter(Boolean);
}

/** The text a node shows, as typed: what copying a code block takes. */
export function textOf(node: HtmlNode): string {
  if (typeof node === 'string') return node;
  if (node.tag === 'br') return '\n';
  return node.children.map(textOf).join('');
}
