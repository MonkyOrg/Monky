import { useEffect, useState } from 'react';
import { Image, StyleSheet } from 'react-native';
import { inviteComposeCard, serverInviteFromLink } from '@monky/client-core';
import { useLinkPreview } from '../../app/linkPreviews';
import { t } from '../../i18n';
import { radius } from '../../theme';
import { ComposerBanner } from './ComposerBanner';

const TYPING_PAUSE_MS = 500;

/** The first link of the text being written: the server an invitation leads to, or the page it points at. */
export function ComposeLinkPreview({ text }: { text: string }) {
  // The phone's keyboard starts a sentence with a capital: "Https://" is a link too.
  const link = /https?:\/\/[^\s<]+/i.exec(text)?.[0] ?? null;
  const [settled, setSettled] = useState<string | null>(null);
  const [dismissed, setDismissed] = useState<string | null>(null);
  // An address half typed is another address: the page is only read after a pause.
  useEffect(() => {
    if (!link) {
      setDismissed(null);
      return undefined;
    }
    const timer = setTimeout(() => setSettled(link), TYPING_PAUSE_MS);
    return () => clearTimeout(timer);
  }, [link]);
  const shown = link && link === settled && link !== dismissed ? link : null;
  const invite = serverInviteFromLink(shown);
  const page = useLinkPreview(invite ? null : shown);
  if (!shown) return null;
  const close = { onCancel: () => setDismissed(shown), cancelLabel: t('common.close') };
  if (invite) {
    const card = inviteComposeCard(invite);
    return <ComposerBanner icon="group-add" title={`${card.heading}: ${card.name}`} detail={card.address} {...close} />;
  }
  if (!page) return null;
  return (
    <ComposerBanner icon="public" title={page.title || shown} detail={page.siteName || new URL(shown).hostname} {...close}>
      {page.image ? <Image source={{ uri: page.image }} style={styles.image} /> : null}
    </ComposerBanner>
  );
}

const styles = StyleSheet.create({ image: { width: 40, height: 40, borderRadius: radius.sm } });
