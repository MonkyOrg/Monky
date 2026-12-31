import { useState } from 'react';
import { ScrollView, StyleSheet, Text } from 'react-native';
import {
  DEFAULT_FOLDER_COLOR, FOLDER_SWATCHES, MAX_FOLDER_NAME_LENGTH, normalizeHexColor, updateRailFolder, type RailFolderNode,
} from '@monky/client-core';
import { monky } from '../../app/monky';
import { t } from '../../i18n';
import { colors, fontSize, fonts, spacing } from '../../theme';
import { ColorSwatches } from '../ColorSwatches';
import { reportError } from '../feedback';
import { Sheet } from '../Sheet';
import { Button, Field } from '../ui';

const COLORS = [DEFAULT_FOLDER_COLOR, ...FOLDER_SWATCHES];

/** A folder's name and color, as the desktop's folder settings. */
export function FolderSettings({ folder, onClose }: { folder: RailFolderNode | null; onClose: () => void }) {
  const [name, setName] = useState('');
  const [color, setColor] = useState<string>(DEFAULT_FOLDER_COLOR);
  const [editing, setEditing] = useState<string | null>(null);
  if ((folder?.id ?? null) !== editing) {
    setEditing(folder?.id ?? null);
    if (folder) {
      setName(folder.name);
      setColor(folder.color ?? DEFAULT_FOLDER_COLOR);
    }
  }

  const save = () => {
    const chosen = normalizeHexColor(color);
    if (!chosen) {
      reportError(null, t('serverAdmin.colorHexInvalid'));
      return;
    }
    if (folder) monky.rail.update(layout => updateRailFolder(layout, folder.id, { name, color: chosen }));
    onClose();
  };

  return (
    <Sheet visible={!!folder} onClose={onClose} title={t('folderSettings.title')}>
      <ScrollView contentContainerStyle={styles.form} keyboardShouldPersistTaps="handled">
        <Field label={t('folderSettings.nameLabel')} placeholder={t('folderSettings.namePlaceholder')} value={name}
          maxLength={MAX_FOLDER_NAME_LENGTH} onChangeText={setName} />
        <Text style={styles.label}>{t('folderSettings.colorLabel').toUpperCase()}</Text>
        <ColorSwatches label={t('folderSettings.colorLabel')} options={COLORS} value={color} onChange={setColor}
          describe={option => option === DEFAULT_FOLDER_COLOR ? t('folderSettings.defaultColor') : t('folderSettings.swatch', { color: option })} />
        <Field label={t('serverAdmin.colorHex')} value={color} onChangeText={setColor} maxLength={7} autoCapitalize="none" autoCorrect={false} />
        <Button label={t('folderSettings.done')} icon="check" onPress={save} />
      </ScrollView>
    </Sheet>
  );
}

const styles = StyleSheet.create({
  form: { gap: spacing.md, paddingHorizontal: spacing.lg, paddingBottom: spacing.md },
  label: { fontFamily: fonts.semibold, fontSize: fontSize.sm, color: colors.textSecondary },
});