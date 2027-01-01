import assert from 'node:assert/strict';
import { test } from 'node:test';
import { SpeechFrames, SpeechGate, SPEECH_BUFFER_MS } from '../src/renderer/audio/speechGate';
import {
  applyTransmitGain, downmix, LinearResampler, SampleQueue, SampleTimeline, VOICE_CHUNK_SIZE, VOICE_SAMPLE_RATE,
} from '../src/renderer/core/voiceCapture/audioFrames';

function sine(rate: number, frames: number): Float32Array {
  return Float32Array.from({ length: frames }, (_, index) => Math.sin(2 * Math.PI * 440 * index / rate));
}

test('smart gating blocks noise, looks back for speech and preserves fixed chunk sizes', () => {
  const gate = new SpeechGate();
  const chunks: Float32Array[] = [];
  for (let index = 0; index < 70; index++) {
    // The first phoneme precedes the first positive neural decision by 96 ms.
    const frame = new Float32Array(480).fill(index >= 10 && index < 30 ? 0.04 : 0.001);
    if (index === 19) gate.observe(0.8, 9600);
    if (index < 19) gate.observe(0.1, (index + 1) * 480);
    gate.process(frame);
    assert.equal(frame.length, 480);
    chunks.push(frame);
  }
  const delay = SPEECH_BUFFER_MS / 10;
  assert.ok(chunks.slice(0, 10 + delay).every(chunk => chunk.every(sample => sample < 0.002)));
  assert.ok(chunks[10 + delay].every(sample => sample > 0.03), 'the first phoneme is recovered from lookback');
  assert.ok(chunks[69].every(sample => sample === 0), 'the release expires on the sample clock');
});

test('permission reset discards delayed audio and stale speech decisions', () => {
  const gate = new SpeechGate();
  gate.observe(1, 1536);
  gate.process(new Float32Array(4800).fill(0.3));
  gate.reset();
  for (let index = 0; index < 30; index++) {
    const input = new Float32Array(480);
    gate.process(input);
    assert.ok(input.every(sample => sample === 0));
    assert.equal(gate.active, false);
  }
});

test('neural frames preserve phase across capture chunks and render quanta', () => {
  const input = sine(48000, 48000);
  const whole = new SpeechFrames().push(input);
  for (const size of [128, 480]) {
    const frames = new SpeechFrames();
    const chunked = [];
    for (let index = 0; index < input.length; index += size) chunked.push(...frames.push(input.subarray(index, index + size)));
    assert.deepEqual(chunked, whole);
  }
});

test('disposing the smart gate closes its port and stops worklet processing', async () => {
  interface Processor { port: MessagePort; process(inputs: Float32Array[][], outputs: Float32Array[][]): boolean; }
  type Constructor = new () => Processor;
  const processors = new Map<string, Constructor>();
  const channel = new MessageChannel();
  const previousBase = Object.getOwnPropertyDescriptor(globalThis, 'AudioWorkletProcessor');
  const previousRegister = Object.getOwnPropertyDescriptor(globalThis, 'registerProcessor');
  Object.defineProperty(globalThis, 'AudioWorkletProcessor', {
    configurable: true, value: class { readonly port = channel.port1; },
  });
  Object.defineProperty(globalThis, 'registerProcessor', {
    configurable: true, value: (name: string, constructor: Constructor) => processors.set(name, constructor),
  });
  try {
    await import('../src/renderer/audio/speechGate.worklet');
    const Constructor = processors.get('monky-speech-gate');
    assert.ok(Constructor);
    const processor = new Constructor();
    const output = [[new Float32Array(128)]];
    assert.equal(processor.process([], output), true);
    processor.port.onmessage?.call(processor.port, new MessageEvent('message', { data: { type: 'dispose' } }));
    assert.equal(processor.process([], output), false, 'a disconnected gate must not remain an active worklet');
    assert.equal(processor.port.onmessage, null);
  } finally {
    channel.port1.close();
    channel.port2.close();
    if (previousBase) Object.defineProperty(globalThis, 'AudioWorkletProcessor', previousBase);
    else Reflect.deleteProperty(globalThis, 'AudioWorkletProcessor');
    if (previousRegister) Object.defineProperty(globalThis, 'registerProcessor', previousRegister);
    else Reflect.deleteProperty(globalThis, 'registerProcessor');
  }
});

test('downmix averages stereo planes into mono', () => {
  const mono = downmix([Float32Array.of(1, 0.5, 0), Float32Array.of(0, 0.5, 1)], 3);
  assert.deepEqual(Array.from(mono), [0.5, 0.5, 0.5]);
});

test('the resampler turns one second of 44.1 kHz into one second of 48 kHz, whatever the chunking', () => {
  const input = sine(44100, 44100);
  const whole = new LinearResampler().process(input, 44100);
  const chunked = new LinearResampler();
  const pieces: number[] = [];
  for (let start = 0; start < input.length; start += 441) pieces.push(...chunked.process(input.subarray(start, start + 441), 44100));

  assert.ok(Math.abs(whole.length - VOICE_SAMPLE_RATE) <= 1, `got ${whole.length} samples`);
  assert.equal(pieces.length, whole.length);
  pieces.forEach((value, index) => assert.ok(Math.abs(value - whole[index]) < 1e-6, `sample ${index} differs`));
  const expected = sine(VOICE_SAMPLE_RATE, whole.length);
  for (let index = 1; index < whole.length; index++) assert.ok(Math.abs(whole[index] - expected[index]) < 0.01, `sample ${index} off the curve`);
});

test('48 kHz input passes through the resampler untouched', () => {
  const input = sine(VOICE_SAMPLE_RATE, 480);
  assert.equal(new LinearResampler().process(input, VOICE_SAMPLE_RATE), input);
});

test('the queue hands out whole blocks in order and keeps the remainder', () => {
  const queue = new SampleQueue();
  queue.push(Float32Array.from({ length: 10000 }, (_, index) => index));
  const block = new Float32Array(128);
  const taken: number[] = [];
  while (queue.take(block)) taken.push(block[0], block[127]);

  assert.equal(queue.length, 10000 % 128);
  assert.deepEqual(taken.slice(0, 4), [0, 127, 128, 255]);
  assert.equal(taken.at(-1), Math.floor(10000 / 128) * 128 - 1);
});

test('timestamps stay evenly spaced through capture jitter', () => {
  const timeline = new SampleTimeline();
  const jitter = [0, 8_000, -6_000, 15_000, -12_000, 0];
  const stamps = jitter.map((offset, index) => timeline.stamp(5_000_000 + index * 10_000 + offset, 480));
  assert.deepEqual(stamps, [5_000_000, 5_010_000, 5_020_000, 5_030_000, 5_040_000, 5_050_000]);
});

test('samples the microphone lost do not leave the voice stamped in the past', () => {
  const timeline = new SampleTimeline();
  timeline.stamp(5_000_000, 480);
  assert.equal(timeline.stamp(6_010_000, 480), 6_010_000, 'a one second gap');
  assert.equal(timeline.stamp(6_020_000, 480), 6_020_000);

  let captured = 6_030_000;
  for (let index = 0; index < 200; index++, captured += 15_000) {
    const lag = captured - timeline.stamp(captured, 480);
    assert.ok(lag >= 0 && lag <= 40_000, `repeated small losses accumulated ${lag} us`);
  }
});

test('timestamps ahead of the capture fall back in line without going back in time', () => {
  const timeline = new SampleTimeline();
  let previous = timeline.stamp(5_500_000, 480);
  for (let index = 1; index <= 120; index++) {
    const stamp = timeline.stamp(5_000_000 + index * 10_000, 480);
    assert.ok(stamp > previous, 'timestamps always increase');
    previous = stamp;
  }
  assert.ok(previous - 6_200_000 <= 40_000, `still ${previous - 6_200_000} us ahead`);
});

test('the voice gate sends silence of the same chunk size and ramps when it opens or closes', () => {
  const chunk = () => new Float32Array(VOICE_CHUNK_SIZE).fill(0.5);
  const closed = chunk();
  applyTransmitGain(closed, 1.5, 0, 0);
  assert.equal(closed.length, VOICE_CHUNK_SIZE, 'a closed gate never changes the chunk size');
  assert.ok(closed.every(sample => sample === 0), 'a closed gate transmits silence');

  const open = chunk();
  applyTransmitGain(open, 1.5, 1, 1);
  assert.ok(open.every(sample => sample === 0.75), 'an open gate only applies the input volume');

  const opening = chunk();
  applyTransmitGain(opening, 1, 0, 1);
  assert.ok(opening[0] > 0 && opening[0] < 0.01, 'opening starts near silence');
  assert.ok(Math.abs((opening.at(-1) ?? 0) - 0.5) < 1e-6, 'and reaches the full voice within the chunk');
  for (let index = 1; index < opening.length; index++) assert.ok(opening[index] >= opening[index - 1], 'without a step');

  const closing = chunk();
  applyTransmitGain(closing, 1, 1, 0);
  assert.ok(closing[0] > 0.49, 'closing starts at the full voice');
  assert.ok(Math.abs(closing.at(-1) ?? 1) < 1e-6, 'and ends silent within the chunk');
});
