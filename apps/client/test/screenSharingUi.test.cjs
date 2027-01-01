'use strict';

const assert = require('node:assert/strict');
const { test } = require('node:test');
const { fixture, deferred, flush, MONITOR_SOURCE_ID } = require('./fixtures/screenSharingUiModel.cjs');
const shared = require('@monky/shared');

/** A native-screen:invoke rejection as the renderer receives it: Main's message with its codes after the marker. */
const ipcFailure = (message, codes) => new Error(`Error invoking remote method '${shared.NATIVE_SCREEN_IPC.invoke}': `
  + `Error: ${shared.encodeScreenShareFailure(message, { codes })}`);
const startFailed = (f, reason) => f.i18n.t('screenShare.startFailed', { reason: f.i18n.t(reason) });
const TECHNICAL = /Error invoking remote method|native-screen:invoke|ERR_[A-Z]|monky-screen-failure|Unsafe absolute path|probe failed|incompatible/;
require('./privateScreenSharingUi.test.cjs');
require('./screenEncodingAdjustment.test.cjs');
require('./testDisplay.test.cjs');
require('./overlayPosition.test.cjs');

const key = (element, value, modifiers = {}) => {
  const event = new Event('keydown', { bubbles: true, cancelable: true });
  Object.defineProperty(event, 'key', { value });
  for (const [name, value] of Object.entries(modifiers)) Object.defineProperty(event, name, { value });
  element.dispatchEvent(event);
  return event;
};
const change = element => element.dispatchEvent(new Event('change', { bubbles: true }));
const control = (f, id) => {
  const element = f.document.querySelector(`#${id}`);
  assert.ok(element, `Missing control: ${id}`);
  return element;
};
const nativeStarts = f => f.traces.filter(value => value[0] === 'native-start');
const chooseWindowMethod = (f, method, sourceId = 'window:101:0') => {
  control(f, 'share-tab-window').click();
  const card = f.document.querySelector(`[data-source-id="${sourceId}"]`);
  assert.ok(card, 'The intended window must be enumerated before choosing its method');
  card.click();
  control(f, `share-method-${method}`).click();
  assert.equal(f.picker.selectedSourceId, sourceId);
  assert.equal(f.picker.windowCaptureMethod, method);
  return card;
};

test('native thumbnails load progressively in bounded batches and closing cancels remaining acquisition', async t => {
  const f = fixture('en');
  t.after(() => f.close());
  const pending = [], requests = [];
  const sources = Array.from({ length: 12 }, (_, i) => ({
    ...f.sources[1], id: `window:${101 + i}:0`, name: `Owned window ${i}`, thumbnailState: 'pending',
  }));
  f.controls.sources = async () => sources;
  f.controls.previews = request => {
    requests.push(request);
    const gate = deferred(); pending.push(gate);
    return gate.promise;
  };
  await f.picker.open();
  control(f, 'share-tab-window').click();
  assert.equal(requests.length, 1);
  assert.equal(requests[0].sourceIds.length, 4);
  pending[0].resolve(requests[0].sourceIds.map(id => ({ id, thumbnailDataUrl: 'owned-image', appIconDataUrl: null })));
  await flush();
  assert.equal(requests.length, 2);
  assert.equal(f.document.querySelectorAll('img.source-thumbnail').length, 4);
  assert.equal(f.document.querySelectorAll('.source-thumbnail--loading').length, 8);
  f.picker.close();
  assert.equal(f.traces.filter(row => row[0] === 'cancel-previews').length, 1);
  pending[1].resolve([]);
  await flush();
  assert.equal(requests.length, 2, 'Closed pickers must not request another batch.');
});

test('a source the system could not identify is shown greyed out with its reason, and a failed list keeps the other tab', async t => {
  const f = fixture('pt-BR');
  t.after(() => f.close());
  const unidentified = { id: 'unidentified-window:0', name: '', type: 'window', unidentified: true,
    thumbnailDataUrl: '', appIconDataUrl: null, thumbnailState: 'unavailable' };
  const requests = [];
  f.controls.sources = async () => ({ sources: [...f.sources.filter(source => source.type === 'window'), unidentified],
    failedTypes: ['screen'] });
  f.controls.previews = async input => { requests.push(input); return []; };
  await f.picker.open();
  const panel = control(f, 'share-sources-panel');
  control(f, 'share-tab-screen').click();
  assert.equal(panel.querySelector('[role="alert"] p').textContent, f.i18n.t('screenShare.screensFailed'));
  assert.ok(panel.querySelector('[data-loading-retry]'), 'The failed tab offers to try again');

  control(f, 'share-tab-window').click();
  const card = panel.querySelector('.source-item--unidentified');
  assert.equal(panel.querySelectorAll('.source-item').length, 3, 'The working windows stay listed beside it');
  assert.equal(card.getAttribute('aria-disabled'), 'true');
  assert.equal(card.getAttribute('aria-label'), f.i18n.t('screenShare.untitledWindow'));
  assert.equal(panel.querySelector(`#${card.getAttribute('aria-describedby')}`).textContent,
    f.i18n.t('screenShare.unidentifiedWindow'));
  card.click();
  key(card, 'Enter');
  card.dispatchEvent(new Event('dblclick', { bubbles: true }));
  assert.equal(f.picker.selectedSourceId, null, 'It can never be chosen');
  assert.equal(control(f, 'btn-share').disabled, true);
  panel.querySelector('[data-source-id="window:101:0"]').click();
  assert.equal(f.picker.selectedSourceId, 'window:101:0');
  assert.equal(card.getAttribute('aria-disabled'), 'true', 'Selecting another source does not re-enable it');
  assert.ok(requests.every(request => !request.sourceIds.includes(unidentified.id)), 'No preview is requested for it');

  f.controls.sources = async () => f.sources;
  control(f, 'share-tab-screen').click();
  panel.querySelector('[data-loading-retry]').click();
  await flush();
  assert.ok(panel.querySelector(`[data-source-id="${MONITOR_SOURCE_ID}"]`), 'Trying again lists the screens once readable');
});

for (const language of ['pt-BR', 'en']) {
  test(`minimized sources gain icons without presenting a cached image as a current preview (${language})`, async t => {
    const f = fixture(language);
    t.after(() => f.close());
    const preview = deferred();
    f.controls.sources = async () => [{ ...f.sources[1], thumbnailState: 'unavailable' }];
    f.controls.previews = () => preview.promise;
    await f.picker.open();
    const card = chooseWindowMethod(f, 'window');
    assert.ok(card.querySelector('.source-thumbnail--minimized'));
    assert.equal(card.querySelector('.skeleton'), null);
    preview.resolve([{ id: f.sources[1].id, thumbnailDataUrl: 'old-frame', appIconDataUrl: 'application-icon' }]);
    await flush();
    assert.ok(card.querySelector('.source-thumbnail--minimized'));
    assert.equal(card.querySelector('img.source-thumbnail'), null);
    assert.equal(card.querySelector('img.source-app-icon').getAttribute('src'), 'application-icon');
    assert.equal(control(f, 'btn-share').disabled, false);
  });

  test(`sources are selectable before previews; independent batches preserve focus and selection (${language})`, async t => {
    const f = fixture(language);
    t.after(() => f.close());
    const windows = deferred(), screens = deferred(), requests = [], options = [];
    f.controls.sources = async input => {
      options.push(input);
      return f.sources.map(source => ({ ...source, thumbnailState: 'pending' }));
    };
    f.controls.previews = input => {
      requests.push(input);
      return input.type === 'window' ? windows.promise : screens.promise;
    };
    await f.picker.open();
    assert.equal(options[0].metadataOnly, true);
    assert.equal(options[0].refresh, false);
    assert.equal(requests.length, 2);
    assert.equal(control(f, 'share-sources-panel').getAttribute('aria-busy'), 'false');
    assert.equal(f.document.querySelectorAll('.source-thumbnail--loading').length, 2);
    const card = chooseWindowMethod(f, 'game');
    card.focus();
    assert.equal(control(f, 'btn-share').disabled, false);
    const preview = { id: f.sources[1].id, thumbnailDataUrl: 'data:image/png;base64,cHJldmlldw==', appIconDataUrl: null };
    screens.resolve([{ id: MONITOR_SOURCE_ID, thumbnailDataUrl: preview.thumbnailDataUrl, appIconDataUrl: null }]);
    await flush();
    assert.equal(card.querySelector('.source-thumbnail--loading').getAttribute('aria-label'), f.i18n.t('screenShare.previewLoading'));
    assert.equal(card.querySelector('.source-thumbnail--loading').textContent.trim(), '');
    windows.resolve([preview, { ...preview, id: 'window:999:stale' }]);
    await flush();
    assert.equal(f.document.activeElement, card);
    assert.equal(f.document.querySelector(`[data-source-id="${preview.id}"]`), card);
    assert.equal(card.querySelector('img.source-thumbnail').getAttribute('src'), preview.thumbnailDataUrl);
    assert.equal(f.picker.selectedSourceId, preview.id);
    assert.equal(f.picker.windowCaptureMethod, 'game');
    assert.equal(f.document.querySelector('[data-source-id="window:999:stale"]'), null);
    assert.equal(f.document.querySelectorAll('.source-thumbnail--loading').length, 0);
    assert.ok(f.document.querySelector('[data-source-id="window:202:0"] .source-thumbnail--minimized'));
    control(f, 'share-tab-screen').click();
    assert.ok(f.document.querySelector('img.source-thumbnail'));
  });

  test(`preview errors are localized without removing sources or blocking sharing (${language})`, async t => {
    const f = fixture(language);
    t.after(() => f.close());
    f.controls.sources = async () => f.sources.map(source => ({ ...source, thumbnailState: 'pending' }));
    f.controls.previews = async () => { throw new Error('Preview capture failed'); };
    await f.picker.open();
    await flush();
    const card = chooseWindowMethod(f, 'window');
    assert.equal(control(f, 'btn-share').disabled, false);
    const toasts = f.document.querySelectorAll('.chat-copy-toast');
    assert.equal(toasts.length, 1, 'Failed preview batches are explained once, in the alert toast');
    assert.equal(toasts[0].getAttribute('role'), 'alert');
    assert.equal(toasts[0].querySelector('.chat-copy-toast-label').textContent, f.i18n.t('screenShare.previewsFailed'));
    assert.equal(f.document.querySelector('#share-preview-error'), null, 'No error is left in the picker layout');
    assert.ok(card.querySelector('.source-thumbnail--minimized'));
    assert.equal(f.document.querySelectorAll('.source-thumbnail--loading').length, 0);
    assert.equal(f.warnings.filter(row => row[0] === '[ScreenShare] Could not load source previews').length, 2);
    control(f, 'btn-share').click();
    await flush();
    assert.equal(nativeStarts(f).length, 1);
  });

  test(`refresh and reopening discard stale preview responses (${language})`, async t => {
    const f = fixture(language);
    t.after(() => f.close());
    const old = deferred(), latest = deferred(), options = [];
    let current = old;
    f.controls.sources = async input => {
      options.push(input);
      return [{ ...f.sources[1], thumbnailState: 'pending' }];
    };
    f.controls.previews = () => current.promise;
    await f.picker.open();
    current = latest;
    control(f, 'btn-refresh-sources').click();
    await flush();
    assert.equal(options[1].refresh, true);
    const card = chooseWindowMethod(f, 'window');
    old.resolve([{ id: f.sources[1].id, thumbnailDataUrl: 'stale', appIconDataUrl: null }]);
    await flush();
    assert.ok(card.querySelector('.source-thumbnail--loading'));
    f.picker.close();
    f.controls.sources = async () => [{ ...f.sources[1], thumbnailDataUrl: 'current', thumbnailState: 'ready' }];
    f.controls.previews = async () => [];
    await f.picker.open();
    latest.resolve([{ id: f.sources[1].id, thumbnailDataUrl: 'obsolete', appIconDataUrl: null }]);
    await flush();
    assert.equal(f.document.querySelector('img.source-thumbnail').getAttribute('src'), 'current');
  });

  test(`picker keeps encoding preferences in settings and surfaces admission failures (${language})`, async t => {
    const f = fixture(language);
    t.after(() => f.close());
    f.settingsStore.screenEncodingStrategy = 'manual';
    f.settingsStore.screenEncodingMode = 'software';
    f.settingsStore.preferredScreenCodec = 'av1';
    const preferences = () => JSON.stringify([
      f.settingsStore.screenEncodingStrategy, f.settingsStore.screenEncodingMode, f.settingsStore.preferredScreenCodec,
    ]);
    const saved = preferences();
    let probes = 0;
    f.controls.encoding = async () => { probes++; throw new Error('No settings probe belongs in the picker'); };
    // The failure reported in #490, exactly as the renderer receives it: Electron keeps only Main's message.
    f.controls.start = async () => { throw ipcFailure('Unsafe absolute path', ['ERR_SCREEN_CAPTURE_PATH']); };
    await f.picker.open();
    assert.equal(f.document.querySelector('[data-settings-section="screen-encoding"]'), null);
    assert.equal(f.document.querySelector('#screen-encoding-automatic, #screen-encoding-manual, #select-video-codec'), null);
    chooseWindowMethod(f, 'window');
    assert.equal(control(f, 'btn-share').disabled, false);
    control(f, 'btn-share').click();
    await flush();
    assert.equal(nativeStarts(f).length, 1);
    assert.equal(f.alerts.at(-1).title, f.i18n.t('screenShare.errorTitle'));
    assert.equal(f.alerts.at(-1).message, startFailed(f, 'screenShare.failure.files'));
    assert.doesNotMatch(f.alerts.at(-1).message, TECHNICAL);
    assert.equal(control(f, 'btn-share').disabled, false);
    assert.equal(f.picker.selectedSourceId, 'window:101:0');
    assert.equal(probes, 0);
    assert.equal(preferences(), saved);
    assert.equal(f.saves, 0);
    f.picker.close();
    f.mountQuality();
    assert.ok(control(f, 'screen-encoding-manual'));
    assert.ok(control(f, 'select-video-codec'));
  });

  test(`browser windows warn that covering them freezes the capture (${language})`, async t => {
    const f = fixture(language);
    t.after(() => f.close());
    f.sources.push({ ...f.sources[2], id: 'window:303:0', name: 'Plain window' });
    f.sources[1].occlusionEngine = 'chromium';
    f.sources[2].occlusionEngine = 'firefox';
    await f.picker.open();
    const tip = control(f, 'share-occlusion-tip');
    assert.equal(tip.hidden, true, 'The default screen tab never warns.');
    chooseWindowMethod(f, 'window');
    assert.equal(tip.hidden, false);
    assert.equal(tip.textContent, f.i18n.t('screenShare.occlusionTip.chromium'));
    assert.doesNotMatch(tip.textContent, /cinza|gray|chrome:\/\/flags/);
    chooseWindowMethod(f, 'game');
    assert.equal(tip.hidden, false, 'The warning follows the source, not the capture method.');
    chooseWindowMethod(f, 'window', f.sources[2].id);
    assert.equal(tip.hidden, false);
    assert.equal(tip.textContent, f.i18n.t('screenShare.occlusionTip.firefox'));
    assert.match(tip.textContent, /about:config/);
    assert.match(tip.textContent, /widget\.windows\.window_occlusion_tracking\.enabled/);
    chooseWindowMethod(f, 'window', f.sources[3].id);
    assert.equal(tip.hidden, true);
    assert.equal(tip.textContent, '');
    control(f, 'share-tab-screen').click();
    assert.equal(tip.hidden, true);
    f.picker.close();
  });

  test(`own Monky window disables only its audio and preserves other source choices (${language})`, async t => {
    const f = fixture(language);
    t.after(() => f.close());
    f.sources[1].isOwnWindow = true;
    f.sources[1].name = 'Renamed application window';
    f.sources[2].name = 'Monky';
    await f.picker.open();
    chooseWindowMethod(f, 'window');
    const audio = control(f, 'chk-share-audio');
    const warning = control(f, 'share-audio-warning');
    assert.equal(audio.checked, false);
    assert.equal(audio.disabled, true);
    assert.equal(warning.hidden, false);
    assert.equal(warning.textContent, f.i18n.t('screenShare.ownWindowAudioUnavailable'));
    assert.equal(audio.getAttribute('aria-describedby'), warning.id);
    assert.equal(control(f, 'btn-share').disabled, false, 'Silent sharing must remain available.');
    chooseWindowMethod(f, 'game');
    assert.equal(audio.checked, false);
    assert.equal(audio.disabled, true);
    control(f, 'btn-refresh-sources').click();
    await flush();
    assert.equal(audio.checked, false);
    assert.equal(audio.disabled, true);
    control(f, 'share-tab-screen').click();
    assert.equal(audio.checked, true);
    assert.equal(audio.disabled, false);
    chooseWindowMethod(f, 'window', f.sources[2].id);
    assert.equal(audio.checked, true, 'A title matching Monky is not an ownership check.');
    assert.equal(audio.disabled, false);
    assert.equal(warning.hidden, true);
    assert.equal(audio.getAttribute('aria-describedby'), null);
    audio.checked = false;
    change(audio);
    chooseWindowMethod(f, 'window');
    chooseWindowMethod(f, 'window', f.sources[2].id);
    assert.equal(audio.checked, false, 'Explicit audio-off preference also survives visiting Monky.');
    chooseWindowMethod(f, 'window');
    control(f, 'btn-share').click();
    await flush();
    assert.equal(nativeStarts(f).length, 1);
    assert.equal(nativeStarts(f)[0][2], false);
    assert.equal(f.alerts.length, 0);
  });

  test(`own-window audio cannot be forced through a stale or modified switch (${language})`, async t => {
    const f = fixture(language);
    t.after(() => f.close());
    f.sources[1].isOwnWindow = true;
    await f.picker.open();
    chooseWindowMethod(f, 'window');
    const audio = control(f, 'chk-share-audio');
    audio.checked = true;
    control(f, 'btn-share').click();
    await flush();
    assert.equal(nativeStarts(f).length, 0);
    assert.equal(audio.checked, false);
    assert.ok(f.alerts.at(-1).message.includes(f.i18n.t('screenShare.ownWindowAudioUnavailable')));
    chooseWindowMethod(f, 'window', f.sources[2].id);
    assert.equal(audio.checked, true);
    control(f, 'btn-share').click();
    await flush();
    assert.equal(nativeStarts(f).length, 1);
    assert.equal(nativeStarts(f)[0][2], true);
  });

  test(`one window list has localized, accessible methods without claiming game detection (${language})`, async t => {
    const f = fixture(language);
    t.after(() => f.close());
    f.sources[1].name = 'Application <script>bad()</script> & "title"';
    f.sources[1].thumbnailDataUrl = 'data:image/png;base64,test" onerror="bad()';
    f.sources[1].appIconDataUrl = 'data:image/png;base64,icon" onerror="bad()';
    await f.picker.open();
    const tabs = f.document.querySelectorAll('[role="tab"]');
    assert.equal(tabs.length, 2);
    assert.equal(f.document.querySelector('[role="tablist"]').getAttribute('aria-label'), f.i18n.t('screenShare.sourceTypes'));
    assert.equal(f.document.querySelector('#share-tab-game'), null);
    assert.equal(control(f, 'share-tab-window').getAttribute('aria-selected'), 'true');
    assert.equal(control(f, 'share-tab-window').tabIndex, 0);
    assert.equal(control(f, 'share-tab-screen').tabIndex, -1);
    assert.equal(control(f, 'share-tab-window').getAttribute('aria-controls'), 'share-sources-panel');
    assert.equal(control(f, 'share-tab-window').textContent.includes(language === 'en' ? 'Windows' : 'Janelas'), true);
    assert.equal(control(f, 'share-window-methods').hidden, true, 'A method belongs to an explicitly selected window');
    assert.equal(f.document.querySelectorAll('.source-item').length, 2);
    assert.ok(control(f, 'share-sources-panel').innerHTML.includes('&lt;script&gt;'));
    assert.equal(f.document.querySelector('[onerror]'), null, 'Source metadata cannot inject an attribute');
    assert.equal(f.document.querySelector('script'), null);
    const card = f.document.querySelector('.source-item');
    assert.equal(key(card, ' ').defaultPrevented, true);
    assert.equal(card.getAttribute('aria-pressed'), 'true');
    assert.equal(control(f, 'btn-share').disabled, false);
    assert.equal(control(f, 'share-window-methods').hidden, false);
    assert.equal(control(f, 'share-method-label').textContent,
      f.i18n.t('screenShare.captureMethodForWindow', { name: f.sources[1].name }));
    assert.equal(control(f, 'share-method-window').getAttribute('aria-pressed'), 'true');
    assert.equal(control(f, 'share-method-window').tabIndex, 0);
    assert.equal(control(f, 'share-method-game').getAttribute('aria-pressed'), 'false');
    assert.equal(control(f, 'share-method-game').tabIndex, -1);
    assert.equal(control(f, 'share-method-window').textContent.includes(f.i18n.t('screenShare.windowCapture')), true);
    assert.equal(control(f, 'share-method-game').textContent.includes(f.i18n.t('screenShare.gameCapture')), true);
    const selected = f.picker.selectedSourceId;
    const cards = f.document.querySelectorAll('.source-item');
    assert.equal(key(control(f, 'share-method-window'), 'ArrowRight').defaultPrevented, true);
    assert.equal(f.picker.windowCaptureMethod, 'game');
    assert.equal(f.document.activeElement, control(f, 'share-method-game'));
    assert.equal(control(f, 'share-method-game').getAttribute('aria-pressed'), 'true');
    assert.equal(control(f, 'share-game-tip').hidden, false);
    assert.ok(control(f, 'share-game-tip').textContent.includes(f.i18n.t('screenShare.gameCompatibility')));
    assert.ok(control(f, 'share-game-tip').textContent.includes(f.i18n.t('screenShare.gameWindowAlternative')));
    assert.equal(control(f, 'btn-share').getAttribute('aria-describedby'), 'share-game-tip');
    assert.ok(control(f, 'share-game-tip').textContent.includes('CS2'));
    assert.ok(control(f, 'share-game-tip').textContent.includes('Normal'));
    assert.doesNotMatch(control(f, 'share-game-tip').textContent, /WGC|hook/i);
    assert.equal(f.i18n.t('screenShare.windowCapture'), 'Normal');
    assert.match(control(f, 'share-game-tip').textContent, language === 'en' ? /same window/ : /mesma janela/);
    assert.ok(control(f, 'share-game-tip').textContent.includes('Trusted Mode'));
    assert.ok(control(f, 'share-game-tip').textContent.includes(language === 'en' ? 'borderless' : 'sem bordas'));
    assert.equal(f.picker.selectedSourceId, selected);
    assert.deepEqual(f.document.querySelectorAll('.source-item'), cards, 'Changing method must neither duplicate nor recreate the window list');
    for (const [pressed, expected] of [['Home', 'window'], ['End', 'game'], ['ArrowDown', 'window'], ['ArrowUp', 'game']]) {
      key(control(f, `share-method-${f.picker.windowCaptureMethod}`), pressed);
      assert.equal(f.picker.windowCaptureMethod, expected);
      assert.equal(f.picker.selectedSourceId, selected);
      assert.equal(control(f, 'btn-share').getAttribute('aria-describedby'), expected === 'game' ? 'share-game-tip' : null);
    }
    assert.equal(f.document.querySelector('input[type="radio"]'), null);
    assert.ok(f.document.querySelectorAll('input[type="checkbox"]').every(input => input.closest('.toggle-switch')));
    assert.equal(key(control(f, 'share-tab-window'), 'ArrowRight').defaultPrevented, true);
    assert.equal(f.picker.activeTab, 'screen');
    assert.equal(f.document.activeElement, control(f, 'share-tab-screen'));
    assert.equal(f.picker.selectedSourceId, null, 'Switching source types requires an explicit source selection');
    assert.equal(control(f, 'share-window-methods').hidden, true);
    assert.equal(control(f, 'btn-share').disabled, true);
    assert.equal(f.document.querySelectorAll('.source-item').length, 1);
    assert.equal(control(f, 'share-audio-text').textContent, f.i18n.t('screenShare.shareAudio'));
    key(control(f, 'share-tab-screen'), 'End');
    assert.equal(f.picker.activeTab, 'window');
    assert.equal(control(f, 'share-audio-text').textContent, f.i18n.t('screenShare.shareAppAudio'));
    key(control(f, 'share-tab-window'), 'Home');
    assert.equal(f.picker.activeTab, 'screen');
    key(control(f, 'share-tab-screen'), 'ArrowLeft');
    assert.equal(f.picker.activeTab, 'window');
    assert.equal(f.traces.length, 0, 'Source/method selection cannot prepare a window or start a probe/hook');
    assert.equal(nativeStarts(f).length, 0);
  });

  test(`quality groups Automatic/Manual encoding and H264/AV1 with an isolated preview switch (${language})`, t => {
    const f = fixture(language);
    t.after(() => f.close());
    const root = f.mountQuality();
    const codec = control(f, 'select-video-codec');
    assert.deepEqual(codec.querySelectorAll('option').filter(option => !option.hidden).map(option => option.value), ['h264', 'av1']);
    const av1 = codec.querySelector('option[value="av1"]');
    assert.equal(av1.disabled, false);
    assert.equal(av1.textContent.includes(f.i18n.t('screenShare.comingSoon')), false);
    assert.equal(codec.disabled, true);
    assert.equal(codec.querySelector('option[value="h264"]').disabled, false);
    assert.equal(root.querySelectorAll('#select-video-codec').length, 1);
    assert.ok(codec.closest('[data-settings-section="screen-encoding"]'));
    assert.equal(control(f, 'screen-codec-description').textContent.trim(), f.i18n.t('settings.videoCodecDesc'));
    for (const id of ['screen-encoding-status', 'screen-encoding-apply'])
      assert.ok(control(f, id).classList.contains('audio-device-status'));
    assert.equal(f.saves, 0);
    const preview = control(f, 'checkbox-screen-preview-focus');
    assert.ok(preview.closest('.toggle-switch'), 'No isolated native checkbox is exposed');
    assert.equal(preview.checked, true);
    assert.equal(preview.getAttribute('aria-describedby'), 'screen-preview-focus-description');
    assert.equal(root.querySelectorAll('[data-settings-section="screen-preview"]').length, 1);
    assert.equal(root.querySelector('[data-settings-section="screen-preview"]').dataset.settingsLabel, f.i18n.t('settings.screenPreviewSection'));
    const before = JSON.stringify({
      profile: f.settingsStore.customProfile, preset: f.settingsStore.qualityPreset,
      telemetry: f.settingsStore.screenShareTelemetryEnabled,
    });
    f.quality.attachEvents(root);
    preview.checked = false;
    change(preview);
    assert.equal(f.saves, 1, 'Reattaching must not duplicate the preview listener');
    assert.equal(f.settingsStore.screenSharePreviewPauseWhenUnfocused, false);
    assert.equal(JSON.stringify({
      profile: f.settingsStore.customProfile, preset: f.settingsStore.qualityPreset,
      telemetry: f.settingsStore.screenShareTelemetryEnabled,
    }), before);
    assert.equal(f.traces.filter(trace => trace[0] !== 'cancel-encoding').length, 0,
      'Preview preference changes do not touch capture, quality, camera or transport');
    const preset = control(f, 'select-preset');
    preset.value = 'CUSTOM';
    change(preset);
    assert.equal(control(f, 'checkbox-screen-preview-focus'), preview);
    assert.equal(preview.checked, false);
    const oldBitrate = control(f, 'custom-screenBitrate');
    preset.value = 'NORMAL';
    change(preset);
    const savesBeforeOldControl = f.saves;
    oldBitrate.value = '20000';
    change(oldBitrate);
    assert.equal(f.saves, savesBeforeOldControl, 'Removed custom controls have no active listeners');
    f.quality.cleanup();
    f.quality.cleanup();
    preview.checked = true;
    change(preview);
    assert.equal(f.saves, savesBeforeOldControl, 'A closed preview switch cannot persist stale changes');
    root.remove();
    const reopened = f.mountQuality();
    assert.equal(reopened.querySelector('#checkbox-screen-preview-focus').checked, false);
  });

  test(`4K and 80 Mbps are camera/screen choices without raising preset defaults (${language})`, async t => {
    const f = fixture(language);
    t.after(() => f.close());
    const presetBefore = f.settingsStore.qualityPreset;
    const savedBefore = JSON.stringify(f.settingsStore.customProfile);
    f.mountQuality();
    assert.equal(f.settingsStore.qualityPreset, presetBefore);
    assert.equal(JSON.stringify(f.settingsStore.customProfile), savedBefore);
    const preset = control(f, 'select-preset');
    preset.value = 'CUSTOM';
    change(preset);
    const screenRate = control(f, 'q-select-screenBitrate');
    assert.ok(screenRate.querySelector('option[value="80000"]'));
    assert.ok(control(f, 'q-select-cameraBitrate').querySelector('option[value="80000"]'));
    const resolution = control(f, 'q-res-screen');
    assert.ok(resolution.querySelector('option[value="3840x2160"]'));
    resolution.value = '3840x2160';
    change(resolution);
    screenRate.value = '80000';
    change(screenRate);
    await flush();
    assert.equal(f.settingsStore.customProfile.screenWidth, 3840);
    assert.equal(f.settingsStore.customProfile.screenHeight, 2160);
    assert.equal(f.settingsStore.customProfile.screenBitrateKbps, 80000);
    assert.ok(f.settingsStore.customProfile.screenFps <= 60);
    assert.equal(control(f, 'custom-screenWidth').getAttribute('max'), '3840');
    assert.equal(control(f, 'custom-screenHeight').getAttribute('max'), '2160');
  });

  test(`pending verification stays internal without provisional badges or premature probing (${language})`, async t => {
    const f = fixture(language);
    t.after(() => f.close());
    Object.assign(f.capabilities, { capture: false, backend: null, requiresSelectionProbe: true });
    await f.picker.open();
    for (const tab of f.document.querySelectorAll('[role="tab"]')) {
      assert.equal(tab.disabled, false);
      assert.equal(tab.title, '');
      assert.equal(tab.getAttribute('aria-describedby'), null);
      assert.equal(tab.querySelector('.share-tab-status').hidden, true);
      assert.equal(tab.querySelector('.share-tab-status').textContent, '');
    }
    const info = control(f, 'share-capture-info');
    assert.equal(info.dataset.backend, 'probe-pending');
    assert.equal(info.hidden, true);
    assert.equal(info.textContent, '');
    assert.equal(control(f, 'btn-share').disabled, true, 'A pending probe still needs an explicit source');
    f.document.querySelector('.source-item').click();
    assert.equal(control(f, 'btn-share').disabled, false, 'Confirmation may prepare exactly the selected source');
    assert.equal(info.dataset.backend, 'probe-pending', 'Selecting a card is not hardware verification');
    for (const method of ['window', 'game']) {
      const button = control(f, `share-method-${method}`);
      assert.equal(button.disabled, false);
      assert.equal(button.title, '');
      assert.equal(button.getAttribute('aria-describedby'), `share-method-${method}-description`);
      assert.equal(control(f, `share-method-${method}-status`).hidden, true);
      assert.equal(control(f, `share-method-${method}-status`).textContent, '');
    }
    control(f, 'share-method-game').click();
    assert.equal(f.picker.selectedSourceId, f.sources[1].id);
    assert.equal(f.traces.length, 0, 'Enumeration/card selection must not prepare a window, probe, capture or publish');
    assert.equal(f.capabilities.capture, false);
    assert.equal(f.capabilities.backend, null);
    f.capabilities.captureKinds = ['window'];
    f.picker.updateCaptureInfo();
    assert.equal(control(f, 'share-tab-screen').disabled, true);
    assert.equal(control(f, 'share-tab-screen').querySelector('.share-tab-status').hidden, false);
    assert.equal(control(f, 'share-method-game').disabled, true);
    assert.equal(control(f, 'share-method-game-status').hidden, false);
    assert.equal(control(f, 'btn-share').disabled, true);
    assert.equal(info.hidden, false, 'An actual blocker must replace the hidden provisional info');
    assert.equal(info.textContent, f.i18n.t('screenShare.captureMethodUnavailable', { method: f.i18n.t('screenShare.gameCapture') }));
    f.capabilities.captureKinds = ['window', 'monitor', 'game'];
    f.picker.updateCaptureInfo();
    assert.equal(info.hidden, true);
    assert.equal(info.textContent, '');
    assert.equal(control(f, 'share-method-game-status').hidden, true);
    assert.equal(control(f, 'btn-share').disabled, false);
    assert.equal(f.capabilities.capture, false, 'Restoring an eligible method must not manufacture verified capture');
  });

  test(`preview section navigation targets the real section and cleans up (${language})`, t => {
    const f = fixture(language);
    t.after(() => f.close());
    const root = f.document.createElement('main');
    root.className = 'settings-modal-card';
    root.innerHTML = `<aside class="settings-sidebar"><button class="settings-tab-btn" data-tab="quality">Quality</button></aside>
      <div class="settings-main-container"><div class="settings-content-header"></div>
        <div class="settings-content-body"><div id="tab-panel-quality">${f.quality.renderHtml()}</div></div>
      </div>`;
    f.document.body.appendChild(root);
    f.quality.attachEvents(root);
    const section = root.querySelector('[data-settings-section="screen-preview"]');
    section.top = 600;
    const navigation = new f.SettingsSectionNavigation(root);
    navigation.setTab('quality');
    const link = root.querySelector('[data-section-target="screen-preview"]');
    assert.ok(link);
    assert.equal(link.textContent, f.i18n.t('settings.screenPreviewSection'));
    assert.equal(link.getAttribute('aria-controls'), section.id);
    link.click();
    assert.equal(link.getAttribute('aria-current'), 'location');
    assert.equal(root.querySelector('.settings-content-body').scrollTop, 584);
    navigation.destroy();
    navigation.destroy();
    assert.ok(f.observers.every(observer => observer.disconnected));
    assert.equal(root.querySelector('[data-section-target="screen-preview"]'), null);
    assert.equal(root.querySelector('.settings-tab-btn').hasAttribute('aria-controls'), false);
    assert.equal(navigation.revealSection('screen-preview'), false);
  });
}

for (const language of ['pt-BR', 'en']) {
  test(`expected source closure uses an informational toast without a blocking alert (${language})`, t => {
    const f = fixture(language);
    t.after(() => f.close());
    f.notifyNativeFailure({ reason: 'source-unavailable' });
    assert.equal(f.alerts.length, 0);
    assert.deepEqual(f.traces, [['info-toast', f.i18n.t('screenShare.sourceStopping'), 8000]]);
    f.notifyNativeFailure({ reason: 'connection-failed' });
    assert.equal(f.alerts.length, 0, 'A recovered connection must not leave a modal covering the game.');
    assert.deepEqual(f.traces.at(-1), ['info-toast', f.i18n.t('screenShare.nativeFailure.connection-failed'), 8000]);
    f.notifyNativeFailure({ reason: 'capture-failed' });
    assert.equal(f.alerts.length, 1, 'Terminal capture errors must remain actionable.');
  });

  test(`terminal Game Capture failures use the structured code for localized Normal guidance (${language})`, async t => {
    const f = fixture(language);
    t.after(() => f.close());
    const message = 'Raw native CS2 diagnostic must stay in logs, not identify a game or select an error message';
    f.notifyNativeFailure({ reason: 'capture-failed', code: 'ERR_SCREEN_CAPTURE_GAME_UNAVAILABLE', message });
    assert.equal(f.alerts.length, 1);
    assert.equal(f.alerts[0].title, f.i18n.t('screenShare.errorTitle'));
    assert.equal(f.alerts[0].message, f.i18n.t('screenShare.gameCaptureUnavailable'));
    assert.equal(f.alerts[0].variant, 'danger');
    assert.ok(f.alerts[0].message.includes('CS2'));
    assert.ok(f.alerts[0].message.includes('Normal'));
    assert.doesNotMatch(f.alerts[0].message, /WGC|hook/i);
    assert.ok(f.alerts[0].message.includes('Trusted Mode'));
    assert.ok(f.alerts[0].message.includes(language === 'en' ? 'borderless' : 'sem bordas'));
    assert.equal(f.alerts[0].message.includes(message), false);
    f.notifyNativeFailure({ reason: 'capture-failed', message });
    assert.equal(f.alerts[1].message, f.i18n.t('screenShare.nativeFailure.capture-failed'),
      'Without the code, neither native English nor a game name may manufacture a Game Capture diagnosis');
    f.notifyNativeFailure({ reason: 'unsupported' });
    assert.equal(f.alerts[2].message, f.i18n.t('screenShare.nativeFailure.unsupported'));
    assert.equal(f.traces.length, 0, 'The terminal alert must not start Normal, retry Game Capture or change the selected source');
  });

  test(`an unavailable encoder says what to change instead of a generic interruption (${language})`, t => {
    const f = fixture(language);
    t.after(() => f.close());
    f.notifyNativeFailure({ reason: 'capture-failed', category: 'encoder' });
    assert.equal(f.alerts.length, 1);
    assert.equal(f.alerts[0].message, f.i18n.t('screenShare.failure.encoder'));
    assert.notEqual(f.alerts[0].message, f.i18n.t('screenShare.nativeFailure.capture-failed'));
  });

  test(`fallback reports an attempt through a warning toast, never a success or terminal modal (${language})`, t => {
    const f = fixture(language);
    t.after(() => f.close());
    f.notifyCaptureFallback({ shareId: '<img src=x onerror=bad()>' });
    assert.equal(f.alerts.length, 0);
    assert.equal(f.traces.length, 1);
    assert.deepEqual(f.traces[0], ['warning-toast', f.i18n.t('screenShare.gameFallback'), 10000]);
    assert.match(f.traces[0][1], language === 'en' ? /Trying Normal.*same window/ : /Tentando.*Normal.*mesma janela/);
    assert.doesNotMatch(f.traces[0][1], /<img|WGC|hook/i);
    f.notifyNativeFailure({ reason: 'capture-failed' });
    assert.equal(f.alerts.length, 1, 'A later terminal Normal failure must still be visible');
    assert.equal(f.alerts[0].message, f.i18n.t('screenShare.nativeFailure.capture-failed'));
  });
}

test('fallback toast expires after ten seconds, can be dismissed sooner, and preserves other toast defaults', t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const f = fixture(), clears = [];
  t.after(() => { for (const clear of clears) clear(); f.close(); });
  const { showWarningToast, showInfoToast, showCopyToast } = f.load('views/CopyToast');
  const field = f.document.createElement('button');
  f.document.body.appendChild(field);
  field.focus();
  f.notifyCaptureFallback({ shareId: 'game-share' });
  const [, message, durationMs] = f.traces[0];
  clears.push(showWarningToast(message, durationMs));
  const fallback = f.document.querySelector('.chat-copy-toast');
  assert.equal(fallback.classList.contains('chat-copy-toast--warning'), true);
  assert.equal(fallback.querySelector('.material-symbols-outlined').textContent, 'warning');
  t.mock.timers.tick(9999);
  assert.equal(fallback.isConnected, true, 'The warning stays readable for the full ten seconds');
  fallback.querySelector('.chat-copy-toast-close').focus();
  t.mock.timers.tick(1);
  assert.equal(fallback.isConnected, false);
  assert.equal(f.document.activeElement, field, 'Automatic dismissal restores focus if it was in the warning');
  clears.push(showWarningToast(message, durationMs));
  const second = f.document.querySelector('.chat-copy-toast');
  t.mock.timers.tick(1000);
  second.querySelector('.chat-copy-toast-close').click();
  assert.equal(second.isConnected, false, 'The X still dismisses the warning before the timeout');
  for (const [show, durationMs] of [[showInfoToast, 3200], [showCopyToast, 1600]]) {
    clears.push(show('Unchanged default'));
    const notice = f.document.querySelector('.chat-copy-toast');
    t.mock.timers.tick(durationMs - 1);
    assert.equal(notice.isConnected, true);
    t.mock.timers.tick(1);
    assert.equal(notice.isConnected, false);
  }
});

for (const [language, label] of [['pt-BR', 'Fechar aviso'], ['en', 'Dismiss notice']]) {
  test(`every toast can be closed before it expires, and keyboard focus goes back (${language})`, t => {
    t.mock.timers.enable({ apis: ['setTimeout'] });
    const f = fixture(language);
    t.after(() => f.close());
    const { showErrorToast, showWarningToast, showInfoToast, showCopyToast, showSuccessToast } = f.load('views/CopyToast');
    const field = f.document.createElement('button');
    f.document.body.appendChild(field);
    for (const show of [showErrorToast, showWarningToast, showInfoToast, showCopyToast, showSuccessToast]) {
      field.focus();
      show('Covers the button I want');
      const toast = f.document.querySelector('.chat-copy-toast');
      const close = toast.querySelector('.chat-copy-toast-close');
      assert.equal(close.tagName, 'BUTTON');
      assert.equal(close.getAttribute('type'), 'button');
      assert.equal(close.getAttribute('aria-label'), label);
      assert.equal(close.getAttribute('title'), label);
      assert.equal(toast.querySelector('.material-symbols-outlined').textContent, show === showErrorToast ? 'error'
        : show === showWarningToast ? 'warning' : show === showInfoToast ? 'info' : 'check_circle', 'The status icon still comes first');
      close.focus();
      close.click();
      assert.equal(toast.isConnected, false, 'Closing does not wait for the timer');
      assert.equal(f.document.activeElement, field, 'Keyboard focus returns where it was');
    }
    const closeFirst = showErrorToast('First', 5000);
    f.document.querySelector('.chat-copy-toast-close').click();
    const clearSecond = showErrorToast('Second', 60000);
    const second = f.document.querySelector('.chat-copy-toast');
    t.mock.timers.tick(5000);
    closeFirst();
    assert.equal(second.isConnected, true, 'A closed toast cannot close the newer one, by timer or by its handle');
    clearSecond();
  });
}

test('legacy capability fixtures enable only windows; explicit empty/unsupported kinds never enable capture', async t => {
  const f = fixture();
  t.after(() => f.close());
  delete f.capabilities.captureKinds;
  await f.picker.open();
  assert.equal(control(f, 'share-tab-window').disabled, false);
  const button = control(f, 'share-tab-screen');
  assert.equal(button.disabled, true);
  assert.equal(button.tabIndex, -1);
  assert.equal(button.getAttribute('aria-describedby'), 'share-method-reasons');
  assert.ok(button.title.includes('native backend'));
  assert.ok(control(f, 'share-method-reasons').textContent.includes(button.title));
  button.click();
  assert.equal(f.picker.activeTab, 'window');
  f.document.querySelector('.source-item').click();
  const game = control(f, 'share-method-game');
  assert.equal(game.disabled, true);
  assert.equal(game.tabIndex, -1);
  assert.ok(game.getAttribute('aria-describedby').includes('share-method-game-status'));
  assert.ok(game.title.includes('native backend'));
  game.click();
  assert.equal(f.picker.windowCaptureMethod, 'window');
  key(control(f, 'share-tab-window'), 'ArrowLeft');
  assert.equal(f.picker.activeTab, 'window');
  f.capabilities.captureKinds = ['window', 'game'];
  f.picker.updateCaptureInfo();
  key(control(f, 'share-method-window'), 'ArrowRight');
  assert.equal(f.picker.windowCaptureMethod, 'game');
  f.capabilities.captureKinds = ['window'];
  f.picker.updateCaptureInfo();
  assert.equal(f.picker.windowCaptureMethod, 'game', 'Losing game support never silently changes the selected method');
  assert.equal(f.picker.selectedSourceId, 'window:101:0');
  assert.equal(control(f, 'btn-share').disabled, true);
  assert.equal(game.disabled, true);
  assert.equal(game.getAttribute('aria-pressed'), 'true');
  const previousEnumerations = f.enumerations;
  f.capabilities.captureKinds = [];
  await f.picker.open();
  assert.equal(f.enumerations, previousEnumerations);
  assert.equal(f.document.querySelectorAll('[role="tab"]').every(tab => tab.disabled), true);
  assert.equal(f.picker.activeTab, 'window');
  assert.equal(f.document.querySelector('.source-item'), null);
  assert.equal(control(f, 'btn-share').disabled, true);
});

test('unverified capture without selection permission stays disabled even with a GPU backend label and advertised kinds', async t => {
  const f = fixture();
  t.after(() => f.close());
  Object.assign(f.capabilities, { capture: false, reason: 'encoder', backend: 'libobs-nvenc' });
  await f.picker.open();
  assert.equal(f.enumerations, 0);
  assert.ok(f.document.querySelectorAll('[role="tab"]').every(tab => tab.disabled));
  assert.equal(control(f, 'share-capture-info').textContent, f.i18n.t('screenShare.nativeEncoderUnavailable'));
  assert.equal(f.picker.selectSource('window:101:0'), false);
  assert.equal(nativeStarts(f).length, 0);
});

test('selection probing needs its explicit flag and declared kinds; it never assumes monitor or window support', async t => {
  const f = fixture();
  t.after(() => f.close());
  Object.assign(f.capabilities, { capture: false, backend: null, requiresSelectionProbe: false });
  await f.picker.open();
  assert.equal(f.enumerations, 0);
  assert.ok(f.document.querySelectorAll('[role="tab"]').every(tab => tab.disabled));
  f.capabilities.requiresSelectionProbe = true;
  delete f.capabilities.captureKinds;
  await f.picker.open();
  assert.equal(f.enumerations, 0, 'Missing kinds only have the legacy window default when capture is already available');
  assert.ok(f.document.querySelectorAll('[role="tab"]').every(tab => tab.disabled));
  f.capabilities.captureKinds = ['monitor'];
  await f.picker.open();
  assert.equal(control(f, 'share-tab-screen').disabled, false);
  assert.equal(control(f, 'share-tab-window').disabled, true);
  assert.equal(control(f, 'share-method-game').disabled, true);
  assert.equal(f.picker.activeTab, 'window', 'The new flag does not automatically switch methods');
  assert.equal(nativeStarts(f).length, 0);
  f.capabilities.capture = true;
  delete f.capabilities.captureKinds;
  await f.picker.open();
  assert.equal(control(f, 'share-tab-window').disabled, false);
  assert.equal(control(f, 'share-tab-screen').disabled, true);
  assert.equal(control(f, 'share-capture-info').dataset.backend, 'probe-pending', 'An explicit probe requirement is never presented as verified capture');
});

for (const [tab, kind, sourceId] of [
  ['screen', 'monitor', MONITOR_SOURCE_ID],
  ['window', 'window', `window:101:${'a'.repeat(64)}`],
  ['window', 'game', `window:101:${'b'.repeat(64)}`],
]) {
  test(`pending ${kind} confirmation passes the original opaque ID without rebuilding it`, async t => {
    const f = fixture();
    t.after(() => f.close());
    Object.assign(f.capabilities, { capture: false, backend: null, requiresSelectionProbe: true, captureKinds: [kind] });
    const index = kind === 'monitor' ? 0 : 1;
    f.sources[index].id = sourceId;
    await f.picker.open();
    control(f, `share-tab-${tab}`).click();
    f.document.querySelector(`[data-source-id="${sourceId}"]`).click();
    if (kind === 'game') {
      assert.equal(control(f, 'btn-share').disabled, true, 'Game-only support still requires explicit hook selection');
      control(f, 'share-method-game').click();
    }
    assert.equal(control(f, 'share-capture-info').dataset.backend, 'probe-pending');
    assert.equal(control(f, 'share-capture-info').hidden, true);
    assert.equal(nativeStarts(f).length, 0);
    await f.picker.startSharing('replace');
    assert.deepEqual(nativeStarts(f), [['native-start', sourceId, true, kind, true]]);
    const restores = f.traces.filter(value => value[0] === 'prepare-window');
    assert.deepEqual(restores, kind === 'monitor' ? [] : [['prepare-window', sourceId]]);
    assert.equal(f.capabilities.capture, false, 'The UI must not upgrade Main capabilities by itself');
    assert.equal(f.capabilities.backend, null);
    assert.equal(f.voiceStore.screenShareIds.length, 1);
    assert.equal(f.alerts.length, 0);
  });
}

test('Electron display ordinals are not native monitor selections and are never remapped automatically', async t => {
  const f = fixture();
  t.after(() => f.close());
  f.sources.push(f.source('screen:1:0', 'screen'));
  await f.picker.open();
  control(f, 'share-tab-screen').click();
  assert.equal(f.document.querySelectorAll('.source-item').length, 1);
  assert.ok(f.document.querySelector(`[data-source-id="${MONITOR_SOURCE_ID}"]`));
  assert.equal(f.picker.selectSource('screen:1:0'), false);
  f.picker.selectedSourceId = 'screen:1:0';
  await f.picker.startSharing('replace');
  assert.equal(nativeStarts(f).length, 0);
  assert.ok(f.alerts[0].message.includes(f.i18n.t('screenShare.sourceUnavailable')));
});

test('failed selected-source probing keeps the game choice and previous shares without advertising a verified encoder', async t => {
  const f = fixture();
  t.after(() => f.close());
  Object.assign(f.capabilities, { capture: false, backend: null, requiresSelectionProbe: true });
  const previous = f.createStream('window:303:0');
  f.voiceStore.addScreenShare(previous.id);
  f.controls.start = async () => { throw ipcFailure('Selected-source encoder probe failed', ['ERR_SCREEN_CAPTURE_AMF_UNAVAILABLE']); };
  await f.picker.open();
  chooseWindowMethod(f, 'game');
  await f.picker.startSharing('replace');
  assert.equal(nativeStarts(f).length, 1);
  assert.equal(nativeStarts(f)[0][3], 'game');
  assert.equal(f.picker.activeTab, 'window');
  assert.equal(f.picker.windowCaptureMethod, 'game');
  assert.equal(f.picker.selectedSourceId, 'window:101:0');
  assert.equal(control(f, 'share-capture-info').dataset.backend, 'probe-pending');
  assert.equal(f.capabilities.capture, false);
  assert.equal(f.capabilities.backend, null);
  assert.deepEqual(f.voiceStore.screenShareIds, [previous.id]);
  assert.equal(f.streams.get(previous.id), previous);
  assert.equal(f.traces.some(value => ['stop-shares', 'notify', 'audio-stop'].includes(value[0])), false);
  assert.equal(f.alerts[0].message, startFailed(f, 'screenShare.failure.encoder'));
  assert.doesNotMatch(f.alerts[0].message, TECHNICAL);
});

for (const [tab, kind, sourceId] of [
  ['screen', 'monitor', MONITOR_SOURCE_ID], ['window', 'window', 'window:101:0'], ['window', 'game', 'window:101:0'],
]) {
  test(`${tab} passes the explicit ${kind} method and keeps voice/camera/additional shares`, async t => {
    const f = fixture();
    t.after(() => f.close());
    const previous = f.createStream('window:303:0');
    f.voiceStore.addScreenShare(previous.id);
    await f.picker.open();
    control(f, `share-tab-${tab}`).click();
    const card = f.document.querySelector(`[data-source-id="${sourceId}"]`);
    key(card, 'Enter');
    if (kind === 'game') control(f, 'share-method-game').click();
    assert.equal(control(f, 'btn-share-add').disabled, false);
    assert.equal(control(f, 'btn-share-add').getAttribute('aria-describedby'), kind === 'game' ? 'share-game-tip' : null);
    await f.picker.startSharing('add');
    assert.deepEqual(nativeStarts(f), [['native-start', sourceId, true, kind, true]]);
    assert.equal(f.traces.filter(value => value[0] === 'prepare-window').length, kind === 'monitor' ? 0 : 1);
    assert.equal(f.voiceStore.screenShareIds.length, 2);
    assert.ok(f.voiceStore.screenShareIds.includes(previous.id));
    assert.equal(f.streams.get(previous.id), previous);
    assert.deepEqual(f.voiceStore.screenAudioShareIds, [f.voiceStore.screenShareIds[1]]);
    assert.equal(f.voiceStore.camera, 'preserved-camera');
    assert.equal(f.voiceStore.voice, 'preserved-call');
    assert.equal(f.traces.filter(value => value[0] === 'notify').length, 1);
    assert.equal(f.picker.modalEl, null);
  });
}

test('terminal Game Capture rejection preserves existing shares without a second renderer capture attempt', async t => {
  const f = fixture();
  t.after(() => f.close());
  const previous = f.createStream('window:303:0');
  f.voiceStore.addScreenShare(previous.id);
  f.controls.start = async () => {
    throw ipcFailure('Game capture is incompatible with the selected application', ['ERR_SCREEN_CAPTURE_GAME_UNAVAILABLE']);
  };
  await f.picker.open();
  chooseWindowMethod(f, 'game');
  await f.picker.startSharing('replace');
  assert.equal(nativeStarts(f).length, 1);
  assert.equal(nativeStarts(f)[0][3], 'game');
  assert.equal(f.picker.activeTab, 'window');
  assert.equal(f.picker.windowCaptureMethod, 'game');
  assert.equal(f.picker.selectedSourceId, 'window:101:0');
  assert.deepEqual(f.voiceStore.screenShareIds, [previous.id]);
  assert.equal(f.streams.get(previous.id), previous);
  assert.equal(f.traces.some(value => ['stop-shares', 'notify', 'audio-stop'].includes(value[0])), false);
  assert.equal(f.alerts.length, 1);
  assert.equal(f.alerts[0].message, startFailed(f, 'screenShare.gameCaptureUnavailable'));
  assert.doesNotMatch(f.alerts[0].message, TECHNICAL);
  assert.equal(control(f, 'btn-share').disabled, false, 'Retry remains possible on the exact selected method');
  assert.equal(f.voiceStore.camera, 'preserved-camera');
  assert.equal(f.voiceStore.voice, 'preserved-call');
});

test('replacement publishes only after successful acquisition and retires precisely the previous shares', async t => {
  const f = fixture();
  t.after(() => f.close());
  const previous = [f.createStream('window:303:0'), f.createStream('window:404:0')];
  for (const stream of previous) f.voiceStore.addScreenShare(stream.id);
  await f.picker.open();
  control(f, 'share-tab-screen').click();
  f.document.querySelector('.source-item').click();
  await f.picker.startSharing('replace');
  const order = f.traces.map(value => value[0]);
  assert.ok(order.indexOf('native-start') < order.indexOf('stop-shares'));
  assert.ok(order.indexOf('stop-shares') < order.indexOf('notify'));
  assert.deepEqual(f.traces.find(value => value[0] === 'stop-shares'), ['stop-shares', previous.map(stream => stream.id), false]);
  assert.equal(f.voiceStore.screenShareIds.length, 1);
  assert.ok(previous.every(stream => !f.streams.has(stream.id)));
  assert.equal(f.traces.filter(value => value[0] === 'notify').length, 1);
});

test('replacing an audible game with a monitor keeps audio requested instead of silently unchecking it', async t => {
  const f = fixture();
  t.after(() => f.close());
  const previous = f.createStream('window:303:0');
  f.voiceStore.addScreenShare(previous.id);
  f.voiceStore.addScreenAudioShare(previous.id);
  await f.picker.open();
  control(f, 'share-tab-screen').click();
  f.document.querySelector('.source-item').click();
  assert.equal(control(f, 'chk-share-audio').checked, true);
  assert.equal(control(f, 'chk-share-audio').disabled, false);
  assert.equal(control(f, 'share-audio-text').textContent, f.i18n.t('screenShare.shareAudio'));
  assert.equal(control(f, 'btn-share').disabled, false);
  assert.equal(control(f, 'btn-share-add').disabled, false, 'Adding stays clickable: the click explains the audio owner');
  await f.picker.startSharing('replace');
  assert.equal(nativeStarts(f)[0][2], true);
  assert.deepEqual(f.voiceStore.screenAudioShareIds, [f.voiceStore.screenShareIds[0]]);
  assert.equal(f.confirms.length, 0, 'Replacing every share hands the audio over without asking');
});

const toastText = f => f.document.querySelector('.chat-copy-toast-label')?.textContent;

for (const language of ['pt-BR', 'en']) {
  test(`beside a whole screen's sound a new share starts silent, and sound turned on is explained in a toast (${language})`, async t => {
    const f = fixture(language);
    t.after(() => f.close());
    const previous = f.createStream(MONITOR_SOURCE_ID);
    f.voiceStore.addScreenShare(previous.id);
    f.voiceStore.addScreenAudioShare(previous.id);
    await f.picker.open();
    control(f, 'share-tab-window').click();
    f.document.querySelector('.source-item').click();
    const audio = control(f, 'chk-share-audio');
    assert.equal(audio.checked, false, 'It can only be added silent, so it starts that way');
    assert.equal(audio.disabled, false, 'The sound can still be turned on, to switch the screen');
    audio.checked = true; change(audio);
    const add = control(f, 'btn-share-add');
    assert.equal(add.disabled, false, 'A disabled button gave no feedback at all on click');
    assert.equal(add.getAttribute('title'), null, 'The reason no longer hides in a hover tooltip');
    add.click();
    await flush();
    assert.equal(nativeStarts(f).length, 0, 'The second audio share is not attempted');
    assert.equal(f.alerts.length + f.confirms.length, 0, 'A toast, not a blocking modal');
    assert.equal(f.document.querySelector('.chat-copy-toast')?.getAttribute('role'), 'alert');
    assert.equal(toastText(f), f.i18n.t('screenShare.audioTakenToast'));
    assert.ok(f.document.querySelector('.share-audio-toggle').hasAttribute('data-attention'), 'The blocking switch is pointed out');
    assert.equal(f.document.activeElement, control(f, 'chk-share-audio'));
    assert.notEqual(f.picker.modalEl, null, 'The picker stays open so audio can be turned off');
    assert.deepEqual(f.voiceStore.screenShareIds, [previous.id]);
    audio.checked = false; change(audio);
    add.click();
    await flush();
    assert.equal(nativeStarts(f).at(-1)[2], false, 'Without audio the window is added');
    assert.equal(f.voiceStore.screenShareIds.length, 2);
    assert.deepEqual(f.voiceStore.screenAudioShareIds, [previous.id], 'The screen keeps its sound');
  });

  test(`applications each share their own sound, but not one application twice (${language})`, async t => {
    const f = fixture(language);
    t.after(() => f.close());
    const window = (id, processId) => ({ ...f.source(id, 'window'), processId });
    f.controls.sources = async () => [window('window:101:0', 1001), window('window:202:0', 2002), window('window:203:0', 2002)];
    const add = async sourceId => {
      await f.picker.open();
      control(f, 'share-tab-window').click();
      f.document.querySelector(`[data-source-id="${sourceId}"]`).click();
      assert.equal(control(f, 'chk-share-audio').checked, true);
      control(f, 'btn-share-add').click();
      await flush();
    };
    const first = f.createStream('window:101:0');
    f.voiceStore.addScreenShare(first.id);
    f.voiceStore.addScreenAudioShare(first.id);
    await add('window:202:0');
    assert.equal(nativeStarts(f).at(-1)[2], true, 'Another application shares its own sound');
    assert.equal(f.confirms.length + f.alerts.length, 0);
    const second = f.voiceStore.screenShareIds[1];
    assert.deepEqual(f.voiceStore.screenAudioShareIds, [first.id, second]);
    await add('window:203:0');
    assert.equal(nativeStarts(f).length, 1, 'The same application is never captured twice');
    assert.equal(toastText(f), f.i18n.t('screenShare.appAudioTakenToast'));
    const audio = control(f, 'chk-share-audio');
    audio.checked = false; change(audio);
    control(f, 'btn-share-add').click();
    await flush();
    assert.equal(nativeStarts(f).at(-1)[2], false, 'Its other window can still be shown without sound');
    assert.deepEqual(f.voiceStore.screenAudioShareIds, [first.id, second]);
  });

  for (const launcherShared of [true, false]) {
    test(`a launcher and the game it opened never both share sound, from the ${launcherShared ? 'launcher' : 'game'} (${language})`, async t => {
      const f = fixture(language);
      t.after(() => f.close());
      // The launcher (1001) started the game (2002); both descend from the shell (500), like an unrelated app (3003).
      const window = (id, processId, processAncestry) => ({ ...f.source(id, 'window'), processId, processAncestry });
      const launcher = window('window:101:0', 1001, [500]), game = window('window:202:0', 2002, [1001, 500]);
      f.controls.sources = async () => [launcher, game, window('window:303:0', 3003, [500])];
      const add = async sourceId => {
        await f.picker.open();
        control(f, 'share-tab-window').click();
        f.document.querySelector(`[data-source-id="${sourceId}"]`).click();
        assert.equal(control(f, 'chk-share-audio').checked, true);
        control(f, 'btn-share-add').click();
        await flush();
      };
      const [shared, added] = launcherShared ? [launcher, game] : [game, launcher];
      const first = f.createStream(shared.id);
      f.voiceStore.addScreenShare(first.id);
      f.voiceStore.addScreenAudioShare(first.id);
      await add(added.id);
      assert.equal(nativeStarts(f).length, 0, 'Windows would capture the game\'s sound twice');
      assert.equal(toastText(f), f.i18n.t('screenShare.appAudioTakenToast'));
      await add('window:303:0');
      assert.equal(nativeStarts(f).at(-1)[2], true, 'A shared shell ancestor does not relate two applications');
      assert.equal(f.voiceStore.screenAudioShareIds.length, 2);
    });
  }

  for (const takeover of [false, true]) {
    test(`adding a whole screen with sound asks to ${takeover ? 'take over' : 'keep'} the applications' sound (${language})`, async t => {
      const f = fixture(language);
      t.after(() => f.close());
      const apps = [f.createStream('window:303:0'), f.createStream('window:404:0', 'game')];
      for (const [index, app] of apps.entries()) {
        f.voiceStore.addScreenShare(app.id);
        f.voiceStore.addScreenAudioShare(app.id);
        f.labels.set(app.id, ['Spotify', 'Doom'][index]);
      }
      const title = f.i18n.t('screenShare.replaceAppAudioTitle');
      f.controls.confirm = question => question.title !== title || takeover;
      await f.picker.open();
      control(f, 'share-tab-screen').click();
      f.document.querySelector('.source-item').click();
      control(f, 'btn-share-add').click();
      await flush();
      const question = f.confirms.find(value => value.title === title);
      const names = new Intl.ListFormat(language, { type: 'conjunction' }).format(['Spotify', 'Doom']);
      assert.equal(question.message, f.i18n.t('screenShare.replaceAppAudioMessage', { apps: names }));
      assert.equal(question.confirmLabel, f.i18n.t('screenShare.replaceAppAudioConfirm'));
      assert.equal(question.cancelLabel, f.i18n.t('screenShare.replaceAppAudioKeep'));
      assert.equal(question.variant, 'warning');
      assert.equal(nativeStarts(f).length, 1);
      assert.equal(nativeStarts(f)[0][2], takeover, takeover ? 'The screen carries the sound' : 'The screen is shared silently');
      assert.ok(apps.every(app => f.voiceStore.screenShareIds.includes(app.id)), 'The applications keep running');
      const screen = f.voiceStore.screenShareIds.find(id => !apps.some(app => app.id === id));
      if (!takeover) {
        assert.deepEqual(f.voiceStore.screenAudioShareIds, apps.map(app => app.id), 'The applications keep their sound');
        assert.equal(f.traces.some(value => ['withdraw-audio', 'audio-replacement'].includes(value[0])), false);
        return;
      }
      assert.deepEqual(f.traces.filter(value => value[0] === 'audio-replacement'), [['audio-replacement', apps.map(app => app.id)]]);
      assert.deepEqual(f.traces.filter(value => value[0] === 'withdraw-audio'), apps.map(app => ['withdraw-audio', app.id]));
      const order = f.traces.map(value => value[0]);
      assert.ok(order.lastIndexOf('withdraw-audio') < order.indexOf('notify'), 'The applications give their sound up before the screen is announced');
      assert.deepEqual(f.voiceStore.screenAudioShareIds, [screen], 'The screen now carries the only sound');
    });
  }

  test(`on macOS every shared sound is the whole computer's, so only one share carries it (${language})`, async t => {
    const f = fixture(language);
    t.after(() => f.close());
    f.api.platform = 'darwin';
    const previous = f.createStream('window:303:0');
    f.voiceStore.addScreenShare(previous.id);
    f.voiceStore.addScreenAudioShare(previous.id);
    await f.picker.open();
    control(f, 'share-tab-window').click();
    f.document.querySelector('.source-item').click();
    const audio = control(f, 'chk-share-audio');
    assert.equal(audio.checked, false, 'Beside the whole computer\'s sound a new share starts silent');
    audio.checked = true; change(audio);
    control(f, 'btn-share-add').click();
    await flush();
    assert.equal(nativeStarts(f).length, 0);
    assert.equal(f.confirms.length, 0, 'Nothing to take over: the existing sound is already the whole mix');
    assert.equal(toastText(f), f.i18n.t('screenShare.audioTakenMacToast'));
  });

  /** A live share with a name, carrying sound when asked. */
  const liveShare = (f, desktopSourceId, label, audio = false) => {
    const stream = f.createStream(desktopSourceId);
    f.voiceStore.addScreenShare(stream.id);
    if (audio) {
      f.voiceStore.addScreenAudioShare(stream.id);
      f.captures.get(stream.id).source.audio = true;
    }
    f.labels.set(stream.id, label);
    return stream.id;
  };
  const grants = f => f.traces.filter(value => value[0] === 'grant-audio');

  test(`a stopped screen hands its sound to the next screen as Settings say (${language})`, async t => {
    const f = fixture(language);
    t.after(() => f.close());
    const { stopShareHandingOffAudio } = f.load('views/screenShare/audioHandoff');
    const app = liveShare(f, 'window:303:0', 'Spotify');
    const sound = liveShare(f, MONITOR_SOURCE_ID, 'Screen 1', true);
    const next = liveShare(f, 'native-monitor:2', 'Screen 2');
    const later = liveShare(f, 'native-monitor:3', 'Screen 3');
    f.controls.confirm = { confirmed: true, checked: true };
    await stopShareHandingOffAudio(sound);
    await flush();
    const question = f.confirms.at(-1);
    assert.equal(question.message, f.i18n.t('screenShare.audioHandoffScreenMessage', { screen: 'Screen 2' }));
    assert.equal(question.checkboxLabel, f.i18n.t('screenShare.audioHandoffDontAsk'));
    assert.deepEqual(grants(f), [['grant-audio', next]], 'The oldest screen left takes it, before any application');
    assert.deepEqual(f.voiceStore.screenAudioShareIds, [next]);
    assert.equal(f.settingsStore.screenAudioHandoff, 'always', '"Don\'t ask again" keeps the answer in Settings');
    await stopShareHandingOffAudio(next);
    await flush();
    assert.equal(f.confirms.length, 1, 'Always passes the sound without asking');
    assert.deepEqual(f.voiceStore.screenAudioShareIds, [later]);
    f.settingsStore.screenAudioHandoff = 'never';
    await stopShareHandingOffAudio(later);
    await flush();
    assert.equal(f.confirms.length + grants(f).length, 3, 'Never lets the sound end with the screen');
    assert.equal(f.document.querySelector('.audio-handoff-dialog'), null, 'Not even the applications are offered');
    assert.deepEqual(f.voiceStore.screenShareIds, [app]);
    assert.deepEqual(f.voiceStore.screenAudioShareIds, []);
  });

  test(`without another screen the applications chosen take the sound; an application's own ends with it (${language})`, async t => {
    const f = fixture(language);
    t.after(() => f.close());
    const { stopShareHandingOffAudio } = f.load('views/screenShare/audioHandoff');
    const sound = liveShare(f, MONITOR_SOURCE_ID, 'Screen 1', true);
    const spotify = liveShare(f, 'window:303:0', 'Spotify');
    const doom = liveShare(f, 'window:404:0', 'Doom');
    await stopShareHandingOffAudio(sound);
    await flush();
    const dialog = f.document.querySelector('.audio-handoff-dialog');
    assert.ok(dialog, 'The applications on air are offered');
    assert.equal(f.confirms.length, 0);
    const switches = dialog.querySelectorAll('[data-audio-handoff-app]');
    assert.deepEqual(switches.map(input => input.dataset.audioHandoffApp), [spotify, doom]);
    assert.ok(switches.every(input => !input.checked), 'The person marks them');
    const confirm = dialog.querySelector('[data-action="confirm"]');
    assert.equal(confirm.disabled, true, 'Nothing to pass the sound to yet');
    switches[1].checked = true; change(switches[1]);
    assert.equal(confirm.disabled, false);
    confirm.click();
    await flush();
    assert.equal(f.document.querySelector('.audio-handoff-dialog'), null);
    assert.deepEqual(grants(f), [['grant-audio', doom]], 'Only the marked application takes the sound');
    assert.deepEqual(f.voiceStore.screenAudioShareIds, [doom]);
    await stopShareHandingOffAudio(doom);
    await flush();
    assert.equal(f.document.querySelector('.audio-handoff-dialog'), null, 'An application\'s sound is its own');
    assert.deepEqual(grants(f).length + f.confirms.length, 1);
  });
}

for (const language of ['pt-BR', 'en']) {
  test(`a third screen is added only after a warning, asked once per call (${language})`, async t => {
    const f = fixture(language);
    t.after(() => f.close());
    for (const id of ['window:303:0', 'window:404:0']) f.voiceStore.addScreenShare(f.createStream(id).id);
    const addOne = async (tab = 'window') => {
      await f.picker.open();
      control(f, `share-tab-${tab}`).click();
      f.document.querySelector('.source-item').click();
      const audio = control(f, 'chk-share-audio');
      audio.checked = false; change(audio);
      assert.equal(control(f, 'btn-share-add').disabled, false, 'Past two screens adding stays available');
      await f.picker.startSharing('add');
    };
    f.controls.confirm = false;
    await addOne();
    assert.equal(f.confirms.length, 1);
    const [warning] = f.confirms;
    assert.equal(warning.title, f.i18n.t('screenShare.extraScreensTitle'));
    assert.equal(warning.message, f.i18n.t('screenShare.extraScreensMessage', { count: '2', max: '8' }));
    assert.equal(warning.confirmLabel, f.i18n.t('screenShare.extraScreensConfirm'));
    assert.equal(warning.variant, 'warning');
    assert.equal(nativeStarts(f).length, 0, 'Declining never starts a capture');
    assert.equal(f.voiceStore.screenShareIds.length, 2);
    assert.notEqual(f.picker.modalEl, null, 'Declining keeps the picker open');
    assert.equal(control(f, 'btn-share-add').disabled, false);
    assert.equal(warning.signal.aborted, false);
    f.controls.confirm = true;
    await f.picker.startSharing('add');
    assert.equal(f.confirms.length, 2);
    assert.equal(nativeStarts(f).length, 1);
    assert.equal(f.voiceStore.screenShareIds.length, 3);
    assert.equal(f.picker.modalEl, null);
    assert.equal(warning.signal.aborted, true, 'Closing the picker dismisses an open warning');
    await addOne();
    assert.equal(f.confirms.length, 2, 'The same call is not asked again');
    assert.equal(f.voiceStore.screenShareIds.length, 4);
    f.voiceStore.currentVoiceChannelId = 'another-room';
    f.controls.confirm = false;
    await addOne('screen');
    assert.equal(f.confirms.length, 3, 'Another call asks again');
    assert.equal(f.voiceStore.screenShareIds.length, 4);
  });
}

test('eight screens hide "Add screen"; a server without screen-shares-8 keeps two and never warns', async t => {
  const f = fixture();
  t.after(() => f.close());
  for (let index = 0; index < 8; index++) f.voiceStore.addScreenShare(f.createStream(`window:${300 + index}:0`).id);
  await f.picker.open();
  control(f, 'share-tab-screen').click();
  f.document.querySelector('.source-item').click();
  assert.equal(f.document.querySelector('#btn-share-add'), null);
  await f.picker.startSharing('add');
  assert.equal(f.alerts.length, 1);
  assert.equal(f.alerts[0].message, f.i18n.t('screenShare.limitMessage', { max: '8' }));
  assert.equal(f.confirms.length, 0);
  assert.equal(nativeStarts(f).length, 0);

  const legacy = fixture();
  t.after(() => legacy.close());
  legacy.serverStore.serverDetails.protocol.features = ['screen-viewers'];
  legacy.voiceStore.addScreenShare(legacy.createStream('window:303:0').id);
  const open = async tab => {
    await legacy.picker.open();
    control(legacy, `share-tab-${tab}`).click();
    legacy.document.querySelector('.source-item').click();
  };
  await open('screen');
  assert.equal(control(legacy, 'btn-share-add').disabled, false);
  await legacy.picker.startSharing('add');
  assert.equal(legacy.voiceStore.screenShareIds.length, 2, 'The second screen needs no warning');
  await open('window');
  assert.equal(legacy.document.querySelector('#btn-share-add'), null);
  await legacy.picker.startSharing('add');
  assert.equal(legacy.alerts.at(-1).message, legacy.i18n.t('screenShare.limitMessage', { max: '2' }));
  assert.equal(legacy.confirms.length, 0);
  assert.equal(legacy.voiceStore.screenShareIds.length, 2);
});

test('switching the source with two live shares asks which one and replaces only that share', async t => {
  const f = fixture();
  t.after(() => f.close());
  const first = f.createStream('window:303:0'), second = f.createStream('window:404:0');
  for (const stream of [first, second]) f.voiceStore.addScreenShare(stream.id);
  f.voiceStore.addScreenAudioShare(first.id);
  await f.picker.open();
  control(f, 'share-tab-screen').click();
  f.document.querySelector('.source-item').click();
  const audio = control(f, 'chk-share-audio');
  audio.checked = false; change(audio);
  const button = control(f, 'btn-share');
  assert.equal(button.getAttribute('aria-haspopup'), 'menu');
  button.click();
  await flush();
  assert.deepEqual(f.chooser.calls, [['btn-share', 'switch']]);
  assert.equal(nativeStarts(f).length, 0, 'Dismissing the dropdown starts nothing');
  assert.equal(f.traces.some(value => value[0] === 'stop-shares'), false);
  f.chooser.result = { shareId: second.id };
  button.click();
  await flush();
  assert.deepEqual(f.traces.filter(value => value[0] === 'stop-shares'), [['stop-shares', [second.id], false]]);
  assert.equal(f.voiceStore.screenShareIds.length, 2);
  assert.ok(f.voiceStore.screenShareIds.includes(first.id), 'The other share keeps running');
  assert.ok(!f.voiceStore.screenShareIds.includes(second.id));
  assert.deepEqual(f.voiceStore.screenAudioShareIds, [first.id], 'It also keeps its audio');
  const replacement = f.voiceStore.screenShareIds.find(id => id !== first.id);
  assert.equal(f.labels.get(replacement), MONITOR_SOURCE_ID, 'The new share is named after its source for the next choice');
  assert.equal(f.picker.modalEl, null);
});

test('switching a silent share to a whole screen with sound asks first, and the sound owner hands it over directly', async t => {
  const f = fixture();
  t.after(() => f.close());
  const first = f.createStream('window:303:0'), second = f.createStream('window:404:0');
  for (const stream of [first, second]) f.voiceStore.addScreenShare(stream.id);
  f.voiceStore.addScreenAudioShare(first.id);
  const title = f.i18n.t('screenShare.replaceAppAudioTitle');
  f.controls.confirm = question => question.title !== title;
  await f.picker.open();
  control(f, 'share-tab-screen').click();
  f.document.querySelector('.source-item').click();
  assert.equal(control(f, 'chk-share-audio').checked, true);
  f.chooser.result = { shareId: second.id };
  control(f, 'btn-share').click();
  await flush();
  assert.equal(f.confirms.filter(question => question.title === title).length, 1, 'The other share\'s sound is not taken silently');
  assert.deepEqual(f.traces.filter(value => value[0] === 'stop-shares'), [['stop-shares', [second.id], false]]);
  assert.equal(nativeStarts(f)[0][2], false, 'Keeping the application\'s sound switches to the screen without sound');
  assert.deepEqual(f.voiceStore.screenAudioShareIds, [first.id]);
  await f.picker.open();
  control(f, 'share-tab-window').click();
  f.document.querySelector('[data-source-id="window:101:0"]').click();
  f.chooser.result = { shareId: first.id };
  control(f, 'btn-share').click();
  await flush();
  assert.equal(f.confirms.filter(question => question.title === title).length, 1, 'Switching the owner itself asks nothing');
  assert.deepEqual(f.traces.filter(value => value[0] === 'audio-replacement'), [['audio-replacement', [first.id]]]);
  assert.deepEqual(f.traces.filter(value => value[0] === 'stop-shares').at(-1), ['stop-shares', [first.id], false]);
  const replacement = f.voiceStore.screenShareIds.find(id => id !== first.id && id !== f.voiceStore.screenShareIds[0]);
  assert.ok(!f.voiceStore.screenShareIds.includes(first.id));
  assert.deepEqual(f.voiceStore.screenAudioShareIds, [replacement]);
});

test('a single share is switched directly, and a double-click with two shares asks first', async t => {
  const f = fixture();
  t.after(() => f.close());
  const only = f.createStream('window:303:0');
  f.voiceStore.addScreenShare(only.id);
  await f.picker.open();
  control(f, 'share-tab-screen').click();
  f.document.querySelector('.source-item').click();
  assert.equal(control(f, 'btn-share').getAttribute('aria-haspopup'), 'false');
  control(f, 'btn-share').click();
  await flush();
  assert.deepEqual(f.chooser.calls, []);
  assert.deepEqual(f.traces.filter(value => value[0] === 'stop-shares'), [['stop-shares', [only.id], false]]);
  const added = f.createStream('window:404:0');
  f.voiceStore.addScreenShare(added.id);
  await f.picker.open();
  control(f, 'share-tab-window').click();
  const card = f.document.querySelector('[data-source-id="window:101:0"]');
  card.dispatchEvent(new Event('dblclick', { bubbles: true }));
  await flush();
  assert.deepEqual(f.chooser.calls, [['btn-share', 'switch']]);
  assert.equal(nativeStarts(f).length, 1, 'Only the first, direct switch started a capture');
});

for (const language of ['pt-BR', 'en']) {
  test(`repeated game/window and monitor audio swaps keep one final roster update (${language})`, async t => {
    const f = fixture(language);
    t.after(() => f.close());
    const initial = f.createStream('window:303:0');
    f.voiceStore.addScreenShare(initial.id);
    f.voiceStore.addScreenAudioShare(initial.id);
    let previousKind = 'window';
    for (const kind of ['monitor', 'game', 'monitor', 'window', 'monitor']) {
      const oldId = f.voiceStore.screenAudioShareIds[0], before = f.traces.length;
      await f.picker.open();
      if (kind === 'monitor') {
        control(f, 'share-tab-screen').click();
        f.document.querySelector('.source-item').click();
      } else chooseWindowMethod(f, kind);
      const audio = control(f, 'chk-share-audio');
      assert.equal(audio.checked, previousKind !== 'monitor', 'Beside a whole screen\'s sound the switch starts off');
      if (!audio.checked) { audio.checked = true; change(audio); }
      previousKind = kind;
      assert.equal(control(f, 'share-audio-text').textContent,
        f.i18n.t(kind === 'monitor' ? 'screenShare.shareAudio' : 'screenShare.shareAppAudio'));
      await f.picker.startSharing('replace');
      const transitions = f.traces.slice(before);
      assert.deepEqual(transitions.filter(value => value[0] === 'audio-replacement'), [['audio-replacement', [oldId]]]);
      assert.deepEqual(transitions.filter(value => value[0] === 'stop-shares'), [['stop-shares', [oldId], false]]);
      assert.equal(transitions.filter(value => value[0] === 'notify').length, 1, 'No intermediate empty roster may clear spectator audio preferences');
      assert.equal(f.voiceStore.screenShareIds.length, 1);
      assert.notEqual(f.voiceStore.screenShareIds[0], oldId);
      assert.deepEqual(f.voiceStore.screenAudioShareIds, [f.voiceStore.screenShareIds[0]]);
      assert.equal(f.voiceStore.voice, 'preserved-call');
      assert.equal(f.voiceStore.camera, 'preserved-camera');
    }
  });
}

test('audio replacement preflight failure leaves the old share audible and an unchecked switch permits a silent add', async t => {
  const f = fixture();
  t.after(() => f.close());
  const old = f.createStream('window:303:0');
  f.voiceStore.addScreenShare(old.id);
  f.voiceStore.addScreenAudioShare(old.id);
  await f.picker.open();
  control(f, 'share-tab-screen').click();
  f.document.querySelector('.source-item').click();
  f.controls.start = async () => { throw new Error('Monitor probe failed'); };
  await f.picker.startSharing('replace');
  assert.deepEqual(f.voiceStore.screenAudioShareIds, [old.id]);
  assert.equal(f.streams.get(old.id), old);
  assert.equal(f.traces.some(value => value[0] === 'stop-shares'), false);
  assert.equal(f.alerts.length, 1);
  assert.equal(f.alerts[0].message, startFailed(f, 'screenShare.failure.unexpected'),
    'A failure without a native code reads as unexpected, without its technical text');
  f.controls.start = null;
  const audio = control(f, 'chk-share-audio');
  audio.checked = false; change(audio);
  assert.equal(control(f, 'btn-share-add').disabled, false);
  await f.picker.startSharing('add');
  assert.equal(nativeStarts(f).at(-1)[2], false);
  assert.deepEqual(f.voiceStore.screenAudioShareIds, [old.id]);
  assert.equal(f.voiceStore.screenShareIds.length, 2);
});

test('failed old audio retirement never publishes the replacement or hides the error', async t => {
  const f = fixture();
  t.after(() => f.close());
  const old = f.createStream('window:303:0');
  f.voiceStore.addScreenShare(old.id);
  f.voiceStore.addScreenAudioShare(old.id);
  f.controls.stop = async () => { throw new Error('PCM retirement failed'); };
  await f.picker.open();
  control(f, 'share-tab-screen').click();
  f.document.querySelector('.source-item').click();
  await f.picker.startSharing('replace');
  assert.equal(f.alerts[0].message, startFailed(f, 'screenShare.failure.unexpected'));
  assert.doesNotMatch(f.alerts[0].message, /PCM retirement failed/);
  assert.deepEqual(f.voiceStore.screenShareIds, [old.id]);
  assert.deepEqual(f.voiceStore.screenAudioShareIds, [old.id]);
  assert.deepEqual(f.traces.filter(value => value[0] === 'notify'), [['notify', [old.id]]]);
});

test('selection must be enumerated, match its method and not already be shared', async t => {
  const f = fixture();
  t.after(() => f.close());
  f.createStream('window:202:0');
  f.sources.push(f.source('window:999:0', 'screen'), f.source('screen:999:0', 'window'));
  await f.picker.open();
  assert.equal(f.document.querySelectorAll('.source-item').length, 1);
  assert.equal(f.picker.selectSource('window:202:0'), false);
  assert.equal(f.picker.selectSource('window:missing:0'), false);
  assert.equal(f.picker.selectSource(MONITOR_SOURCE_ID), false);
  chooseWindowMethod(f, 'game');
  assert.equal(f.picker.selectSource('window:202:0'), false, 'Changing methods does not make an active source available again');
  f.picker.selectedSourceId = 'window:missing:0';
  await f.picker.startSharing('replace');
  assert.equal(nativeStarts(f).length, 0);
  assert.ok(f.alerts[0].message.includes(f.i18n.t('screenShare.sourceUnavailable')));
  assert.equal(control(f, 'btn-share').disabled, true);
});

test('source refresh removes a disappeared game window without selecting a display or another window', async t => {
  const f = fixture();
  t.after(() => f.close());
  await f.picker.open();
  chooseWindowMethod(f, 'game');
  f.controls.sources = async () => [f.sources[0]];
  await f.picker.loadSources(f.picker.modalEl);
  assert.equal(f.picker.activeTab, 'window');
  assert.equal(control(f, 'share-tab-window').getAttribute('aria-selected'), 'true');
  assert.equal(f.picker.selectedSourceId, null);
  assert.equal(control(f, 'share-window-methods').hidden, true);
  assert.equal(f.document.querySelector('.source-item'), null);
  assert.ok(control(f, 'share-sources-panel').textContent.includes(f.i18n.t('screenShare.noWindows')));
  assert.equal(control(f, 'btn-share').disabled, true);
  assert.equal(nativeStarts(f).length, 0);
});

test('game-only capability does not enable a guessed Normal card; an available alternative keeps the exact same window', async t => {
  const f = fixture();
  t.after(() => f.close());
  f.capabilities.captureKinds = ['game'];
  await f.picker.open();
  assert.equal(control(f, 'share-tab-window').disabled, false);
  chooseWindowMethod(f, 'game');
  assert.equal(control(f, 'share-method-window').disabled, true);
  assert.equal(control(f, 'share-game-tip').textContent.includes(f.i18n.t('screenShare.gameWindowAlternative')), false);
  f.capabilities.captureKinds = ['game', 'window'];
  f.picker.updateCaptureInfo();
  assert.equal(control(f, 'share-method-window').disabled, false);
  assert.ok(control(f, 'share-game-tip').textContent.includes(f.i18n.t('screenShare.gameWindowAlternative')));
  assert.equal(f.picker.windowCaptureMethod, 'game', 'Showing the hint does not switch capture methods');
  assert.equal(f.picker.selectedSourceId, 'window:101:0');
  control(f, 'share-method-window').click();
  assert.equal(f.picker.windowCaptureMethod, 'window');
  assert.equal(f.picker.selectedSourceId, 'window:101:0', 'The manual Normal alternative must not reselect another window');
  assert.equal(nativeStarts(f).length, 0);
});

test('double-click retains the replace shortcut without starting a second native operation', async t => {
  const f = fixture();
  t.after(() => f.close());
  const previous = f.createStream('window:303:0');
  f.voiceStore.addScreenShare(previous.id);
  await f.picker.open();
  const card = chooseWindowMethod(f, 'window');
  card.click();
  card.dispatchEvent(new Event('dblclick', { bubbles: true }));
  card.dispatchEvent(new Event('dblclick', { bubbles: true }));
  await flush();
  assert.equal(nativeStarts(f).length, 1);
  assert.equal(nativeStarts(f)[0][3], 'window');
  assert.equal(f.voiceStore.screenShareIds.length, 1);
  assert.equal(f.streams.has(previous.id), false);
  assert.equal(f.picker.modalEl, null);
});

test('Game Capture requires explicit confirmation and is never inherited by a different window', async t => {
  const f = fixture();
  t.after(() => f.close());
  await f.picker.open();
  const first = chooseWindowMethod(f, 'game');
  const enumerations = f.enumerations;
  key(control(f, 'share-method-game'), 'Enter');
  key(control(f, 'share-method-game'), ' ');
  first.dispatchEvent(new Event('dblclick', { bubbles: true }));
  assert.equal(f.traces.length, 0, 'Choosing or double-clicking a hook method must not prepare, probe or capture');
  assert.equal(f.enumerations, enumerations, 'Changing method must not enumerate or replace the selected window');
  f.document.querySelector('[data-source-id="window:202:0"]').click();
  assert.equal(f.picker.selectedSourceId, 'window:202:0');
  assert.equal(f.picker.windowCaptureMethod, 'window', 'A hook choice belongs only to its explicitly selected window');
  assert.equal(control(f, 'share-method-window').getAttribute('aria-pressed'), 'true');
  assert.equal(control(f, 'share-game-tip').hidden, true);
  key(control(f, 'share-method-game'), ' ');
  assert.equal(f.picker.selectedSourceId, 'window:202:0');
  assert.equal(f.picker.windowCaptureMethod, 'game');
  assert.equal(f.traces.length, 0);
  control(f, 'btn-share').click();
  await flush();
  assert.deepEqual(nativeStarts(f), [['native-start', 'window:202:0', true, 'game', true]]);
});

test('changing method cannot retain a window removed from the current source set or switch to another one', async t => {
  const f = fixture();
  t.after(() => f.close());
  await f.picker.open();
  chooseWindowMethod(f, 'game');
  f.sources.splice(1, 1);
  control(f, 'share-method-window').click();
  assert.equal(f.picker.selectedSourceId, null);
  assert.equal(control(f, 'share-window-methods').hidden, true);
  assert.equal(control(f, 'btn-share').disabled, true);
  assert.ok(f.document.querySelectorAll('.source-item').every(card => card.getAttribute('aria-pressed') === 'false'));
  assert.equal(f.traces.length, 0);
  await f.picker.loadSources(f.picker.modalEl);
  assert.equal(f.document.querySelector('[data-source-id="window:101:0"]'), null);
  assert.equal(f.picker.selectedSourceId, null, 'Refreshing to a remaining window must not select it automatically');
  assert.equal(f.document.querySelectorAll('.source-item').length, 1);
});

test('app audio follows the same window across methods, while screen/app choices survive source-type switches and refresh', async t => {
  const f = fixture();
  t.after(() => f.close());
  await f.picker.open();
  chooseWindowMethod(f, 'window');
  const audio = control(f, 'chk-share-audio');
  audio.checked = false;
  change(audio);
  control(f, 'share-method-game').click();
  assert.equal(control(f, 'chk-share-audio'), audio);
  assert.equal(audio.checked, false);
  assert.equal(control(f, 'share-audio-text').textContent, f.i18n.t('screenShare.shareAppAudio'));
  assert.equal(f.picker.selectedSourceId, 'window:101:0');
  control(f, 'share-tab-screen').click();
  assert.equal(audio.checked, true, 'The initial system-audio choice is separate from app audio');
  assert.equal(control(f, 'share-audio-text').textContent, f.i18n.t('screenShare.shareAudio'));
  control(f, 'share-tab-window').click();
  assert.equal(audio.checked, false);
  chooseWindowMethod(f, 'game');
  await f.picker.loadSources(f.picker.modalEl);
  assert.equal(f.picker.selectedSourceId, 'window:101:0', 'Refresh preserves the same available source');
  assert.equal(f.picker.windowCaptureMethod, 'game');
  assert.equal(audio.checked, false);
  f.document.querySelector('[data-source-id="window:202:0"]').click();
  assert.equal(f.picker.windowCaptureMethod, 'window');
  audio.checked = true;
  change(audio);
  control(f, 'share-tab-screen').click();
  audio.checked = false;
  change(audio);
  control(f, 'share-tab-window').click();
  assert.equal(audio.checked, true);
  control(f, 'share-tab-screen').click();
  assert.equal(audio.checked, false);
  assert.equal(f.traces.length, 0);
});

for (const language of ['pt-BR', 'en']) {
  test(`explicit refresh discovers new windows and preserves only the same valid selection (${language})`, async t => {
    const f = fixture(language);
    t.after(() => f.close());
    await f.picker.open();
    chooseWindowMethod(f, 'game');
    f.settingsStore.qualityPreset = 'CUSTOM';
    const profile = { ...f.settingsStore.customProfile };
    const audio = control(f, 'chk-share-audio');
    audio.checked = false;
    change(audio);
    const aspect = control(f, 'chk-preserve-aspect-ratio');
    assert.equal(aspect.checked, true);
    assert.equal(aspect.getAttribute('role'), 'switch');
    assert.equal(aspect.getAttribute('aria-labelledby'), 'share-aspect-label');
    assert.equal(aspect.getAttribute('aria-describedby'), 'share-aspect-description');
    assert.ok(aspect.closest('.toggle-switch'));
    aspect.checked = false;
    const refresh = control(f, 'btn-refresh-sources');
    assert.equal(refresh.tagName, 'BUTTON');
    assert.equal(refresh.type, 'button');
    assert.equal(refresh.getAttribute('aria-label'), f.i18n.t('screenShare.refreshSourcesLabel'));
    assert.equal(refresh.getAttribute('aria-controls'), 'share-sources-panel');
    assert.ok(refresh.textContent.includes(f.i18n.t('screenShare.refreshSources')));
    assert.equal(refresh.disabled, false);
    refresh.focus();
    assert.equal(f.document.activeElement, refresh);
    const gate = deferred();
    const selected = f.picker.selectedSourceId;
    const window = f.source('window:303:0', 'window', 'Opened after the picker');
    f.controls.sources = () => gate.promise;
    refresh.click();
    refresh.click();
    refresh.dispatchEvent(new Event('click', { bubbles: true }));
    await flush();
    assert.equal(f.enumerations, 2, 'Repeated refresh clicks cannot overlap enumeration');
    assert.equal(refresh.disabled, true);
    assert.equal(refresh.dataset.loading, '1');
    assert.equal(refresh.getAttribute('aria-busy'), 'true');
    assert.equal(control(f, 'btn-share').disabled, true);
    assert.equal(control(f, 'btn-cancel').disabled, false);
    assert.equal(f.picker.selectedSourceId, selected, 'Loading does not discard a selection before checking it');
    gate.resolve([...f.sources, window]);
    await flush();
    assert.equal(refresh.disabled, false);
    assert.equal(refresh.getAttribute('aria-busy'), 'false');
    assert.ok(f.document.querySelector(`[data-source-id="${window.id}"]`));
    assert.equal(f.picker.activeTab, 'window');
    assert.equal(f.picker.selectedSourceId, selected);
    assert.equal(f.picker.windowCaptureMethod, 'game');
    assert.equal(control(f, 'share-method-game').getAttribute('aria-pressed'), 'true');
    assert.equal(f.document.querySelector(`[data-source-id="${selected}"]`).getAttribute('aria-pressed'), 'true');
    assert.equal(control(f, 'chk-preserve-aspect-ratio'), aspect);
    assert.equal(aspect.checked, false);
    assert.equal(audio.checked, false);
    assert.equal(f.settingsStore.qualityPreset, 'CUSTOM');
    assert.deepEqual(f.settingsStore.customProfile, profile);
    const replacement = f.source('window:404:0', 'window', f.sources[1].name);
    f.controls.sources = async () => [f.sources[0], f.sources[2], window, replacement];
    refresh.click();
    await flush();
    assert.equal(f.picker.selectedSourceId, null, 'The same title cannot replace the selected opaque ID');
    assert.equal(control(f, 'btn-share').disabled, true);
    assert.equal(control(f, 'share-window-methods').hidden, true);
    assert.ok(f.document.querySelectorAll('.source-item').every(card => card.getAttribute('aria-pressed') === 'false'));
    assert.equal(aspect.checked, false);
    assert.equal(audio.checked, false);
    assert.equal(f.saves, 0);
    assert.equal(f.traces.length, 0, 'Refreshing sources must not prepare or capture a window');
  });
}

test('refresh errors and overlapping generations keep choices but never enable stale source confirmation', async t => {
  const f = fixture();
  t.after(() => f.close());
  await f.picker.open();
  chooseWindowMethod(f, 'game');
  control(f, 'chk-preserve-aspect-ratio').checked = true;
  const selected = f.picker.selectedSourceId;
  const first = deferred(), latest = deferred();
  f.controls.sources = () => first.promise;
  const oldRequest = f.picker.loadSources(f.picker.modalEl);
  await flush();
  f.controls.sources = () => latest.promise;
  const currentRequest = f.picker.loadSources(f.picker.modalEl);
  await flush();
  first.resolve([f.source('window:999:0', 'window')]);
  await oldRequest;
  assert.equal(control(f, 'share-sources-panel').getAttribute('aria-busy'), 'true');
  assert.equal(control(f, 'btn-refresh-sources').disabled, true);
  assert.equal(f.document.querySelector('[data-source-id="window:999:0"]'), null);
  latest.reject(new Error('Expected refresh failure'));
  await currentRequest;
  assert.ok(control(f, 'share-sources-panel').querySelector('[role="alert"]'));
  assert.equal(control(f, 'btn-refresh-sources').disabled, false);
  assert.equal(control(f, 'btn-share').disabled, true);
  assert.equal(f.picker.selectedSourceId, selected);
  assert.equal(f.picker.windowCaptureMethod, 'game');
  assert.equal(control(f, 'chk-preserve-aspect-ratio').checked, true);
  assert.ok(f.warnings.some(value => value[0] === '[ScreenShare] Could not load capture sources'));
  f.controls.sources = async () => f.sources;
  control(f, 'share-sources-panel').querySelector('[data-loading-retry]').click();
  await flush();
  assert.equal(f.picker.selectedSourceId, selected);
  assert.equal(f.picker.windowCaptureMethod, 'game');
  assert.equal(control(f, 'btn-share').disabled, false);
  assert.equal(f.traces.length, 0);
});

test('closing a refreshing picker retires its listeners and rejects detached refresh attempts', async t => {
  const f = fixture();
  t.after(() => f.close());
  await f.picker.open();
  chooseWindowMethod(f, 'game');
  const oldRoot = f.picker.modalEl, refresh = control(f, 'btn-refresh-sources');
  const pending = deferred();
  f.controls.sources = () => pending.promise;
  refresh.click();
  await flush();
  control(f, 'btn-cancel').click();
  assert.equal(f.picker.modalEl, null);
  assert.ok([...refresh.listeners.values()].every(listeners => listeners.size === 0));
  f.controls.sources = async () => f.sources;
  await f.picker.open();
  const currentRoot = f.picker.modalEl, count = f.enumerations;
  refresh.dispatchEvent(new Event('click', { bubbles: true }));
  await f.picker.loadSources(oldRoot);
  pending.reject(new Error('Expected abandoned refresh'));
  await flush();
  assert.equal(f.picker.modalEl, currentRoot);
  assert.equal(f.enumerations, count);
  assert.equal(f.picker.selectedSourceId, null);
  assert.equal(f.picker.windowCaptureMethod, 'window');
  assert.equal(control(f, 'chk-preserve-aspect-ratio').checked, true);
  assert.equal(f.document.querySelector('[role="alert"]'), null);
  assert.equal(f.alerts.length, 0);
});

for (const kind of ['window', 'game', 'monitor']) {
  for (const preserveAspectRatio of [false, true]) {
    test(`${kind} sends per-share preserveAspectRatio=${preserveAspectRatio} and a new picker defaults to fit`, async t => {
      const f = fixture();
      t.after(() => f.close());
      await f.picker.open();
      const sourceId = kind === 'monitor' ? MONITOR_SOURCE_ID : 'window:101:0';
      if (kind === 'monitor') {
        control(f, 'share-tab-screen').click();
        f.document.querySelector(`[data-source-id="${sourceId}"]`).click();
      } else chooseWindowMethod(f, kind);
      const aspect = control(f, 'chk-preserve-aspect-ratio');
      assert.equal(aspect.checked, true);
      aspect.checked = preserveAspectRatio;
      const pending = deferred();
      f.controls.sources = () => pending.promise;
      control(f, 'btn-refresh-sources').click();
      await flush();
      pending.resolve(f.sources);
      await flush();
      assert.equal(f.picker.selectedSourceId, sourceId);
      assert.equal(aspect.checked, preserveAspectRatio);
      await f.picker.startSharing('replace');
      assert.deepEqual(nativeStarts(f), [['native-start', sourceId, true, kind, preserveAspectRatio]]);
      assert.equal(f.saves, 0, 'Aspect ratio is not a global preference');
      f.controls.sources = async () => f.sources;
      await f.picker.open();
      assert.equal(control(f, 'chk-preserve-aspect-ratio').checked, true);
      assert.equal(Object.hasOwn(f.settingsStore, 'preserveAspectRatio'), false);
    });
  }
}

for (const language of ['pt-BR', 'en']) {
  test(`monitor cards localize displayNumber without changing opaque IDs or metadata (${language})`, async t => {
    const f = fixture(language);
    t.after(() => f.close());
    const sources = ['a', 'b', 'c', 'd'].map((token, index) => Object.freeze({
      ...f.source(`native-monitor:${token.repeat(64)}`, 'screen', 'Generic PnP Monitor'),
      displayNumber: [3, 1, 4, 2][index],
      thumbnailDataUrl: index === 0 ? 'data:image/png;base64,synthetic' : '',
    }));
    f.controls.sources = async () => sources;
    await f.picker.open();
    control(f, 'share-tab-screen').click();
    const cards = f.document.querySelectorAll('.source-item');
    assert.equal(cards.length, 4);
    for (const [index, card] of cards.entries()) {
      const source = sources[index];
      const label = `${language === 'pt-BR' ? 'Tela' : 'Screen'} ${source.displayNumber}`;
      assert.equal(card.dataset.sourceId, source.id);
      assert.equal(card.getAttribute('aria-label'), label);
      assert.equal(card.querySelector('.source-name').title, label);
      assert.ok(card.querySelector('.source-name').textContent.includes(label));
      assert.equal(card.textContent.includes(source.name), false, 'Raw monitor metadata is not a disambiguated display label');
      if (source.thumbnailDataUrl) assert.equal(card.querySelector('img.source-thumbnail').getAttribute('alt'), label);
      else assert.ok(card.textContent.includes(f.i18n.t('screenShare.previewUnavailable')));
      key(card, 'Enter');
      assert.equal(f.picker.selectedSourceId, source.id);
      assert.equal(card.getAttribute('aria-pressed'), 'true');
      assert.equal(cards.filter(item => item.getAttribute('aria-pressed') === 'true').length, 1);
      assert.equal(source.name, 'Generic PnP Monitor');
    }
    assert.equal(new Set(cards.map(card => card.querySelector('.source-name').title)).size, 4);
    assert.equal(control(f, 'share-window-methods').hidden, true);
    assert.equal(f.traces.length, 0, 'UI enumeration must not create capture thumbnails or probe hardware');
    key(cards[0], ' ');
    await f.picker.startSharing('replace');
    assert.deepEqual(nativeStarts(f), [['native-start', sources[0].id, true, 'monitor', true]]);
  });

  test(`unnumbered monitors and application windows retain escaped source names (${language})`, async t => {
    const f = fixture(language);
    t.after(() => f.close());
    f.sources[0].name = 'Legacy <monitor> & "name"';
    f.sources[1].name = 'Application <window> & "name"';
    f.sources[1].displayNumber = 4;
    for (const source of f.sources.slice(0, 2)) source.thumbnailDataUrl = 'data:image/png;base64,synthetic';
    await f.picker.open();
    for (const source of [f.sources[1], f.sources[0]]) {
      control(f, `share-tab-${source.type}`).click();
      const card = f.document.querySelector(`[data-source-id="${source.id}"]`);
      assert.ok(card);
      assert.equal(card.getAttribute('aria-label'), source.name);
      assert.equal(card.querySelector('.source-name').title, source.name);
      assert.ok(card.querySelector('.source-name').textContent.includes(source.name));
      assert.equal(card.querySelector('img.source-thumbnail').getAttribute('alt'), source.name);
      assert.equal(card.querySelector('monitor'), null);
      assert.equal(card.querySelector('window'), null);
      key(card, 'Enter');
      assert.equal(f.picker.selectedSourceId, source.id);
      assert.equal(card.getAttribute('aria-pressed'), 'true');
    }
    assert.equal(f.traces.length, 0);
  });
}

test('audio availability and reservation cannot silently capture another mix or a second source', async t => {
  const f = fixture();
  t.after(() => f.close());
  f.capabilities.captureAudio = false;
  await f.picker.open();
  f.document.querySelector('.source-item').click();
  assert.equal(control(f, 'btn-share').disabled, true);
  assert.equal(control(f, 'share-capture-info').textContent, f.i18n.t('screenShare.nativeAudioUnavailable'));
  const audio = control(f, 'chk-share-audio');
  audio.checked = false;
  change(audio);
  assert.equal(control(f, 'btn-share').disabled, false);
  f.capabilities.captureAudio = true;
  f.voiceStore.screenAudioShareIds = ['other-audio-share'];
  await f.picker.open();
  assert.equal(control(f, 'chk-share-audio').disabled, true);
  assert.equal(control(f, 'chk-share-audio').checked, false);
  assert.equal(control(f, 'share-audio-text').textContent, f.i18n.t('screenShare.audioAlreadySharing'));
  f.voiceStore.screenAudioShareIds = [];
  await f.picker.open();
  f.document.querySelector('.source-item').click();
  f.voiceStore.screenAudioShareIds = ['other-audio-share'];
  await f.picker.startSharing('replace');
  assert.equal(nativeStarts(f).length, 0);
  assert.equal(toastText(f), f.i18n.t('screenShare.audioTakenToast'), 'Audio held outside any share is explained in a toast');
  assert.equal(control(f, 'btn-share').disabled, true);
});

test('async capture locks the selected method; cancelling retires a late result without touching a newer picker', async t => {
  const f = fixture();
  t.after(() => f.close());
  Object.assign(f.capabilities, { capture: false, backend: null, requiresSelectionProbe: true });
  const gate = deferred();
  let wanted;
  f.controls.start = request => { wanted = request.isWanted; return gate.promise; };
  await f.picker.open();
  chooseWindowMethod(f, 'game');
  const oldRoot = f.picker.modalEl;
  const oldTab = control(f, 'share-tab-screen');
  const oldMethod = control(f, 'share-method-game');
  const pending = f.picker.startSharing('replace');
  await flush();
  assert.equal(f.picker.isStarting, true);
  assert.equal(control(f, 'btn-share').dataset.loading, '1', 'Actual capture preparation still has a loading indicator');
  assert.equal(control(f, 'share-capture-info').hidden, true);
  assert.equal(control(f, 'chk-share-audio').disabled, true);
  assert.equal(control(f, 'chk-preserve-aspect-ratio').disabled, true);
  assert.equal(control(f, 'btn-refresh-sources').disabled, true);
  assert.ok(f.document.querySelectorAll('[role="tab"]').every(tab => tab.disabled));
  assert.ok(f.document.querySelectorAll('.share-capture-methods button').every(button => button.disabled));
  f.picker.selectTab('screen');
  f.picker.selectWindowCaptureMethod('window');
  assert.equal(f.picker.activeTab, 'window');
  assert.equal(f.picker.windowCaptureMethod, 'game');
  assert.equal(f.picker.selectSource('window:202:0'), false);
  await f.picker.startSharing('replace');
  assert.equal(nativeStarts(f).length, 1);
  f.picker.close();
  assert.equal(wanted(), false);
  assert.ok([...oldRoot.listeners.values()].every(listeners => listeners.size === 0));
  assert.ok([...oldTab.listeners.values()].every(listeners => listeners.size === 0));
  assert.ok([...oldMethod.listeners.values()].every(listeners => listeners.size === 0));
  await f.picker.open();
  const current = f.picker.modalEl;
  oldTab.dispatchEvent(new Event('click'));
  oldMethod.dispatchEvent(new Event('click'));
  assert.equal(f.picker.activeTab, 'window', 'Detached tabs cannot mutate a reopened picker');
  assert.equal(f.picker.windowCaptureMethod, 'window', 'Detached method cards cannot select a hook in a reopened picker');
  const late = f.createStream('window:101:0');
  gate.resolve(late);
  await pending;
  assert.equal(f.streams.has(late.id), false);
  assert.equal(f.picker.modalEl, current);
  assert.equal(f.picker.isStarting, false);
  assert.equal(f.voiceStore.screenShareIds.length, 0);
  assert.equal(f.alerts.length, 0);
});

test('capability/source generations, retries and close cleanup ignore late results', async t => {
  const f = fixture();
  t.after(() => f.close());
  const capability = deferred();
  f.controls.capabilities = () => capability.promise;
  const abandoned = f.picker.open();
  assert.equal(control(f, 'share-sources-panel').getAttribute('aria-busy'), 'true');
  assert.ok(control(f, 'share-sources-panel').querySelector('.loading-skeleton'));
  assert.ok(f.document.querySelectorAll('[role="tab"]').every(tab => tab.disabled));
  f.picker.close();
  capability.resolve(f.capabilities);
  await abandoned;
  assert.equal(f.enumerations, 0);
  const oldSources = deferred();
  f.controls.capabilities = async () => f.capabilities;
  f.controls.sources = () => oldSources.promise;
  const oldOpening = f.picker.open();
  await flush();
  f.picker.close();
  const currentSources = deferred();
  f.controls.sources = () => currentSources.promise;
  const currentOpening = f.picker.open();
  await flush();
  control(f, 'share-tab-screen').click();
  control(f, 'share-tab-window').click();
  control(f, 'share-method-game').click();
  const panel = control(f, 'share-sources-panel');
  oldSources.resolve([f.source('window:999:0', 'window')]);
  await oldOpening;
  assert.ok(panel.querySelector('.loading-skeleton'));
  assert.equal(panel.querySelector('[data-source-id="window:999:0"]'), null);
  currentSources.resolve(f.sources);
  await currentOpening;
  assert.equal(f.picker.activeTab, 'window', 'The source type selected while enumerating is preserved');
  assert.equal(f.picker.windowCaptureMethod, 'window', 'No hook can be selected before its window exists');
  assert.equal(panel.getAttribute('aria-busy'), 'false');
  f.controls.sources = async () => { throw new Error('Enumeration failed'); };
  await f.picker.loadSources(f.picker.modalEl);
  assert.ok(panel.querySelector('[role="alert"]'));
  assert.equal(control(f, 'btn-share').disabled, true);
  f.controls.sources = async () => f.sources;
  panel.querySelector('[data-loading-retry]').click();
  await flush();
  assert.equal(control(f, 'share-sources-panel'), panel);
  assert.equal(panel.querySelectorAll('.source-item').length, 2);
  assert.equal(f.picker.selectedSourceId, null);
  f.picker.close();
  assert.equal(f.picker.nativeCapabilities, null);
  assert.equal('sources' in f.picker.sourceState, false);
  assert.equal(f.picker.shell, null);
});

test('a denied macOS screen-recording grant surfaces the error state without enumerating sources', async t => {
  const f = fixture();
  t.after(() => f.close());
  await f.picker.open();
  const panel = control(f, 'share-sources-panel');
  const enumeratedBefore = f.enumerations;
  f.controls.screenPermission = async () => false;
  await f.picker.loadSources(f.picker.modalEl);
  assert.equal(f.picker.sourceState.status, 'error');
  assert.ok(panel.querySelector('[role="alert"]'), 'A denied permission must present the load error state');
  assert.equal(f.enumerations, enumeratedBefore, 'Enumeration must be skipped while the grant is missing');
  f.controls.screenPermission = async () => true;
  panel.querySelector('[data-loading-retry]').click();
  await flush();
  assert.ok(f.permissionChecks >= 2, 'Retrying must re-request the permission');
  assert.equal(f.picker.sourceState.status, 'ready');
  assert.equal(f.enumerations, enumeratedBefore + 1, 'A granted retry enumerates exactly once');
});

test('unavailable profile and application-wide Mac audio confirmation stay fail-closed', async t => {
  const f = fixture();
  t.after(() => f.close());
  await f.picker.open();
  f.document.querySelector('.source-item').click();
  f.settingsStore.qualityPreset = 'CUSTOM';
  f.settingsStore.customProfile.screenFps = 241;
  await f.picker.startSharing('replace');
  assert.equal(nativeStarts(f).length, 0);
  f.settingsStore.qualityPreset = 'NORMAL';
  f.api.platform = 'darwin';
  f.controls.confirm = false;
  const alertsBefore = f.alerts.length;
  await f.picker.startSharing('replace');
  assert.equal(f.alerts.length, alertsBefore);
  assert.equal(nativeStarts(f).length, 0);
  assert.equal(f.traces.some(value => value[0] === 'prepare-window'), false);
  assert.equal(control(f, 'share-audio-text').textContent, f.i18n.t('screenShare.shareAppAudio'));
});

test('macOS offers native reception and only its supported window capture method', async t => {
  const f = fixture();
  t.after(() => f.close());
  f.api.platform = 'darwin';
  await f.picker.open();
  f.document.querySelector('.source-item').click();
  assert.ok(f.document.querySelector('#share-method-window'));
  assert.equal(f.document.querySelector('#share-method-game'), null);
  assert.equal(control(f, 'share-audio-text').textContent, f.i18n.t('screenShare.shareAppAudio'));
  f.picker.close();
  const root = f.mountQuality();
  assert.equal(root.querySelector('#screen-receiver-native').disabled, false);
  assert.equal(f.settingsStore.getScreenShareReceiver(), 'native');
});
test('screen codec selection saves only verified choices and offers no camera-only codecs', async t => {
  const f = fixture();
  t.after(() => f.close());
  f.settingsStore.screenEncodingStrategy = 'manual';
  const root = f.mountQuality();
  const codec = root.querySelector('#select-video-codec');
  await flush();
  assert.equal(f.saves, 0);
  assert.equal(codec.value, 'h264');
  assert.equal(codec.querySelector('option[value="vp8"]'), null);
  assert.equal(codec.querySelector('option[value="vp9"]'), null);
  codec.value = 'av1';
  change(codec);
  assert.equal(f.saves, 0, 'An unverified selection must not be saved.');
  await flush();
  assert.equal(f.saves, 1);
  assert.equal(codec.value, 'av1');
  assert.equal(f.settingsStore.preferredScreenCodec, 'av1');
  codec.value = 'auto';
  change(codec);
  assert.equal(f.saves, 1);
  codec.value = 'h264';
  change(codec);
  await flush();
  assert.equal(f.settingsStore.preferredScreenCodec, 'h264');
  assert.equal(f.saves, 2);
  assert.equal(codec.querySelector('option[value="auto"]'), null);
  const placeholder = codec.querySelector('option[value=""]');
  assert.ok(placeholder === null || (placeholder.disabled && placeholder.hidden), 'An empty codec value must never be selectable.');
});

test('a late codec error cannot open a dialog after quality settings cleanup', async t => {
  const f = fixture();
  t.after(() => f.close());
  const gate = deferred();
  f.controls.encoding = () => gate.promise;
  f.settingsStore.screenEncodingStrategy = 'manual';
  f.mountQuality();
  const codec = control(f, 'select-video-codec');
  codec.value = 'av1';
  change(codec);
  assert.equal(f.saves, 0, 'Closing an unverified edit must not save it.');
  f.quality.cleanup();
  gate.reject(new Error('Obsolete codec operation'));
  await flush();
  assert.equal(f.alerts.length, 0);
});

test('the local OBS guide contains only the 14 sourced limitations, searchable by aliases without compatibility verdicts', t => {
  const f = fixture();
  t.after(() => f.close());
  const { GAME_CAPTURE_GUIDANCE: entries, GAME_CAPTURE_GUIDE_SOURCE, searchGameCaptureGuidance: search } = f.load('views/GameCaptureGuideModal');
  assert.equal(GAME_CAPTURE_GUIDE_SOURCE, 'https://obsproject.com/kb/game-capture-troubleshooting');
  assert.equal(entries.length, 14);
  assert.equal(new Set(entries.map(entry => entry.id)).size, 14);
  assert.deepEqual([...entries].filter(entry => entry.advice === 'normal').map(entry => entry.id).sort(),
    ['cs2', 'destiny2', 'gta-san-andreas', 'roblox', 'samp']);
  assert.deepEqual([...entries].filter(entry => entry.advice === 'permissions').map(entry => entry.id).sort(),
    ['call-of-duty', 'genshin-impact', 'honkai-star-rail', 'valorant', 'zenless-zone-zero']);
  assert.deepEqual([...entries].filter(entry => entry.advice === 'multiGpu').map(entry => entry.id).sort(),
    ['minecraft-java', 'osu']);
  assert.equal(entries.find(entry => entry.id === 'fortnite').advice, 'dx12');
  assert.equal(entries.find(entry => entry.id === 'league-of-legends').advice, 'separateWindow');
  assert.ok(entries.every(entry => !Object.hasOwn(entry, 'compatible') && !Object.hasOwn(entry, 'executable')));
  for (const [query, expected] of [
    ['CS2', 'cs2'], ['cs 2', 'cs2'], ['counter strike', 'cs2'], ['Counter-Strike 2', 'cs2'],
    ['GTA San Andreas', 'gta-san-andreas'], ['GTA SA', 'gta-san-andreas'],
    ['SA-MP', 'samp'], ['samp', 'samp'], ['LoL', 'league-of-legends'],
    ['Minecraft Java', 'minecraft-java'], ['Mínecraft: JÁVA Edition', 'minecraft-java'],
    ['  OSU!  ', 'osu'], ['Valorant', 'valorant'], ['honkai star rail', 'honkai-star-rail'],
  ]) assert.deepEqual([...search(query)].map(entry => entry.id), [expected], query);
  assert.deepEqual([...search('San Andreas')].map(entry => entry.id), ['gta-san-andreas', 'samp']);
  assert.equal(search(' \t ').length, 14);
  for (const query of ['TLOU2', 'The Last of Us Part II', 'Minecraft Bedrock', 'CSGO', 'GTA V', '!!!', '不存在']) {
    assert.equal(search(query).length, 0, `${query} has no catalogued information, not an incompatibility verdict`);
  }
});

for (const language of ['pt-BR', 'en']) {
  test(`the guide is an independent searchable modal that restores focus and selection without starting capture (${language})`, async t => {
    const f = fixture(language);
    t.after(() => f.close());
    Object.assign(f.capabilities, { capture: false, backend: null, requiresSelectionProbe: true });
    f.sources[1].name = 'Counter-Strike 2';
    await f.picker.open();
    const opener = control(f, 'btn-game-capture-guide');
    const picker = f.picker.modalEl;
    assert.equal(opener.getAttribute('aria-haspopup'), 'dialog');
    assert.equal(opener.getAttribute('aria-expanded'), 'false');
    assert.ok(opener.textContent.includes(f.i18n.t('screenShare.gameGuideButton')));
    opener.click();
    assert.ok(f.document.querySelector('#game-capture-guide'), 'The guide is available before selecting a source');
    control(f, 'game-capture-guide-close').click();
    assert.equal(f.document.activeElement, opener);
    chooseWindowMethod(f, 'game');
    const selectedCard = f.document.querySelector('[data-source-id="window:101:0"]');
    control(f, 'chk-share-audio').checked = false;
    change(control(f, 'chk-share-audio'));
    control(f, 'chk-preserve-aspect-ratio').checked = true;
    const quality = JSON.stringify([f.settingsStore.qualityPreset, f.settingsStore.customProfile]);
    const enumerations = f.enumerations;
    opener.click();
    const guide = control(f, 'game-capture-guide').closest('.modal-backdrop');
    const search = control(f, 'game-capture-guide-search');
    const close = control(f, 'game-capture-guide-close');
    const first = guide.querySelector('[data-modal-close]');
    assert.equal(f.document.querySelectorAll('.modal-backdrop').length, 2);
    assert.equal(control(f, 'game-capture-guide').getAttribute('role'), 'dialog');
    assert.equal(control(f, 'game-capture-guide').getAttribute('aria-describedby'), 'game-capture-guide-intro');
    const intro = control(f, 'game-capture-guide-intro').textContent;
    assert.equal(intro, f.i18n.t('screenShare.gameGuideIntro'));
    assert.match(intro, language === 'pt-BR' ? /^Para jogos, prefira Captura de jogo\./ : /^For games, try Game Capture first\./);
    assert.ok(intro.includes('OBS'), 'Known limitations must be attributed to OBS rather than Monky game certification');
    for (const key of ['screenShare.gameGuideUseNormal', 'screenShare.gameGuideAttention']) {
      assert.ok(intro.includes(f.i18n.t(key)), 'The recommendation must explain both exception groups shown in the guide');
    }
    assert.equal(picker.inert, true);
    assert.equal(opener.getAttribute('aria-expanded'), 'true');
    assert.equal(f.document.activeElement, search);
    assert.equal(guide.querySelectorAll('[data-game-guide-entry]').length, 14);
    assert.equal(guide.querySelectorAll('[data-game-guide-group="normal"] [data-game-guide-entry]').length, 5);
    assert.equal(guide.querySelectorAll('[data-game-guide-group="attention"] [data-game-guide-entry]').length, 9);
    await f.picker.startSharing('replace');
    assert.equal(nativeStarts(f).length, 0, 'The parent cannot confirm capture while the guide is open');
    search.value = 'gta sa';
    search.dispatchEvent(new Event('input'));
    assert.equal(guide.querySelector('[data-game-guide-entry]').dataset.gameGuideEntry, 'gta-san-andreas');
    assert.equal(control(f, 'game-capture-guide-count').textContent, f.i18n.t('screenShare.gameGuideResultsCount', { count: 1 }));
    search.value = 'TLOU2 <img src=x onerror=bad()>';
    search.dispatchEvent(new Event('input'));
    assert.equal(guide.querySelectorAll('[data-game-guide-entry]').length, 0);
    const noResults = guide.querySelector('.game-capture-guide-empty').textContent;
    assert.equal(noResults, f.i18n.t('screenShare.gameGuideNoResults'));
    assert.match(noResults, language === 'pt-BR' ? /Tente Captura de jogo primeiro/ : /Try Game Capture first/);
    assert.equal(guide.querySelector('img'), null);
    assert.equal(f.document.activeElement, search);
    key(search, 'Enter');
    assert.equal(nativeStarts(f).length, 0, 'Searching or pressing Enter must not confirm the underlying picker');
    close.focus();
    assert.equal(key(close, 'Tab').defaultPrevented, true);
    assert.equal(f.document.activeElement, first);
    assert.equal(key(first, 'Tab', { shiftKey: true }).defaultPrevented, true);
    assert.equal(f.document.activeElement, close);
    search.focus();
    assert.equal(key(search, 'Escape').defaultPrevented, true);
    assert.equal(f.picker.modalEl, picker);
    assert.equal(picker.inert, false);
    assert.equal(opener.getAttribute('aria-expanded'), 'false');
    assert.equal(opener.getAttribute('aria-controls'), null);
    assert.equal(f.document.activeElement, opener);
    assert.equal(f.picker.selectedSourceId, 'window:101:0');
    assert.equal(f.picker.windowCaptureMethod, 'game', 'Advisory entries are not a whitelist and cannot change the chosen method');
    assert.equal(f.document.querySelector('[data-source-id="window:101:0"]'), selectedCard);
    assert.equal(control(f, 'chk-share-audio').checked, false);
    assert.equal(control(f, 'chk-preserve-aspect-ratio').checked, true);
    assert.equal(JSON.stringify([f.settingsStore.qualityPreset, f.settingsStore.customProfile]), quality);
    assert.equal(f.enumerations, enumerations);
    assert.equal(f.traces.length, 0, 'No probe, capture, external navigation or transport work runs while browsing');
    assert.equal(f.capabilities.capture, false);
    assert.ok([...guide.listeners.values(), ...search.listeners.values(), ...close.listeners.values()].every(listeners => listeners.size === 0));
    opener.click();
    const nextGuide = control(f, 'game-capture-guide');
    assert.equal(control(f, 'game-capture-guide-search').value, '');
    search.value = 'CS2';
    search.dispatchEvent(new Event('input'));
    close.click();
    assert.equal(nextGuide.querySelectorAll('[data-game-guide-entry]').length, 14, 'Detached controls cannot search or close a new guide');
    f.picker.close();
    assert.equal(nextGuide.isConnected, false);
    assert.equal(f.document.querySelectorAll('.modal-backdrop').length, 0, 'Closing the picker must dispose its child guide');
    opener.click();
    assert.equal(f.document.querySelector('#game-capture-guide'), null, 'A detached opener cannot reopen a guide');
  });
}

test('the guide uses only the fixed official link through the existing bridge and exposes failures without stale updates', async t => {
  const f = fixture();
  t.after(() => f.close());
  await f.picker.open();
  const opener = control(f, 'btn-game-capture-guide');
  opener.click();
  const source = control(f, 'game-capture-guide-source');
  const url = 'https://obsproject.com/kb/game-capture-troubleshooting';
  assert.equal(source.getAttribute('href'), url);
  assert.ok(source.textContent.includes('obsproject.com'));
  source.setAttribute('href', 'javascript:bad()');
  const click = new Event('click', { bubbles: true, cancelable: true });
  source.dispatchEvent(click);
  await flush();
  assert.equal(click.defaultPrevented, true);
  assert.deepEqual(f.traces, [['open-external', url]], 'Navigation must use the trusted constant, not altered DOM data');
  const alert = () => f.document.querySelector('.chat-copy-toast[role="alert"] .chat-copy-toast-label');
  f.controls.openExternal = async () => ({ success: false });
  source.click();
  await flush();
  assert.equal(alert()?.textContent, f.i18n.t('screenShare.gameGuideSourceError'), 'A refused navigation is explained in the alert toast');
  assert.equal(f.document.querySelector('#game-capture-guide-link-error'), null, 'No error is left in the guide layout');
  f.document.querySelector('.chat-copy-toast-close').click();
  const gate = deferred();
  f.controls.openExternal = () => gate.promise;
  source.click();
  const calls = f.traces.length;
  assert.equal(source.getAttribute('aria-busy'), 'true');
  source.click();
  assert.equal(f.traces.length, calls, 'Repeated activation must not duplicate an in-flight external opening');
  control(f, 'game-capture-guide-close').click();
  opener.click();
  gate.reject(new Error('Expected delayed navigation failure'));
  await flush();
  assert.equal(control(f, 'game-capture-guide-source').getAttribute('aria-busy'), null,
    'A closed guide\'s pending navigation does not mark its replacement busy');
  f.document.querySelector('.chat-copy-toast-close')?.click();
  delete f.api.openExternal;
  control(f, 'game-capture-guide-source').click();
  await flush();
  assert.equal(alert()?.textContent, f.i18n.t('screenShare.gameGuideSourceError'),
    'A missing safe bridge is an explicit error, not window.open fallback');
  assert.equal(f.traces.length, calls);
  assert.equal(nativeStarts(f).length, 0);
});

test('the guide remains device-free during enumeration without selecting an unsupported tab or source', async t => {
  const f = fixture();
  t.after(() => f.close());
  const gate = deferred();
  f.controls.capabilities = () => gate.promise;
  const opening = f.picker.open();
  control(f, 'btn-game-capture-guide').click();
  assert.equal(f.document.querySelectorAll('[data-game-guide-entry]').length, 14);
  Object.assign(f.capabilities, { captureKinds: ['monitor'] });
  gate.resolve(f.capabilities);
  await opening;
  assert.equal(f.picker.activeTab, 'window');
  assert.equal(control(f, 'share-tab-window').disabled, true);
  assert.equal(control(f, 'share-tab-screen').disabled, false);
  control(f, 'game-capture-guide-close').click();
  assert.equal(f.document.activeElement, control(f, 'btn-game-capture-guide'));
  control(f, 'share-tab-screen').click();
  assert.equal(control(f, 'btn-game-capture-guide').hidden, true);
  control(f, 'btn-game-capture-guide').click();
  assert.equal(f.document.querySelector('#game-capture-guide'), null, 'An inactive source tab cannot reopen its hidden guide');
  assert.equal(f.picker.selectedSourceId, null);
  assert.equal(control(f, 'btn-share').disabled, true);
  assert.equal(f.traces.length, 0);
});

test('a source removed by an in-flight refresh stays unselected when its guide closes', async t => {
  const f = fixture();
  t.after(() => f.close());
  await f.picker.open();
  chooseWindowMethod(f, 'game');
  control(f, 'chk-preserve-aspect-ratio').checked = true;
  const gate = deferred();
  f.controls.sources = () => gate.promise;
  control(f, 'btn-refresh-sources').focus();
  const refreshing = f.picker.loadSources(f.picker.modalEl);
  control(f, 'btn-game-capture-guide').click();
  const search = control(f, 'game-capture-guide-search');
  gate.resolve(f.sources.filter(source => source.id !== 'window:101:0'));
  await refreshing;
  assert.equal(f.document.activeElement, search, 'Completing the parent refresh cannot steal focus from the guide');
  assert.equal(f.picker.selectedSourceId, null);
  assert.equal(control(f, 'btn-share').disabled, true);
  control(f, 'game-capture-guide-close').click();
  assert.equal(f.picker.selectedSourceId, null, 'Closing help cannot resurrect or replace a vanished source');
  assert.equal(control(f, 'btn-share').disabled, true);
  assert.equal(control(f, 'chk-preserve-aspect-ratio').checked, true);
  assert.equal(f.document.activeElement, control(f, 'btn-game-capture-guide'));
  assert.equal(f.traces.length, 0);
});

test('new capture/codec/preview copy has matching translations and placeholders', t => {
  const f = fixture();
  t.after(() => f.close());
  const en = f.load('i18n/locales/en').en;
  const pt = f.load('i18n/locales/pt-BR').ptBR;
  const relevant = key => key.startsWith('screenShare.') || key.startsWith('settings.codec')
    || key.startsWith('settings.screenPreview') || key.startsWith('settings.screenEncoding')
    || key.startsWith('settings.videoCodec') || key.startsWith('stage.captureMode');
  assert.deepEqual(Object.keys(en).filter(relevant).sort(), Object.keys(pt).filter(relevant).sort());
  for (const key of Object.keys(en).filter(relevant)) {
    assert.deepEqual((en[key].match(/\{\w+\}/g) ?? []).sort(), (pt[key].match(/\{\w+\}/g) ?? []).sort(), key);
  }
  assert.ok(!en['screenShare.nativeBackend'].includes('starts when someone watches'));
  assert.ok(!pt['screenShare.nativeBackend'].includes('começa quando alguém assiste'));
  assert.ok(!en['screenShare.platformSoon'].includes('AMD'));
  assert.ok(!pt['screenShare.platformSoon'].includes('AMD'));
  assert.ok(!en['settings.videoCodecDesc'].includes('VP9'));
  assert.ok(!pt['settings.videoCodecDesc'].includes('VP9'));
  for (const locale of [en, pt]) {
    for (const key of Object.keys(locale).filter(key => key.startsWith('screenShare.'))) {
      assert.doesNotMatch(locale[key], /\bWGC\b|\bhook\b/i, key);
    }
    assert.equal(Object.hasOwn(locale, 'stage.captureModeUnconfirmed'), false);
  }
});

for (const language of ['en', 'pt-BR']) {
  test(`Automatic resolves unavailable hardware to read-only Software without changing saved preferences (${language})`, async t => {
    const f = fixture(language);
    t.after(() => f.close());
    const gate = deferred();
    let probes = 0;
    f.controls.encoding = async () => { probes++; return gate.promise; };
    f.mountQuality();
    const hardware = control(f, 'screen-encoding-hardware');
    const software = control(f, 'screen-encoding-software');
    const status = control(f, 'screen-encoding-status');
    assert.equal(status.getAttribute('aria-busy'), 'true');
    assert.equal(hardware.getAttribute('aria-pressed'), 'false');
    assert.equal(hardware.disabled, true);
    gate.resolve({ selection: { mode: 'software', codec: 'h264', encoder: 'obs_x264' },
      hardware: { available: false, reason: 'Unsupported test adapter/profile' }, fallback: true });
    await flush();
    assert.equal(hardware.hidden, false);
    assert.equal(hardware.disabled, true);
    assert.equal(hardware.getAttribute('aria-pressed'), 'false');
    assert.equal(software.getAttribute('aria-pressed'), 'true');
    assert.equal(f.settingsStore.screenEncodingMode, 'hardware');
    assert.equal(f.settingsStore.screenEncodingStrategy, 'automatic');
    assert.equal(software.disabled, true);
    assert.equal(control(f, 'select-video-codec').disabled, true);
    assert.equal(control(f, 'select-video-codec').value, 'h264');
    assert.equal(f.saves, 0);
    assert.doesNotMatch(status.textContent, /Unsupported test adapter\/profile/);
    assert.equal(status.textContent, f.i18n.t('settings.screenEncodingHardwareUnavailable'));
    assert.equal(status.getAttribute('aria-busy'), 'false');
    hardware.click();
    await flush();
    assert.equal(probes, 1, 'Rendering and clicking a disabled card cannot spawn probes.');
  });

  test(`encoding cards support keyboard selection and preserve explicit software (${language})`, async t => {
    const f = fixture(language);
    t.after(() => f.close());
    f.settingsStore.screenEncodingMode = 'software';
    f.settingsStore.screenEncodingStrategy = 'manual';
    f.mountQuality();
    await flush();
    const hardware = control(f, 'screen-encoding-hardware');
    const software = control(f, 'screen-encoding-software');
    assert.equal(software.getAttribute('aria-pressed'), 'true');
    assert.equal(f.saves, 0, 'Hardware availability never replaces explicit Software.');
    assert.equal(key(software, 'ArrowLeft').defaultPrevented, true);
    await flush();
    assert.equal(f.document.activeElement, hardware);
    assert.equal(f.settingsStore.screenEncodingMode, 'hardware');
    assert.equal(hardware.getAttribute('aria-pressed'), 'true');
    assert.equal(key(hardware, 'End').defaultPrevented, true);
    await flush();
    assert.equal(f.settingsStore.screenEncodingMode, 'software');
    const saved = f.saves;
    f.quality.cleanup();
    key(hardware, 'Enter');
    assert.equal(f.saves, saved, 'Cleanup removes keyboard listeners.');
  });
}

test('encoder runtime errors remain visible and closing discovery prevents late preference mutation', async t => {
  const f = fixture();
  t.after(() => f.close());
  f.controls.encoding = async () => { throw new Error('Driver verification failed'); };
  f.mountQuality();
  await flush();
  assert.equal(f.settingsStore.screenEncodingMode, 'hardware');
  assert.equal(f.saves, 0);
  assert.equal(control(f, 'screen-encoding-status').textContent, f.i18n.t('settings.screenEncodingProbeFailed'));
  const gate = deferred();
  f.controls.encoding = () => gate.promise;
  control(f, 'screen-encoding-manual').click();
  f.quality.cleanup();
  const saves = f.saves;
  gate.resolve({ selection: { mode: 'software', codec: 'h264', encoder: 'obs_x264' },
    hardware: { available: false, reason: 'Unsupported' }, fallback: true });
  await flush();
  assert.equal(f.saves, saves);
});

test('encoder discovery follows screen codec and profile changes but ignores unrelated settings and renders', async t => {
  const f = fixture();
  t.after(() => f.close());
  const probes = [];
  const original = f.controls.encoding;
  f.controls.encoding = async input => { probes.push(input); return original(input); };
  const root = f.mountQuality();
  await flush();
  assert.equal(probes.length, 1);
  f.settingsStore.screenSharePreviewPauseWhenUnfocused = false;
  f.settingsStore.save();
  f.quality.renderHtml();
  await flush();
  assert.equal(probes.length, 1);
  control(f, 'screen-encoding-manual').click();
  await flush();
  assert.equal(probes.length, 5, 'Manual prechecks each exact mode/codec without saving alternatives.');
  const codec = root.querySelector('#select-video-codec');
  codec.value = 'av1';
  change(codec);
  await flush();
  assert.equal(probes.length, 6);
  assert.equal(probes[5].codec, 'av1');
  const preset = root.querySelector('#select-preset');
  preset.value = 'HIGH';
  change(preset);
  await flush();
  assert.equal(probes.length, 10);
  assert.notDeepEqual(probes[6].video, probes[5].video);
  f.quality.cleanup();
  f.settingsStore.preferredScreenCodec = 'h264';
  f.settingsStore.save();
  await flush();
  assert.equal(probes.length, 10, 'The settings subscription is removed with its view.');
});

for (const codec of ['h264', 'av1']) {
  test(`Automatic displays resolved Hardware ${codec} and ignores synthetic edits of read-only controls`, async t => {
    const f = fixture();
    t.after(() => f.close());
    f.controls.encoding = async () => ({ selection: { mode: 'hardware', codec, encoder: codec === 'av1' ? 'av1_texture_amf' : 'h264_texture_amf' },
      hardware: { available: true, reason: null }, fallback: false });
    f.mountQuality();
    await flush();
    const field = control(f, 'select-video-codec');
    assert.equal(field.value, codec);
    assert.equal(field.disabled, true);
    assert.equal(control(f, 'screen-encoding-hardware').getAttribute('aria-pressed'), 'true');
    control(f, 'screen-encoding-software').click();
    field.value = codec === 'av1' ? 'h264' : 'av1';
    change(field);
    assert.equal(field.value, codec);
    assert.equal(f.saves, 0);
  });
}

test('the codec field says Loading while Automatic resolves and Unavailable without a codec, never blank', async t => {
  const f = fixture();
  t.after(() => f.close());
  const check = deferred();
  f.controls.encoding = () => check.promise;
  f.mountQuality();
  await flush();
  const field = control(f, 'select-video-codec');
  assert.equal(field.value, '');
  assert.equal(field.querySelector('#screen-codec-placeholder').textContent, f.i18n.t('common.loading'));
  check.resolve({ selection: null, hardware: { available: false, reason: 'No encoder' }, fallback: false, reason: 'No encoder' });
  await flush();
  assert.equal(field.value, '');
  assert.equal(field.querySelector('#screen-codec-placeholder').textContent, f.i18n.t('screenShare.unavailable'));
  assert.deepEqual([...field.querySelectorAll('option')].filter(option => !option.hidden).map(option => option.value), ['h264', 'av1'],
    'The placeholder is never offered as a choice.');
});

test('An old unsupported Manual combination is disabled without saving it again; Automatic rediscovers hardware', async t => {
  const f = fixture();
  t.after(() => f.close());
  f.settingsStore.screenEncodingStrategy = 'manual';
  f.settingsStore.preferredScreenCodec = 'av1';
  f.controls.encoding = async () => ({ selection: null, hardware: { available: false, reason: 'Manual AV1 unsupported' },
    fallback: false, reason: 'Manual AV1 unsupported' });
  f.mountQuality();
  await flush();
  assert.equal(control(f, 'screen-encoding-hardware').getAttribute('aria-pressed'), 'true');
  assert.equal(control(f, 'screen-encoding-hardware').disabled, true, 'All tested frame rates were unsupported.');
  assert.equal(control(f, 'select-video-codec').value, '');
  assert.equal(control(f, 'select-video-codec').querySelector('option[value="av1"]').disabled, true);
  assert.doesNotMatch(control(f, 'screen-encoding-status').textContent, /Manual AV1 unsupported/);
  assert.equal(f.saves, 0);
  f.controls.encoding = async () => ({ selection: { mode: 'software', codec: 'h264', encoder: 'obs_x264' },
    hardware: { available: false, reason: 'Hardware unsupported' }, fallback: true });
  control(f, 'screen-encoding-automatic').click();
  await flush();
  assert.equal(control(f, 'screen-encoding-software').getAttribute('aria-pressed'), 'true');
  assert.equal(f.settingsStore.screenEncodingMode, 'hardware');
  f.quality.cleanup();
  control(f, 'screen-encoding-automatic').closest('[data-settings-section="screen-encoding"]').parentElement.remove();
  f.controls.encoding = async () => ({ selection: { mode: 'hardware', codec: 'av1', encoder: 'av1_texture_amf' },
    hardware: { available: true, reason: null }, fallback: false });
  f.mountQuality();
  await flush();
  assert.equal(control(f, 'screen-encoding-hardware').getAttribute('aria-pressed'), 'true');
  assert.equal(control(f, 'select-video-codec').value, 'av1');
  assert.equal(f.settingsStore.screenEncodingStrategy, 'automatic');
});

test('changing Automatic/Manual cancels stale discovery and late results never override the current selection', async t => {
  const f = fixture();
  t.after(() => f.close());
  const automatic = deferred(), manual = deferred();
  f.controls.encoding = input => input.encodingStrategy === 'automatic' ? automatic.promise : manual.promise;
  f.mountQuality();
  // Discovery is in flight once the tab learned that this device can capture.
  await flush();
  assert.equal(key(control(f, 'screen-encoding-automatic'), 'ArrowRight').defaultPrevented, true);
  assert.equal(f.settingsStore.screenEncodingStrategy, 'automatic', 'The draft Manual choice is not saved until verified.');
  assert.ok(f.traces.some(trace => trace[0] === 'cancel-encoding'));
  manual.resolve({ selection: { mode: 'hardware', codec: 'h264', encoder: 'h264_texture_amf' },
    hardware: { available: true, reason: null }, fallback: false });
  await flush();
  automatic.resolve({ selection: { mode: 'software', codec: 'h264', encoder: 'obs_x264' },
    hardware: { available: false, reason: 'Old unsupported result' }, fallback: true });
  await flush();
  assert.equal(control(f, 'screen-encoding-hardware').getAttribute('aria-pressed'), 'true');
  assert.equal(control(f, 'select-video-codec').disabled, false);
  assert.doesNotMatch(control(f, 'screen-encoding-status').textContent, /Old unsupported/);
  assert.equal(f.saves, 1);
});

test('switching pending Manual to Automatic ignores late manual failures and keeps its resolved values read-only', async t => {
  const f = fixture();
  t.after(() => f.close());
  f.settingsStore.screenEncodingStrategy = 'manual';
  f.settingsStore.screenEncodingMode = 'software';
  f.settingsStore.preferredScreenCodec = 'av1';
  const manual = deferred();
  f.controls.encoding = input => input.encodingStrategy === 'manual' ? manual.promise
    : Promise.resolve({ selection: { mode: 'hardware', codec: 'h264', encoder: 'h264_texture_amf' },
      hardware: { available: true, reason: null }, fallback: false });
  f.mountQuality();
  // The Manual check is in flight once the tab learned that this device can capture.
  await flush();
  control(f, 'screen-encoding-automatic').click();
  await flush();
  manual.reject(new Error('Late Manual failure'));
  await flush();
  assert.equal(control(f, 'select-video-codec').value, 'h264');
  assert.equal(control(f, 'select-video-codec').disabled, true);
  assert.equal(control(f, 'screen-encoding-hardware').getAttribute('aria-pressed'), 'true');
  assert.doesNotMatch(control(f, 'screen-encoding-status').textContent, /Late Manual failure/);
  assert.equal(f.settingsStore.screenEncodingStrategy, 'automatic');
  assert.equal(f.settingsStore.screenEncodingMode, 'software');
  assert.equal(f.settingsStore.preferredScreenCodec, 'av1');
  assert.equal(f.saves, 1);
});
