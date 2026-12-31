'use strict';

const path = require('node:path');
const { spawnSync } = require('node:child_process');

const commands = [
  ['npm', 'run', 'test:bots:ui', '--workspace=apps/client'],
  ['npm', 'run', 'test:development', '--workspace=apps/client'],
  ['npm', 'run', 'test:updates', '--workspace=apps/client'],
  ['npm', 'run', 'test:editing', '--workspace=apps/client'],
  ['npm', 'run', 'test:clipboard', '--workspace=apps/client'],
  ['node', 'apps/client/test/messageClipboardDomSmoke.cjs', '--system-clipboard'],
  ['npm', 'run', 'test:screens', '--workspace=apps/client'],
  ['node', 'packages/bot-sdk/test-browser/voiceRendererSmoke.cjs'],
  ['node', 'apps/client/test/userContextMenuSmoke.cjs'],
  ['node', 'apps/client/test/screenReaderSmoke.cjs'],
  ['node', 'apps/client/test/customStatusDomSmoke.cjs'],
  ['node', 'apps/client/test/serverSoundPackDomSmoke.cjs'],
  ['node', 'apps/client/test/audioDeviceSmoke.cjs'],
  ['node', 'apps/client/test/liveAudioDeviceSmoke.cjs'],
  ['node', 'apps/client/test/dropdownSmoke.cjs'],
  ['node', 'apps/client/test/tooltipSmoke.cjs'],
  ['node', 'apps/client/test/tooltipSmoke.cjs', '--delayed-native-input'],
  ['node', 'apps/client/test/serverInviteCardDom.cjs'],
  ['node', 'apps/client/test/inviteModalDom.cjs'],
  ['node', 'apps/client/test/microphoneStateSmoke.cjs'],
  ['node', 'apps/client/test/microphoneTestSmoke.cjs'],
  ['node', 'apps/client/test/voiceCaptureClockSmoke.cjs'],
  ['node', 'apps/client/test/settingsNavigationSmoke.cjs'],
  ['node', 'apps/client/test/settingsNavigationSmoke.cjs', '--release-notes'],
  ['node', 'apps/client/test/settingsNavigationSmoke.cjs', '--quality-settings'],
  ['node', 'apps/client/test/settingsNavigationSmoke.cjs', '--screen-stage'],
  ['node', 'apps/client/test/settingsNavigationSmoke.cjs', '--screen-audience'],
  ['node', 'apps/client/test/settingsNavigationSmoke.cjs', '--overlay-window'],
  ['npm', 'run', 'test:settings:ui', '--workspace=apps/client'],
  // test:camera split into its own commands so the long camera suite can be balanced across shards;
  // a contract test keeps this list identical to the apps/client test:camera script.
  ['node', 'apps/client/test/cameraEffectsSmoke.cjs'],
  ['node', 'apps/client/test/cameraEffectsSmoke.cjs', '--packaged'],
  ['node', 'apps/client/test/cameraEffectsSmoke.cjs', '--packaged', '--people-only'],
  ['node', 'apps/client/test/cameraEffectsSmoke.cjs', '--packaged', '--cpu-compositor', '--chroma-only', '--transitions-only'],
  ['node', 'apps/client/test/cameraEffectsSmoke.cjs', '--without-track-generator', '--fps-only', '--transitions-only'],
  ['node', 'apps/client/test/cameraPublicationSmoke.cjs'],
  ['node', 'apps/client/test/footerControlsSmoke.cjs'],
  ['npm', 'run', 'test:transport', '--workspace=apps/client'],
  ['npm', 'run', 'test:bot-marketplace', '--workspace=apps/client'],
  ['npm', 'run', 'test:soundboard', '--workspace=apps/client'],
  ['npm', 'run', 'test:community', '--workspace=apps/client'],
  ['npm', 'run', 'test:pip', '--workspace=apps/client'],
  ['npm', 'run', 'test:security', '--workspace=apps/client'],
  ['node', 'apps/client/test/crashRecoverySmoke.cjs'],
];

// Seconds measured in CI (windows-2022, macos-15), typical of four runs. They only balance shards;
// every command still runs in exactly one shard. Unlisted commands count as 10 s.
const durations = {
  win32: {
    'npm run test:settings:ui --workspace=apps/client': 475,
    'node apps/client/test/cameraEffectsSmoke.cjs --packaged --people-only': 330,
    'node apps/client/test/cameraEffectsSmoke.cjs': 270,
    'node apps/client/test/cameraEffectsSmoke.cjs --packaged': 265,
    'npm run test:community --workspace=apps/client': 222,
    'npm run test:screens --workspace=apps/client': 198,
    'node apps/client/test/cameraEffectsSmoke.cjs --without-track-generator --fps-only --transitions-only': 120,
    'npm run test:bots:ui --workspace=apps/client': 113,
    'node apps/client/test/cameraEffectsSmoke.cjs --packaged --cpu-compositor --chroma-only --transitions-only': 92,
    'npm run test:soundboard --workspace=apps/client': 73,
    'node packages/bot-sdk/test-browser/voiceRendererSmoke.cjs': 72,
    'npm run test:transport --workspace=apps/client': 71,
    'npm run test:clipboard --workspace=apps/client': 64,
    'node apps/client/test/settingsNavigationSmoke.cjs --quality-settings': 59,
    'node apps/client/test/voiceCaptureClockSmoke.cjs': 57,
    'npm run test:editing --workspace=apps/client': 47,
    'node apps/client/test/cameraPublicationSmoke.cjs': 39,
    'npm run test:security --workspace=apps/client': 32,
    'node apps/client/test/audioDeviceSmoke.cjs': 30,
    'npm run test:pip --workspace=apps/client': 29,
    'node apps/client/test/userContextMenuSmoke.cjs': 22,
    'npm run test:updates --workspace=apps/client': 17,
    'node apps/client/test/settingsNavigationSmoke.cjs --screen-stage': 17,
    'node apps/client/test/footerControlsSmoke.cjs': 17,
  },
  darwin: {
    'npm run test:settings:ui --workspace=apps/client': 550,
    'npm run test:screens --workspace=apps/client': 247,
    'npm run test:community --workspace=apps/client': 234,
    'node apps/client/test/cameraEffectsSmoke.cjs': 217,
    'node apps/client/test/cameraEffectsSmoke.cjs --packaged': 170,
    'npm run test:bots:ui --workspace=apps/client': 129,
    'node apps/client/test/cameraEffectsSmoke.cjs --without-track-generator --fps-only --transitions-only': 124,
    'npm run test:soundboard --workspace=apps/client': 90,
    'node apps/client/test/settingsNavigationSmoke.cjs --quality-settings': 85,
    'node apps/client/test/cameraEffectsSmoke.cjs --packaged --people-only': 80,
    'npm run test:clipboard --workspace=apps/client': 79,
    'npm run test:transport --workspace=apps/client': 78,
    'node apps/client/test/cameraEffectsSmoke.cjs --packaged --cpu-compositor --chroma-only --transitions-only': 77,
    'node packages/bot-sdk/test-browser/voiceRendererSmoke.cjs': 74,
    'npm run test:editing --workspace=apps/client': 71,
    'node apps/client/test/voiceCaptureClockSmoke.cjs': 70,
    'node apps/client/test/audioDeviceSmoke.cjs': 46,
    'npm run test:pip --workspace=apps/client': 36,
    'node apps/client/test/userContextMenuSmoke.cjs': 25,
    'node apps/client/test/footerControlsSmoke.cjs': 23,
    'npm run test:security --workspace=apps/client': 19,
    'node apps/client/test/settingsNavigationSmoke.cjs --screen-stage': 18,
    'npm run test:updates --workspace=apps/client': 16,
    'node apps/client/test/cameraPublicationSmoke.cjs': 13,
  },
};

function shard(selection, list = commands, platform = process.platform) {
  if (selection === undefined || selection === '') return list;
  const match = /^([1-9][0-9]*)\/([1-9][0-9]*)$/u.exec(selection);
  if (!match || Number(match[1]) > Number(match[2]))
    throw new Error(`Invalid DOM shard "${selection}"; use <index>/<count>, for example 1/2.`);
  const index = Number(match[1]) - 1, count = Number(match[2]);
  const cost = command => (durations[platform] ?? durations.win32)[command.join(' ')] ?? 10;
  const loads = new Array(count).fill(0), owners = new Map();
  // Longest first onto the lightest shard; the stable sort keeps ties deterministic.
  for (const command of [...list].sort((a, b) => cost(b) - cost(a))) {
    const target = loads.indexOf(Math.min(...loads));
    owners.set(command, target);
    loads[target] += cost(command);
  }
  return list.filter(command => owners.get(command) === index);
}

// Runs every command so one CI round reports all failures; MONKY_DOM_FAIL_FAST=1 stops at the first one.
function run(runCommand = spawnSync, platform = process.platform, env = process.env) {
  const failures = [];
  for (const [executable, ...args] of shard(env.MONKY_DOM_SHARD, commands, platform)) {
    const label = [executable, ...args].join(' ');
    console.log(`> ${label}`);
    // npm.cmd requires cmd.exe on Windows; only the fixed commands above enter it.
    const result = runCommand(executable === 'node' ? process.execPath : executable, args, {
      cwd: path.resolve(__dirname, '..'), stdio: 'inherit',
      shell: platform === 'win32' && executable === 'npm',
    });
    const reason = result.error ? result.error.message
      : result.status !== 0 ? `exit ${result.status ?? result.signal}` : null;
    if (!reason) continue;
    failures.push(`${label} (${reason})`);
    if (env.GITHUB_ACTIONS === 'true') console.log(`::error::FALHOU ${label} (${reason})`);
    if (env.MONKY_DOM_FAIL_FAST === '1') break;
  }
  console.log(`FALHAS: ${failures.length ? failures.join(' | ') : 'nenhuma'}`);
  if (failures.length) throw new Error(`${failures.length} DOM command(s) failed: ${failures.join('; ')}`);
}

module.exports = { commands, durations, run, shard };
if (require.main === module) {
  try { run(); }
  catch (error) { console.error(error); process.exitCode = 1; }
}
