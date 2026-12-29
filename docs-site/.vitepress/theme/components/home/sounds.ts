/** Sons do soundboard de demonstração, sintetizados na hora: nenhum arquivo de áudio é baixado. */

type Sound = (context: AudioContext, output: AudioNode, at: number) => void;

let shared: AudioContext | null = null;

interface Tone {
  type?: OscillatorType;
  from: number;
  to?: number;
  start?: number;
  length: number;
  level?: number;
}

function tone(context: AudioContext, output: AudioNode, at: number, { type = 'sine', from, to, start = 0, length, level = 0.3 }: Tone): void {
  const begin = at + start;
  const oscillator = context.createOscillator();
  const gain = context.createGain();
  oscillator.type = type;
  oscillator.frequency.setValueAtTime(from, begin);
  if (to) oscillator.frequency.exponentialRampToValueAtTime(to, begin + length);
  gain.gain.setValueAtTime(0.0001, begin);
  gain.gain.exponentialRampToValueAtTime(level, begin + 0.012);
  gain.gain.setValueAtTime(level, begin + length * 0.6);
  gain.gain.exponentialRampToValueAtTime(0.0001, begin + length);
  oscillator.connect(gain).connect(output);
  oscillator.start(begin);
  oscillator.stop(begin + length + 0.02);
}

function noise(context: AudioContext, output: AudioNode, at: number, start: number, length: number, frequency: number, level: number): void {
  const buffer = context.createBuffer(1, Math.ceil(context.sampleRate * length), context.sampleRate);
  const data = buffer.getChannelData(0);
  for (let i = 0; i < data.length; i++) data[i] = (Math.random() * 2 - 1) * (1 - i / data.length) ** 2;
  const source = context.createBufferSource();
  const filter = context.createBiquadFilter();
  const gain = context.createGain();
  source.buffer = buffer;
  filter.type = 'bandpass';
  filter.frequency.value = frequency;
  filter.Q.value = 0.7;
  gain.gain.value = level;
  source.connect(filter).connect(gain).connect(output);
  source.start(at + start);
}

const SOUNDS: Sound[] = [
  (c, o, t) => {
    for (const [start, length] of [[0, 0.16], [0.2, 0.12], [0.36, 0.6]]) {
      for (const from of [466, 587, 698]) tone(c, o, t, { type: 'sawtooth', from, to: from * 0.97, start, length, level: 0.11 });
    }
  },
  (c, o, t) => {
    tone(c, o, t, { from: 190, to: 90, length: 0.2, level: 0.6 });
    tone(c, o, t, { from: 130, to: 60, start: 0.2, length: 0.26, level: 0.6 });
    noise(c, o, t, 0.52, 0.8, 7000, 0.7);
  },
  (c, o, t) => {
    tone(c, o, t, { type: 'square', from: 988, length: 0.08, level: 0.14 });
    tone(c, o, t, { type: 'square', from: 1319, start: 0.08, length: 0.4, level: 0.14 });
  },
  (c, o, t) => {
    for (let i = 0; i < 6; i++) tone(c, o, t, { type: 'square', from: i % 2 ? 660 : 880, start: i * 0.15, length: 0.14, level: 0.12 });
  },
  (c, o, t) => {
    [311, 294, 277].forEach((from, i) => tone(c, o, t, { type: 'sawtooth', from, start: i * 0.3, length: 0.28, level: 0.16 }));
    tone(c, o, t, { type: 'sawtooth', from: 262, to: 208, start: 0.9, length: 0.85, level: 0.18 });
  },
  (c, o, t) => {
    for (let i = 0; i < 3; i++) {
      for (let n = 0; n < 4; n++) tone(c, o, t, { from: 4300, start: i * 0.5 + n * 0.05, length: 0.035, level: 0.12 });
    }
  },
  (c, o, t) => {
    for (let i = 0; i < 3; i++) tone(c, o, t, { type: 'sawtooth', from: 1900, to: 140, start: i * 0.14, length: 0.2, level: 0.14 });
  },
  (c, o, t) => {
    for (let i = 0; i < 46; i++) noise(c, o, t, i * 0.032 + Math.random() * 0.03, 0.05, 1100 + Math.random() * 1400, 0.5 * Math.sin(((i + 4) / 52) * Math.PI));
  },
];

function output(): AudioContext {
  shared ??= new AudioContext();
  void shared.resume();
  return shared;
}

export function playSound(index: number): void {
  const context = output();
  const gain = context.createGain();
  gain.gain.value = 0.55;
  gain.connect(context.destination);
  SOUNDS[index](context, gain, context.currentTime + 0.01);
}

/** O mesmo aviso que o aplicativo toca (`SYNTH_CUES.attention`): duas notas, três vezes. */
export function playNudge(rings = 3): void {
  const context = output();
  for (let ring = 0; ring < rings; ring++) {
    for (const [offset, frequency] of [[0, 880], [0.16, 1174.66]]) {
      const start = context.currentTime + 0.01 + ring * 0.9 + offset;
      const gain = context.createGain();
      gain.gain.setValueAtTime(0.0001, start);
      gain.gain.exponentialRampToValueAtTime(0.3, start + 0.015);
      gain.gain.exponentialRampToValueAtTime(0.0001, start + 0.6);
      gain.connect(context.destination);
      for (const [multiple, level] of [[1, 1], [2, 0.25]]) {
        const partial = context.createGain();
        const oscillator = context.createOscillator();
        partial.gain.value = level;
        oscillator.frequency.value = frequency * multiple;
        oscillator.connect(partial).connect(gain);
        oscillator.start(start);
        oscillator.stop(start + 0.62);
      }
    }
  }
}
