import { Linking } from 'react-native';
import { serverInviteFromLink } from '@monky/client-core';

let openInvite: ((link: string) => void) | null = null;

/** The app's navigation takes the invitations followed anywhere in it. */
export function handleInvites(open: (link: string) => void): () => void {
  openInvite = open;
  return () => { if (openInvite === open) openInvite = null; };
}

/** A link someone tapped: an invitation opens in the app, anything else in the browser. */
export function openLink(url: string): void {
  if (openInvite && serverInviteFromLink(url)) openInvite(url);
  else if (/^https?:\/\//i.test(url)) void Linking.openURL(url);
}
