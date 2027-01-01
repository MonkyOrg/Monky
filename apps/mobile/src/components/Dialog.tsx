import { useEffect, useRef, useState } from 'react';
import { ScrollView, StyleSheet, Text, View } from 'react-native';
import { EventBus } from '@monky/client-core';
import { t } from '../i18n';
import { colors, fontSize, fonts, spacing } from '../theme';
import { Sheet } from './Sheet';
import { Button, Icon, type IconName } from './ui';

export interface DialogOptions {
  title: string;
  message: string;
  /** A short remark below the message, e.g. what is kept. */
  note?: string;
  confirm: string;
  /** Deletes, ends or takes something away: the warning tone. */
  destructive?: boolean;
  icon?: IconName;
  /** A way out that is neither yes nor no, such as saving a copy first; it closes the question. */
  extra?: { label: string; icon: IconName; run: () => void };
}
interface Question extends DialogOptions { resolve: (agreed: boolean) => void }

const dialogEvents = new EventBus<{ ask: Question }>();

/** Asks before something with consequences, as the web's confirmation; resolves whether the person agreed. Closing it is a no. */
export function confirmDialog(options: DialogOptions): Promise<boolean> {
  return new Promise(resolve => dialogEvents.emit('ask', { ...options, resolve }));
}

/** Where the app's questions appear, above every screen and sheet. One at a time: a new one answers "no" to the last. */
export function Dialogs() {
  const [question, setQuestion] = useState<Question | null>(null);
  const [open, setOpen] = useState(false);
  const pending = useRef<Question | null>(null);

  useEffect(() => {
    const stop = dialogEvents.on('ask', next => {
      pending.current?.resolve(false);
      pending.current = next;
      setQuestion(next);
      setOpen(true);
    });
    return () => {
      stop();
      pending.current?.resolve(false);
      pending.current = null;
    };
  }, []);

  const answer = (agreed: boolean) => {
    pending.current?.resolve(agreed);
    pending.current = null;
    setOpen(false);
  };

  if (!question) return null;
  const { extra } = question;
  return (
    <Sheet above visible={open} onClose={() => answer(false)}>
      <View style={styles.body}>
        <View style={styles.header}>
          <Icon name={question.icon ?? (question.destructive ? 'error' : 'info')} size={24}
            color={question.destructive ? colors.danger : colors.accentPrimary} />
          <Text style={styles.title} accessibilityRole="header">{question.title}</Text>
        </View>
        <ScrollView style={styles.scroll} contentContainerStyle={styles.texts} bounces={false}>
          <Text style={styles.message}>{question.message}</Text>
          {question.note ? <Text style={styles.note}>{question.note}</Text> : null}
        </ScrollView>
        {extra ? <Button variant="secondary" icon={extra.icon} label={extra.label} style={styles.button} onPress={() => { answer(false); extra.run(); }} /> : null}
        <View style={styles.answers}>
          <Button variant="secondary" label={t('common.cancel')} style={styles.answer} onPress={() => answer(false)} />
          <Button variant={question.destructive ? 'destructive' : 'primary'} label={question.confirm} style={styles.answer} onPress={() => answer(true)} />
        </View>
      </View>
    </Sheet>
  );
}

const styles = StyleSheet.create({
  body: { flexShrink: 1, gap: spacing.lg, paddingHorizontal: spacing.lg, paddingTop: spacing.sm, paddingBottom: spacing.xs },
  header: { flexDirection: 'row', alignItems: 'center', gap: spacing.sm },
  title: { flex: 1, fontFamily: fonts.semibold, fontSize: fontSize.heading, color: colors.textPrimary },
  scroll: { flexGrow: 0, flexShrink: 1 },
  texts: { gap: spacing.lg },
  message: { fontFamily: fonts.regular, fontSize: fontSize.lg, lineHeight: 21, color: colors.textSecondary },
  note: { fontFamily: fonts.regular, fontSize: fontSize.sm, lineHeight: 18, color: colors.textMuted },
  answers: { flexDirection: 'row', gap: spacing.sm },
  button: { minHeight: 44 },
  answer: { flex: 1, minHeight: 44 },
});
