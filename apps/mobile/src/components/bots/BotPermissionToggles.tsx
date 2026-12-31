import { StyleSheet, Text } from 'react-native';
import type { BotCapability } from '@monky/shared';
import { changeBotPermission } from '@monky/client-core';
import { t } from '../../i18n';
import { colors, fontSize, fonts } from '../../theme';
import { Card, Group, Toggle } from '../ui';

/** What a bot asked for, one switch each: only that can be allowed, when linking it and afterwards. */
export function BotPermissionToggles({ requested, granted, disabled = false, onChange }: {
  /** Null while the bot has not declared what it needs. */
  requested: BotCapability[] | null;
  granted: BotCapability[];
  disabled?: boolean;
  onChange: (granted: BotCapability[]) => void;
}) {
  const capabilities = requested ?? [];
  return (
    <>
      <Text style={styles.text}>{t('botPermissions.description')}</Text>
      <Text style={styles.text}>{t('botPermissions.localConsent')}</Text>
      {capabilities.length ? (
        <Group>
          <Card title={t('botPermissions.allowAll')}>
            <Toggle label={t('botPermissions.allowAll')} disabled={disabled} value={capabilities.every(capability => granted.includes(capability))}
              onChange={on => onChange(changeBotPermission(requested, granted, 'all', on))} />
          </Card>
          {capabilities.map(capability => (
            <Card key={capability} title={t(`botPermissions.${capability}.title`)} description={t(`botPermissions.${capability}.description`)}>
              <Toggle label={t(`botPermissions.${capability}.title`)} disabled={disabled} value={granted.includes(capability)}
                onChange={on => onChange(changeBotPermission(requested, granted, capability, on))} />
            </Card>
          ))}
        </Group>
      ) : <Text style={styles.text}>{t(requested === null ? 'botPermissions.undeclared' : 'botPermissions.none')}</Text>}
      <Text style={styles.text}>{t('botPermissions.listeningUnavailable')}</Text>
    </>
  );
}

const styles = StyleSheet.create({
  text: { fontFamily: fonts.regular, fontSize: fontSize.sm, color: colors.textSecondary },
});
