'use strict';

// Why a Windows capture host failed, as fixed identifiers and range-checked numbers only. The failure message
// and the host's stderr (OBS log lines and its screen-capture-stage trace) can carry window titles, executable
// names, paths and source names: nothing of their text leaves this module.

const STAGES = new Set([
  'admission', 'prepare.runtime-verification', 'prepare.sta-initialization', 'prepare.core-load',
  'prepare.obs-startup', 'prepare.core-data-path', 'prepare.obs-reset-video', 'prepare.video-verification',
  'prepare.win-capture.image-load', 'prepare.win-capture.obs-open-module', 'prepare.win-capture.module-identity',
  'prepare.win-capture.obs-init-module', 'prepare.obs-ffmpeg.image-load', 'prepare.obs-ffmpeg.obs-open-module',
  'prepare.obs-ffmpeg.module-identity', 'prepare.obs-ffmpeg.obs-init-module', 'prepare.obs-nvenc.image-load',
  'prepare.obs-nvenc.obs-open-module', 'prepare.obs-nvenc.module-identity', 'prepare.obs-nvenc.obs-init-module',
  'prepare.obs-post-load-modules', 'prepare.source-settings', 'prepare.encoder-settings',
  'prepare.output-registration', 'prepare.encoder-probe', 'prepare.prepared-envelope', 'start.source',
  'start.encoder-output', 'capture', 'retire.begin', 'retire.output', 'retire.sources', 'retire.encoder-settings',
  'retire.obs-shutdown', 'retire.com-uninitialize', 'retire.terminal-envelope',
]);
const PHASES = new Set(['preparing', 'prepared', 'starting', 'running', 'stopping', 'stopped']);
const BOUNDARIES = new Set(['entered', 'returned']);
const EXIT_SIGNALS = new Set(['SIGTERM', 'SIGKILL', 'SIGABRT', 'SIGSEGV', 'SIGINT', 'SIGBREAK']);
const MAX_EVENTS = 12;
const MAX_COUNT = 9999;

/** OBS log prefixes ("[tag: 'name'] " or "[tag] ") Monky recognizes, and the tag the log keeps for each. */
const OBS_MODULES = new Map([
  ['game-capture', 'game-capture'], ['window-capture', 'window-capture'],
  ['duplicator-monitor-capture', 'monitor-capture'], ['Monky screen capture', 'monky-capture'],
  ['Vulkan Capture Init', 'vulkan-capture-init'], ['dc_capture_init', 'dc-capture'], ['capture_screen', 'dc-capture'],
  ['obs-nvenc', 'obs-nvenc'], ['NVENC', 'obs-nvenc'], ['NVENC encoder', 'ffmpeg-nvenc'],
  ['FFmpeg NVENC encoder', 'ffmpeg-nvenc'], ['texture-amf-h264', 'amf'], ['texture-amf-h265', 'amf'],
  ['texture-amf-av1', 'amf'], ['fallback-amf-h264', 'amf'], ['fallback-amf-h265', 'amf'], ['fallback-amf-av1', 'amf'],
  ['x264 encoder', 'x264'], ['AV1 encoder', 'ffmpeg-av1'], ['H.264 encoder', 'openh264'],
]);
const MODULE_TAGS = new Set([...OBS_MODULES.values(), 'libobs', 'libobs-d3d11', 'libobs-winrt', 'win-capture']);

const HOOK_APIS = ['d3d8', 'd3d9', 'd3d10', 'd3d11', 'd3d12', 'gl', 'vulkan'];
const HOOKED_APIS = new Map([['D3D8', 'd3d8'], ['D3D9', 'd3d9'], ['D3D12', 'd3d12'], ['DXGI', 'dxgi'], ['GL', 'gl'],
  ['Vulkan', 'vulkan']]);
// graphics-hook functions whose failures the hook relays through its pipe (plugins/win-capture/graphics-hook).
const HOOK_FUNCTIONS = new Set([
  'create_d3d10_stage_surface', 'create_d3d10_tex', 'd3d10_init_format', 'd3d10_shmem_init_buffers',
  'd3d10_shtex_init', 'd3d10_init', 'd3d10_shtex_capture', 'create_d3d11_stage_surface', 'create_d3d11_tex',
  'd3d11_init_format', 'd3d11_shmem_init_buffers', 'd3d11_shtex_init', 'd3d11_init', 'd3d11_shtex_capture',
  'create_d3d12_tex', 'd3d12_init_11on12', 'd3d12_init_format', 'd3d12_init', 'd3d9_init', 'd3d9_shtex_init_shtex',
  'd3d9_shtex_init_copytex', 'd3d9_shmem_init_buffers', 'd3d9_get_swap_desc', 'd3d9_init_format_backbuffer',
  'd3d9_shtex_capture', 'd3d9_shmem_capture', 'get_dxgi_backbuffer', 'gl_shtex_init_window', 'gl_shtex_init_d3d11',
  'gl_shtex_init_d3d11_tex', 'gl_shtex_init_gl_tex', 'gl_register_window', 'init_gl_functions', 'init_shared_info',
  'capture_init_shtex', 'capture_init_shmem', 'init_shmem_thread', 'copy_thread',
]);
// libobs-winrt calls whose failures it logs as "<call> (0xHRESULT)".
const WGC_OPERATIONS = new Set([
  'CreateForWindow', 'CreateForMonitor', 'StartCapture', 'winrt_capture_init', 'winrt_capture_supported',
  'winrt_capture_cursor_toggle_supported', 'winrt_capture_border_toggle_supported',
  'Direct3D11CaptureFramePool::Close', 'GraphicsCaptureSession::Close',
  'GraphicsCaptureSession::IsCursorCaptureEnabled', 'winrt_dispatcher_init', 'winrt_dispatcher_free',
]);
const OPERATIONS = new Set([...HOOK_FUNCTIONS, ...WGC_OPERATIONS]);

/**
 * OBS log lines (plugins/win-capture, graphics-hook relayed through game-capture, libobs, libobs-d3d11,
 * libobs-winrt, obs-nvenc), by the module tag of their prefix. Named groups are the only parts read:
 * `win32` (a GetLastError), `status` (a signed result), `hresult` (8 hex digits) and `operation`.
 */
const OBS_LINES = new Map([
  ['game-capture', [
    [/^Game capture file '[\s\S]*' not found\./, 'game-hook-file-missing'],
    [/^Game capture file '[\s\S]*' could not be loaded: (?<win32>\d{1,10})\./, 'game-hook-file-unloadable'],
    [/^Game capture file '[\s\S]*' could not be loaded\./, 'game-hook-file-access-denied'],
    [/^Game capture [\s\S]* not found\./, 'game-hook-file-unset'],
    [/^Could not convert file name to wide string$/, 'game-hook-path-failed'],
    [/^hook_direct: could not (?:convert string|make absolute path)$/, 'game-hook-path-failed'],
    [/^hook_direct: could not open process: [\s\S]* \((?<win32>\d{1,10})\)$/, 'game-direct-open-process-failed'],
    [/^hook_direct: inject failed: (?<status>-?\d{1,10})$/, 'game-direct-inject-failed'],
    [/^could not open process: /, 'game-open-process-failed'],
    [/^Failed to create keepalive mutex: (?<win32>\d{1,10})$/, 'game-keepalive-mutex-failed'],
    [/^hook not loaded yet, retrying\.\.$/, 'game-hook-retrying'],
    [/^failed to open texture mutexes: (?<win32>\d{1,10})$/, 'game-texture-mutex-failed'],
    [/^existing hook found, signaling process: /, 'game-existing-hook'],
    [/^init_hook_info: get_hook_info failed: (?<win32>\d{1,10})$/, 'game-hook-info-open-failed'],
    [/^init_hook_info: failed to map data view: (?<win32>\d{1,10})$/, 'game-hook-info-map-failed'],
    [/^init_hook_info: user is forcing shared memory/, 'game-forced-shmem'],
    [/^init_hook_info: shared texture capture unavailable$/, 'game-shtex-unavailable'],
    [/^init_pipe: failed to start pipe$/, 'game-pipe-failed'],
    [/^Failed to create inject helper process: (?<win32>\d{1,10})$/, 'game-inject-helper-spawn-failed'],
    [/^inject process failed: (?<status>-?\d{1,10})$/, 'game-inject-helper-failed'],
    [/^using direct hook$/, 'game-inject-direct'],
    [/^using helper \(compatibility hook\)$/, 'game-inject-helper-compatibility'],
    [/^using helper \(direct hook\)$/, 'game-inject-helper-direct'],
    [/^attempting to hook (?:fullscreen )?process: /, 'game-hook-attempt'],
    [/^cannot capture [\s\S]* due to being blacklisted$/, 'game-process-blacklisted'],
    [/^error acquiring, failed to get window thread\/process ids: (?<win32>\d{1,10})$/, 'game-window-ids-failed'],
    [/^init_events: failed to get hook_(?:restart|stop|init|ready|exit) event: (?<win32>\d{1,10})$/,
      'game-hook-event-failed'],
    [/^init_capture_data: failed to open file mapping: (?<win32>\d{1,10})$/, 'game-capture-data-open-failed'],
    [/^init_capture_data: failed to map data view: (?<win32>\d{1,10})$/, 'game-capture-data-map-failed'],
    [/^init_shmem_capture: failed to create (?:extra texrender|texture)$/, 'game-shmem-texture-failed'],
    [/^init_shtex_capture: failed to create extra (?:texrender|texture)$/, 'game-shtex-texture-failed'],
    [/^init_shtex_capture: failed to open shared handle$/, 'game-shtex-open-failed'],
    [/^cannot initialize hook, DLL hook version is \d{1,10}\.\d{1,10}, current plugin hook major version is \d{1,10}\.\d{1,10}$/,
      'game-hook-version-mismatch'],
    [/^memory capture successful$/, 'game-shmem-capture-started'],
    [/^shared texture capture successful$/, 'game-shtex-capture-started'],
    [/^capture stopped$/, 'game-capture-stopped'],
    [/^capture window no longer exists, terminating capture$/, 'game-window-gone'],
    // graphics-hook lines, relayed by game-capture's pipe_log.
    [/^graphics-hook\.dll loaded(?: against process: [\s\S]*)?$/, 'hook-dll-loaded'],
    [/^Hooked (?<api>D3D8|D3D9|D3D12|DXGI|GL|Vulkan)$/, groups => `hook-api-${HOOKED_APIS.get(groups.api)}`],
    [/^(?<api>d3d8|d3d9|d3d10|d3d11|d3d12|gl|vulkan) (?<mode>shared texture|memory) capture successful$/,
      groups => `hook-${groups.api}-${groups.mode === 'memory' ? 'shmem' : 'shtex'}-ready`],
    [/^-+ (?:d3d8|d3d9|d3d10|d3d11|d3d12|gl|vulkan) capture freed -+$/, 'hook-capture-freed'],
    [/^Failed to attach Detours hook: (?<status>-?\d{1,10})$/, 'hook-detours-failed'],
    [/^Failed to (?:create|map the) hook info file mapping: (?<win32>\d{1,10})$/, 'hook-info-mapping-failed'],
    [/^Failed to (?:get event|open mutex) '[\s\S]*': (?<win32>\d{1,10})$/, 'hook-sync-object-failed'],
    [/^Ignoring opengl for game: /, 'hook-gl-ignored'],
    [/^(?<operation>[a-z0-9_]{3,40}): [\s\S]*fail/i, 'hook-call-failed'],
  ]],
  ['monky-capture', [
    [/^Game Capture was not explicitly prepared$/, 'monky-game-not-prepared'],
    [/^Pinned Game Capture offset helpers failed$/, 'monky-game-offsets-failed'],
  ]],
  ['monitor-capture', [
    [/^GetMonitorInfo failed for monitor: /, 'monitor-info-failed'],
  ]],
  ['obs-nvenc', [
    [/^[A-Za-z_][A-Za-z0-9_]{0,63}: [A-Za-z_][A-Za-z0-9_]{0,63} failed: (?<status>-?\d{1,10}) \(NV_ENC_ERR_[A-Z_]{1,48}\)/,
      'nvenc-call-failed'],
    [/^Current driver version does not support this NVENC/, 'nvenc-driver-outdated'],
    [/^Failed to launch the NVENC test process/, 'nvenc-test-launch-failed'],
    [/^Seems the NVENC test subprocess crashed/, 'nvenc-test-crashed'],
    [/^Test process failed: /, 'nvenc-test-failed'],
  ]],
  [null, [
    [/^gs_texture_open_shared \(D3D11\): [\s\S]*?(?: \((?<hresult>[0-9A-Fa-f]{8})\))?$/, 'd3d11-open-shared-failed',
      'libobs-d3d11'],
    [/^(?<operation>[A-Za-z0-9_:]{3,64}) \(0x(?<hresult>[0-9A-Fa-f]{8})\)/, 'wgc-call-failed', 'libobs-winrt'],
    [/^Failed to get (?:DXGI|WinRT) device$/, 'wgc-device-failed', 'libobs-winrt'],
    [/^Could not load function '[\s\S]*' from module '[\s\S]*'$/, 'wgc-import-failed', 'win-capture'],
    [/^is_app GetTokenInformation failed: 0x(?<hresult>[0-9A-Fa-f]{8})$/, 'game-app-token-failed', 'win-capture'],
    [/^Source ID '[\s\S]*' not found$/, 'obs-source-type-missing', 'libobs'],
    [/^Failed to create source '[\s\S]*'!$/, 'obs-source-create-failed', 'libobs'],
    [/^Already in non_texture encoder, can't fall back further!$/, 'nvenc-no-fallback', 'obs-nvenc'],
    // obs-ffmpeg's amf_load: when its test helper gives no answer, no AMF encoder is registered.
    [/^amf_load: Seems the AMF test subprocess crashed\./, 'amf-test-crashed', 'amf'],
    [/^amf_load: Failed to launch the AMF test process/, 'amf-test-launch-failed', 'amf'],
    [/^amf_load: No AMF library$/, 'amf-library-missing', 'amf'],
    [/^amf_load: AMF library failed to load$/, 'amf-library-failed', 'amf'],
    [/^amf_load: Neither AVC, HEVC, nor AV1 are supported by any devices$/, 'amf-no-codec', 'amf'],
    [/^amf_load: /, 'amf-load-failed', 'amf'],
  ]],
]);

/** Fixed texts of the capture host (host.cpp, contract.h, target.h) and of this runtime. */
const CONTRACT_TEXTS = [
  [/^Preparation exceeded15s at /, 'host-preparation-timeout'],
  [/^Source attachment and first H264 AU exceeded10s at /, 'host-first-au-timeout'],
  [/^Retirement exceeded10s at /, 'host-retirement-timeout'],
  [/^The explicitly selected game did not supply frames\./, 'game-no-frames'],
  [/^Cannot create private scene from explicit canvas data$/, 'private-scene-create-failed'],
  [/^Private source did not create a scene$/, 'private-scene-missing'],
  [/^Scene must remain private and use the admitted main canvas dimensions$/, 'private-scene-invalid'],
  [/^Cannot create selected stock source$/, 'source-create-failed'],
  [/^Selected capture source is not private$/, 'source-not-private'],
  [/^Private scene item does not reference the selected source$/, 'scene-item-mismatch'],
  [/^Main canvas output channel does not reference the private scene$/, 'canvas-channel-mismatch'],
  [/^Explicit canvas output lost its admitted core video identity$/, 'canvas-video-identity-lost'],
  [/^Explicit main canvas does not match the admitted core video pipeline$/, 'canvas-video-mismatch'],
  [/^Encoder requires attached source with positive dimensions$/, 'source-not-attached'],
  [/^Initialized source lost positive dimensions$/, 'source-lost-dimensions'],
  [/^Stock source cannot expose get_hooked attachment evidence$/, 'hook-evidence-unavailable'],
  [/^The capture backend did not bind the exact selected native identity$/, 'hook-identity-invalid'],
  [/^Stock hooked tuple is incomplete$/, 'hook-tuple-incomplete'],
  [/^Capture reported a different HWND\/PID\/process creation identity$/, 'hook-identity-mismatch'],
  [/^Stock get_hooked class or executable differs from the explicitly selected source$/, 'hook-class-mismatch'],
  [/^OBS (?:graphics|D3D11) device was removed$/, 'graphics-device-removed'],
  [/^OBS selected a different D3D11 device; adapter\/software fallback is forbidden$/, 'adapter-mismatch'],
  [/^Owned helper parent exited$/, 'parent-lost'],
  [/^Selected HWND\/PID\/creation time is no longer live$/, 'window-not-live'],
  [/^Selected window is no longer top-level$/, 'window-not-top-level'],
  [/^Selected window class or executable changed; reselection is required$/, 'window-identity-changed'],
  [/^Selected process creation time changed since selection$/, 'process-creation-changed'],
  [/^Game Capture cannot bind the compositor or capture helper$/, 'game-target-forbidden'],
  [/^NVENC texture fallback is forbidden$/, 'nvenc-texture-fallback'],
  [/^Encoded screen output failed to start$/, 'output-start-failed'],
  [/^Encoded output begin failed$/, 'output-begin-failed'],
  [/^Encoded output stopped without STOP$/, 'output-stopped'],
  [/^Encoder initialization reported an error or reroute$/, 'encoder-init-error'],
  [/^Cannot create pinned screen encoder object$/, 'encoder-create-failed'],
  [/^The selected hardware codec is not registered for this GPU$/, 'encoder-not-registered'],
  [/^[a-z0-9_]{1,40} refused \d{1,5}x\d{1,5}@\d{1,3} at \d{1,6} Kbps[;.]/, 'encoder-refused-profile'],
  [/^Hardware encoder did not expose its current H264 parameter sets$/, 'encoder-no-parameter-sets'],
  [/^libobs core startup failed$/, 'core-startup-failed'],
  [/^obs_reset_video failed for the selected NV12 BT709 rendition$/, 'reset-video-failed'],
  [/^[a-z0-9-]{1,40} obs_open_module returned /, 'module-open-failed'],
  [/^[a-z0-9-]{1,40} obs_init_module returned false$/, 'module-init-failed'],
  [/^Pending stock diagnostics exceeded the64KiB buffer$/, 'stderr-limit'],
  [/^Stock diagnostic exceeded bounded formatter$/, 'stock-log-limit'],
  [/^Native diagnostic is not bounded UTF-8; inspect retained stderr$/, 'diagnostic-not-utf8'],
  [/^Exception contained inside stock logging callback$/, 'log-callback-exception'],
  [/^stdin EOF before explicit STOP invalidates the run$/, 'stdin-eof'],
  [/^(?:Native failure detail is unavailable|Could not allocate the native failure record)$/, 'failure-record-unavailable'],
  [/^OBS host preparation timed out\.$/, 'preparation-timeout'],
  [/^OBS host (?<verb>start|stats|stop) acknowledgement timed out\.$/, groups => `${groups.verb}-ack-timeout`],
  [/^Game Capture produced no frames\./, 'game-start-timeout'],
  [/^OBS host start acknowledgement timed out while the selected window was available\.$/, 'first-frame-timeout'],
  [/^OBS host did not exit after retirement\.$/, 'exit-timeout'],
  [/^The terminated OBS host did not close\.$/, 'terminated-host-open'],
  [/^OBS host exited without clean requested retirement \((?<exitCode>-?\d{1,10}|null), (?<exitSignal>[A-Z]{3,10}|null)\)\.$/,
    'host-exit-unrequested'],
  [/^OBS host process closure was not accompanied by both output EOFs\.$/, 'output-eof-missing'],
  [/^OBS host ended with an incomplete protocol line\.$/, 'protocol-incomplete-line'],
  [/^OBS host stdout ended before its requested retirement response\.$/, 'stdout-ended-early'],
  [/^(?:Invalid OBS host line length|Unterminated OBS host line exceeded its bound)\.$/, 'protocol-line-bound'],
  [/^OBS host message arrived after process closure\.$/, 'protocol-late-message'],
  [/^The native capture host stopped its media pipe without STOP\.$/, 'media-pipe-closed'],
  [/^OBS live feedback acknowledgement exceeded2s\.$/, 'feedback-timeout'],
];

const REASONS = new Set(['unrecognized', ...CONTRACT_TEXTS.map(([, reason]) => reason).filter(value => typeof value === 'string'),
  'start-ack-timeout', 'stats-ack-timeout', 'stop-ack-timeout',
  ...[...OBS_LINES.values()].flatMap(rules => rules.map(([, reason]) => reason)).filter(value => typeof value === 'string'),
  ...[...HOOKED_APIS.values()].map(api => `hook-api-${api}`),
  ...HOOK_APIS.flatMap(api => [`hook-${api}-shtex-ready`, `hook-${api}-shmem-ready`])]);

const isRecord = value => typeof value === 'object' && value !== null && !Array.isArray(value);
const integer = (value, minimum, maximum) => typeof value === 'number' && Number.isSafeInteger(value)
  && value >= minimum && value <= maximum ? value : null;
const decimal = (text, minimum, maximum) => typeof text === 'string' && /^-?\d{1,10}$/.test(text)
  ? integer(Number(text), minimum, maximum) : null;
const errorCode = value => typeof value === 'string' && /^(?:ERR_[A-Z0-9_]{1,80}|E[A-Z]{2,20})$/.test(value) ? value : null;
const nativeCode = value => typeof value === 'string' && /^ERR_SCREEN_CAPTURE_[A-Z0-9_]{1,80}$/.test(value) ? value : null;
const allowed = (set, value) => typeof value === 'string' && set.has(value) ? value : null;
const hresult = value => typeof value === 'string' && /^0x[0-9A-F]{8}$/.test(value) ? value : null;

function reasonFor(rule, groups) {
  const reason = typeof rule === 'function' ? rule(groups) : rule;
  return REASONS.has(reason) ? reason : null;
}

/** An OBS log line as a fixed reason, its module tag and its numeric codes; null when no template matches. */
function classifyObsLine(line) {
  if (typeof line !== 'string' || line.length === 0 || line.length > 4096) return null;
  const prefix = /^\[(?<tag>[^\]:'\r\n]{1,48})(?:: '[\s\S]*?')?\]:? /.exec(line);
  const obsModule = prefix ? OBS_MODULES.get(prefix.groups.tag) ?? null : null;
  const body = prefix ? line.slice(prefix[0].length) : line;
  const rules = prefix ? obsModule ? OBS_LINES.get(obsModule) ?? [] : [] : OBS_LINES.get(null);
  for (const [pattern, rule, module] of rules) {
    const match = pattern.exec(body);
    if (!match) continue;
    const groups = match.groups ?? {};
    if (rule === 'hook-call-failed' && !HOOK_FUNCTIONS.has(groups.operation)) continue;
    if (rule === 'wgc-call-failed' && !WGC_OPERATIONS.has(groups.operation)) continue;
    const reason = reasonFor(rule, groups);
    if (!reason) continue;
    const event = { reason };
    const win32 = decimal(groups.win32, 0, 4294967295);
    const status = decimal(groups.status, -2147483648, 4294967295);
    if (win32 !== null) event.win32 = win32;
    if (status !== null) event.status = status;
    if (groups.hresult !== undefined) event.hresult = `0x${groups.hresult.toUpperCase()}`;
    if (groups.operation !== undefined) event.operation = groups.operation;
    if (reason === 'hook-call-failed') {
      // hlog_hr appends " (0xHRESULT): <system text>"; other hook failures end with a GetLastError.
      const code = /\(0x(?<hresult>[0-9A-Fa-f]{8})\)/.exec(body)?.groups ?? /: (?<win32>\d{1,10})$/.exec(body)?.groups;
      if (code?.hresult) event.hresult = `0x${code.hresult.toUpperCase()}`;
      const win32 = decimal(code?.win32, 0, 4294967295);
      if (win32 !== null) event.win32 = win32;
    }
    return { event, obsModule: obsModule ?? module ?? null };
  }
  return prefix ? { event: null, obsModule } : null;
}

/** The failure message as a fixed reason: a known host/runtime text, a known OBS line, or 'unrecognized'. */
function classifyMessage(message) {
  const text = typeof message === 'string' ? message.slice(0, 4096) : '';
  for (const [pattern, rule] of CONTRACT_TEXTS) {
    const match = pattern.exec(text);
    if (!match) continue;
    const reason = reasonFor(rule, match.groups ?? {});
    if (!reason) continue;
    const result = { reason, obsModule: null };
    if (reason === 'host-exit-unrequested') {
      result.exitCode = decimal(match.groups.exitCode, -2147483648, 4294967295);
      result.exitSignal = allowed(EXIT_SIGNALS, match.groups.exitSignal);
    }
    return result;
  }
  const obs = classifyObsLine(text);
  return { reason: obs?.event?.reason ?? 'unrecognized', obsModule: obs?.obsModule ?? null };
}

function stageLine(line) {
  if (!line.startsWith('{"schemaVersion":1,"kind":"screen-capture-stage"')) return null;
  let value;
  try { value = JSON.parse(line); } catch { return null; }
  if (!isRecord(value) || !STAGES.has(value.stage) || !BOUNDARIES.has(value.boundary) || !PHASES.has(value.phase)) return null;
  const elapsedMs = integer(value.elapsedMs, 0, Number.MAX_SAFE_INTEGER);
  const phaseLimitMs = value.phaseLimitMs === null ? null : integer(value.phaseLimitMs, 1, 600000);
  if (elapsedMs === null || (value.phaseLimitMs !== null && phaseLimitMs === null)) return null;
  let failure = null;
  if (value.failure !== null) {
    if (!isRecord(value.failure) || !STAGES.has(value.failure.stage) || nativeCode(value.failure.code) === null
      || typeof value.failure.message !== 'string') return null;
    failure = { code: value.failure.code, stage: value.failure.stage, reason: classifyMessage(value.failure.message).reason };
  }
  return { stage: value.stage, boundary: value.boundary, phase: value.phase, elapsedMs, phaseLimitMs, failure };
}

/**
 * OBS left out the GPU's encoder while loading, instead of trying it and being refused. Its vendor test runs in a
 * helper process with a short deadline, so a busy PC fails it once and passes the next time.
 */
function isEncoderRegistrationFailure(error) {
  return error?.code === 'ERR_SCREEN_CAPTURE_ENCODER_UNSUPPORTED'
    && classifyMessage(error.message).reason === 'encoder-not-registered';
}

/**
 * The evidence of one capture failure: the reason of its message and code, the host's progress before it
 * failed (the last stage boundary without a failure), the first failure the host traced, and up to twelve
 * distinct recent OBS events with how often each appeared in the retained stderr.
 */
function classifyCaptureFailure(failure, stderr) {
  const message = classifyMessage(failure?.message);
  const evidence = {
    kind: 'capture-failure', code: errorCode(failure?.code), reason: message.reason, obsModule: message.obsModule,
    stage: null, boundary: null, phase: null, elapsedMs: null, phaseLimitMs: null,
    failureCode: null, failureStage: null, failureReason: null, failureElapsedMs: null,
    exitCode: message.exitCode ?? null, exitSignal: message.exitSignal ?? null, obsEvents: [],
  };
  const text = typeof stderr === 'string' ? stderr.slice(-64 * 1024) : '';
  const lines = text.split(/\r?\n/);
  // The retained tail can begin in the middle of a line.
  if (text.length >= 60 * 1024) lines.shift();
  let progress = null, failed = null;
  for (const line of lines) {
    const stage = stageLine(line);
    if (!stage) continue;
    if (stage.failure) { failed ??= stage; continue; }
    if (!failed) progress = stage;
  }
  if (progress) Object.assign(evidence, { stage: progress.stage, boundary: progress.boundary, phase: progress.phase,
    elapsedMs: progress.elapsedMs, phaseLimitMs: progress.phaseLimitMs });
  if (failed) Object.assign(evidence, { failureCode: failed.failure.code, failureStage: failed.failure.stage,
    failureReason: failed.failure.reason, failureElapsedMs: failed.elapsedMs });
  const events = new Map();
  for (let index = lines.length - 1; index >= 0; index--) {
    if (lines[index].startsWith('{')) continue;
    const event = classifyObsLine(lines[index])?.event;
    if (!event) continue;
    const key = JSON.stringify(event);
    const known = events.get(key);
    if (known) known.count = Math.min(MAX_COUNT, known.count + 1);
    else if (events.size < MAX_EVENTS) events.set(key, { ...event, count: 1 });
  }
  evidence.obsEvents = [...events.values()].reverse();
  return evidence;
}

function sanitizeEvent(value) {
  if (!isRecord(value)) return null;
  const reason = allowed(REASONS, value.reason);
  const count = integer(value.count, 1, MAX_COUNT);
  if (!reason || reason === 'unrecognized' || count === null) return null;
  const event = { reason, count };
  const win32 = integer(value.win32, 0, 4294967295);
  const status = integer(value.status, -2147483648, 4294967295);
  if (win32 !== null) event.win32 = win32;
  if (status !== null) event.status = status;
  if (hresult(value.hresult)) event.hresult = value.hresult;
  if (allowed(OPERATIONS, value.operation)) event.operation = value.operation;
  return event;
}

/** A fresh copy of capture evidence holding only allowlisted values in range; null when it is not evidence. */
function sanitizeCaptureEvidence(value) {
  if (!isRecord(value) || value.kind !== 'capture-failure') return null;
  return {
    kind: 'capture-failure', code: errorCode(value.code), reason: allowed(REASONS, value.reason) ?? 'unrecognized',
    obsModule: allowed(MODULE_TAGS, value.obsModule), stage: allowed(STAGES, value.stage),
    boundary: allowed(BOUNDARIES, value.boundary), phase: allowed(PHASES, value.phase),
    elapsedMs: integer(value.elapsedMs, 0, Number.MAX_SAFE_INTEGER), phaseLimitMs: integer(value.phaseLimitMs, 1, 600000),
    failureCode: nativeCode(value.failureCode), failureStage: allowed(STAGES, value.failureStage),
    failureReason: allowed(REASONS, value.failureReason),
    failureElapsedMs: integer(value.failureElapsedMs, 0, Number.MAX_SAFE_INTEGER),
    exitCode: integer(value.exitCode, -2147483648, 4294967295), exitSignal: allowed(EXIT_SIGNALS, value.exitSignal),
    obsEvents: Array.isArray(value.obsEvents)
      ? value.obsEvents.slice(0, MAX_EVENTS).map(sanitizeEvent).filter(event => event !== null) : [],
  };
}

/**
 * Gives a capture failure a non-enumerable `captureEvidence`, read when it is logged: stderr and the error
 * envelope arrive on different pipes, so the evidence is computed from the stderr retained at that moment.
 * Once `settled()` (the host closed both outputs), the evidence is kept and the host is no longer referenced.
 */
function attachCaptureEvidence(error, readStderr, settled = () => false) {
  if (!(error instanceof Error) || error instanceof AggregateError || error.name === 'AbortError'
    || Object.hasOwn(error, 'captureEvidence') || !Object.isExtensible(error)) return error;
  let read = readStderr, isSettled = settled, cached = null;
  Object.defineProperty(error, 'captureEvidence', {
    configurable: false, enumerable: false,
    get() {
      if (!read) return cached;
      try {
        const done = isSettled();
        cached = classifyCaptureFailure(error, read());
        if (done) { read = null; isSettled = null; }
      } catch { cached = null; }
      return cached;
    },
  });
  return error;
}

module.exports = {
  classifyCaptureFailure, sanitizeCaptureEvidence, attachCaptureEvidence, isEncoderRegistrationFailure,
};
