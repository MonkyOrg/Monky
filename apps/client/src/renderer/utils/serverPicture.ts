import type { ServerSession } from '../core/SessionManager';
import { resolveImageUrl } from './avatar';
import { firstInitial } from './initial';
import { initialPicture } from './initialPicture';

/** A server as a picker shows it: its picture, resolved against the server, and the initial drawn until it loads. */
export interface ServerPicture {
  image: string | null;
  initial: string;
}

export function serverPictureOf(session: ServerSession): ServerPicture {
  const details = session.serverStore.serverDetails;
  return {
    image: resolveImageUrl(details?.iconUrl, session.client.getHttpBaseUrl()),
    initial: firstInitial(details?.name ?? session.host),
  };
}

/** An option the select enhancer draws with a picture over its initial, or a Material icon. */
export function pictureOption(
  label: string, value: string,
  data: { icon?: string; image?: string | null; initial?: string; searchTerms?: string } = {},
): HTMLOptionElement {
  const element = new Option(label, value);
  if (data.icon) element.dataset.icon = data.icon;
  if (data.image) element.dataset.image = data.image;
  if (data.initial) element.dataset.initial = data.initial;
  if (data.searchTerms) element.dataset.searchTerms = data.searchTerms;
  return element;
}

/**
 * The closed field repeats the chosen server's picture, as its option does in
 * the popup. `field` is the `.picture-select-field` around the select.
 */
export function showFieldPicture(field: HTMLElement, picture: ServerPicture | null): void {
  field.querySelector(':scope > .initial-picture')?.remove();
  if (picture) field.prepend(initialPicture(picture.image, picture.initial));
}
