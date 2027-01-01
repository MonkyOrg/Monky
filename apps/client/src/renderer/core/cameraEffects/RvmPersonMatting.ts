import * as tf from '@tensorflow/tfjs-core';
import type { GraphModel } from '@tensorflow/tfjs-converter';
import { MathBackendWebGL } from '@tensorflow/tfjs-backend-webgl';
import { MathBackendCPU } from '@tensorflow/tfjs-backend-cpu';
import modelUrl from '../../assets/camera-effects/rvm-model.json?url';
import weightsUrl from '../../assets/camera-effects/rvm-mobilenetv3.bin?url';
import { CameraEffectError, needsPersonSegmentation, type CameraEffectSettings } from '../../utils/cameraEffects';
import { isSamePerson, type CameraFace, type TrackedFace } from '../../utils/cameraFaces';
import { ProminentPersonTracker } from '../../utils/cameraPersonFocus';
import { CameraGpuCompositor } from './CameraGpuCompositor';
import { matteSide } from './matteSide';
import { hasWebglAcceleration } from './webglAcceleration';
import { loadCameraModel } from './cameraModel';
import { FaceFinder } from './FaceFinder';
import { PersonOutliner } from './PersonOutliner';

const MODEL_OUTPUTS = ['fgr', 'pha', 'r1o', 'r2o', 'r3o', 'r4o'];
/** Longest side of the grid used to tell people apart; enough for faces at call distance. */
const FOCUS_GRID = 128;
/** Outlines drawn for each frame, one per person; from there on people share the last one. */
const MAX_OUTLINES = 3;
/**
 * How much the shadows are raised for the matting model. A strong light makes the camera darken
 * everything else, and with that contrast the model stops seeing overexposed hands as a person.
 * More than this and the dark things people wear blend into the background.
 */
const SHADOW_LIFT = 0.14;
/** Average brightness from which the shadows start to be raised, and the one with the full lift. */
const LIFT_FROM = 0.4;
const FULL_LIFT_AT = 0.2;
/** Brightness of a washed out area, and how much of the picture it takes for no lift and for the full one. */
const WASHED_OUT = 0.93;
const LIFT_FROM_WASHED_OUT = 0.01;
const FULL_LIFT_AT_WASHED_OUT = 0.04;
let modForwarded = false;

/** On Safari TensorFlow insists on a page canvas, which a worker does not have; OffscreenCanvas works there. */
function allowWorkerWebgl(): void {
  tf.env().set('IS_SAFARI', false);
}

// WebGL has no CPU path for FloorMod, so RVM's tiny padding math ran on the GPU and
// was read back synchronously. Computing it on the CPU avoids those stalls and keeps
// the padding valid while compiling only (where GPU outputs are never written).
function forwardShapeModToCpu(): void {
  const original = tf.getKernel(tf.Mod, 'webgl');
  if (modForwarded || !original) return;
  modForwarded = true;
  tf.unregisterKernel(tf.Mod, 'webgl');
  tf.registerKernel({
    kernelName: tf.Mod, backendName: 'webgl', kernelFunc: args => {
      const { backend, inputs: { a, b } } = args;
      if (!(backend instanceof MathBackendWebGL) || !a || !b || a.dtype !== 'int32' || b.dtype !== 'int32'
        || a.shape.join() !== b.shape.join() || !backend.shouldExecuteOnCPU([a, b])) return original.kernelFunc(args);
      const x = backend.readSync(a.dataId);
      const y = backend.readSync(b.dataId);
      if (!(x instanceof Int32Array) || !(y instanceof Int32Array) || y.includes(0)) return original.kernelFunc(args);
      return backend.makeTensorInfo(a.shape, 'int32', x.map((value, i) => ((value % y[i]) + y[i]) % y[i]));
    },
  });
}

export class RvmPersonMatting {
  private recurrent: tf.Tensor[] = [];
  private ratio: tf.Scalar | null = null;
  private size = '';
  private grid: [height: number, width: number] = [1, 1];
  private disposed = false;
  private readonly focus = new ProminentPersonTracker();
  private readonly compositor: CameraGpuCompositor;
  private readonly matteSide: number;

  public static async create(): Promise<RvmPersonMatting> {
    const loaded: { dispose(): unknown }[] = [];
    const keep = async <T extends { dispose(): unknown }>(loading: Promise<T>): Promise<T> => {
      const result = await loading;
      loaded.push(result);
      return result;
    };
    try {
      if (!hasWebglAcceleration((attributes) => new OffscreenCanvas(1, 1).getContext('webgl2', attributes))) {
        throw new CameraEffectError('acceleration');
      }
      allowWorkerWebgl();
      if (!tf.findBackendFactory('cpu')) tf.registerBackend('cpu', () => new MathBackendCPU(), 1);
      if (!tf.findBackendFactory('webgl')) tf.registerBackend('webgl', () => new MathBackendWebGL(), 2);
      if (!await tf.setBackend('webgl')) throw new CameraEffectError('unsupported');
      await tf.ready();
      forwardShapeModToCpu();
      const backend = tf.backend();
      if (!(backend instanceof MathBackendWebGL)) throw new CameraEffectError('unsupported');
      const loading = [
        keep(loadCameraModel(modelUrl, weightsUrl)), keep(FaceFinder.create()), keep(PersonOutliner.create()),
      ] as const;
      await Promise.allSettled(loading);
      const [model, faces, outliner] = await Promise.all(loading);
      return new RvmPersonMatting(model, backend, faces, outliner);
    } catch (error) {
      for (const resource of loaded) void resource.dispose();
      tf.removeBackend('webgl');
      if (error instanceof CameraEffectError) throw error;
      throw new CameraEffectError('model', { cause: error });
    }
  }

  private constructor(
    private readonly model: GraphModel, private readonly backend: MathBackendWebGL,
    private readonly faces: FaceFinder, private readonly outliner: PersonOutliner,
  ) {
    const { gl } = backend.getGPGPUContext();
    this.compositor = CameraGpuCompositor.forMatting(gl);
    this.matteSide = matteSide(gl);
    this.reset();
  }

  public reset(): void {
    this.focus.reset();
    this.faces.reset();
    this.outliner.reset();
    tf.dispose(this.recurrent);
    this.ratio?.dispose();
    this.ratio = null;
    this.recurrent = [tf.scalar(0), tf.scalar(0), tf.scalar(0), tf.scalar(0)];
    this.size = '';
  }

  private async waitForGpu(): Promise<void> {
    const gpu = this.backend.getGPGPUContext();
    if (gpu.gl.isContextLost()) throw new CameraEffectError('processing');
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      await Promise.race([
        gpu.createAndWaitForFence(),
        new Promise<never>((_, reject) => {
          timer = setTimeout(() => reject(new CameraEffectError('processing', {
            cause: new Error('The GPU did not finish the camera frame in time'),
          })), 6000);
        }),
      ]);
      if (gpu.gl.isContextLost()) throw new CameraEffectError('processing');
    } finally { clearTimeout(timer); }
  }

  // The first inference would compile ~370 WebGL programs one at a time, which
  // dominated the first blur (#878). Compile-only mode queues them all so the
  // driver can link them in parallel (KHR_parallel_shader_compile), off the frame path.
  private async warmUp(width: number, height: number, ratio: tf.Scalar): Promise<void> {
    const owned: tf.Tensor[] = [tf.zeros([1, height, width, 3])];
    try {
      tf.env().set('ENGINE_COMPILE_ONLY', true);
      try {
        const result = await this.model.executeAsync({
          src: owned[0], downsample_ratio: ratio,
          r1i: this.recurrent[0], r2i: this.recurrent[1], r3i: this.recurrent[2], r4i: this.recurrent[3],
        }, MODEL_OUTPUTS);
        owned.push(...(Array.isArray(result) ? result : [result]));
        const lit = this.liftShadows(owned[0] as tf.Tensor4D);
        owned.push(lit.image, lit.lift, this.restoreShadows(owned[1] as tf.Tensor4D, lit.lift));
        this.warmUpPeople(owned[0] as tf.Tensor4D, owned[1] as tf.Tensor4D, owned[2] as tf.Tensor4D);
      } finally { tf.env().set('ENGINE_COMPILE_ONLY', false); }
      await this.backend.checkCompileCompletionAsync();
      this.backend.getUniformLocations();
    } catch {
      // The real inference compiles whatever is still missing.
    } finally { tf.dispose(owned); }
  }

  /** Same steps as a real frame with two people, so both focus modes start compiled. */
  private warmUpPeople(source: tf.Tensor4D, foreground: tf.Tensor4D, alpha: tf.Tensor4D): void {
    const face: CameraFace = { x: 0.5, y: 0.5, width: 0.2, height: 0.2 };
    try {
      tf.tidy(() => {
        this.faces.run(source, tf.image.resizeBilinear(alpha, this.grid));
        const empty = new Float32Array(this.grid[0] * this.grid[1]);
        // The second frame is the one that compares with a previous one.
        for (let frame = 0; frame < 2; frame++) {
          this.outliner.observe(source);
          const single = this.outliner.outline([face], 'warm-up');
          const outline: tf.Tensor4D = tf.maximum(single, single);
          const complete = this.outliner.complete(source, foreground, alpha, outline, this.grid);
          this.toGrid([complete.alpha, outline, outline]);
          this.outliner.focus(complete.alpha, { keep: empty, border: empty }, outline, outline, this.grid);
        }
      });
    } finally { this.outliner.reset(); }
  }

  /**
   * A copy of the picture with lighter shadows, for the matting model only. Only a dark picture with a
   * washed out area changes: in an evenly dark one the lift would cost contrast and gain nothing.
   */
  private liftShadows(source: tf.Tensor4D): { image: tf.Tensor4D; lift: tf.Tensor } {
    return tf.tidy(() => {
      const light = tf.mean(tf.image.resizeBilinear(source, this.grid), 3);
      const brightness = tf.mean(tf.log(tf.maximum(light, 0.02)));
      const darkness = tf.div(tf.sub(Math.log(LIFT_FROM), brightness), Math.log(LIFT_FROM / FULL_LIFT_AT));
      const washedOut = tf.div(tf.sub(tf.mean(tf.cast(tf.greater(light, WASHED_OUT), 'float32')), LIFT_FROM_WASHED_OUT),
        FULL_LIFT_AT_WASHED_OUT - LIFT_FROM_WASHED_OUT);
      const lift = tf.mul(tf.mul(tf.clipByValue(darkness, 0, 1), tf.clipByValue(washedOut, 0, 1)), SHADOW_LIFT);
      return { image: tf.add(tf.mul(source, tf.sub(1, lift)), lift), lift };
    });
  }

  /** Undoes `liftShadows` in the colors the model estimated, so the person keeps the camera's light. */
  private restoreShadows(foreground: tf.Tensor4D, lift: tf.Tensor): tf.Tensor4D {
    return tf.tidy(() => tf.clipByValue(tf.div(tf.sub(foreground, lift), tf.sub(1, lift)), 0, 1) as tf.Tensor4D);
  }

  public async render(bitmap: ImageBitmap, settings: CameraEffectSettings, background: ImageBitmap | null): Promise<ImageBitmap> {
    if (this.disposed || !needsPersonSegmentation(settings.mode)) throw new CameraEffectError('processing');
    const size = `${bitmap.width}x${bitmap.height}`;
    if (size !== this.size) {
      this.reset();
      this.ratio = tf.scalar(Math.min(1, this.matteSide / Math.max(bitmap.width, bitmap.height)));
      const scale = Math.min(1, FOCUS_GRID / Math.max(bitmap.width, bitmap.height));
      this.grid = [Math.max(1, Math.round(bitmap.height * scale)), Math.max(1, Math.round(bitmap.width * scale))];
      this.outliner.resize(bitmap.width, bitmap.height);
      this.size = size;
      await this.warmUp(bitmap.width, bitmap.height, this.ratio);
    }
    if (!this.ratio) throw new CameraEffectError('processing');
    const owned: tf.TensorContainer[] = [];
    const own = <T extends tf.TensorContainer>(tensors: T): T => { owned.push(tensors); return tensors; };
    let source: tf.Tensor4D | undefined;
    let rgba: tf.Tensor | undefined;
    let people: { foreground: tf.Tensor4D; alpha: tf.Tensor4D } | undefined;
    let results: tf.Tensor[] = [];
    let data: tf.GPUData | undefined;
    try {
      source = tf.tidy(() => tf.div(tf.expandDims(tf.browser.fromPixels(bitmap), 0), 255) as tf.Tensor4D);
      const lit = own(this.liftShadows(source));
      const result = await this.model.executeAsync({
        src: lit.image, downsample_ratio: this.ratio,
        r1i: this.recurrent[0], r2i: this.recurrent[1], r3i: this.recurrent[2], r4i: this.recurrent[3],
      }, MODEL_OUTPUTS);
      results = Array.isArray(result) ? result : [result];
      if (results.length !== 6) throw new CameraEffectError('processing');
      const [lifted, alpha, ...next] = results;
      if (lifted.shape.join(',') !== `1,${bitmap.height},${bitmap.width},3`
        || alpha.shape.join(',') !== `1,${bitmap.height},${bitmap.width},1`) throw new CameraEffectError('processing');
      const foreground = own(this.restoreShadows(lifted as tf.Tensor4D, lit.lift));
      await this.faces.observe(source, own(tf.image.resizeBilinear(alpha as tf.Tensor4D, this.grid)));
      const refined = people = await this.refinePeople(
        source, foreground, alpha as tf.Tensor4D, settings.personFocus === 'main');
      rgba = tf.tidy(() => tf.squeeze(tf.concat([refined.foreground, refined.alpha], -1), [0]));
      data = rgba.dataToGPU({ customTexShape: [bitmap.height, bitmap.width] });
      if (!data.texture) throw new CameraEffectError('processing');
      const output = await this.compositor.renderMatting(bitmap, settings, data.texture, background, () => this.waitForGpu());
      tf.dispose(this.recurrent);
      this.recurrent = next;
      results = [lifted, alpha];
      return output;
    } finally {
      data?.tensorRef.dispose();
      tf.dispose(owned); source?.dispose(); rgba?.dispose(); tf.dispose(people); tf.dispose(results);
    }
  }

  /** Completes what the matte faded and, when asked, keeps only the main person. */
  private async refinePeople(
    source: tf.Tensor4D, foreground: tf.Tensor4D, alpha: tf.Tensor4D, mainOnly: boolean,
  ): Promise<{ foreground: tf.Tensor4D; alpha: tf.Tensor4D }> {
    const { faces: { tracker }, outliner, grid } = this;
    if (!mainOnly) this.focus.reset();
    const mainFace = mainOnly ? tracker.main(this.focus.inFocus) : null;
    const otherFaces = mainOnly ? tracker.faces.filter(face => face !== mainFace) : [];
    const outlined = mainOnly ? (mainFace ? [mainFace] : []) : tracker.faces;
    const owned: tf.Tensor[] = [];
    const own = <T extends tf.Tensor>(tensor: T): T => { owned.push(tensor); return tensor; };
    try {
      outliner.observe(source);
      const main = outlined.length ? own(this.outlineEach(outlined)) : null;
      const people = main ? outliner.complete(source, foreground, alpha, main, grid)
        : { foreground: tf.clone(foreground), alpha: tf.clone(alpha) };
      if (!mainOnly) return people;
      own(people.foreground); own(people.alpha);
      const others = otherFaces.length ? own(outliner.outline(otherFaces, `all but ${mainFace?.id}`)) : null;
      const cells = grid[0] * grid[1];
      const values = await own(this.toGrid([people.alpha, main, others])).data();
      if (!(values instanceof Float32Array)) throw new CameraEffectError('processing');
      const mainGrid = main && values.subarray(cells, cells * 2);
      let othersGrid = others && values.subarray(values.length - cells);
      const repeated = mainGrid && othersGrid && isSamePerson(mainGrid, othersGrid) ? tracker.resolveRepeated() : null;
      if (repeated === 'dropped') othersGrid = null;
      const covered = repeated === 'covered';
      const weights = this.focus.select({
        alpha: values.subarray(0, cells), main: mainGrid, others: othersGrid, covered, hiddenBehind: tracker.hiddenBehind,
        mainFace, otherFaces: othersGrid ? otherFaces : [], width: grid[1], height: grid[0],
      });
      return {
        foreground: tf.clone(people.foreground),
        alpha: outliner.focus(people.alpha, weights, covered ? null : main, othersGrid && others, grid),
      };
    } finally { tf.dispose(owned); }
  }

  /**
   * One outline per person: a single one for several people loses their headsets and hands.
   * Each is named after whom it is of, so the outline of one never mixes with that of the next.
   */
  private outlineEach(faces: readonly TrackedFace[]): tf.Tensor4D {
    const groups: (readonly TrackedFace[])[] = faces.length > MAX_OUTLINES
      ? [...faces.slice(0, MAX_OUTLINES - 1).map(face => [face]), faces.slice(MAX_OUTLINES - 1)]
      : faces.map(face => [face]);
    return tf.tidy(() => groups.map(group =>
      this.outliner.outline(group, `person ${group.map(face => face.id).join(' ')}`))
      .reduce((all, outline) => tf.maximum(all, outline)));
  }

  /** Small copies of the maps, one after the other, to be read at once. */
  private toGrid(maps: readonly (tf.Tensor4D | null)[]): tf.Tensor1D {
    return tf.tidy(() => tf.concat1d(maps.filter(map => map !== null)
      .map(map => tf.reshape(tf.image.resizeBilinear(map, this.grid), [-1]) as tf.Tensor1D)));
  }

  public async dispose(): Promise<void> {
    if (this.disposed) return;
    this.disposed = true;
    try {
      if (!this.backend.getGPGPUContext().gl.isContextLost()) await this.waitForGpu();
    } finally {
      // TensorFlow can reuse this context on the next AI/chroma transition.
      // Do not leave a deleted program current in that shared context.
      this.backend.getGPGPUContext().gl.useProgram(null);
      tf.dispose(this.recurrent); this.recurrent = [];
      this.ratio?.dispose(); this.ratio = null;
      this.compositor.dispose(); this.model.dispose(); this.outliner.dispose();
      await this.faces.dispose();
      tf.removeBackend('webgl');
      tf.removeBackend('cpu');
    }
  }
}
