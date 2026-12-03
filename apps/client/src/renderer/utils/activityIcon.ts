import { LIMITS } from '@monky/shared';

/**
 * The magic of each image the field may carry, as base64: JPEG's FF D8 FF
 * encodes to `/9j/` and PNG's eight-byte signature to `iVBORw0KGgo`.
 */
const IMAGE_BASE64: ReadonlyArray<readonly [RegExp, string]> = [
  [/^\/9j\/[A-Za-z0-9+/]*={0,2}$/, 'image/jpeg'],
  [/^iVBORw0KGgo[A-Za-z0-9+/]*={0,2}$/, 'image/png'],
];

/**
 * Rebuilds the data URI here instead of accepting one off the wire: the prefix
 * is ours, chosen from the bytes' own magic, and only base64 of a JPEG or a PNG
 * ever reaches an `<img src>`. The server validates this too — a renderer that
 * trusted it anyway would be one tampered peer away from rendering whatever it
 * was handed.
 */
export function activityIconSrc(iconBase64: string | undefined): string | null {
  if (!iconBase64 || iconBase64.length > LIMITS.MAX_ACTIVITY_ICON_LENGTH) return null;
  const type = IMAGE_BASE64.find(([pattern]) => pattern.test(iconBase64))?.[1];
  return type ? `data:${type};base64,${iconBase64}` : null;
}
