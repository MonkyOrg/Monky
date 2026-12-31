import { useCallback, useEffect, useRef, useState } from 'react';
import { Image, StyleSheet, Text, View } from 'react-native';
import {
  ServerFilesSource, canManageServerFiles, formatBytes, isAbortError, resolveAttachmentUrl,
  serverHasFileList,
} from '@monky/client-core';
import { SERVER_FILES_SORTS, marksNextRemoval, type ServerFile, type ServerFilesCursor, type ServerFilesSort } from '@monky/shared';
import { monky, type MobileSession } from '../../app/monky';
import { confirmServerFilesRemoval, removeServerFiles, reportServerFilesError, serverFilesCount, totalSize } from '../../app/serverFiles';
import { Dropdown } from '../../components/bots/BotFields';
import { formatDateTime } from '../../components/chat/ChannelMessage';
import { fileIcon } from '../../components/chat/FileCard';
import { reportError } from '../../components/feedback';
import { Badge, Button, GroupRow, Icon, IconButton, SearchField, Section, groupedRow } from '../../components/ui';
import { t } from '../../i18n';
import { shareRemoteFile } from '../../platform/remoteFiles';
import { colors, fontSize, fonts, radius, spacing, translucent } from '../../theme';

const SEARCH_DELAY_MS = 300;

const FileRow = groupedRow(function FileRow({ file, baseUrl, selecting, selected, busy, onToggle, onRemove }: {
  file: ServerFile; baseUrl: string; selecting: boolean; selected: boolean; busy: boolean; onToggle: () => void; onRemove: () => void;
}) {
  const url = resolveAttachmentUrl(file.url, baseUrl);
  const share = () => {
    if (!url) return;
    shareRemoteFile(url, file.originalName, file.mimeType)
      .catch((error: unknown) => reportError(error, t('serverFiles.unavailable')));
  };
  return (
    <GroupRow style={[styles.row, selected && styles.rowSelected]}>
      {file.kind === 'image' && url
        ? <Image source={{ uri: url }} style={styles.thumb} accessibilityIgnoresInvertColors />
        : <View style={styles.thumb}><Icon name={fileIcon(file.kind, file.mimeType, file.originalName)} size={20} color={colors.accentPrimary} /></View>}
      <View style={styles.text}>
        <Text style={styles.name} numberOfLines={1}>{file.originalName}</Text>
        {file.nextToRemove ? <Badge label={t('serverFiles.nextToRemove')} tone="danger" /> : null}
        <Text style={styles.meta}>{t('serverFiles.meta', {
          size: formatBytes(file.sizeBytes), uploader: file.uploaderName || t('serverFiles.unknownUploader'),
          channel: file.channelName, date: formatDateTime(file.createdAt),
        })}</Text>
      </View>
      {selecting ? (
        <IconButton icon={selected ? 'check-circle' : 'radio-button-unchecked'} active={selected} disabled={busy}
          label={t('serverFiles.selectFile', { name: file.originalName })} onPress={onToggle} />
      ) : (
        <>
          <IconButton icon="download" label={`${t('common.download')}: ${file.originalName}`} disabled={!url} onPress={share} />
          <IconButton icon="delete" label={t('serverFiles.deleteLabel', { name: file.originalName })} disabled={busy} onPress={onRemove} />
        </>
      )}
    </GroupRow>
  );
});

/** The chat files the server keeps, to find and delete: the desktop's list (ServerStorageTab.ts). */
export function ServerFilesSection({ session }: { session: MobileSession }) {
  const { client, stores } = session;
  const available = serverHasFileList(stores.server);
  const allowed = canManageServerFiles(stores.server);
  const [query, setQuery] = useState('');
  const [sort, setSort] = useState<ServerFilesSort>('newest');
  const [files, setFiles] = useState<readonly ServerFile[]>([]);
  const [totals, setTotals] = useState({ count: 0, bytes: 0 });
  const [next, setNext] = useState<ServerFilesCursor>();
  const [status, setStatus] = useState<'idle' | 'loading' | 'loaded' | 'failed'>('idle');
  const [selected, setSelected] = useState<ReadonlySet<string> | null>(null);
  const [deleting, setDeleting] = useState(false);
  const source = useRef<ServerFilesSource | null>(null);
  const generation = useRef(0);
  const active = useRef(true);

  const currentSource = useCallback(() => {
    try {
      source.current?.assertCurrent();
    } catch {
      source.current?.dispose();
      source.current = null;
    }
    source.current ??= new ServerFilesSource(client, stores.server, () => true);
    return source.current;
  }, [client, stores.server]);

  const load = useCallback(async (after?: ServerFilesCursor) => {
    const request = ++generation.current;
    setStatus('loading');
    if (!after) {
      setFiles([]);
      setNext(undefined);
      setSelected(previous => previous && new Set());
    }
    try {
      const search = query.trim();
      const page = await currentSource().list({ sort, ...(search ? { query: search } : {}), ...(after ? { after } : {}) });
      if (request !== generation.current) return;
      setFiles(previous => {
        const known = new Set(previous.map(file => file.id));
        return after ? [...previous, ...page.files.filter(file => !known.has(file.id))] : page.files;
      });
      setNext(page.next);
      setTotals({ count: page.total, bytes: page.totalBytes });
      setStatus('loaded');
      stores.server.setAttachmentStorage(page.storage);
    } catch (error) {
      if (request !== generation.current || isAbortError(error)) return;
      setStatus('failed');
      reportServerFilesError(error, 'serverFiles.loadFailed');
    }
  }, [currentSource, query, sort, stores.server]);

  useEffect(() => {
    if (!allowed) return;
    const timer = setTimeout(() => void load(), query ? SEARCH_DELAY_MS : 0);
    return () => {
      clearTimeout(timer);
      generation.current++;
    };
  }, [allowed, load, query]);

  useEffect(() => {
    active.current = true;
    return () => {
      active.current = false;
      source.current?.dispose();
      source.current = null;
    };
  }, []);

  const remove = async (chosen: readonly ServerFile[]) => {
    if (!chosen.length || deleting || !await confirmServerFilesRemoval(chosen)) return;
    const request = generation.current;
    setDeleting(true);
    const result = await removeServerFiles(session, chosen, () => active.current);
    setDeleting(false);
    // A list read again meanwhile already leaves the removed files out.
    if (!result || request !== generation.current) return;
    const { removed, freed } = result;
    setFiles(previous => previous.filter(file => !removed.has(file.id)));
    setTotals(previous => ({ count: Math.max(0, previous.count - removed.size), bytes: Math.max(0, previous.bytes - freed) }));
    setSelected(null);
  };

  // Never hidden: without the list or the permission, the section says why it is not there.
  if (!available || !allowed) {
    return (
      <Section title={t('serverFiles.title')} description={t('serverFiles.description')}>
        <Text style={styles.empty}>{t(available ? 'serverFiles.permissionDenied' : 'serverFiles.updateRequired')}</Text>
      </Section>
    );
  }

  const chosen = selected ? files.filter(file => selected.has(file.id)) : [];
  const storage = stores.server.serverDetails?.attachmentStorage;
  const marked = !!storage && marksNextRemoval(storage) && files.some(file => file.nextToRemove);
  const baseUrl = client.getHttpBaseUrl();
  const toggle = (id: string) => setSelected(previous => {
    const changed = new Set(previous);
    if (!changed.delete(id)) changed.add(id);
    return changed;
  });

  return (
    <Section title={t('serverFiles.title')} description={t('serverFiles.description')}>
      <View style={styles.head}>
        <SearchField value={query} onChangeText={setQuery} label={t('serverFiles.searchLabel')} placeholder={t('serverFiles.searchPlaceholder')} />
        <View style={styles.bar}>
          <View style={styles.half}>
            <Dropdown label={t('serverFiles.sortLabel')} placeholder={t('serverFiles.sortLabel')} value={sort} required disabled={false} invalid={false}
              choices={SERVER_FILES_SORTS.map(value => ({ value, label: t(`serverFiles.sort.${value}`) }))}
              onValue={value => setSort(SERVER_FILES_SORTS.find(option => option === value) ?? 'newest')} />
          </View>
          <Button style={styles.half} variant="secondary" icon={selected ? 'close' : 'checklist'} disabled={!files.length || deleting}
            label={t(selected ? 'serverFiles.cancelSelection' : 'serverFiles.selectMode')} onPress={() => setSelected(selected ? null : new Set())} />
        </View>
        <Text style={styles.summary} accessibilityLiveRegion="polite">
          {selected ? serverFilesCount('selected', chosen.length, { size: formatBytes(totalSize(chosen)) })
            : serverFilesCount('summary', totals.count, { size: formatBytes(totals.bytes) })}
        </Text>
        {selected ? (
          <View style={styles.bar}>
            <Button style={styles.half} variant="secondary" label={t('serverFiles.selectAll')} disabled={deleting}
              onPress={() => setSelected(new Set(files.map(file => file.id)))} />
            <Button style={styles.half} variant="danger" label={t('serverFiles.deleteSelected')} busy={deleting} disabled={!chosen.length || deleting}
              onPress={() => void remove(chosen)} />
          </View>
        ) : null}
        {marked ? (
          <View style={styles.hint} accessible>
            <Icon name="warning" size={18} color={colors.warning} />
            <Text style={styles.hintText}>{t('serverFiles.nextToRemoveHint')}</Text>
          </View>
        ) : null}
      </View>
      {files.map(file => (
        <FileRow key={file.id} file={file} baseUrl={baseUrl} selecting={!!selected} selected={!!selected?.has(file.id)} busy={deleting}
          onToggle={() => toggle(file.id)} onRemove={() => void remove([file])} />
      ))}
      {!files.length && status === 'loading' ? <Text style={styles.empty}>{t('common.loading')}</Text> : null}
      {!files.length && status === 'loaded' ? <Text style={styles.empty}>{t(query.trim() ? 'serverFiles.noMatch' : 'serverFiles.empty')}</Text> : null}
      {status === 'failed' ? <Button variant="secondary" label={t('serverFiles.retry')} onPress={() => void load(files.length ? next : undefined)} /> : null}
      {next && files.length && status !== 'failed'
        ? <Button variant="secondary" label={t('serverFiles.loadMore')} busy={status === 'loading'} onPress={() => void load(next)} /> : null}
    </Section>
  );
}

const styles = StyleSheet.create({
  head: { gap: spacing.sm },
  bar: { flexDirection: 'row', gap: spacing.sm },
  half: { flex: 1 },
  summary: { fontFamily: fonts.regular, fontSize: fontSize.sm, color: colors.textSecondary },
  hint: {
    flexDirection: 'row', gap: spacing.sm, padding: spacing.md, borderRadius: radius.md, borderWidth: 1,
    borderColor: translucent(colors.warning, 35), backgroundColor: translucent(colors.warning, 10),
  },
  hintText: { flex: 1, fontFamily: fonts.regular, fontSize: fontSize.sm, lineHeight: 17, color: colors.textSecondary },
  row: { flexDirection: 'row', alignItems: 'center', gap: spacing.md },
  rowSelected: { backgroundColor: translucent(colors.accentPrimary, 12) },
  thumb: { width: 36, height: 36, borderRadius: radius.sm, alignItems: 'center', justifyContent: 'center', backgroundColor: colors.bgInput },
  text: { flex: 1, minWidth: 0, gap: 2, alignItems: 'flex-start' },
  name: { fontFamily: fonts.medium, fontSize: fontSize.lg, color: colors.textPrimary },
  meta: { fontFamily: fonts.regular, fontSize: fontSize.sm, lineHeight: 17, color: colors.textSecondary },
  empty: { paddingVertical: spacing.xl, textAlign: 'center', fontFamily: fonts.regular, fontSize: fontSize.md, color: colors.textSecondary },
});
