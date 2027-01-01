'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const {
  classifyCaptureFailure, sanitizeCaptureEvidence, attachCaptureEvidence, isEncoderRegistrationFailure,
} = require('../runtime/captureFailureEvidence.cjs');

// Private text a real log can carry: a window/source name and an executable path. None of it may leave.
const name = "Alice's Secret Raid";
const executable = String.raw`C:\Users\alice\Games\SecretRaid\raid-secret.exe`;
const obs = text => `[game-capture: '${name}'] ${text}`;
const limits = { preparing: 15000, starting: 10000, stopping: 10000 };
const stage = (value, boundary, phase, elapsedMs, failure = null) => JSON.stringify({
  schemaVersion: 1, kind: 'screen-capture-stage', runId: 'a'.repeat(32), helperProcessId: 4242, qpc: '123456',
  qpcFrequency: '10000000', stage: value, boundary, phase, elapsedMs, phaseLimitMs: limits[phase] ?? null, failure,
});
const prepared = [
  stage('admission', 'entered', 'preparing', 0), stage('admission', 'returned', 'preparing', 3),
  stage('prepare.win-capture.obs-init-module', 'entered', 'preparing', 210),
  '[Monky screen capture] explicit_game_hooks=true compatibility_updater=false',
  stage('prepare.win-capture.obs-init-module', 'returned', 'preparing', 236),
  stage('prepare.prepared-envelope', 'returned', 'preparing', 812),
];
const assertPrivate = value => {
  const text = JSON.stringify(value);
  for (const secret of ['alice', 'Alice', 'Secret', 'raid', 'Users', 'GPU device', 'Access is denied'])
    assert.equal(text.includes(secret), false, `${secret} leaked into ${text}`);
};

test('a Game Capture source failure names the OBS reason, the stage reached and the hook steps without private text', () => {
  const fatal = obs('inject process failed: -3');
  const failure = { code: 'ERR_SCREEN_CAPTURE_SOURCE_INITIALIZATION', message: fatal, stage: 'start.source' };
  const stderr = [...prepared,
    stage('start.source', 'entered', 'starting', 1630), stage('start.source', 'returned', 'starting', 1702),
    obs(`attempting to hook process: ${executable}`), obs('using helper (compatibility hook)'), fatal,
    stage('retire.begin', 'entered', 'stopping', 4711, failure), stage('retire.output', 'entered', 'stopping', 4713, failure),
  ].join('\n') + '\n';
  const evidence = classifyCaptureFailure({ code: failure.code, message: fatal }, stderr);
  assert.deepEqual(evidence, {
    kind: 'capture-failure', code: 'ERR_SCREEN_CAPTURE_SOURCE_INITIALIZATION', reason: 'game-inject-helper-failed',
    obsModule: 'game-capture', stage: 'start.source', boundary: 'returned', phase: 'starting', elapsedMs: 1702,
    phaseLimitMs: 10000, failureCode: 'ERR_SCREEN_CAPTURE_SOURCE_INITIALIZATION', failureStage: 'start.source',
    failureReason: 'game-inject-helper-failed', failureElapsedMs: 4711, exitCode: null, exitSignal: null,
    obsEvents: [
      { reason: 'game-hook-attempt', count: 1 },
      { reason: 'game-inject-helper-compatibility', count: 1 },
      { reason: 'game-inject-helper-failed', status: -3, count: 1 },
    ],
  });
  assertPrivate(evidence);
  assert.deepEqual(sanitizeCaptureEvidence(evidence), evidence);
});

test('relayed graphics-hook, D3D11 and WGC lines keep only their operation, HRESULT and Win32 codes', () => {
  const fatal = 'gs_texture_open_shared (D3D11): Failed to open shared texture (80070057)';
  const stderr = [...prepared, stage('start.source', 'returned', 'starting', 1702),
    obs(`graphics-hook.dll loaded against process: ${executable}`), obs('Hooked DXGI'),
    obs('init_hook_info: shared texture capture unavailable'),
    obs(`create_d3d11_tex: failed to create texture (0x887a0005): The GPU device instance has been suspended. ${name}`),
    obs('d3d11_shtex_init: failed to create texture'), obs('init_shtex_capture: failed to open shared handle'),
    obs('init_events: failed to get hook_ready event: 2'), 'CreateForWindow (0x80070005): Access is denied.', fatal,
  ].join('\n');
  const evidence = classifyCaptureFailure({ code: 'ERR_SCREEN_CAPTURE_SOURCE_INITIALIZATION', message: fatal }, stderr);
  assert.equal(evidence.reason, 'd3d11-open-shared-failed');
  assert.equal(evidence.obsModule, 'libobs-d3d11');
  assert.deepEqual(evidence.obsEvents, [
    { reason: 'hook-dll-loaded', count: 1 }, { reason: 'hook-api-dxgi', count: 1 },
    { reason: 'game-shtex-unavailable', count: 1 },
    { reason: 'hook-call-failed', hresult: '0x887A0005', operation: 'create_d3d11_tex', count: 1 },
    { reason: 'hook-call-failed', operation: 'd3d11_shtex_init', count: 1 },
    { reason: 'game-shtex-open-failed', count: 1 }, { reason: 'game-hook-event-failed', win32: 2, count: 1 },
    { reason: 'wgc-call-failed', hresult: '0x80070005', operation: 'CreateForWindow', count: 1 },
    { reason: 'd3d11-open-shared-failed', hresult: '0x80070057', count: 1 },
  ]);
  assertPrivate(evidence);
});

test('a JavaScript preparation deadline reports the native stage the host was still inside', () => {
  const stderr = [...prepared.slice(0, 3), '[game-capture] some future OBS line', ''].join('\r\n');
  const evidence = classifyCaptureFailure(new Error('OBS host preparation timed out.'), stderr);
  assert.deepEqual(evidence, {
    kind: 'capture-failure', code: null, reason: 'preparation-timeout', obsModule: null,
    stage: 'prepare.win-capture.obs-init-module', boundary: 'entered', phase: 'preparing', elapsedMs: 210,
    phaseLimitMs: 15000, failureCode: null, failureStage: null, failureReason: null, failureElapsedMs: null,
    exitCode: null, exitSignal: null, obsEvents: [],
  });
  const exited = classifyCaptureFailure(new Error('OBS host exited without clean requested retirement (124, null).'), '');
  assert.equal(exited.reason, 'host-exit-unrequested');
  assert.equal(exited.exitCode, 124);
  const timeout = classifyCaptureFailure({ code: 'ERR_SCREEN_CAPTURE_TIMEOUT',
    message: 'Source attachment and first H264 AU exceeded10s at start.source' }, '');
  assert.equal(timeout.reason, 'host-first-au-timeout');
});

test('unknown text, forged trace lines and unbounded events never leave the classifier', () => {
  const unknown = classifyCaptureFailure({ code: 'secret code', message: `Window '${name}' failed at ${executable}` }, '');
  assert.equal(unknown.reason, 'unrecognized'); assert.equal(unknown.code, null); assert.equal(unknown.obsModule, null);
  const module = classifyCaptureFailure({ message: `[obs-nvenc: '${name}'] ${executable} exploded` }, '');
  assert.equal(module.reason, 'unrecognized'); assert.equal(module.obsModule, 'obs-nvenc');
  const forgedTag = classifyCaptureFailure({ message: `[${executable}] inject process failed: 5` }, '');
  assert.equal(forgedTag.reason, 'unrecognized'); assert.equal(forgedTag.obsModule, null);
  const lines = [
    stage('start.source', 'returned', 'starting', 1702),
    stage(executable, 'entered', 'starting', 1800), stage('capture', 'entered', 'starting', -1),
    stage('capture', 'entered', 'starting', 1900, { code: name, message: name, stage: 'capture' }),
    '{"schemaVersion":1,"kind":"screen-capture-stage", broken',
    ...Array.from({ length: 12 }, (_, index) => obs(`inject process failed: ${index + 1}`)),
    obs('inject process failed: 12'), obs('inject process failed: 12'),
    obs('inject process failed: 99999999999'), obs('Failed to create inject helper process: 4294967296'),
    obs(`could not open process: ${executable}`),
  ];
  const evidence = classifyCaptureFailure({ message: 'x' }, lines.join('\n'));
  assert.equal(evidence.stage, 'start.source'); assert.equal(evidence.elapsedMs, 1702); assert.equal(evidence.failureCode, null);
  assert.equal(evidence.obsEvents.length, 12);
  assert.deepEqual(evidence.obsEvents.slice(-3), [
    { reason: 'game-inject-helper-failed', status: 12, count: 3 },
    { reason: 'game-inject-helper-spawn-failed', count: 1 },
    { reason: 'game-open-process-failed', count: 1 },
  ]);
  assertPrivate([unknown, module, forgedTag, evidence]);
});

test('sanitizing rebuilds evidence from allowlists and ranges, dropping forged values', () => {
  const forged = sanitizeCaptureEvidence({
    kind: 'capture-failure', code: executable, reason: name, obsModule: name, stage: executable, boundary: 'later',
    phase: name, elapsedMs: -1, phaseLimitMs: 1e9, failureCode: 'ERR_ASSERTION', failureStage: 'capture',
    failureReason: 'game-no-frames', failureElapsedMs: 1.5, exitCode: 2 ** 40, exitSignal: 'SIGSECRET', extra: name,
    obsEvents: [
      { reason: 'game-inject-helper-failed', count: 2, status: 2 ** 40, win32: -1, hresult: '0xZZ', operation: name, path: name },
      { reason: name, count: 1 }, { reason: 'unrecognized', count: 1 }, { reason: 'hook-api-dxgi', count: 0 }, name,
      ...Array.from({ length: 10 }, () => ({ reason: 'hook-dll-loaded', count: 1 })),
    ],
  });
  assert.deepEqual(forged, {
    kind: 'capture-failure', code: null, reason: 'unrecognized', obsModule: null, stage: null, boundary: null, phase: null,
    elapsedMs: null, phaseLimitMs: null, failureCode: null, failureStage: 'capture', failureReason: 'game-no-frames',
    failureElapsedMs: null, exitCode: null, exitSignal: null,
    obsEvents: [{ reason: 'game-inject-helper-failed', count: 2 },
      ...Array.from({ length: 7 }, () => ({ reason: 'hook-dll-loaded', count: 1 }))],
  });
  for (const value of [null, 'capture-failure', [], { kind: 'other' }]) assert.equal(sanitizeCaptureEvidence(value), null);
});

test('evidence is read from the stderr retained when it is logged, then kept once the host has closed', () => {
  let stderr = '', settled = false;
  const error = attachCaptureEvidence(new Error(obs('inject process failed: -1')), () => stderr, () => settled);
  assert.equal(Object.keys(error).includes('captureEvidence'), false);
  assert.equal(JSON.stringify(error), '{}');
  assert.equal(error.captureEvidence.stage, null);
  stderr = [stage('start.source', 'returned', 'starting', 1702), obs('inject process failed: -1')].join('\n');
  settled = true;
  assert.equal(error.captureEvidence.stage, 'start.source');
  stderr = stage('capture', 'entered', 'running', 9000);
  assert.equal(error.captureEvidence.stage, 'start.source');
  assert.equal(attachCaptureEvidence(error, () => '', () => true), error);
  assert.equal(error.captureEvidence.reason, 'game-inject-helper-failed');
  for (const skipped of [new DOMException('Stopped.', 'AbortError'), new AggregateError([error], 'both'), Object.freeze(new Error('x'))])
    assert.equal(Object.hasOwn(attachCaptureEvidence(skipped, () => ''), 'captureEvidence'), false);
});

test('an encoder OBS left out while loading names what its AMF test answered', () => {
  const failure = { code: 'ERR_SCREEN_CAPTURE_ENCODER_UNSUPPORTED',
    message: 'The selected hardware codec is not registered for this GPU' };
  for (const [line, reason] of [
    ['amf_load: Seems the AMF test subprocess crashed. Better this than crashing OBS, though.', 'amf-test-crashed'],
    ['amf_load: Failed to launch the AMF test process I guess', 'amf-test-launch-failed'],
    ['amf_load: No AMF library', 'amf-library-missing'],
    ['amf_load: AMF library failed to load', 'amf-library-failed'],
    ['amf_load: Neither AVC, HEVC, nor AV1 are supported by any devices', 'amf-no-codec'],
    [`amf_load: ${executable}`, 'amf-load-failed'],
  ]) {
    const evidence = classifyCaptureFailure(failure, [...prepared, line].join('\n'));
    assert.equal(evidence.reason, 'encoder-not-registered');
    assert.deepEqual(evidence.obsEvents, [{ reason, count: 1 }]);
    assertPrivate(evidence);
    assert.deepEqual(sanitizeCaptureEvidence(evidence), evidence);
  }
});

test('only the host text of an unregistered encoder is a failure worth another host', () => {
  const host = fs.readFileSync(path.join(__dirname, '..', 'src', 'capture', 'host.cpp'), 'utf8');
  const text = 'The selected hardware codec is not registered for this GPU', code = 'ERR_SCREEN_CAPTURE_ENCODER_UNSUPPORTED';
  assert.ok(host.includes(`"${text}"`), 'The host changed the text this classification depends on.');
  assert.equal(isEncoderRegistrationFailure(Object.assign(new Error(text), { code })), true);
  assert.equal(isEncoderRegistrationFailure(Object.assign(new Error('Hardware AV1 is unavailable'), { code })), false);
  assert.equal(isEncoderRegistrationFailure(new Error(text)), false);
  assert.equal(isEncoderRegistrationFailure(null), false);
});

test('every source-initialization text of the capture host has a reason', () => {
  const sources = ['host.cpp', 'contract.h', 'target.h'].map(file =>
    fs.readFileSync(path.join(__dirname, '..', 'src', 'capture', file), 'utf8')).join('\n');
  const texts = new Set();
  for (const code of ['ERR_SCREEN_CAPTURE_SOURCE_INITIALIZATION', 'ERR_SCREEN_CAPTURE_SOURCE_LOST',
    'ERR_SCREEN_CAPTURE_HOOK_IDENTITY', 'ERR_SCREEN_CAPTURE_GAME_UNAVAILABLE']) {
    for (const match of sources.matchAll(new RegExp(`"([^"]{8,})",\\s*"${code}"`, 'g')))
      if (!match[1].startsWith('ERR_')) texts.add(match[1]);
    for (const match of sources.matchAll(new RegExp(`ContractError\\("${code}",\\s*"([^"]{8,})"`, 'g'))) texts.add(match[1]);
  }
  assert.ok(texts.size >= 12, `only ${texts.size} host texts were found`);
  for (const text of texts) assert.notEqual(classifyCaptureFailure({ message: text }, '').reason, 'unrecognized', text);
});
