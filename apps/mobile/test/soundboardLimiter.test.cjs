const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { test } = require('node:test');

/*
 * The phone's soundboard limiter (modules/monky-sound) is the desktop's worklet written again in
 * Kotlin and Swift, as the phone plays clips without Web Audio. This test runs the desktop's
 * worklet on the clips below and holds it to `limiter-parity.txt`; `SoundboardLimiterTest`
 * (Gradle) holds the Kotlin limiter to the same file. A change to the desktop's limiter fails
 * here until the file is written again (UPDATE_LIMITER_PARITY=1) and the phone follows it.
 */
const WORKLET = path.join(__dirname, '..', '..', 'client', 'src', 'renderer', 'audio', 'soundboardLimiter.worklet.js');
const PARITY = path.join(__dirname, '..', 'modules', 'monky-sound', 'android', 'src', 'test', 'resources', 'limiter-parity.txt');

/** The clips, made the same way in SoundboardLimiterTest. */
const CASES = [
  { sampleRate: 16000, level: 4, channels: 2, seconds: 0.73, stride: 37, shape: 'tone' },
  { sampleRate: 44100, level: 8, channels: 1, seconds: 0.5, stride: 97, shape: 'tone' },
  // Sparse clicks: little energy, high peaks, so the -1 dBFS peak ceiling is what limits them.
  { sampleRate: 48000, level: 10, channels: 2, seconds: 0.4, stride: 1, shape: 'clicks' },
];

function amplitude(index, rate) {
  const time = index / rate;
  return time < 0.3 ? 0.9 : time < 0.5 ? 0.05 : time < 0.6 ? 1.2 : 0.3;
}

function clip({ sampleRate, channels, seconds, shape }) {
  const frames = Math.round(sampleRate * seconds);
  const left = new Float32Array(frames);
  const right = new Float32Array(frames);
  for (let index = 0; index < frames; index++) {
    if (shape === 'clicks') {
      left[index] = index % 480 === 0 ? 0.98 : 0;
      right[index] = index % 480 === 240 ? -0.95 : 0;
      continue;
    }
    left[index] = amplitude(index, sampleRate) * Math.sin(2 * Math.PI * 440 * index / sampleRate);
    right[index] = channels === 1 ? left[index] : amplitude(index, sampleRate) * 0.6 * Math.sin(2 * Math.PI * 660 * index / sampleRate);
  }
  return { frames, input: channels === 1 ? [left] : [left, right] };
}

/** The worklet over the whole clip, its look-ahead taken out as the phone does. */
function desktop(parameters) {
  const reports = [];
  let Processor;
  vm.runInNewContext(fs.readFileSync(WORKLET, 'utf8'), {
    sampleRate: parameters.sampleRate,
    AudioWorkletProcessor: class {
      constructor() { this.port = { postMessage: message => reports.push(message) }; }
    },
    registerProcessor(_name, type) { Processor = type; },
  });
  const node = new Processor();
  const { frames, input } = clip(parameters);
  const blockSize = node.blockSize;
  const lookAhead = node.lookAhead;
  // Two blocks of look-ahead, then one more so the clip's last partial block is reported.
  const total = frames + lookAhead + blockSize;
  const left = new Float32Array(total);
  const right = new Float32Array(total);
  for (let start = 0; start < total; start += 128) {
    const end = Math.min(total, start + 128);
    const chunk = input.map(channel => {
      const part = new Float32Array(end - start);
      part.set(channel.subarray(Math.min(start, frames), Math.min(end, frames)));
      return part;
    });
    const output = [left.subarray(start, end), right.subarray(start, end)];
    node.process([chunk], [output], { enabled: new Float32Array([1]), limitLevel: new Float32Array([parameters.level]) });
  }
  const intensities = reports.filter(report => report?.type === 'intensity').map(report => report.value)
    .slice(lookAhead / blockSize, lookAhead / blockSize + Math.ceil(frames / blockSize));
  return {
    left: left.subarray(lookAhead, lookAhead + frames),
    right: right.subarray(lookAhead, lookAhead + frames),
    intensities,
  };
}

function summary(parameters, result) {
  let energy = 0;
  let peak = 0;
  const left = [];
  const right = [];
  for (let index = 0; index < result.left.length; index++) {
    energy += result.left[index] ** 2 + result.right[index] ** 2;
    peak = Math.max(peak, Math.abs(result.left[index]), Math.abs(result.right[index]));
    if (index % parameters.stride === 0 && (parameters.shape !== 'clicks' || result.left[index] || result.right[index])) {
      left.push(result.left[index]);
      right.push(result.right[index]);
    }
  }
  return { energy, peak, left, right, intensities: result.intensities };
}

function write(cases) {
  return cases.map(({ parameters, summary: values }) => [
    `case ${parameters.sampleRate} ${parameters.level} ${parameters.channels} ${parameters.seconds} ${parameters.stride} ${parameters.shape}`,
    `energy ${values.energy}`,
    `peak ${values.peak}`,
    `left ${values.left.join(' ')}`,
    `right ${values.right.join(' ')}`,
    `intensities ${values.intensities.join(' ')}`,
  ].join('\n')).join('\n') + '\n';
}

function read(text) {
  const cases = [];
  for (const line of text.split('\n').filter(Boolean)) {
    const [key, ...values] = line.split(' ');
    if (key === 'case') cases.push({});
    else cases.at(-1)[key] = values.map(Number);
  }
  return cases;
}

function close(actual, expected, message) {
  assert.equal(actual.length, expected.length, `${message}: length`);
  actual.forEach((value, index) => assert.ok(Math.abs(value - expected[index]) <= 1e-6,
    `${message} at ${index}: ${value} instead of ${expected[index]}`));
}

const results = CASES.map(parameters => ({ parameters, summary: summary(parameters, desktop(parameters)) }));

test('the phone limiter’s reference is the desktop worklet’s output, look-ahead taken out', () => {
  if (process.env.UPDATE_LIMITER_PARITY === '1') fs.writeFileSync(PARITY, write(results));
  const expected = read(fs.readFileSync(PARITY, 'utf8'));
  assert.equal(expected.length, results.length);
  results.forEach(({ summary: values }, index) => {
    const reference = expected[index];
    assert.ok(Math.abs(values.energy - reference.energy[0]) <= 1e-6 * reference.energy[0], `case ${index}: energy`);
    close([values.peak], reference.peak, `case ${index}: peak`);
    close(values.left, reference.left, `case ${index}: left`);
    close(values.right, reference.right, `case ${index}: right`);
    close(values.intensities, reference.intensities, `case ${index}: intensities`);
  });
});

test('the reference clips reach the limiter: loud blocks come out under the ceiling, quiet ones untouched', () => {
  const [stereo] = results;
  const { sampleRate, level } = stereo.parameters;
  const output = desktop(stereo.parameters);
  const loud = output.left.subarray(Math.round(sampleRate * 0.62), Math.round(sampleRate * 0.7));
  assert.ok(Math.max(...loud.map(Math.abs)) <= 10 ** (-1 / 20) + 1e-6, 'peaks stay under -1 dBFS');
  const quiet = output.left.subarray(Math.round(sampleRate * 0.42), Math.round(sampleRate * 0.48));
  const source = clip(stereo.parameters).input[0].subarray(Math.round(sampleRate * 0.42), Math.round(sampleRate * 0.48));
  close(Array.from(quiet), Array.from(source), 'the quiet part');
  assert.ok(stereo.summary.intensities.some(value => value > level), 'some blocks were above the ceiling before the limit');
  const clicks = results[2].summary;
  assert.ok(Math.abs(clicks.peak - 10 ** (-1 / 20)) < 1e-6, 'the clicks are held at the peak ceiling');
});
