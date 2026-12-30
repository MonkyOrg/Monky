import assert from 'node:assert/strict';
import test from 'node:test';
import { isStickerFileName, type AttachmentMeta } from '@monky/shared';
import { splitStickers, stickerToken } from '../src/chat/stickers';

const file = (id: string, kind: AttachmentMeta['kind'] = 'image'): AttachmentMeta =>
  ({ id, messageId: 'm', kind, originalName: id, mimeType: 'image/png', sizeBytes: 1, url: `/${id}`, createdAt: 0 });

test('only a marker that names a picture of the message takes it out of the text and the files', () => {
  const sticker = file('cat');
  const photo = file('photo');
  const video = file('clip', 'video');
  const { stickers, text, attachments } = splitStickers(
    `oi ${stickerToken('cat')}${stickerToken('clip')}${stickerToken('gone')}`, [sticker, photo, video]);
  assert.deepEqual(stickers, [sticker]);
  assert.deepEqual(attachments, [photo, video]);
  assert.ok(text.startsWith('oi') && !text.includes(stickerToken('cat')));
  assert.ok(text.includes(stickerToken('clip')) && text.includes(stickerToken('gone')));
});

test('a sticker keeps a plain picture name, never a path or another kind of file', () => {
  for (const name of ['gato.png', 'Meu gato (2).WEBP']) assert.ok(isStickerFileName(name), name);
  for (const name of ['', '.gif', '../gato.png', 'a\\b.png', 'gato.svg', 'gato', `${'a'.repeat(255)}.png`]) assert.ok(!isStickerFileName(name), name);
});
