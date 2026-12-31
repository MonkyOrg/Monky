import * as tf from '@tensorflow/tfjs-core';
import type { GraphModel } from '@tensorflow/tfjs-converter';
import modelUrl from '../../assets/camera-effects/person-touch-model.json?url';
import weightsUrl from '../../assets/camera-effects/person-touch.bin?url';
import { CameraEffectError } from '../../utils/cameraEffects';
import type { CameraFace } from '../../utils/cameraFaces';
import type { PersonFocusWeights } from '../../utils/cameraPersonFocus';
import { loadCameraModel } from './cameraModel';

/** Longest side of the outline; the other one follows the camera's aspect ratio. */
const OUTLINE_SIDE = 512;
/** The model halves the image five times. */
const OUTLINE_STEP = 32;
/**
 * Radius of the touch that tells the model whom to outline, in face widths. Covering the face,
 * and not just a point of it, keeps the outline from switching between "head" and "person".
 */
const TOUCH_SIZE = 0.33;
const MIN_TOUCH_RADIUS = 8;
/** Each step reaches 2 grid cells further from what the matte already had. */
const REACH_STEPS = 8;
/** How sure the outline must be to bring back what the matte faded; furniture rarely gets here. */
const COMPLETE_FROM = 0.85;
const COMPLETE_TO = 0.98;
/** Share of the new outline used where the image is still; moving areas use all of it. */
const STILL_RATE = 0.25;
/** Color change, between frames, that counts as movement. */
const MOVEMENT_FROM = 0.012;
const MOVEMENT_TO = 0.04;
/** Size, in outline pixels, of the blocks compared between frames and with the background. */
const MOVEMENT_BLOCK = 8;
const BACKGROUND_BLOCK = 4;
/** Color difference from the known background that means something is in front of it. */
const BACKGROUND_FROM = 0.02;
const BACKGROUND_TO = 0.06;
/** How much the known background weighs against what the current frame shows. */
const BACKGROUND_INERTIA = 3;

function smoothStep(value: tf.Tensor, from: number, to: number): tf.Tensor {
  return tf.tidy(() => {
    const t = tf.clipByValue(tf.div(tf.sub(value, from), to - from), 0, 1);
    return tf.mul(tf.square(t), tf.sub(3, tf.mul(t, 2)));
  });
}

/** Averages blocks of a map. */
function blocks(map: tf.Tensor4D, size: number): tf.Tensor4D {
  return tf.avgPool(map, size, size, 'same');
}

/** Largest channel difference between two images. */
function difference(a: tf.Tensor, b: tf.Tensor): tf.Tensor4D {
  return tf.max(tf.abs(tf.sub(a, b)), 3, true) as tf.Tensor4D;
}

/** The current frame at the size of the outlines, and how much of a new outline to use, per pixel. */
type OutlinerFrame = { image: tf.Tensor4D; blocks: tf.Tensor4D; rate: tf.Tensor };

/**
 * Outlines whole people, including what they wear, from the position of their faces. The
 * matting model has finer edges but fades headsets and cannot tell people apart.
 */
export class PersonOutliner {
  private sizes: Record<string, tf.Tensor> = {};
  private height = 0;
  private width = 0;
  private frame: OutlinerFrame | null = null;
  /** Outlines of the previous and of the current frame, by whom they are of. */
  private previous = new Map<string, tf.Tensor4D>();
  private current = new Map<string, tf.Tensor4D>();
  /** Colors of the places seen without anybody, and how sure that is. */
  private background: { color: tf.Tensor; known: tf.Tensor } | null = null;

  public static async create(): Promise<PersonOutliner> {
    return new PersonOutliner(await loadCameraModel(modelUrl, weightsUrl));
  }

  private constructor(private readonly model: GraphModel) {}

  public resize(frameWidth: number, frameHeight: number): void {
    this.reset();
    tf.dispose(this.sizes);
    const scale = OUTLINE_SIDE / Math.max(frameWidth, frameHeight);
    const fit = (side: number) => Math.max(1, Math.round(side * scale / OUTLINE_STEP)) * OUTLINE_STEP;
    this.width = fit(frameWidth);
    this.height = fit(frameHeight);
    this.sizes = Object.fromEntries([32, 64, 128, 256, 512].map(size =>
      [`size${size}`, tf.tensor1d([this.height * size / 512, this.width * size / 512], 'int32')]));
  }

  /** Forgets the previous frames. */
  public reset(): void {
    if (this.frame) tf.dispose(this.frame);
    this.frame = null;
    for (const outlines of [this.previous, this.current]) {
      tf.dispose([...outlines.values()]);
      outlines.clear();
    }
    if (this.background) tf.dispose(this.background);
    this.background = null;
  }

  /** Starts a frame: everything below refers to it. */
  public observe(source: tf.Tensor4D): void {
    const { width, height, frame: last } = this;
    this.frame = tf.tidy(() => {
      const image = tf.image.resizeBilinear(source, [height, width], false, true);
      const small = blocks(image, MOVEMENT_BLOCK);
      if (!last) return { image: tf.keep(image), blocks: tf.keep(small), rate: tf.keep(tf.scalar(1)) };
      const moving = smoothStep(
        tf.maxPool(difference(small, last.blocks), 3, 1, 'same'), MOVEMENT_FROM, MOVEMENT_TO) as tf.Tensor4D;
      const rate = tf.add(STILL_RATE, tf.mul(1 - STILL_RATE, tf.image.resizeBilinear(moving, [height, width])));
      return { image: tf.keep(image), blocks: tf.keep(small), rate: tf.keep(rate) };
    });
    if (last) tf.dispose(last);
    tf.dispose([...this.previous.values()]);
    this.previous = this.current;
    this.current = new Map();
  }

  /**
   * Probability, per pixel of the outline, of belonging to any of the people with these faces.
   * `subject` names them: the outline of the same subject in the previous frame steadies this
   * one, because the model hesitates over details, such as fingers, even in a still image.
   */
  public outline(faces: readonly CameraFace[], subject: string): tf.Tensor4D {
    const { width, height, frame } = this;
    if (!frame) throw new CameraEffectError('processing');
    const touches = new Float32Array(width * height);
    for (const face of faces) {
      const centerX = face.x * width;
      const centerY = face.y * height;
      const radius = Math.max(MIN_TOUCH_RADIUS, face.width * width * TOUCH_SIZE);
      for (let y = Math.max(0, Math.ceil(centerY - radius)); y < height && y <= centerY + radius; y++) {
        for (let x = Math.max(0, Math.ceil(centerX - radius)); x < width && x <= centerX + radius; x++) {
          if (Math.hypot(x - centerX, y - centerY) <= radius) touches[y * width + x] = 1;
        }
      }
    }
    const last = this.previous.get(subject);
    const outline = tf.tidy(() => {
      const input = tf.concat([frame.image, tf.tensor4d(touches, [1, height, width, 1])], 3);
      const result = this.model.execute({ input, ...this.sizes });
      if (Array.isArray(result)) throw new CameraEffectError('processing');
      return (last ? tf.add(last, tf.mul(tf.sub(result, last), frame.rate)) : result) as tf.Tensor4D;
    });
    tf.dispose(this.current.get(subject));
    this.current.set(subject, tf.keep(tf.clone(outline)));
    return outline;
  }

  /**
   * Brings back what the matte faded, normally headsets, hands and fingers. Only what is
   * connected to the matte and is not the background seen there before comes back, so an
   * object next to the person is not pulled in.
   */
  public complete(
    source: tf.Tensor4D, foreground: tf.Tensor4D, alpha: tf.Tensor4D, outline: tf.Tensor4D,
    [gridHeight, gridWidth]: [number, number],
  ): { foreground: tf.Tensor4D; alpha: tf.Tensor4D } {
    return tf.tidy(() => {
      const size: [number, number] = [alpha.shape[1], alpha.shape[2]];
      const small = tf.image.resizeBilinear(outline, [gridHeight, gridWidth]);
      let reached: tf.Tensor4D = tf.minimum(tf.image.resizeBilinear(alpha, [gridHeight, gridWidth]), small);
      for (let step = 0; step < REACH_STEPS; step++) reached = tf.minimum(tf.maxPool(reached, 5, 1, 'same'), small);
      const connected = tf.div(reached, tf.maximum(small, 0.05)) as tf.Tensor4D;
      const restored = tf.mul(
        tf.mul(
          smoothStep(tf.image.resizeBilinear(outline, size), COMPLETE_FROM, COMPLETE_TO),
          tf.image.resizeBilinear(connected, size)),
        tf.sub(1, tf.image.resizeBilinear(this.matchBackground(alpha, outline), size)));
      const complete = tf.maximum(alpha, restored) as tf.Tensor4D;
      // The model only estimates colors where it saw the person; the rest comes from the camera.
      const added = tf.div(tf.sub(complete, alpha), tf.maximum(complete, 0.001));
      return {
        alpha: complete,
        foreground: tf.add(foreground, tf.mul(tf.sub(source, foreground), added)) as tf.Tensor4D,
      };
    });
  }

  /**
   * How much each place looks like the background already seen there, and learns from this
   * frame. A place never seen empty does not match, so a hand that was always there comes back.
   */
  private matchBackground(alpha: tf.Tensor4D, outline: tf.Tensor4D): tf.Tensor4D {
    const { width, height, frame, background: last } = this;
    if (!frame) throw new CameraEffectError('processing');
    const colors = blocks(frame.image, BACKGROUND_BLOCK);
    const absent = (map: tf.Tensor4D, from: number, to: number) => tf.sub(1, smoothStep(
      blocks(tf.image.resizeBilinear(map, [height, width]), BACKGROUND_BLOCK), from, to));
    const empty = tf.mul(absent(outline, 0.1, 0.4), absent(alpha, 0.05, 0.3)) as tf.Tensor4D;
    if (!last) {
      this.background = { color: tf.keep(colors), known: tf.keep(empty) };
      return tf.zerosLike(empty);
    }
    const matches = tf.mul(last.known, tf.sub(1, smoothStep(
      difference(colors, last.color), BACKGROUND_FROM, BACKGROUND_TO))) as tf.Tensor4D;
    const rate = tf.div(empty, tf.maximum(tf.add(empty, tf.mul(last.known, BACKGROUND_INERTIA)), 0.001));
    this.background = {
      color: tf.keep(tf.add(last.color, tf.mul(tf.sub(colors, last.color), rate))),
      known: tf.keep(tf.maximum(last.known, empty)),
    };
    tf.dispose(last);
    return matches;
  }

  /** Applies the choice made on the grid; between two people, the outlines draw the line. */
  public focus(
    alpha: tf.Tensor4D, weights: PersonFocusWeights, main: tf.Tensor4D | null, others: tf.Tensor4D | null,
    [gridHeight, gridWidth]: [number, number],
  ): tf.Tensor4D {
    return tf.tidy(() => {
      const size: [number, number] = [alpha.shape[1], alpha.shape[2]];
      const scaled = (values: Float32Array) => tf.image.resizeBilinear(
        tf.tensor4d(values, [1, gridHeight, gridWidth, 1]), size);
      let weight: tf.Tensor = scaled(weights.keep);
      if (main) {
        const mine = tf.image.resizeBilinear(main, size);
        let line = smoothStep(mine, 0.25, 0.5);
        if (others) line = tf.mul(line, tf.sub(1, smoothStep(tf.sub(tf.image.resizeBilinear(others, size), mine), 0, 0.3)));
        weight = tf.add(weight, tf.mul(scaled(weights.border), line));
      }
      return tf.mul(alpha, weight) as tf.Tensor4D;
    });
  }

  public dispose(): void {
    this.reset();
    tf.dispose(this.sizes);
    this.sizes = {};
    this.model.dispose();
  }
}
