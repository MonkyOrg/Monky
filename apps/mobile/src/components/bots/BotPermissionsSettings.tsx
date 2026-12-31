import { useState } from 'react';
import { StyleSheet, View } from 'react-native';
import { MessageType, botPermissionsSnapshotSchema, type BotCapability, type BotPermissions } from '@monky/shared';
import { botRequestError } from '@monky/client-core';
import type { MobileSession } from '../../app/monky';
import { bindSession } from '../../app/serverAdmin';
import { t } from '../../i18n';
import { spacing } from '../../theme';
import { reportError, reportSuccess } from '../feedback';
import { Button, Section } from '../ui';
import { BotPermissionToggles } from './BotPermissionToggles';

/**
 * What people who manage bots allow this one to do. Nothing applies until it is
 * saved, and only over the review it was read from.
 */
export function BotPermissionsSettings({ session, botId, permissions, disabled, onSaved }: {
  session: MobileSession;
  botId: string;
  permissions: BotPermissions;
  disabled: boolean;
  onSaved: (permissions: BotPermissions) => void;
}) {
  const [granted, setGranted] = useState<BotCapability[]>(permissions.granted);
  const [saving, setSaving] = useState(false);
  const blocked = disabled || saving || permissions.requested === null;

  const save = async () => {
    if (blocked) return;
    const binding = bindSession(session);
    setSaving(true);
    try {
      const parsed = botPermissionsSnapshotSchema.safeParse(await session.client.sendRequest<unknown>(MessageType.BOT_PERMISSIONS_UPDATE, {
        botId, expectedRevision: permissions.revision, granted,
      }));
      if (binding.failure()) return;
      if (!parsed.success || parsed.data.botId !== botId) throw new Error(t('botSettings.invalidResponse'));
      onSaved(parsed.data.permissions);
      setGranted(parsed.data.permissions.granted);
      reportSuccess(t('botPermissions.saved'));
    } catch (error) {
      if (!binding.failure()) reportError(null, error instanceof Error ? botRequestError(error) : t('botSettings.saveFailed'));
    } finally {
      if (!binding.failure()) setSaving(false);
    }
  };

  return (
    <Section icon="admin-panel-settings" title={t('botPermissions.title')}>
      <BotPermissionToggles requested={permissions.requested} granted={granted} disabled={blocked} onChange={setGranted} />
      <View style={styles.actions}>
        <Button label={t('botSettings.defaults')} variant="secondary" disabled={blocked} onPress={() => setGranted([])} style={styles.action} />
        <Button label={saving ? t('botSettings.saving') : t('common.save')} busy={saving} disabled={blocked}
          onPress={() => void save()} style={styles.action} />
      </View>
    </Section>
  );
}

const styles = StyleSheet.create({
  actions: { flexDirection: 'row', gap: spacing.sm },
  action: { flex: 1 },
});
