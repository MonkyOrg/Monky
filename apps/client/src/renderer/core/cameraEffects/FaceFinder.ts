import * as tf from '@tensorflow/tfjs-core';
import type { GraphModel } from '@tensorflow/tfjs-converter';
import modelUrl from '../../assets/camera-effects/face-detector-model.json?url';
import weightsUrl from '../../assets/camera-effects/face-detector.bin?url';
import { CameraEffectError } from '../../utils/cameraEffects';
import { CameraFaceTracker, decodeFaces, FACE_CANDIDATES, FACE_INPUT_SIZE, faceInputRect } from '../../utils/cameraFaces';
import { loadCameraModel } from './cameraModel';

/** Faces move little between frames; between detections the tracked position still holds. */
const DETECTION_INTERVAL = 3;

/**
 * Finds the faces in frame without holding frames back: each detection is read when the GPU
 * is done and guides the following frames. Only the first one is worth waiting for.
 */
export class FaceFinder {
  public readonly tracker = new CameraFaceTracker();
  private pending: Promise<void> | null = null;
  private framesToSkip = 0;
  private generation = 0;
  private ready = false;

  public static async create(): Promise<FaceFinder> {
    return new FaceFinder(await loadCameraModel(modelUrl, weightsUrl));
  }

  private constructor(private readonly model: GraphModel) {}

  public reset(): void {
    this.generation++;
    this.pending = null;
    this.framesToSkip = 0;
    this.ready = false;
    this.tracker.reset();
  }

  /** `alpha` is the small matte of the same frame, used to discard faces that are not people. */
  public async observe(source: tf.Tensor4D, alpha: tf.Tensor4D): Promise<void> {
    if (this.framesToSkip > 0) this.framesToSkip--;
    else if (!this.pending) {
      this.framesToSkip = DETECTION_INTERVAL - 1;
      const generation = this.generation;
      const pending = this.detect(source, alpha, generation).catch(() => {
        // A lost context also fails the matting itself; the tracked faces stay as they were.
      }).finally(() => {
        if (generation !== this.generation) return;
        this.pending = null;
        this.ready = true;
      });
      this.pending = pending;
    }
    if (!this.ready) await this.pending;
  }

  /** Scores, then boxes, of every candidate, followed by the small matte. */
  public run(source: tf.Tensor4D, alpha: tf.Tensor4D): tf.Tensor1D {
    return tf.tidy(() => {
      const [, height, width] = source.shape;
      const rect = faceInputRect(width, height);
      // Averaging down to about twice the size first avoids the aliasing that hides faces.
      const step = Math.max(1, Math.floor(Math.max(width, height) / FACE_INPUT_SIZE / 2));
      const small = tf.image.resizeBilinear(tf.avgPool(source, step, step, 'same'), [rect.height, rect.width], false, true);
      const input = tf.sub(tf.mul(tf.pad(small, [
        [0, 0], [rect.y, FACE_INPUT_SIZE - rect.y - rect.height], [rect.x, FACE_INPUT_SIZE - rect.x - rect.width], [0, 0],
      ]), 2), 1);
      const result = this.model.execute({ input }, ['classificators', 'regressors']);
      if (!Array.isArray(result)) throw new CameraEffectError('processing');
      return tf.concat1d([...result, alpha].map(tensor => tf.reshape(tensor, [-1]) as tf.Tensor1D));
    });
  }

  private async detect(source: tf.Tensor4D, alpha: tf.Tensor4D, generation: number): Promise<void> {
    const [, height, width] = alpha.shape;
    const rect = faceInputRect(source.shape[2], source.shape[1]);
    const output = this.run(source, alpha);
    try {
      const values = await output.data();
      if (generation !== this.generation || !(values instanceof Float32Array)) return;
      const boxes = FACE_CANDIDATES * 17;
      const matte = values.subarray(boxes);
      this.tracker.update(
        decodeFaces(values.subarray(0, FACE_CANDIDATES), values.subarray(FACE_CANDIDATES, boxes), rect),
        (x, y) => matte[Math.min(height - 1, Math.floor(y * height)) * width + Math.min(width - 1, Math.floor(x * width))]);
    } finally { output.dispose(); }
  }

  /** Waits for a detection still being read, so its tensors are freed before the backend goes. */
  public async dispose(): Promise<void> {
    const pending = this.pending;
    this.reset();
    if (pending) await pending;
    this.model.dispose();
  }
}
