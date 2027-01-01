import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  CameraEffectError, CameraFrameAdmission, DEFAULT_CAMERA_EFFECT_SETTINGS, applyChromaKey, cameraCaptureError,
  restoreCameraEffectSettings, smoothStep, writePersonMask,
} from '../src/renderer/utils/cameraEffects';
import { ProminentPersonTracker, type PersonFocusInput } from '../src/renderer/utils/cameraPersonFocus';
import {
  CameraFaceTracker, FACE_CANDIDATES, FACE_INPUT_SIZE, decodeFaces, faceInputRect, isSamePerson,
  type CameraFace,
} from '../src/renderer/utils/cameraFaces';
import { cameraImageDimensions, validateStoredCameraBackground } from '../src/renderer/utils/cameraBackgroundImage';
import { matteSide } from '../src/renderer/core/cameraEffects/matteSide';
import { CameraEffectsStore } from '../src/renderer/stores/cameraEffectsStore';
import { COLOR_PRESETS, hexToHsv, hsvToHex, isHexColor, normalizeHexColor } from '../src/renderer/utils/colors';

const defaults = () => ({ ...DEFAULT_CAMERA_EFFECT_SETTINGS });
const isSettingsError = (error: unknown) => error instanceof CameraEffectError && error.code === 'settings';

test('the shared color picker normalizes user HEX input without weakening persisted-color validation', () => {
  assert.equal(normalizeHexColor(' #0F0 '), '#00ff00');
  assert.equal(normalizeHexColor('AbC123'), '#abc123');
  assert.equal(normalizeHexColor('#FFF'), '#ffffff');
  for (const input of ['', '#', 'red', 'rgba(1,2,3,1)', '#1234', '#12345678', 'url(x)', '<svg>']) {
    assert.equal(normalizeHexColor(input), null);
  }
  assert.equal(isHexColor('#fff'), false);
  assert.equal(isHexColor('#ABCDEF'), true);
  for (const preset of COLOR_PRESETS) assert.equal(isHexColor(preset), true);
});

test('shared HSV controls represent primary colors, gray and black accurately', () => {
  for (const [h, hex] of [[0, '#ff0000'], [60, '#ffff00'], [120, '#00ff00'], [180, '#00ffff'], [240, '#0000ff'], [300, '#ff00ff']] as const) {
    assert.equal(hsvToHex({ h, s: 100, v: 100 }), hex);
    assert.deepEqual(hexToHsv(hex), { h, s: 100, v: 100 });
  }
  assert.deepEqual(hexToHsv('#000000', 240), { h: 240, s: 0, v: 0 });
  assert.deepEqual(hexToHsv('#ffffff', 120), { h: 120, s: 0, v: 100 });
  assert.equal(hsvToHex({ h: 360, s: 100, v: 100 }), '#ff0000');
  assert.equal(hsvToHex({ h: -120, s: 100, v: 100 }), '#0000ff');
  assert.equal(hsvToHex({ h: 30, s: -5, v: 200 }), '#ffffff');
  assert.equal(hsvToHex({ h: 90, s: 200, v: -10 }), '#000000');
});

test('shared RGB/HSV conversion round trips preserve exact selected colors', () => {
  for (let r = 0; r < 256; r += 17) {
    for (let g = 0; g < 256; g += 17) {
      for (let b = 0; b < 256; b += 17) {
        const color = `#${[r, g, b].map(value => value.toString(16).padStart(2, '0')).join('')}`;
        assert.equal(hsvToHex(hexToHsv(color)), color);
      }
    }
  }
});

test('shared color conversion rejects malformed numeric and text inputs explicitly', () => {
  for (const value of [NaN, Infinity, -Infinity]) {
    assert.throws(() => hsvToHex({ h: value, s: 50, v: 50 }), RangeError);
    assert.throws(() => hsvToHex({ h: 50, s: value, v: 50 }), RangeError);
    assert.throws(() => hsvToHex({ h: 50, s: 50, v: value }), RangeError);
  }
  assert.throws(() => hexToHsv('transparent'), RangeError);
});

/** A matte drawn from rows of text: '#' is a person, '.' is background. */
function matte(rows: string[]): { alpha: Float32Array; width: number; height: number } {
  const width = rows[0].length;
  const alpha = new Float32Array(rows.length * width);
  rows.forEach((row, y) => [...row].forEach((cell, x) => { alpha[y * width + x] = cell === '#' ? 0.9 : 0; }));
  return { alpha, width, height: rows.length };
}

function kept(weights: Float32Array, width: number, x: number, y: number): boolean {
  return weights[y * width + x] === 1;
}

test('the main person is the largest one, and the margin around them never reaches another person', () => {
  const tracker = new ProminentPersonTracker();
  const { alpha, width, height } = matte([
    '##.......###',
    '##.......###',
    '.........###',
    '.........###',
  ]);
  const weights = tracker.select({ alpha, width, height }).keep;
  assert.ok(kept(weights, width, 10, 2), 'The largest person is kept');
  assert.ok(kept(weights, width, 8, 1), 'Soft edges around the main person are kept');
  assert.ok(!kept(weights, width, 0, 0) && !kept(weights, width, 1, 1), 'The smaller person gets the background effect');
  assert.ok(!kept(weights, width, 4, 3), 'Far background is not kept');

  const close = matte(['###...##', '###...##']);
  const margin = new ProminentPersonTracker().select(close).keep;
  assert.ok(kept(margin, close.width, 4, 0), 'Background beside the main person is kept as its edge');
  assert.ok(!kept(margin, close.width, 6, 0), 'Even within the margin, another person is excluded');
});

test('focus stays on the current person while comparable in size and resets without anyone in view', () => {
  const tracker = new ProminentPersonTracker();
  const first = matte(['###.......##', '###.......##', '###.......##']);
  assert.ok(kept(tracker.select(first).keep, first.width, 0, 0));
  // The other person grows a little larger: the current one keeps the focus.
  const similar = matte(['###.....####', '###.....####', '###.....####']);
  const weights = tracker.select(similar).keep;
  assert.ok(kept(weights, similar.width, 0, 0) && !kept(weights, similar.width, 11, 0));
  // The other person becomes clearly larger: the focus moves.
  const larger = matte(['#.....######', '#.....######', '#.....######']);
  const moved = tracker.select(larger).keep;
  assert.ok(kept(moved, larger.width, 11, 0) && !kept(moved, larger.width, 0, 0));

  const empty = matte(['....', '....']);
  assert.ok(tracker.select(empty).keep.every((value) => value === 1),
    'Without anyone clearly present the matte is left untouched');
  assert.throws(() => tracker.select({ alpha: new Float32Array(3), width: 2, height: 2 }), (error: unknown) =>
    error instanceof CameraEffectError && error.code === 'processing');
});

/**
 * A frame drawn from rows of text: 'm' is outlined as the main person and 'o' as someone
 * else, '?' is a person nobody outlined and '.' is background.
 */
function people(rows: string[], mainFace: CameraFace, otherFaces: CameraFace[] = []) {
  const cells = rows.join('');
  const drawn = (values: string) => Float32Array.from(cells, cell => (values.includes(cell) ? 0.9 : 0));
  return {
    alpha: drawn('mo?'), main: drawn('m'), others: otherFaces.length ? drawn('o') : null,
    mainFace, otherFaces, width: rows[0].length, height: rows.length,
  };
}

/** The cells that end up in focus, border included, drawn over the same rows. */
function focused(rows: string[], { keep, border }: { keep: Float32Array; border: Float32Array }): string[] {
  const width = rows[0].length;
  return rows.map((row, y) => [...row].map((cell, x) =>
    (cell !== '.' && keep[y * width + x] + border[y * width + x] > 0 ? '#' : '.')).join(''));
}

/** The cells taken as the main person, without the border that the full-size outlines settle. */
function owned(rows: string[], input: PersonFocusInput, tracker = new ProminentPersonTracker()): string[] {
  tracker.select(input);
  return rows.map((row, y) => [...row].map((_cell, x) =>
    (tracker.inFocus?.((x + 0.5) / row.length, (y + 0.5) / rows.length) ? '#' : '.')).join(''));
}

/** A face centered on a cell of a grid. */
function faceAt(rows: string[], x: number, y: number, size = 2): CameraFace {
  const width = rows[0].length;
  return { x: (x + 0.5) / width, y: (y + 0.5) / rows.length, width: size / width, height: size / rows.length };
}

test('someone touching the main person is left out of the focus', () => {
  const rows = [
    '..mmmm..oooo..',
    '..mmmm..oooo..',
    '..mmmmooooo...',
    '.mmmmmmoooo...',
    '.mmmmmmoooo...',
    '.mmmmmmoooo...',
  ];
  const tracker = new ProminentPersonTracker();
  const input = people(rows, faceAt(rows, 3, 1), [faceAt(rows, 9, 1)]);
  const { keep, border } = tracker.select(input);
  const at = (x: number, y: number) => y * input.width + x;
  assert.ok(keep[at(2, 1)] === 1 && keep[at(2, 5)] === 1, 'The main person stays');
  assert.ok([8, 9, 10, 11].every(x => keep[at(x, 0)] === 0), 'The other person gets the background effect');
  assert.ok(keep[at(7, 4)] === 0 && border[at(7, 4)] === 1 && border[at(6, 4)] === 1,
    'Where they touch, the full-size outlines draw the line');
  assert.ok(tracker.inFocus?.(3.5 / 14, 1.5 / 6) && !tracker.inFocus?.(9.5 / 14, 1.5 / 6));
});

test('body parts the outline missed stay with the main person, but not a stranger behind them', () => {
  const profile = [
    '...mmm....',
    '...mmm....',
    '...???....',
    '..?????...',
    '..?????...',
  ];
  const torso = new ProminentPersonTracker().select(people(profile, faceAt(profile, 4, 0)));
  assert.deepEqual(focused(profile, torso), ['...###....', '...###....', '...###....', '..#####...', '..#####...'],
    'A torso the outline missed is still theirs');

  const hand = ['.......?..', '.mmmmmmm..', '.mmmmmmm..', '.mmmmmmm..'];
  assert.equal(focused(hand, new ProminentPersonTracker().select(people(hand, faceAt(hand, 3, 1))))[0], '.......#..',
    'A raised hand is small enough to be theirs');

  const behind = [
    '.......???',
    '.mmmmmm???',
    '.mmmmmm???',
    '.mmmmmm...',
    '.mmmmmm...',
  ];
  const { keep } = new ProminentPersonTracker().select(people(behind, faceAt(behind, 3, 2)));
  assert.ok([0, 1, 2].every(y => keep[y * 10 + 9] === 0), 'Someone behind whose face was not found is not theirs');
});

test("someone's arm across the main person goes away with the rest of them", () => {
  // The outline of the other person only got the head; the arm reaches under the main face.
  const rows = [
    '........mmmm..',
    '..oo....mmmm..',
    '..oo....mmmm..',
    '.????...mmmm..',
    '.???????????m.',
    '.???????????m.',
    '.????..mmmmmm.',
  ];
  const input = people(rows, faceAt(rows, 9, 1), [faceAt(rows, 2, 1)]);
  const rowsInFocus = focused(rows, new ProminentPersonTracker().select(input));
  assert.ok(rowsInFocus.every(row => row.slice(0, 6) === '......'), rowsInFocus.join('\n'));

  // Here the arm covers the area right below the main face, but their body was outlined.
  const across = [
    '..oo....mmmm..',
    '..oo....mmmm..',
    '.????...mmmm..',
    '.??????????mm.',
    '.??????????mm.',
    '.????..mmmmmm.',
  ];
  assert.deepEqual(owned(across, people(across, faceAt(across, 9, 1), [faceAt(across, 2, 1)])),
    across.map(row => row.replaceAll('m', '#').replace(/[^#]/g, '.')));
});

test('when two bodies form a single part, each person keeps their side of it', () => {
  // The outlines only got the heads.
  const rows = [
    '..mm......oo..',
    '..mm......oo..',
    '.????....????.',
    '.????????????.',
    '.????????????.',
    '.????????????.',
  ];
  const mine = owned(rows, people(rows, faceAt(rows, 2.5, 0.5), [faceAt(rows, 10.5, 0.5)]));
  assert.deepEqual(mine, [
    '..##..........',
    '..##..........',
    '.####.........',
    '.######.......',
    '.######.......',
    '.######.......',
  ]);
});

test('someone coming in from the side is not the main person, even if the outline leaks onto them', () => {
  const rows = ['..mmm.....', '..mmm.....', '.mmmmm..mm', '.mmmmm..mm'];
  const sides = focused(rows, new ProminentPersonTracker().select(people(rows, faceAt(rows, 3, 0))));
  assert.deepEqual(sides, ['..###.....', '..###.....', '.#####....', '.#####....']);

  const hand = ['..mmm.....', '..mmm.....', '.mmmmm.mm.', '.mmmmm.mm.'];
  assert.deepEqual(focused(hand, new ProminentPersonTracker().select(people(hand, faceAt(hand, 3, 0)))).at(-1),
    '.#####.##.', 'A hand that comes from below is theirs');
});

test('a part of someone else does not come back when their face is lost', () => {
  const rows = [
    '..mmmm.oo...',
    '..mmmm.oo...',
    '..mmmmoo....',
    '.mmmmmm.....',
    '.mmmmmm.....',
    '.mmmmmm.....',
  ];
  const tracker = new ProminentPersonTracker();
  tracker.select(people(rows, faceAt(rows, 3, 1), [faceAt(rows, 7, 0)]));
  const lost = rows.map(row => row.replaceAll('o', '.'));
  lost[2] = '..mmmm??....';
  const input = people(lost, faceAt(lost, 3, 1));
  assert.equal(owned(lost, input, tracker)[2], '..####......');
  assert.equal(owned(lost, input)[2], '..######....',
    'Without that history it would be a hand');
});

test('what shows up beside the head after someone went behind it is not the main person', () => {
  const rows = ['.mmmmmmm??', '.mmmmmmm..', '.mmmmmmm..', '.mmmmmmm..'];
  const input = people(rows, faceAt(rows, 3, 1));
  assert.equal(owned(rows, input)[0], '.#########');
  assert.equal(owned(rows, { ...input, hiddenBehind: true })[0], '.#######..');
});

test('someone standing in front of the main person does not take their place', () => {
  const before = ['..mmmmmm..', '..mmmmmm..', '..mmmmmm..'];
  const tracker = new ProminentPersonTracker();
  tracker.select(people(before, faceAt(before, 4, 0)));
  const during = ['..??oooooo', '..??oooooo', '..??oooooo'];
  const input = { ...people(during, faceAt(during, 4, 0), [faceAt(during, 6, 0)]), covered: true };
  for (let frame = 0; frame < 3; frame++) {
    assert.deepEqual(focused(during, tracker.select(input)), Array(3).fill('..##......'), 'Only what still shows of them stays');
  }
  assert.deepEqual(focused(before, tracker.select(people(before, faceAt(before, 4, 0)))), Array(3).fill('..######..'));
});

test('without the main face, the others are still kept out of the focus', () => {
  const rows = ['mmmm..oooooo', 'mmmm..oooooo'];
  const tracker = new ProminentPersonTracker();
  const input = people(rows, faceAt(rows, 1, 0), [faceAt(rows, 8, 0)]);
  tracker.select(input);
  const { keep } = tracker.select({ ...input, main: null, mainFace: null });
  assert.ok(keep[0] === 1 && keep[8] === 0, 'Turning away does not hand the focus to someone larger');
});

test('detections become faces in frame coordinates, without duplicates or weak candidates', () => {
  const rect = faceInputRect(1280, 720);
  assert.deepEqual(rect, { x: 0, y: 28, width: FACE_INPUT_SIZE, height: 72 });
  assert.deepEqual(faceInputRect(720, 1280), { x: 28, y: 0, width: 72, height: FACE_INPUT_SIZE });

  const scores = new Float32Array(FACE_CANDIDATES).fill(-10);
  const values = new Float32Array(FACE_CANDIDATES * 16);
  const candidate = (index: number, score: number, offsetX = 0) => {
    scores[index] = score;
    values.set([offsetX, 0, 32, 32], index * 16);
  };
  // Two candidates per cell of 8 pixels: this one is centered at pixel (68, 68).
  const center = (8 * 16 + 8) * 2;
  candidate(center, 3);
  candidate(center + 1, 2, 1);
  candidate((8 * 16 + 1) * 2, -2);
  // Inside the bars that complete the square, so outside the camera's image.
  candidate(8 * 2, 3);
  const faces = decodeFaces(scores, values, rect);
  assert.equal(faces.length, 1);
  assert.deepEqual([faces[0].x, faces[0].y, faces[0].width, faces[0].height], [68 / 128, 40 / 72, 32 / 128, 32 / 72]);
});

const seen = (x: number, y: number, size: number, score = 0.9) => ({ x, y, width: size, height: size, score });
const solid = () => 1;

test('the main face is the most prominent one and is not given up for a similar one', () => {
  const tracker = new CameraFaceTracker();
  tracker.update([seen(0.5, 0.5, 0.2), seen(0.1, 0.2, 0.22)], solid);
  assert.equal(tracker.main(null)?.x, 0.5, 'A centered face wins over one barely larger in a corner');
  tracker.update([seen(0.5, 0.5, 0.2), seen(0.6, 0.2, 0.24)], solid);
  assert.equal(tracker.main(null)?.x, 0.5, 'A slightly larger face does not take the focus');
  const closer = (detections: number) => {
    for (let detection = 0; detection < detections; detection++) {
      tracker.update([seen(0.5, 0.5, 0.2), seen(0.6, 0.2, 0.45)], solid);
    }
  };
  closer(12);
  assert.equal(tracker.main(null)?.x, 0.5, 'Someone who just walks by close to the camera does not either');
  for (let detection = 0; detection < 20; detection++) tracker.update([seen(0.5, 0.5, 0.2)], solid);
  assert.equal(tracker.main(null)?.x, 0.5, 'Time out of view does not count');
  closer(12);
  assert.equal(tracker.main(null)?.x, 0.5, 'Walking by twice does not add up');
  closer(12);
  assert.equal(tracker.main(null)?.x, 0.6, 'Someone clearly closer who stays there does');
});

test('people who cross keep their own identity, even while one of them is hidden', () => {
  const tracker = new CameraFaceTracker();
  const at = (step: number) => [seen(0.2 + step * 0.05, 0.5, 0.15), seen(0.8 - step * 0.05, 0.45, 0.13)];
  tracker.update(at(0), solid);
  const [first, second] = tracker.faces.map(face => face.id);
  for (let step = 1; step <= 12; step++) {
    // Around the middle, whoever is behind is not detected.
    tracker.update(step >= 5 && step <= 7 ? at(step).slice(0, 1) : at(step), solid);
  }
  assert.equal(tracker.faces.length, 2);
  assert.ok((tracker.faces.find(face => face.id === first)?.x ?? 0) > 0.7);
  assert.ok((tracker.faces.find(face => face.id === second)?.x ?? 1) < 0.3);
});

test('someone who disappears beside the main person may be behind them for a while', () => {
  const tracker = new CameraFaceTracker();
  const main = seen(0.5, 0.5, 0.2);
  tracker.update([main, seen(0.75, 0.5, 0.15)], solid);
  tracker.main(null);
  tracker.update([main, seen(0.7, 0.5, 0.15)], solid);
  assert.equal(tracker.hiddenBehind, false);
  tracker.update([main], solid);
  assert.equal(tracker.hiddenBehind, true);
  for (let detection = 0; detection < 80; detection++) tracker.update([main], solid);
  assert.equal(tracker.hiddenBehind, false);
});

test('a face that turns away is kept while its person is there, and forgotten when they leave', () => {
  const tracker = new CameraFaceTracker();
  tracker.update([seen(0.5, 0.5, 0.2)], solid);
  const main = tracker.main(null);
  for (let missed = 0; missed < 10; missed++) tracker.update([], solid);
  assert.deepEqual([tracker.main(null)?.x, tracker.main(null)?.y], [main?.x, main?.y]);
  tracker.update([], () => 0);
  assert.equal(tracker.faces.length, 0);
  assert.equal(tracker.main(null), null);

  tracker.update([seen(0.8, 0.5, 0.2)], solid);
  assert.equal(tracker.main(() => false), null, 'Someone outside the area in focus is not the main person facing away');
  assert.equal(tracker.main(() => true)?.x, 0.8);
});

test('faces drawn on the background and weak detections are ignored', () => {
  const tracker = new CameraFaceTracker();
  tracker.update([seen(0.2, 0.5, 0.2), seen(0.7, 0.5, 0.2, 0.4)], x => (x > 0.5 ? 1 : 0));
  assert.equal(tracker.faces.length, 0);
});

test('someone who moved too fast to follow does not become a second person', () => {
  const tracker = new CameraFaceTracker();
  tracker.update([seen(0.3, 0.5, 0.1)], solid);
  tracker.main(null);
  tracker.update([seen(0.6, 0.5, 0.1)], solid);
  assert.equal(tracker.faces.length, 2);
  assert.ok(isSamePerson(new Float32Array([1, 1, 1, 0]), new Float32Array([0, 1, 1, 0])));
  assert.ok(!isSamePerson(new Float32Array([1, 1, 0, 0]), new Float32Array([0, 0, 1, 1])));
  assert.equal(tracker.resolveRepeated(), 'dropped');
  assert.equal(tracker.faces.length, 1);
  assert.equal(tracker.main(null)?.x, 0.6);
});

test('someone already being followed who stands in front of the main person does not become them', () => {
  const tracker = new CameraFaceTracker();
  tracker.update([seen(0.5, 0.5, 0.2), seen(0.8, 0.5, 0.15)], solid);
  const main = tracker.main(null)?.id;
  tracker.update([seen(0.5, 0.5, 0.2), seen(0.73, 0.5, 0.15)], solid);
  tracker.update([seen(0.66, 0.5, 0.15)], solid);
  assert.equal(tracker.resolveRepeated(), 'covered');
  assert.equal(tracker.main(null)?.id, main);
});

test('frame admission follows capture timestamps, never duplicating frames or drifting with batched delivery', () => {
  for (const [sourceFps, targetFps, expected] of [[60, 30, 30], [120, 30, 30], [30, 30, 30], [30, 60, 30], [24, 20, 20]]) {
    const admission = new CameraFrameAdmission();
    let admitted = 0;
    for (let frame = 0; frame < sourceFps * 5; frame++) {
      const jitter = frame % 2 ? -0.1 : 0.1;
      if (admission.admit(frame * 1000 / sourceFps + jitter, targetFps) && frame >= sourceFps) admitted++;
    }
    assert.ok(Math.abs(admitted / 4 - expected) <= 1, `${sourceFps} -> ${targetFps} FPS admitted ${admitted / 4}`);
  }
  const admission = new CameraFrameAdmission();
  assert.equal(admission.admit(0, 30), true);
  assert.equal(admission.admit(10, 30), false, 'A frame before the next slot is dropped');
  assert.equal(admission.admit(500, 30), true, 'A late frame after a stall is admitted once');
  assert.equal(admission.admit(501, 30), false, 'A stall never releases a burst of catch-up frames');
  admission.reset();
  assert.equal(admission.admit(502, 30), true, 'A reset cadence admits the next frame immediately');
});

test('person masks use foreground confidence with an adjustable threshold and feather', () => {
  const confidence = new Float32Array([0.1, 0.55, 0.95]);
  const rgba = new Uint8ClampedArray(12);
  writePersonMask(confidence, rgba, 55, 10);
  assert.deepEqual([...rgba], [255, 255, 255, 0, 255, 255, 255, 128, 255, 255, 255, 255]);
  writePersonMask(confidence, rgba, 70, 0);
  assert.deepEqual([rgba[3], rgba[7], rgba[11]], [0, 0, 255]);
  assert.throws(() => writePersonMask(new Float32Array([NaN]), new Uint8ClampedArray(4), 55, 10), CameraEffectError);
  assert.throws(() => writePersonMask(confidence, new Uint8ClampedArray(4), 55, 10), CameraEffectError);
  assert.equal(smoothStep(1, 1, 0.9), 0);
  assert.equal(smoothStep(1, 1, 1), 1);
});

test('physical chroma removes light and dark green while preserving neutral and non-key pixels', () => {
  const rgba = new Uint8ClampedArray([
    0, 255, 0, 255, 0, 60, 0, 255, 200, 20, 20, 255,
    255, 255, 255, 255, 0, 0, 0, 255, 128, 128, 128, 255,
  ]);
  applyChromaKey(rgba, { ...defaults(), mode: 'chroma' });
  assert.deepEqual([rgba[3], rgba[7], rgba[11], rgba[15], rgba[19], rgba[23]], [0, 0, 255, 255, 255, 255]);
  assert.deepEqual([...rgba.slice(8, 12)], [200, 20, 20, 255]);
});

test('chroma tolerance and green spill suppression remain independently adjustable', () => {
  const pixel = new Uint8ClampedArray([40, 160, 35, 255]);
  const strict = pixel.slice();
  const permissive = pixel.slice();
  applyChromaKey(strict, { ...defaults(), mode: 'chroma', keyTolerance: 5, spillReduction: 0 });
  applyChromaKey(permissive, { ...defaults(), mode: 'chroma', keyTolerance: 60, spillReduction: 0 });
  assert.equal(strict[3], 255);
  assert.equal(permissive[3], 0);
  const spill = pixel.slice();
  applyChromaKey(spill, { ...defaults(), mode: 'chroma', keyTolerance: 5, spillReduction: 100 });
  assert.equal(spill[3], strict[3]);
  assert.ok(spill[1] < strict[1]);
});

test('neutral and near-black keys distinguish luminance and preserve different foregrounds', () => {
  for (const keyColor of ['#000000', '#ffffff', '#808080', '#808182', '#7f8081', '#7f817f', '#010102', '#000005', '#010503', '#fefefd']) {
    const settings = restoreCameraEffectSettings({ ...defaults(), mode: 'chroma', keyColor, spillReduction: 100 });
    const rgb = [1, 3, 5].map(offset => parseInt(keyColor.slice(offset, offset + 2), 16));
    const opposite = rgb[0] >= 128 ? 0 : 255;
    const pixels = new Uint8ClampedArray([
      ...rgb, 255, opposite, opposite, opposite, 255, 255, 0, 0, 255, 0, 255, 0, 255,
    ]);
    applyChromaKey(pixels, settings);
    assert.deepEqual([pixels[3], pixels[7], pixels[11], pixels[15]], [0, 255, 255, 255], keyColor);
    assert.deepEqual([...pixels.slice(12, 16)], [0, 255, 0, 255], 'Neutral keys do not invent green spill suppression');
  }
});

test('dark saturated keys remove exact matches throughout the low-RGB range without near-black bypass', () => {
  for (let r = 0; r < 16; r++) {
    for (let g = 0; g < 16; g++) {
      for (let b = 0; b < 16; b++) {
        const keyColor = `#${[r, g, b].map(value => value.toString(16).padStart(2, '0')).join('')}`;
        const settings = restoreCameraEffectSettings({ ...defaults(), mode: 'chroma', keyColor, keyTolerance: 5 });
        const pixels = new Uint8ClampedArray([r, g, b, 255, 255, 255, 255, 255]);
        applyChromaKey(pixels, settings);
        assert.equal(pixels[3], 0, keyColor);
        assert.deepEqual([...pixels.slice(4)], [255, 255, 255, 255], keyColor);
      }
    }
  }
});

test('neutral-key lighting tolerance and soft edges are adjustable without changing RGB colors', () => {
  const pixel = new Uint8ClampedArray([176, 176, 176, 255]);
  for (const [keyTolerance, keySoftness, expected] of [[5, 1, 255], [25, 1, 0]] as const) {
    const result = pixel.slice();
    applyChromaKey(result, { ...defaults(), mode: 'chroma', keyColor: '#808080', keyTolerance, keySoftness });
    assert.equal(result[3], expected);
    assert.deepEqual([...result.slice(0, 3)], [176, 176, 176]);
  }
  const soft = pixel.slice();
  applyChromaKey(soft, { ...defaults(), mode: 'chroma', keyColor: '#808080', keyTolerance: 15, keySoftness: 10 });
  assert.ok(soft[3] > 0 && soft[3] < 255);
});

test('the full RGB key range persists and removes exact matching pixels, including black and near-neutral colors', () => {
  for (let r = 0; r < 256; r += 17) {
    for (let g = 0; g < 256; g += 17) {
      for (let b = 0; b < 256; b += 17) {
        const keyColor = `#${[r, g, b].map(value => value.toString(16).padStart(2, '0')).join('')}`;
        const settings = restoreCameraEffectSettings({ ...defaults(), mode: 'chroma', keyColor });
        const pixel = new Uint8ClampedArray([r, g, b, 255]);
        applyChromaKey(pixel, settings);
        assert.equal(settings.keyColor, keyColor);
        assert.equal(pixel[3], 0, keyColor);
      }
    }
  }
  for (const keyColor of ['#gggggg', 'black', '#000', '', '#00000000']) {
    assert.throws(() => applyChromaKey(new Uint8ClampedArray(4), { ...defaults(), keyColor }), isSettingsError);
  }
  assert.throws(() => applyChromaKey(new Uint8ClampedArray(3), defaults()), CameraEffectError);
});

function png(width: number, height: number): Uint8Array<ArrayBuffer> {
  const bytes = new Uint8Array(24);
  const view = new DataView(bytes.buffer);
  view.setUint32(0, 0x89504e47);
  view.setUint32(4, 0x0d0a1a0a);
  view.setUint32(12, 0x49484452);
  view.setUint32(16, width);
  view.setUint32(20, height);
  return bytes;
}

test('image headers are bounded before decoding, including dishonest MIME types', () => {
  assert.deepEqual(cameraImageDimensions(png(1920, 1080), 'image/png'), { width: 1920, height: 1080 });
  assert.throws(() => cameraImageDimensions(png(20000, 20000), 'image/png'),
    (error: unknown) => error instanceof CameraEffectError && error.code === 'imageSize');
  assert.throws(() => cameraImageDimensions(png(8192, 8192), 'image/png'),
    (error: unknown) => error instanceof CameraEffectError && error.code === 'imageSize');
  for (const [bytes, mime] of [
    [png(10, 10), 'image/jpeg'],
    [new Uint8Array([0xff, 0xd8, 0xff]), 'image/jpeg'],
    [new TextEncoder().encode('<svg onload="alert(1)"></svg>'), 'image/png'],
    [png(10, 10), 'image/svg+xml'],
  ] as const) assert.throws(() => cameraImageDimensions(bytes, mime), CameraEffectError);
});

test('JPEG and WebP dimensions are parsed without loading an image decoder', () => {
  const jpeg = new Uint8Array([0xff, 0xd8, 0xff, 0xc0, 0, 9, 8, 0, 90, 1, 64, 1, 1, 0xff, 0xd9]);
  assert.deepEqual(cameraImageDimensions(jpeg, 'image/jpeg'), { width: 320, height: 90 });
  const webp = new Uint8Array(30);
  const view = new DataView(webp.buffer);
  view.setUint32(0, 0x52494646);
  view.setUint32(8, 0x57454250);
  view.setUint32(12, 0x56503858);
  view.setUint32(16, 10, true);
  webp[24] = 63;
  webp[25] = 1;
  webp[27] = 89;
  assert.deepEqual(cameraImageDimensions(webp, 'image/webp'), { width: 320, height: 90 });
});

test('saved images cannot exceed the normalized processing dimensions', async () => {
  const image = (width: number, height: number) => ({
    id: 'fixture', name: 'fixture.png', blob: new Blob([png(width, height)], { type: 'image/png' }),
  });
  await validateStoredCameraBackground(image(1280, 720));
  await assert.rejects(validateStoredCameraBackground(image(1282, 720)),
    (error: unknown) => error instanceof CameraEffectError && error.code === 'imageSize');
  await assert.rejects(validateStoredCameraBackground(image(720, 1280)),
    (error: unknown) => error instanceof CameraEffectError && error.code === 'imageSize');
});

test('unavailable persistent storage does not masquerade as an Off preference', async () => {
  const original = Object.getOwnPropertyDescriptor(globalThis, 'indexedDB');
  Object.defineProperty(globalThis, 'indexedDB', { configurable: true, value: undefined });
  try {
    const store = new CameraEffectsStore();
    await assert.rejects(store.load(), (error: unknown) => error instanceof CameraEffectError && error.code === 'storage');
    assert.equal(store.isLoaded, false);
    await assert.rejects(store.update({ mode: 'blur' }), CameraEffectError);
    assert.equal(store.isLoaded, false);
  } finally {
    if (original) Object.defineProperty(globalThis, 'indexedDB', original);
    else Reflect.deleteProperty(globalThis, 'indexedDB');
  }
});

test('device errors retain actionable distinctions without leaking raw Error messages', () => {
  assert.equal(cameraCaptureError(new DOMException('denied', 'NotAllowedError')).code, 'permission');
  assert.equal(cameraCaptureError(new DOMException('missing', 'NotFoundError')).code, 'device');
  const processing = new CameraEffectError('processing');
  assert.equal(cameraCaptureError(processing), processing);
  assert.equal(cameraCaptureError(new Error('device-internal-detail')).code, 'camera');
});

test('the larger matte is only used where a real GPU can keep up with it', () => {
  const side = (renderer: string | null) => matteSide({
    getExtension: () => renderer === null ? null : { UNMASKED_RENDERER_WEBGL: 37446 },
    getParameter: () => renderer,
  } as unknown as WebGL2RenderingContext);
  for (const renderer of [
    'ANGLE (Microsoft, Microsoft Basic Render Driver (0x0000008C) Direct3D11 vs_5_0 ps_5_0, D3D11)',
    'ANGLE (Google, Vulkan 1.3.0 (SwiftShader Device (Subzero) (0x0000C0DE)), SwiftShader driver)',
    'ANGLE (Mesa, llvmpipe (LLVM 15.0.7, 256 bits), OpenGL 4.5)',
  ]) assert.equal(side(renderer), 480, renderer);
  for (const renderer of [
    'ANGLE (NVIDIA, NVIDIA GeForce RTX 3060 (0x00002503) Direct3D11 vs_5_0 ps_5_0, D3D11)',
    'ANGLE (Intel, Intel(R) UHD Graphics 620 (0x00005917) Direct3D11 vs_5_0 ps_5_0, D3D11)',
    'ANGLE (Apple, ANGLE Metal Renderer: Apple M1, Unspecified Version)', null,
  ]) assert.equal(side(renderer), 640, String(renderer));
});
