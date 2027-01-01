import * as ImagePicker from 'expo-image-picker';
import { useState } from 'react';
import { ActivityIndicator, Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { DM_MAX_FILE_BYTES_OPTIONS, LIMITS, getNicknameIssue, normalizeNickname, type CustomStatus } from '@monky/shared';
import {
  COLOR_PRESETS, DEFAULT_CUSTOM_STATUS_COLOR, formatBytes, presenceStatusOf, publishableCustomStatus, type PresenceStatus,
} from '@monky/client-core';
import { ownAvatar, ownPresence, ownProfileEvents } from '../app/ownProfile';
import { avatarFromPhoto, changeAvatar, changeNickname, choosePresenceStatus, saveOwnCustomStatus } from '../app/profile';
import { monky } from '../app/monky';
import { useBus } from '../app/useBus';
import { useDirectMessages } from '../app/useDirectMessages';
import { ColorSwatches } from '../components/ColorSwatches';
import { EmojiPicker } from '../components/EmojiPicker';
import { reportError, reportSuccess } from '../components/feedback';
import { runDm } from '../components/friendActions';
import { SettingsHint } from '../components/SettingsPage';
import { Sheet, SheetAction } from '../components/Sheet';
import { Avatar, Button, Card, ChoiceCards, Field, Group, GroupRow, Icon, KeyboardScreen, Section, Toggle } from '../components/ui';
import { i18nEvents, t, type TranslationKey } from '../i18n';
import type { ScreenProps } from '../navigation';
import { colors, fontSize, fonts, radius, spacing } from '../theme';

const PRESENCE_OPTIONS: ReadonlyArray<{ status: PresenceStatus; label: TranslationKey; description: TranslationKey }> = [
  { status: 'online', label: 'main.statusOnline', description: 'settings.presenceOnlineDesc' },
  { status: 'brb', label: 'main.statusBrb', description: 'settings.presenceBrbDesc' },
  { status: 'invisible', label: 'main.statusInvisible', description: 'settings.appearOfflineHint' },
  { status: 'custom', label: 'customStatus.title', description: 'customStatus.cardHint' },
];

const NICKNAME_ISSUES = {
  too_short: 'identity.nicknameTooShort',
  too_long: 'identity.nicknameTooLong',
  invalid_characters: 'identity.nicknameInvalidCharacters',
} as const;

/** The person's own profile, as the desktop's Account tab has it: picture, nickname, status and DM limit. */
export function ProfileScreen(_props: ScreenProps<'Profile'>) {
  useBus(i18nEvents, ['language.changed']);
  useBus(ownProfileEvents, ['changed']);
  useBus(monky.bus, ['sessions.changed']);
  const dms = useDirectMessages(['changed']);
  const [nickname, setNickname] = useState(monky.nickname);
  const [busy, setBusy] = useState(false);
  const [editingStatus, setEditingStatus] = useState(false);
  const [changingAvatar, setChangingAvatar] = useState(false);
  const [choosingLimit, setChoosingLimit] = useState(false);
  const avatar = ownAvatar();
  const presence = ownPresence();
  const status = presenceStatusOf(presence);
  const maxFileBytes = dms?.snapshot.settings.maxFileBytes;

  const pickAvatar = async () => {
    setChangingAvatar(false);
    const permission = await ImagePicker.requestMediaLibraryPermissionsAsync();
    if (!permission.granted) {
      reportError(null, t('media.photosDenied'));
      return;
    }
    const picked = await ImagePicker.launchImageLibraryAsync({ mediaTypes: ['images'], allowsEditing: true, aspect: [1, 1], quality: 1 });
    const asset = picked.canceled ? undefined : picked.assets[0];
    if (!asset) return;
    setBusy(true);
    try {
      await changeAvatar(await avatarFromPhoto(asset.uri));
    } catch (error) {
      reportError(error, t('settings.avatarError'));
    } finally {
      setBusy(false);
    }
  };

  const removeAvatar = async () => {
    setChangingAvatar(false);
    setBusy(true);
    try {
      await changeAvatar(null);
    } catch (error) {
      reportError(error, t('settings.avatarRemoveError'));
    } finally {
      setBusy(false);
    }
  };

  const saveNickname = async () => {
    const issue = getNicknameIssue(nickname);
    if (issue) {
      reportError(null, t(NICKNAME_ISSUES[issue], { min: LIMITS.MIN_NICKNAME_LENGTH, max: LIMITS.MAX_NICKNAME_LENGTH }));
      return;
    }
    await changeNickname(normalizeNickname(nickname));
    reportSuccess(t('profile.nicknameSaved'));
  };

  const choose = (next: PresenceStatus) => {
    if (next === 'custom' && !presence.customStatus) setEditingStatus(true);
    else choosePresenceStatus(next);
  };

  return (
    <KeyboardScreen style={styles.screen}>
      <ScrollView contentContainerStyle={styles.content} keyboardShouldPersistTaps="handled">
        <View style={styles.identity}>
          <SettingsHint>{t('settings.accountIntro')}</SettingsHint>
          <GroupRow style={styles.identityRow}>
            <Pressable accessibilityRole="button" accessibilityLabel={t('settings.avatarChange')} accessibilityState={{ busy }} disabled={busy}
              onPress={() => setChangingAvatar(true)} style={({ pressed }) => pressed && styles.pressed}>
              <Avatar uri={avatar} size={48} />
              <View style={styles.avatarBadge}>
                {busy ? <ActivityIndicator size={12} color={colors.textPrimary} /> : <Icon name="photo-camera" size={12} color={colors.textPrimary} />}
              </View>
            </Pressable>
            <View style={styles.grow}>
              <Field label={t('connection.nicknameLabel')} value={nickname} onChangeText={setNickname} maxLength={LIMITS.MAX_NICKNAME_LENGTH}
                invalid={getNicknameIssue(nickname) !== null} autoCapitalize="none" returnKeyType="done" onSubmitEditing={() => void saveNickname()} />
            </View>
            <Button label={t('common.save')} variant="secondary" disabled={normalizeNickname(nickname) === monky.nickname}
              onPress={() => void saveNickname()} style={styles.save} />
          </GroupRow>
        </View>

        <Section title={t('settings.appearOfflineSection')}>
          <ChoiceCards value={status} onChange={choose} options={PRESENCE_OPTIONS.map(option => ({
            value: option.status,
            label: t(option.label),
            description: option.status === 'custom' && presence.customStatus
              ? [presence.customStatus.emoji, presence.customStatus.text, presence.customStatus.tag].filter(Boolean).join(' ')
              : t(option.description),
            action: option.status === 'custom' ? {
              icon: 'edit', label: t(presence.customStatus ? 'customStatus.edit' : 'customStatus.set'), onPress: () => setEditingStatus(true),
            } : undefined,
          }))} />
        </Section>

        <Section title={t('settings.gameActivitySection')}>
          <Card title={t('settings.gameActivityLabel')} description={t('profile.desktopOnly')}>
            <Toggle value={false} onChange={() => undefined} label={t('settings.gameActivityLabel')} disabled />
          </Card>
        </Section>

        <Section title={t('settings.dmSection')}>
          <Card title={t('settings.dmMaxFileLabel')} description={dms ? t('settings.dmMaxFileHint') : t('profile.dmUnavailable')}
            onPress={dms ? () => setChoosingLimit(true) : undefined}>
            {maxFileBytes ? <Text style={styles.value}>{formatBytes(maxFileBytes)}</Text> : null}
            <Icon name={dms ? 'expand-more' : 'lock'} color={colors.textMuted} />
          </Card>
        </Section>
      </ScrollView>
      <Sheet visible={changingAvatar} onClose={() => setChangingAvatar(false)} title={t('settings.avatarDialogTitle')}>
        <SheetAction icon="photo-camera" label={t('settings.avatarChange')} onPress={() => void pickAvatar()} />
        <SheetAction icon="delete-outline" label={t('settings.avatarRemove')} disabledReason={avatar ? undefined : t('profile.noAvatar')}
          onPress={() => void removeAvatar()} />
      </Sheet>
      <Sheet visible={choosingLimit} onClose={() => setChoosingLimit(false)} title={t('settings.dmMaxFileLabel')}>
        {DM_MAX_FILE_BYTES_OPTIONS.map(bytes => (
          <SheetAction key={bytes} icon="description" label={formatBytes(bytes)} selected={bytes === maxFileBytes} onPress={() => {
            setChoosingLimit(false);
            if (dms) void runDm(dms.updateMaxFileBytes(bytes), monky.nickname);
          }} />
        ))}
      </Sheet>
      <CustomStatusSheet visible={editingStatus} saved={presence.customStatus} onClose={() => setEditingStatus(false)} />
    </KeyboardScreen>
  );
}

const NEW_CUSTOM_STATUS: CustomStatus = { color: DEFAULT_CUSTOM_STATUS_COLOR, showEmoji: true, showTag: true };

/** The custom status: an emoji, a line of text, a short tag and the color of the dot, as on the desktop. */
function CustomStatusSheet({ visible, saved, onClose }: { visible: boolean; saved: CustomStatus | null; onClose: () => void }) {
  const [draft, setDraft] = useState<CustomStatus>(saved ?? NEW_CUSTOM_STATUS);
  const [picking, setPicking] = useState(false);
  // Each opening starts from what is saved: a draft left behind with the close button is discarded.
  const [open, setOpen] = useState(false);
  if (visible !== open) {
    setOpen(visible);
    if (visible) setDraft(saved ?? NEW_CUSTOM_STATUS);
  }
  const publishable = publishableCustomStatus(draft);

  const save = () => {
    if (!publishable) {
      reportError(null, t('customStatus.empty'));
      return;
    }
    saveOwnCustomStatus(publishable);
    onClose();
  };

  return (
    <Sheet visible={visible} onClose={onClose} title={t('customStatus.title')} fill>
      <ScrollView contentContainerStyle={styles.form} keyboardShouldPersistTaps="handled">
        <View style={styles.preview}>
          <View style={[styles.dot, { backgroundColor: draft.color }]} />
          <Text style={styles.previewName}>{monky.nickname}</Text>
          {draft.showEmoji && draft.emoji ? <Text style={styles.previewEmoji}>{draft.emoji}</Text> : null}
          {draft.showTag && draft.tag ? <Text style={[styles.tag, { borderColor: draft.color, color: draft.color }]}>{draft.tag}</Text> : null}
        </View>
        <View style={styles.emojiRow}>
          <Pressable accessibilityRole="button" accessibilityLabel={draft.emoji ? t('customStatus.changeEmoji') : t('customStatus.chooseEmoji')}
            onPress={() => setPicking(true)} style={styles.emojiButton}>
            {draft.emoji ? <Text style={styles.emoji}>{draft.emoji}</Text> : <Icon name="add-reaction" size={24} />}
          </Pressable>
          {draft.emoji ? <Button label={t('customStatus.removeEmoji')} variant="ghost" onPress={() => setDraft({ ...draft, emoji: undefined })} /> : null}
        </View>
        <Field label={t('customStatus.textLabel')} placeholder={t('customStatus.textPlaceholder')} value={draft.text ?? ''}
          maxLength={LIMITS.MAX_CUSTOM_STATUS_TEXT_LENGTH} onChangeText={text => setDraft({ ...draft, text })} />
        <Field label={t('customStatus.tagLabel')} placeholder={t('customStatus.tagPlaceholder')} value={draft.tag ?? ''}
          maxLength={LIMITS.MAX_CUSTOM_STATUS_TAG_LENGTH} onChangeText={tag => setDraft({ ...draft, tag })} />
        <Text style={styles.label}>{t('customStatus.colorLabel')}</Text>
        <ColorSwatches label={t('customStatus.colorLabel')} options={COLOR_PRESETS} value={draft.color}
          onChange={color => setDraft({ ...draft, color })} />
        <Group>
          <Card title={t('customStatus.showEmoji')}>
            <Toggle value={draft.showEmoji} onChange={showEmoji => setDraft({ ...draft, showEmoji })} label={t('customStatus.showEmoji')} />
          </Card>
          <Card title={t('customStatus.showTag')}>
            <Toggle value={draft.showTag} onChange={showTag => setDraft({ ...draft, showTag })} label={t('customStatus.showTag')} />
          </Card>
        </Group>
        <Button label={t('common.save')} icon="check" disabled={!publishable} onPress={save} />
        {saved ? <Button label={t('customStatus.remove')} icon="delete-outline" variant="danger" onPress={() => { saveOwnCustomStatus(null); onClose(); }} /> : null}
      </ScrollView>
      <EmojiPicker visible={picking} title={t('customStatus.chooseEmoji')} onClose={() => setPicking(false)}
        onPick={emoji => { setDraft(current => ({ ...current, emoji })); setPicking(false); }} />
    </Sheet>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: colors.bgApp },
  content: { gap: spacing.xl, paddingHorizontal: spacing.lg, paddingTop: spacing.sm, paddingBottom: spacing.xl * 2 },
  identity: { gap: spacing.sm },
  identityRow: { flexDirection: 'row', alignItems: 'center', gap: spacing.md },
  avatarBadge: {
    position: 'absolute', right: -4, bottom: -4, width: 22, height: 22, borderRadius: radius.full, borderWidth: 2, borderColor: colors.bgPanel,
    alignItems: 'center', justifyContent: 'center', backgroundColor: colors.bgActive,
  },
  pressed: { opacity: 0.7 },
  grow: { flex: 1 },
  save: { alignSelf: 'flex-end' },
  value: { fontFamily: fonts.regular, fontSize: fontSize.md, color: colors.textSecondary },
  form: { gap: spacing.md, paddingHorizontal: spacing.lg, paddingBottom: spacing.xl },
  preview: {
    flexDirection: 'row', alignItems: 'center', gap: spacing.sm, padding: spacing.md, borderRadius: radius.md, backgroundColor: colors.bgCard,
  },
  dot: { width: 12, height: 12, borderRadius: radius.full },
  previewName: { fontFamily: fonts.semibold, fontSize: fontSize.lg, color: colors.textPrimary },
  previewEmoji: { fontSize: fontSize.title },
  tag: { fontFamily: fonts.bold, fontSize: fontSize.xs, borderWidth: 1, borderRadius: radius.sm, paddingHorizontal: 4 },
  emojiRow: { flexDirection: 'row', alignItems: 'center', gap: spacing.sm },
  emojiButton: {
    width: 56, height: 56, borderRadius: radius.md, borderWidth: 1, borderColor: colors.borderColor,
    alignItems: 'center', justifyContent: 'center', backgroundColor: colors.bgInput,
  },
  emoji: { fontSize: 28 },
  label: { fontFamily: fonts.semibold, fontSize: fontSize.sm, color: colors.textSecondary },
});

