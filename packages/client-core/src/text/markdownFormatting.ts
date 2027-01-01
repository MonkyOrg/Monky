import { coreText } from '../i18n/text';

export interface TextSelection {
  start: number;
  end: number;
}

/** Replaces `from`–`to` with `text` and leaves `selection` selected. */
export interface TextEdit {
  from: number;
  to: number;
  text: string;
  selection: TextSelection;
}

export type LinePrefix = 'bullet' | 'numbered' | 'heading' | 'quote';

const ANY_PREFIX = /^(?:#{1,6}|>|[-*+]|\d+\.)\s+/;
const PREFIXES: Record<LinePrefix, RegExp> = {
  heading: /^#{1,6}\s+/, quote: /^>\s?/, numbered: /^\d+\.\s+/, bullet: /^[-*+]\s+/,
};

export function applyTextEdit(value: string, edit: TextEdit): string {
  return value.slice(0, edit.from) + edit.text + value.slice(edit.to);
}

/** A lone `*` is italic, `**` is bold and `***` is both, so only an odd run carries the italic mark. */
function endsWithMark(text: string, mark: string): boolean {
  return text.endsWith(mark) && (mark !== '*' || (/\*+$/.exec(text)?.[0].length ?? 0) % 2 === 1);
}

function startsWithMark(text: string, mark: string): boolean {
  return text.startsWith(mark) && (mark !== '*' || (/^\*+/.exec(text)?.[0].length ?? 0) % 2 === 1);
}

/** Puts the mark around the selection, or takes it off when it is already there, inside or just outside. */
export function wrapTextEdit(value: string, { start, end }: TextSelection, mark: string): TextEdit {
  const selected = value.slice(start, end);
  if (selected.length >= mark.length * 2 && startsWithMark(selected, mark) && endsWithMark(selected, mark)) {
    const text = selected.slice(mark.length, -mark.length);
    return { from: start, to: end, text, selection: { start, end: start + text.length } };
  }
  if (endsWithMark(value.slice(0, start), mark) && startsWithMark(value.slice(end), mark)) {
    const from = start - mark.length;
    return { from, to: end + mark.length, text: selected, selection: { start: from, end: from + selected.length } };
  }
  const text = selected || coreText('chat.formatText');
  return { from: start, to: end, text: mark + text + mark,
    selection: { start: start + mark.length, end: start + mark.length + text.length } };
}

/** Marks every line the selection touches as a list item, title or quote, or unmarks them when all already are. */
export function linePrefixEdit(value: string, { start, end }: TextSelection, kind: LinePrefix, level = 1): TextEdit {
  const from = value.slice(0, start).lastIndexOf('\n') + 1;
  const lineEnd = value.indexOf('\n', end - (end > start ? 1 : 0));
  const to = lineEnd < 0 ? value.length : lineEnd;
  const original = value.slice(from, to);
  const lines = original.split('\n');
  const active = kind === 'heading' ? new RegExp(`^#{${level}}\\s+`) : PREFIXES[kind];
  const remove = lines.every(line => active.test(line));
  const text = lines.map((line, index) => {
    if (remove) return line.replace(PREFIXES[kind], '');
    const marker = kind === 'heading' ? `${'#'.repeat(level)} ` : kind === 'quote' ? '> ' : kind === 'numbered' ? `${index + 1}. ` : '- ';
    return marker + line.replace(ANY_PREFIX, '');
  }).join('\n');
  const caret = Math.max(from, end + text.length - original.length);
  return { from, to, text, selection: start === end ? { start: caret, end: caret }
    : { start: from + (ANY_PREFIX.exec(text)?.[0].length ?? 0), end: from + text.length } };
}

function insertion({ start, end }: TextSelection, text: string, caret = text.length): TextEdit {
  return { from: start, to: end, text, selection: { start: start + caret, end: start + caret } };
}

/** The selection as a code block; the caret stays inside an empty one. */
export function codeBlockEdit(value: string, selection: TextSelection): TextEdit {
  const code = value.slice(selection.start, selection.end);
  const text = `\`\`\`\n${code}\n\`\`\``;
  return insertion(selection, text, code ? text.length : 4);
}

export function separatorEdit(selection: TextSelection): TextEdit {
  return insertion(selection, '\n\n---\n\n');
}

export function linkEdit(selection: TextSelection, label: string, address: string): TextEdit {
  return insertion(selection, `[${label.replace(/[\\[\]]/g, '\\$&')}](${address.replace(/\(/g, '%28').replace(/\)/g, '%29')})`);
}

/** The web address someone typed, completed with `https://` when only the site was given; `null` when it is not one. */
export function normalizeLinkAddress(address: string): string | null {
  const raw = address.trim();
  if (!raw) return null;
  const explicit = /^https?:/i.test(raw);
  if (!explicit && /^[a-z][a-z\d+.-]*:\/\//i.test(raw)) return null;
  try {
    const url = new URL(explicit ? raw : `https://${raw}`);
    if (!['https:', 'http:'].includes(url.protocol)) return null;
    if (!explicit && (url.username || url.password || !url.hostname.includes('.')
      || raw.startsWith('/') || raw.includes('\\')
      || !url.hostname.split('.').every(label => /^[a-z\d](?:[a-z\d-]*[a-z\d])?$/i.test(label)))) return null;
    return url.href;
  } catch {
    return null;
  }
}