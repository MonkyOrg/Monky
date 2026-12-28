import * as ImagePicker from 'expo-image-picker';
import { useState } from 'react';
import { Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { DM_MAX_FILE_BYTES_OPTIONS, LIMITS, getNicknameIssue, normalizeNickname, type CustomStatus } from '@monky/shared';
import {
  COLOR_PRESETS, DEFAULT_CUSTOM_STATUS_COLOR, formatBytes, presenceStatusOf, publishableCustomStatus, type PresenceStatus,
} from '@monky/client-core';
import { ownAvatar, ownPresence, ownProfileEvents } from '../app/ownProfile';
import { avatarFromPhoto, changeAvatar, changeNickname, choosePresenceStatus, saveOwnCustomStatus } from '../app/profile';
import { monky } from '../app/monky';
import { useBus } from '../app/useBus';
import { useDirectMessages } from '../app/useDirectMessages';
import { EmojiPicker } from '../components/EmojiPicker';
import { reportError, reportSuccess } from '../components/feedback';
import { runDm } from '../components/friendActions';
import { Sheet } from '../components/Sheet';
import { Avatar, Button, Card, ChoiceCards, Field, Icon, KeyboardScreen, PillChoices, Section, Toggle, type IconName } from '../components/ui';
import { i18nEvents, t, type TranslationKey } from '../i18n';
import type { ScreenProps } from '../navigation';
import { colors, fontSize, fonts, radius, spacing } from '../theme';

const PRESENCE_OPTIONS: ReadonlyArray<{ status: PresenceStatus; icon: IconName; label: TranslationKey; description: TranslationKey }> = [
  { status: 'online', icon: 'circle', label: 'main.statusOnline', description: 'settings.presenceOnlineDesc' },
  { status: 'brb', icon: 'schedule', label: 'main.statusBrb', description: 'settings.presenceBrbDesc' },
  { status: 'custom', icon: 'mood', label: 'customStatus.title', description: 'customStatus.cardHint' },
  { status: 'invisible', icon: 'visibility-off', label: 'main.statusInvisible', description: 'settings.appearOfflineHint' },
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
  const avatar = ownAvatar();
  const presence = ownPresence();
  const status = presenceStatusOf(presence);

  const pickAvatar = async () => {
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
        <Text style={styles.intro}>{t('settings.accountIntro')}</Text>
        <View style={styles.avatarRow}>
          <Avatar name={monky.nickname || '?'} uri={avatar} size={96} />
          <View style={styles.avatarButtons}>
            <Button label={t('settings.avatarChange')} icon="photo-camera" busy={busy} onPress={() => void pickAvatar()} />
            <Button label={t('settings.avatarRemove')} icon="delete-outline" variant="secondary" disabled={!avatar || busy} onPress={() => void removeAvatar()} />
          </View>
        </View>

        <Section icon="badge" title={t('identity.nickname')}>
          <Field label={t('connection.nicknameLabel')} value={nickname} onChangeText={setNickname} maxLength={LIMITS.MAX_NICKNAME_LENGTH}
            hint={t('identity.profileNicknameHint', { min: LIMITS.MIN_NICKNAME_LENGTH, max: LIMITS.MAX_NICKNAME_LENGTH })}
            invalid={getNicknameIssue(nickname) !== null} autoCapitalize="none" />
          <Button label={t('common.save')} icon="check" variant="secondary" disabled={normalizeNickname(nickname) === monky.nickname}
            onPress={() => void saveNickname()} />
        </Section>

        <Section icon="circle" title={t('settings.appearOfflineSection')}>
          <ChoiceCards value={status} onChange={choose} options={PRESENCE_OPTIONS.map(option => ({
            value: option.status,
            icon: option.icon,
            label: t(option.label),
            description: option.status === 'custom' && presence.customStatus
              ? [presence.customStatus.emoji, presence.customStatus.text, presence.customStatus.tag].filter(Boolean).join(' ')
              : t(option.description),
          }))} />
          <Button label={presence.customStatus ? t('customStatus.edit') : t('customStatus.set')} icon="edit" variant="secondary"
            onPress={() => setEditingStatus(true)} />
        </Section>

        <Section icon="mail" title={t('settings.dmSection')}>
          <Card title={t('settings.dmMaxFileLabel')} description={dms ? t('settings.dmMaxFileHint') : t('profile.dmUnavailable')} />
          <PillChoices label={t('settings.dmMaxFileLabel')} value={String(dms?.snapshot.settings.maxFileBytes ?? '')}
            onChange={value => { if (dms) void runDm(dms.updateMaxFileBytes(Number(value)), monky.nickname); }}
            options={DM_MAX_FILE_BYTES_OPTIONS.map(bytes => ({ value: String(bytes), label: formatBytes(bytes) }))} />
        </Section>

        <Section icon="sports-esports" title={t('settings.gameActivitySection')}>
          <Card title={t('settings.gameActivityLabel')} description={t('profile.desktopOnly')}>
            <Toggle value={false} onChange={() => undefined} label={t('settings.gameActivityLabel')} disabled />
          </Card>
        </Section>
      </ScrollView>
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
        <View style={styles.colors} accessibilityRole="radiogroup">
          {COLOR_PRESETS.map(color => (
            <Pressable key={color} accessibilityRole="radio" accessibilityLabel={color} accessibilityState={{ selected: draft.color === color }}
              onPress={() => setDraft({ ...draft, color })} style={[styles.color, { backgroundColor: color }, draft.color === color && styles.colorSelected]}>
              {draft.color === color ? <Icon name="check" size={18} color={colors.bgApp} /> : null}
            </Pressable>
          ))}
        </View>
        <Card title={t('customStatus.showEmoji')}>
          <Toggle value={draft.showEmoji} onChange={showEmoji => setDraft({ ...draft, showEmoji })} label={t('customStatus.showEmoji')} />
        </Card>
        <Card title={t('customStatus.showTag')}>
          <Toggle value={draft.showTag} onChange={showTag => setDraft({ ...draft, showTag })} label={t('customStatus.showTag')} />
        </Card>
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
  content: { gap: spacing.xl, padding: spacing.lg, paddingBottom: spacing.xl * 2 },
  intro: { fontFamily: fonts.regular, fontSize: fontSize.md, color: colors.textSecondary },
  avatarRow: { flexDirection: 'row', alignItems: 'center', gap: spacing.lg },
  avatarButtons: { flex: 1, gap: spacing.sm },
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
  label: { fontFamily: fonts.semibold, fontSize: fontSize.sm, color: colors.textSecondary, textTransform: 'uppercase' },
  colors: { flexDirection: 'row', flexWrap: 'wrap', gap: spacing.sm },
  color: { width: 40, height: 40, borderRadius: radius.full, alignItems: 'center', justifyContent: 'center' },
  colorSelected: { borderWidth: 3, borderColor: colors.textPrimary },
});

