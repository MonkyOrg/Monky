import assert from 'node:assert/strict';
import { test } from 'node:test';
import { PROTOCOL_VERSION, ProtocolErrorCode } from '@monky/shared';
import { CORE_TEXTS, coreText, identityBanMessage, interpolate, setCoreTextProvider, translateProtocolError } from '../src';

test('every core text exists in both languages', () => {
  assert.deepEqual(Object.keys(CORE_TEXTS.en).sort(), Object.keys(CORE_TEXTS['pt-BR']).sort());
  for (const [key, text] of Object.entries(CORE_TEXTS.en)) assert.ok(text.trim(), `${key} is empty in English`);
});

test('protocol errors read in the language the app chose', context => {
  setCoreTextProvider({ t: (key, params) => interpolate(CORE_TEXTS.en[key], params), language: () => 'en' });
  context.after(() => setCoreTextProvider({ t: (key, params) => interpolate(CORE_TEXTS['pt-BR'][key], params), language: () => 'pt-BR' }));
  assert.equal(translateProtocolError(ProtocolErrorCode.SERVER_FULL, 'Servidor cheio'), CORE_TEXTS.en['protocolError.serverFull']);
  assert.equal(translateProtocolError(ProtocolErrorCode.PROTOCOL_VERSION_UNSUPPORTED, undefined, PROTOCOL_VERSION + 1),
    CORE_TEXTS.en['protocolError.protocolVersionClientOutdated']);
  assert.equal(translateProtocolError('SOMETHING_NEWER', 'Mensagem do servidor'), 'Mensagem do servidor');
  assert.ok(identityBanMessage({ expiresAt: null, reason: 'spam' }).endsWith(`${coreText('identity.banReason')}: spam`));
});
