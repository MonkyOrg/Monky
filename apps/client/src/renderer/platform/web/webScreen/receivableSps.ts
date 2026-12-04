/**
 * Makes a keyframe's SPS one the desktop receives: a Baseline SPS declares the Constrained Baseline it is, and
 * a Baseline or Main SPS declares Level 3.1 or above; true when a byte changed.
 *
 * WebKit encodes screens with VideoToolbox, whose Baseline SPS leaves constraint_set1 clear although the stream
 * has no slice groups or redundant pictures (Constrained Baseline, H.264 A.2.1), which is what the connection
 * negotiated (`42e0xx`). The desktop admits only the negotiated profile and dropped every frame, so an iPhone's
 * screen loaded forever there. The desktop's own Baseline encoders are declared the same way
 * (`NormalizeConstrainedBaseline`): constraint_set1 set, constraint_set4/5 (meaningless for Baseline) cleared.
 *
 * Every browser's encoder also picks the level from the picture: Chromium sends a 720×406 screen at Level 3.0
 * in either format, and an upright iPhone screen shrunk to its rendition comes out at 3.0 or below. The desktop's
 * receivers refuse those (they start at 3.1, like every Monky encoder) and dropped every keyframe, while
 * browsers, which ignore the level, played the same screen. Every rendition fits inside the level it is declared
 * at and a level is only a ceiling, so the stream is declared 3.1; constraint_set3, which marks Level 1b at
 * level_idc 11, is cleared with it.
 *
 * profile_idc and the level byte are never zero, so the flag byte between them, even when zero, never forms an
 * emulation-prevention sequence.
 *
 * Self-contained: the worker runs this function's source text.
 */
export function declareReceivableSps(bytes: Uint8Array): boolean {
  let zeros = 0;
  for (let index = 0; index + 4 < bytes.length; index++) {
    const byte = bytes[index];
    if (byte === 0) {
      zeros++;
      continue;
    }
    if (byte === 1 && zeros >= 2 && (bytes[index + 1] & 0x1f) === 7) {
      const profile = bytes[index + 2];
      if (profile !== 66 && profile !== 77) return false;
      const flags = bytes[index + 3];
      const level = bytes[index + 4];
      const raised = level !== 0 && level < 31;
      const kept = profile === 66 ? (flags | 0x40) & ~0x0c : flags;
      const declaredFlags = raised ? kept & ~0x10 : kept;
      const declaredLevel = raised ? 31 : level;
      if (declaredFlags === flags && declaredLevel === level) return false;
      bytes[index + 3] = declaredFlags;
      bytes[index + 4] = declaredLevel;
      return true;
    }
    zeros = 0;
  }
  return false;
}

/** The worker's body: passes every encoded frame on, declaring the keyframes' SPS. Self-contained, like the above. */
function transformKeyframes(declare: (bytes: Uint8Array) => boolean): void {
  interface EncodedFrame { readonly type?: string; data: ArrayBuffer }
  interface TransformEvent extends Event {
    readonly transformer: { readonly readable: ReadableStream<EncodedFrame>; readonly writable: WritableStream<EncodedFrame> };
  }
  const isTransformEvent = (event: Event): event is TransformEvent => 'transformer' in event;
  self.addEventListener('rtctransform', event => {
    if (!isTransformEvent(event)) return;
    const { readable, writable } = event.transformer;
    readable.pipeThrough(new TransformStream<EncodedFrame, EncodedFrame>({
      transform(frame, controller) {
        if (frame.type === 'key') {
          const bytes = new Uint8Array(frame.data);
          if (declare(bytes)) frame.data = bytes.buffer;
        }
        controller.enqueue(frame);
      },
    })).pipeTo(writable).catch(() => {});
  });
}

let workerUrl: string | null = null;

/**
 * Declares a receivable SPS on what `sender` encodes. Chromium only hands a sender's frames to a transform
 * assigned in the same task that created the sender: call this synchronously after `addTransceiver` (or from
 * mediasoup's `onRtpSender`), never after an `await`. Returns the release, or null when nothing could run: the
 * frames then go out as encoded.
 */
export function declareReceivableSpsOn(sender: RTCRtpSender): (() => void) | null {
  if (typeof RTCRtpScriptTransform !== 'function' || typeof Worker !== 'function') return null;
  workerUrl ??= URL.createObjectURL(new Blob(
    [`(${transformKeyframes})(${declareReceivableSps});`], { type: 'text/javascript' }));
  let worker: Worker | null = null;
  try {
    worker = new Worker(workerUrl);
    // A worker that never starts would hold every frame: the sender then sends them unchanged.
    worker.onerror = () => {
      sender.transform = null;
      worker?.terminate();
    };
    sender.transform = new RTCRtpScriptTransform(worker);
  } catch (error) {
    worker?.terminate();
    console.warn('[screen] Could not declare a receivable SPS on the screen video:', error);
    return null;
  }
  const started = worker;
  return () => started.terminate();
}
