/** Avatar files a server stores: `/avatars/<prefix><uuid>.<ext>`. */
const SERVER_AVATAR_PATH = /^\/avatars\/[A-Za-z0-9._-]+$/;
/** Pictures the app inlines: cropped PNGs, DM thumbnails and SVG placeholders. */
const INLINE_AVATAR = /^data:image\/(?:png|jpe?g|gif|webp|svg\+xml);base64,[A-Za-z0-9+/]+={0,2}$/;
/** A web address with a host; quotes, angle brackets and spaces would leave the HTML attribute. */
const WEB_AVATAR = /^https?:\/\/[^\s"'<>`/?#][^\s"'<>`]*$/i;

/**
 * Where a picture is drawn from: a file the server stores (`/avatars/<name>`:
 * avatars, server icons, banners, covers and carousel images), resolved
 * against `baseUrl`, the address of the server that sent it; a web address;
 * or a picture inlined by the app. Anything else (a local file, a script
 * address, another path on the server or a value carrying markup) is no
 * picture at all, so a hostile server cannot reach past it even where a
 * template forgot to escape it.
 */
export function resolveImageUrl(url: string | null | undefined, baseUrl: string): string | null {
  const value = typeof url === 'string' ? url.trim() : '';
  if (INLINE_AVATAR.test(value)) return value;
  // Relative paths must be resolved against the server that sent them.
  const candidate = SERVER_AVATAR_PATH.test(value) ? `${baseUrl}${value}` : value;
  return WEB_AVATAR.test(candidate) ? candidate : null;
}
