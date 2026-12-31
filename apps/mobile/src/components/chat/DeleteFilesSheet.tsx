import { useState } from 'react';
import { StyleSheet, Text, View } from 'react-native';
import { formatBytes, removableAttachments } from '@monky/client-core';
import type { AttachmentMeta, ChatMessage } from '@monky/shared';
import { totalSize } from '../../app/serverFiles';
import { t } from '../../i18n';
import { colors, fontSize, fonts, spacing } from '../../theme';
import { Sheet } from '../Sheet';
import { Button, ChoiceCards, Section } from '../ui';
import { fileIcon } from './FileCard';

const ALL = '*';

/** Which of a message's files its manager deletes; the message stays, with a notice in their place. */
export function DeleteFilesSheet({ message, onClose, onConfirm }: {
  message: ChatMessage | null; onClose: () => void; onConfirm: (files: AttachmentMeta[]) => void;
}) {
  return (
    <Sheet visible={!!message} onClose={onClose} title={t('chat.deleteFiles')}>
      {message ? <Choice key={message.id} files={removableAttachments(message)} onConfirm={onConfirm} /> : null}
    </Sheet>
  );
}

function Choice({ files, onConfirm }: { files: AttachmentMeta[]; onConfirm: (files: AttachmentMeta[]) => void }) {
  const [chosen, setChosen] = useState(ALL);
  return (
    <View style={styles.form}>
      <Text style={styles.hint}>{t('chat.deleteFilesConfirm')}</Text>
      <Section title={t('chat.deleteFilesLegend')}>
        <ChoiceCards value={chosen} onChange={setChosen} options={[
          { value: ALL, icon: 'select-all', label: t('chat.deleteFilesAll', { count: files.length }), description: formatBytes(totalSize(files)) },
          ...files.map(file => ({
            value: file.id, icon: fileIcon(file.kind, file.mimeType, file.originalName),
            label: file.originalName, description: formatBytes(file.sizeBytes),
          })),
        ]} />
      </Section>
      <Button variant="destructive" icon="delete" label={t('serverFiles.delete')}
        onPress={() => onConfirm(chosen === ALL ? files : files.filter(file => file.id === chosen))} />
    </View>
  );
}

const styles = StyleSheet.create({
  form: { gap: spacing.lg, paddingHorizontal: spacing.lg, paddingBottom: spacing.md },
  hint: { fontFamily: fonts.regular, fontSize: fontSize.md, color: colors.textSecondary },
});
