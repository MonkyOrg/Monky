import { useMemo, useState } from 'react';
import { Image, Pressable, StyleSheet, Text, View } from 'react-native';
import type { ServerInvite } from '@monky/shared';
import { inviteCard, renderMarkdown } from '@monky/client-core';
import { parseHtml } from '../../app/htmlTree';
import { useLinkPreview } from '../../app/linkPreviews';
import { messageLinks } from '../../app/messageLinks';
import { openLink } from '../../app/openLink';
import { colors, fontSize, fonts, radius, spacing } from '../../theme';
import { Button, Icon } from '../ui';

interface CardProps {
  /** While messages are being selected, a tap on the card selects its message. */
  disabled: boolean;
  onLongPress?: () => void;
}

/** The cards below a message: the servers its invitations lead to and the pages it links. */
export function LinkCards({ texts, attachmentUrls, sent, ...card }: CardProps & {
  texts: readonly string[]; attachmentUrls?: readonly string[]; sent: boolean;
}) {
  const linked = texts.filter(text => text.includes('://')).join('\0');
  const files = attachmentUrls?.join('\0') ?? '';
  const links = useMemo(() => linked
    ? messageLinks(linked.split('\0').flatMap(text => parseHtml(renderMarkdown(text))), files.split('\0'))
    : null, [linked, files]);
  if (!links) return null;
  return (
    <>
      {links.invites.map(({ link, invite }) => <InviteLinkCard key={link} link={link} invite={invite} sent={sent} {...card} />)}
      {links.pages.map(url => <PageCard key={url} url={url} {...card} />)}
    </>
  );
}

function InviteLinkCard({ link, invite, sent, disabled }: CardProps & { link: string; invite: ServerInvite; sent: boolean }) {
  const card = inviteCard(invite, sent);
  return (
    <View style={[styles.card, styles.invite]}>
      <Text style={styles.site}>{card.heading}</Text>
      <View style={styles.inviteServer}>
        <View style={styles.inviteIcon} importantForAccessibility="no-hide-descendants" accessibilityElementsHidden>
          <Text style={styles.inviteInitial}>{card.initial}</Text>
        </View>
        <View style={styles.text}>
          <Text style={styles.title} numberOfLines={1}>{card.name}</Text>
          <Text style={styles.description} numberOfLines={1}>{card.address}</Text>
        </View>
      </View>
      <Button label={card.action} accessibilityLabel={card.actionLabel} disabled={disabled} onPress={() => openLink(link)} />
    </View>
  );
}

function PageCard({ url, disabled, onLongPress }: CardProps & { url: string }) {
  const preview = useLinkPreview(url);
  const [broken, setBroken] = useState<{ favicon?: string; image?: string }>({});
  if (preview === null) return null;
  if (!preview) {
    return (
      <View style={styles.card}>
        <View style={[styles.skeleton, styles.skeletonSite]} />
        <View style={styles.skeleton} />
      </View>
    );
  }
  const host = new URL(url).hostname.replace(/^www\./, '');
  const site = preview.siteName || host;
  const title = preview.title || site;
  return (
    <Pressable accessibilityRole="link" accessibilityLabel={`${site}: ${title}`} disabled={disabled} onPress={() => openLink(url)} onLongPress={onLongPress}
      style={({ pressed }) => [styles.card, pressed && styles.pressed]}>
      <View style={styles.siteRow}>
        {preview.favicon && broken.favicon !== preview.favicon
          ? <Image source={{ uri: preview.favicon }} style={styles.favicon} onError={() => setBroken(current => ({ ...current, favicon: preview.favicon }))} />
          : <Icon name={preview.embedType && preview.embedUrl ? 'play-circle' : 'public'} size={16} color={colors.textMuted} />}
        <Text style={styles.site} numberOfLines={1}>{site}</Text>
      </View>
      <Text style={styles.title} numberOfLines={2}>{title}</Text>
      {preview.description ? <Text style={styles.description} numberOfLines={3}>{preview.description}</Text> : null}
      {preview.image && broken.image !== preview.image
        ? <Image source={{ uri: preview.image }} style={styles.image} resizeMode="cover" onError={() => setBroken(current => ({ ...current, image: preview.image }))} />
        : null}
    </Pressable>
  );
}

const styles = StyleSheet.create({
  card: {
    maxWidth: 320, gap: spacing.xs, marginTop: spacing.xs, padding: spacing.md, borderRadius: radius.md,
    backgroundColor: colors.bgCard, borderWidth: 1, borderColor: colors.borderColor, borderLeftWidth: 3, borderLeftColor: colors.accentPrimary,
  },
  pressed: { backgroundColor: colors.bgCardHover },
  invite: { gap: spacing.md },
  inviteServer: { flexDirection: 'row', alignItems: 'center', gap: spacing.md },
  inviteIcon: { width: 40, height: 40, borderRadius: radius.md, alignItems: 'center', justifyContent: 'center', backgroundColor: colors.accentPrimary },
  inviteInitial: { fontFamily: fonts.bold, fontSize: fontSize.lg, color: colors.textPrimary },
  text: { flex: 1 },
  siteRow: { flexDirection: 'row', alignItems: 'center', gap: spacing.xs },
  favicon: { width: 16, height: 16, borderRadius: radius.sm },
  site: { flexShrink: 1, fontFamily: fonts.medium, fontSize: fontSize.sm, color: colors.textMuted },
  title: { fontFamily: fonts.semibold, fontSize: fontSize.md, color: colors.textPrimary },
  description: { fontFamily: fonts.regular, fontSize: fontSize.sm, color: colors.textSecondary },
  image: { width: '100%', aspectRatio: 1.91, borderRadius: radius.sm, marginTop: spacing.xs, backgroundColor: colors.bgPanel },
  skeleton: { height: 12, borderRadius: radius.sm, backgroundColor: colors.bgCardHover },
  skeletonSite: { width: '40%' },
});
