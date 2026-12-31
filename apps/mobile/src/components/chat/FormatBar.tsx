import { useState } from 'react';
import { Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import {
  applyTextEdit, codeBlockEdit, linePrefixEdit, linkEdit, normalizeLinkAddress, separatorEdit, wrapTextEdit,
  type TextEdit, type TextSelection,
} from '@monky/client-core';
import { t, type TranslationKey } from '../../i18n';
import { colors, fontSize, fonts, radius, spacing } from '../../theme';
import { reportError } from '../feedback';
import { Sheet } from '../Sheet';
import { Button, Field, Icon, type IconName } from '../ui';

interface Tool {
  key: string;
  icon: IconName;
  label: TranslationKey;
  edit: (value: string, selection: TextSelection) => TextEdit;
}

const TOOLS: Tool[] = [
  { key: 'bold', icon: 'format-bold', label: 'chat.formatBold', edit: (value, selection) => wrapTextEdit(value, selection, '**') },
  { key: 'italic', icon: 'format-italic', label: 'chat.formatItalic', edit: (value, selection) => wrapTextEdit(value, selection, '*') },
  { key: 'strike', icon: 'strikethrough-s', label: 'chat.formatStrike', edit: (value, selection) => wrapTextEdit(value, selection, '~~') },
  { key: 'bullet', icon: 'format-list-bulleted', label: 'chat.formatBulletList', edit: (value, selection) => linePrefixEdit(value, selection, 'bullet') },
  { key: 'numbered', icon: 'format-list-numbered', label: 'chat.formatNumberedList', edit: (value, selection) => linePrefixEdit(value, selection, 'numbered') },
  { key: 'quote', icon: 'format-quote', label: 'chat.formatQuote', edit: (value, selection) => linePrefixEdit(value, selection, 'quote') },
  { key: 'inline-code', icon: 'code', label: 'chat.formatInlineCode', edit: (value, selection) => wrapTextEdit(value, selection, '`') },
  { key: 'code', icon: 'data-object', label: 'chat.codeBlockTitle', edit: codeBlockEdit },
  { key: 'separator', icon: 'horizontal-rule', label: 'chat.formatSeparator', edit: (_value, selection) => separatorEdit(selection) },
];
const LEVELS = [1, 2, 3, 4, 5, 6];

/**
 * The desktop's formatting toolbar: it writes Markdown around what is selected, or where the caret is. It stays
 * mounted while hidden: a selection can be what shows it, and inserting a link ends that selection with the
 * link's sheet still closing. Torn down at that point, Android gives the field its old selection back.
 */
export function FormatBar({ visible, value, selection, maxLength, onEdit, onHide }: {
  visible: boolean;
  value: string;
  selection: TextSelection;
  /** The longest message taken here; 0 is no limit. */
  maxLength: number;
  onEdit: (value: string, selection: TextSelection) => void;
  onHide?: () => void;
}) {
  const [levels, setLevels] = useState(false);
  const [link, setLink] = useState<{ label: string; address: string; selection: TextSelection } | null>(null);
  const range = { start: Math.min(selection.start, value.length), end: Math.min(selection.end, value.length) };

  const apply = (edit: TextEdit) => {
    const next = applyTextEdit(value, edit);
    if (maxLength > 0 && next.length > maxLength) reportError(null, t('chat.messageTooLong', { max: maxLength }));
    else onEdit(next, edit.selection);
  };
  const insertLink = () => {
    if (!link) return;
    const address = normalizeLinkAddress(link.address);
    if (!link.label.trim()) reportError(null, t('chat.formatLinkTextRequired'));
    else if (!address) reportError(null, t('chat.formatLinkInvalid'));
    else {
      setLink(null);
      apply(linkEdit(link.selection, link.label.trim(), address));
    }
  };
  const tool = (key: string, icon: IconName, label: string, onPress: () => void, expanded?: boolean) => (
    <Pressable key={key} accessibilityRole="button" accessibilityLabel={label} accessibilityState={expanded === undefined ? undefined : { expanded }}
      onPress={onPress} style={({ pressed }) => [styles.tool, (pressed || expanded) && styles.pressed]}>
      <Icon name={icon} size={22} color={colors.textPrimary} />
    </Pressable>
  );

  return (
    <View style={visible && styles.bar}>
      {visible ? <ScrollView horizontal keyboardShouldPersistTaps="always" showsHorizontalScrollIndicator={false} accessibilityRole="toolbar"
        accessibilityLabel={t('chat.formatting')} contentContainerStyle={styles.tools}>
        {TOOLS.slice(0, 5).map(({ key, icon, label, edit }) => tool(key, icon, t(label), () => apply(edit(value, range))))}
        {tool('heading', 'title', t('chat.formatHeading'), () => setLevels(open => !open), levels)}
        {levels ? LEVELS.map(level => (
          <Pressable key={level} accessibilityRole="button" accessibilityLabel={`${t('chat.formatHeading')} ${level}`} style={({ pressed }) => [styles.tool, pressed && styles.pressed]}
            onPress={() => { setLevels(false); apply(linePrefixEdit(value, range, 'heading', level)); }}>
            <Text style={styles.level}>H{level}</Text>
          </Pressable>
        )) : null}
        {TOOLS.slice(5, 8).map(({ key, icon, label, edit }) => tool(key, icon, t(label), () => apply(edit(value, range))))}
        {tool('link', 'link', t('chat.formatLink'), () => setLink({ label: value.slice(range.start, range.end), address: '', selection: range }))}
        {TOOLS.slice(8).map(({ key, icon, label, edit }) => tool(key, icon, t(label), () => apply(edit(value, range))))}
      </ScrollView> : null}
      {visible && onHide ? tool('hide', 'keyboard-arrow-down', t('common.close'), onHide) : null}
      <Sheet visible={!!link} onClose={() => setLink(null)} title={t('chat.formatLink')}>
        <View style={styles.form}>
          <Field label={t('chat.formatLinkLabel')} value={link?.label ?? ''} onChangeText={label => setLink(current => current && { ...current, label })} />
          <Field label={t('chat.formatLinkUrl')} value={link?.address ?? ''} autoCapitalize="none" autoCorrect={false} keyboardType="url"
            onChangeText={address => setLink(current => current && { ...current, address })} onSubmitEditing={insertLink} />
          <Button label={t('chat.formatLink')} icon="link" onPress={insertLink} />
        </View>
      </Sheet>
    </View>
  );
}

const styles = StyleSheet.create({
  bar: { flexDirection: 'row', alignItems: 'center', borderRadius: radius.md, borderWidth: 1, borderColor: colors.borderColor, backgroundColor: colors.bgCard },
  tools: { alignItems: 'center' },
  tool: { width: 44, height: 44, borderRadius: radius.md, alignItems: 'center', justifyContent: 'center' },
  pressed: { backgroundColor: colors.bgCardHover },
  level: { fontFamily: fonts.semibold, fontSize: fontSize.md, color: colors.textPrimary },
  form: { gap: spacing.md, paddingHorizontal: spacing.lg, paddingBottom: spacing.md },
});