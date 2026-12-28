import type { ReactNode } from 'react';
import { StyleSheet, Text, type StyleProp, type TextStyle } from 'react-native';
import { parseHtml, type HtmlNode } from '../app/htmlTree';
import { fonts } from '../theme';

function render(nodes: readonly HtmlNode[]): ReactNode[] {
  return nodes.map((node, index) => typeof node === 'string' ? node : (
    <Text key={index} style={node.tag === 'b' || node.tag === 'strong' ? styles.bold : undefined}>{render(node.children)}</Text>
  ));
}

/**
 * One of the app's own texts that marks words in bold (`<b>`), as the desktop
 * shows it. Only the app's catalog comes here, never anyone's input.
 */
export function RichText({ text, style }: { text: string; style?: StyleProp<TextStyle> }) {
  return <Text style={style}>{render(parseHtml(text))}</Text>;
}

const styles = StyleSheet.create({
  bold: { fontFamily: fonts.semibold },
});
