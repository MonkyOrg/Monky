import * as Clipboard from 'expo-clipboard';
import { Fragment, useMemo, type ReactNode } from 'react';
import { Linking, Platform, Pressable, StyleSheet, Text, View, type TextStyle } from 'react-native';
import { renderCodeBlock, renderMarkdown, type MarkdownOptions } from '@monky/client-core';
import { classesOf, parseHtml, textOf, type HtmlElement, type HtmlNode } from '../app/htmlTree';
import { t } from '../i18n';
import { colors, fontSize, fonts, radius, spacing, translucent } from '../theme';
import { reportSuccess } from './feedback';
import { Icon } from './ui';
import { preferenceEvents, preferences } from '../app/preferences';
import { useBus } from '../app/useBus';

const MONO = Platform.select({ ios: 'Menlo', default: 'monospace' });

/** The highlighted code's colors, the desktop's `.hljs-*` rules. */
const CODE_STYLES: Array<[readonly string[], TextStyle]> = [
  [['hljs-comment', 'hljs-quote'], { color: colors.codeComment, fontStyle: 'italic' }],
  [['hljs-keyword', 'hljs-selector-tag', 'hljs-literal', 'hljs-doctag', 'hljs-formula'], { color: colors.codeKeyword }],
  [['hljs-string', 'hljs-regexp', 'hljs-addition', 'hljs-attribute'], { color: colors.codeString }],
  [['hljs-number', 'hljs-variable', 'hljs-template-variable', 'hljs-type', 'hljs-selector-class', 'hljs-selector-attr',
    'hljs-selector-pseudo'], { color: colors.codeNumber }],
  [['hljs-title', 'hljs-section', 'hljs-name'], { color: colors.codeTitle }],
  [['hljs-attr', 'hljs-symbol', 'hljs-bullet', 'hljs-built_in', 'hljs-meta'], { color: colors.codeAttribute }],
  [['hljs-deletion'], { color: colors.codeDeletion }],
  [['hljs-emphasis'], { fontStyle: 'italic' }],
  [['hljs-strong'], { fontWeight: '600' }],
];

function codeStyle(classes: string[]): TextStyle | undefined {
  return CODE_STYLES.find(([names]) => classes.some(name => names.includes(name)))?.[1];
}

function openLink(url: string): void {
  if (/^https?:\/\//i.test(url)) void Linking.openURL(url);
}

const find = (nodes: HtmlNode[], match: (node: HtmlElement) => boolean): HtmlElement | undefined => {
  for (const node of nodes) {
    if (typeof node === 'string') continue;
    if (match(node)) return node;
    const inner = find(node.children, match);
    if (inner) return inner;
  }
  return undefined;
};

/** Links in the accent color, also underlined when the person asked for it (Accessibility). */
const linkStyle = () => preferences().accessibility.underlineLinks ? [styles.link, styles.linkUnderline] : styles.link;

/** Text-level formatting, inside a `<Text>`. */
function inline(nodes: HtmlNode[], key = ''): ReactNode[] {
  return nodes.map((node, index) => {
    const id = `${key}${index}`;
    if (typeof node === 'string') return node;
    const classes = classesOf(node);
    const children = inline(node.children, `${id}.`);
    switch (node.tag) {
      case 'br': return '\n';
      case 'strong': return <Text key={id} style={styles.strong}>{children}</Text>;
      case 'em': return <Text key={id} style={styles.em}>{children}</Text>;
      case 'del': return <Text key={id} style={styles.del}>{children}</Text>;
      case 'code': return <Text key={id} style={styles.inlineCode}>{children}</Text>;
      case 'a': return (
        <Text key={id} style={linkStyle()} accessibilityRole="link" onPress={() => openLink(node.attrs.href ?? '')}>{children}</Text>
      );
      default:
        if (classes.includes('chat-mention')) {
          return <Text key={id} style={[styles.mention, classes.includes('chat-mention-me') && styles.mentionMe]}>{children}</Text>;
        }
        if (classes.includes('md-link')) return <Text key={id} style={linkStyle()}>{children}</Text>;
        return <Fragment key={id}>{children}</Fragment>;
    }
  });
}

/** A code block: its language, a copy button and the code, highlighted as on the desktop. */
function CodeBlock({ node }: { node: HtmlElement }) {
  const label = find(node.children, element => classesOf(element).includes('md-code-lang'));
  const language = label ? label.children.filter(child => !classesOf(child).includes('material-symbols-outlined')).map(textOf).join('') : '';
  const code = find(node.children, element => element.tag === 'code');
  const lines = find(node.children, element => classesOf(element).includes('md-code-lines'));
  const copyLabel = find(node.children, element => classesOf(element).includes('md-code-copy-label'));
  const source = code ? textOf(code) : '';
  const highlighted = (nodes: HtmlNode[], key = ''): ReactNode[] => nodes.map((child, index) => {
    if (typeof child === 'string') return child;
    return <Text key={`${key}${index}`} style={codeStyle(classesOf(child))}>{highlighted(child.children, `${key}${index}.`)}</Text>;
  });
  return (
    <View style={styles.code}>
      <View style={styles.codeHeader}>
        <Icon name="code" size={14} color={colors.textMuted} />
        <Text style={styles.codeLanguage}>{language}</Text>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={copyLabel ? textOf(copyLabel) : t('chat.copy')}
          hitSlop={8}
          onPress={() => { void Clipboard.setStringAsync(source).then(() => reportSuccess(t('common.copied'))); }}
          style={({ pressed }) => [styles.codeCopy, pressed && styles.pressed]}
        >
          <Icon name="content-copy" size={14} color={colors.textSecondary} />
          {copyLabel ? <Text style={styles.codeCopyText}>{textOf(copyLabel)}</Text> : null}
        </Pressable>
      </View>
      <View style={styles.codeBody}>
        {lines ? <Text style={[styles.codeText, styles.codeLines]} accessible={false}>{textOf(lines)}</Text> : null}
        <Text style={styles.codeText} selectable>{code ? highlighted(code.children) : null}</Text>
      </View>
    </View>
  );
}

const isBlock = (node: HtmlNode): node is HtmlElement =>
  typeof node !== 'string' && (node.tag === 'div' || node.tag === 'hr' || /^(p|h[1-6]|blockquote|ul|ol)$/.test(node.tag));

/** Runs of text-level nodes become one `<Text>`; a code block left inline stands on its own. */
function flow(nodes: HtmlNode[], textStyle: TextStyle | TextStyle[], key: string): ReactNode[] {
  const out: ReactNode[] = [];
  let run: HtmlNode[] = [];
  const flush = () => {
    if (run.length) out.push(<Text key={`${key}t${out.length}`} style={textStyle} selectable>{inline(run, `${key}${out.length}.`)}</Text>);
    run = [];
  };
  nodes.forEach((node, index) => {
    if (typeof node !== 'string' && node.tag === 'div' && classesOf(node).includes('md-code')) {
      flush();
      out.push(<CodeBlock key={`${key}c${index}`} node={node} />);
    } else run.push(node);
  });
  flush();
  return out;
}

const HEADINGS: Record<string, TextStyle> = {
  h1: { fontSize: fontSize.display }, h2: { fontSize: fontSize.heading }, h3: { fontSize: fontSize.title },
  h4: { fontSize: fontSize.lg }, h5: { fontSize: fontSize.lg, textTransform: 'uppercase', letterSpacing: 0.3 },
  h6: { fontSize: fontSize.md, textTransform: 'uppercase', letterSpacing: 0.3, color: colors.textMuted },
};

function block(node: HtmlNode, index: number, base: TextStyle): ReactNode {
  const key = `b${index}`;
  if (!isBlock(node)) return flow([node], base, key);
  const classes = classesOf(node);
  if (node.tag === 'hr') return <View key={key} style={styles.rule} />;
  if (node.tag === 'div' && classes.includes('md-code')) return <CodeBlock key={key} node={node} />;
  if (node.tag === 'p' && classes.includes('md-blank-line')) return <View key={key} style={styles.blank} />;
  if (node.tag === 'blockquote') return <View key={key} style={styles.quote}>{flow(node.children, [base, styles.quoteText], key)}</View>;
  if (node.tag === 'ul' || node.tag === 'ol') {
    const start = Number.parseInt(node.attrs.start ?? '1', 10) || 1;
    const items = node.children.filter((child): child is HtmlElement => typeof child !== 'string' && child.tag === 'li');
    return (
      <View key={key} style={styles.list}>
        {items.map((item, at) => (
          <View key={at} style={styles.listItem}>
            <Text style={[base, styles.bullet]}>{node.tag === 'ol' ? `${start + at}.` : '•'}</Text>
            <View style={styles.listBody}>{flow(item.children, base, `${key}.${at}`)}</View>
          </View>
        ))}
      </View>
    );
  }
  const heading = HEADINGS[node.tag];
  return <View key={key}>{flow(node.children, heading ? [base, styles.heading, heading] : base, key)}</View>;
}

/**
 * A message's text with its formatting: the Markdown subset the desktop renders (bold, italic, strikethrough,
 * code with highlighting, quotes, lists, headings, links and mentions), from the same renderer.
 */
export function Markdown({ text, style, ...options }: { text: string; style?: TextStyle } & MarkdownOptions) {
  const { interactive, currentNickname, mentions } = options;
  useBus(preferenceEvents, ['changed']);
  const nodes = useMemo(() => parseHtml(renderMarkdown(text, { interactive, currentNickname, mentions })),
    [text, interactive, currentNickname, mentions]);
  const base: TextStyle = { ...styles.text, ...StyleSheet.flatten(style) };
  return <View style={styles.root}>{nodes.map((node, index) => block(node, index, base))}</View>;
}

/** A code block of a message's blocks, drawn as the same highlighted block a fenced one in the text gets. */
export function MessageCodeBlock({ language, code }: { language: string | null | undefined; code: string }) {
  const nodes = useMemo(() => parseHtml(renderCodeBlock(language ?? '', code)), [language, code]);
  return <View style={styles.root}>{nodes.map((node, index) => block(node, index, styles.text))}</View>;
}

const styles = StyleSheet.create({
  root: { gap: 2 },
  text: { fontFamily: fonts.regular, fontSize: fontSize.lg, color: colors.textPrimary, lineHeight: 20 },
  strong: { fontFamily: fonts.bold },
  em: { fontStyle: 'italic' },
  del: { textDecorationLine: 'line-through', color: colors.textSecondary },
  inlineCode: { fontFamily: MONO, fontSize: fontSize.md, backgroundColor: colors.bgPanel },
  link: { color: colors.accentPrimary },
  linkUnderline: { textDecorationLine: 'underline' },
  mention: {
    fontFamily: fonts.semibold, color: colors.accentPrimary, backgroundColor: translucent(colors.accentPrimary, 15), borderRadius: radius.sm,
  },
  mentionMe: { fontFamily: fonts.bold, color: colors.dangerText, backgroundColor: translucent(colors.danger, 20) },
  heading: { fontFamily: fonts.bold, lineHeight: undefined, marginTop: 6, marginBottom: 4 },
  rule: { height: 1, backgroundColor: colors.borderColor, marginVertical: spacing.sm },
  blank: { minHeight: 20 },
  quote: {
    marginVertical: spacing.xs, paddingVertical: spacing.xs, paddingHorizontal: 10, borderLeftWidth: 3, borderLeftColor: colors.accentPrimary,
    backgroundColor: colors.bgPanel, borderTopRightRadius: radius.sm, borderBottomRightRadius: radius.sm,
  },
  quoteText: { color: colors.textSecondary },
  list: { marginVertical: spacing.xs, gap: 2 },
  listItem: { flexDirection: 'row', gap: spacing.sm, paddingLeft: spacing.xs },
  listBody: { flex: 1 },
  bullet: { minWidth: 14, textAlign: 'right' },
  code: {
    marginVertical: 6, backgroundColor: colors.bgPanel, borderWidth: 1, borderColor: colors.borderColor, borderRadius: radius.sm,
    overflow: 'hidden',
  },
  codeHeader: {
    flexDirection: 'row', alignItems: 'center', gap: spacing.sm, paddingVertical: spacing.xs, paddingLeft: 10, paddingRight: 6,
    backgroundColor: colors.bgCard, borderBottomWidth: 1, borderBottomColor: colors.borderColor,
  },
  codeLanguage: { flex: 1, fontFamily: fonts.semibold, fontSize: fontSize.xs, letterSpacing: 0.3, color: colors.textMuted },
  codeCopy: { flexDirection: 'row', alignItems: 'center', gap: spacing.xs, padding: spacing.xs, borderRadius: radius.sm },
  codeCopyText: { fontFamily: fonts.medium, fontSize: fontSize.xs, color: colors.textSecondary },
  pressed: { backgroundColor: colors.bgCardHover },
  codeBody: { flexDirection: 'row', gap: spacing.sm, padding: spacing.sm },
  codeText: { fontFamily: MONO, fontSize: fontSize.md, color: colors.textPrimary, lineHeight: 19 },
  codeLines: { color: colors.textDim, textAlign: 'right' },
});
