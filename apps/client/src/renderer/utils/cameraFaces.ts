/** A face in frame coordinates (0..1), with its center in x/y. */
export interface CameraFace {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

export interface DetectedFace extends CameraFace {
  readonly score: number;
}

/** Side of the square the face detector looks at. */
export const FACE_INPUT_SIZE = 128;
/** Candidates the detector scores: 2 per cell of a 16x16 grid, then 6 per cell of an 8x8 grid. */
export const FACE_CANDIDATES = 896;
const FACE_VALUES = 16;
/** A new face needs this score; one already being followed is kept with less. */
const NEW_FACE_SCORE = 0.5;
const KNOWN_FACE_SCORE = 0.3;
const SAME_FACE_OVERLAP = 0.3;
/** Detections a face can miss before it is forgotten; heads often turn away for a moment. */
const MISSED_DETECTIONS = 15;
/** A face is only a person when the matte is solid there, which discards posters and screens. */
const PERSON_ALPHA = 0.4;
/** The person already in focus keeps it while at least this fraction as prominent as the first. */
const KEEP_RATIO = 0.6;
/** Detections someone more prominent must last before taking the focus; who just walks by does not. */
const TAKEOVER_DETECTIONS = 20;
/** Farthest a face can be from where it was expected, in face sizes. */
const SAME_FACE_DISTANCE = 0.75;
/** How much a different size counts against being the same face. */
const SIZE_PENALTY = 0.5;
/** Detections during which someone who disappeared next to the main person may be behind them. */
const HIDDEN_BEHIND_DETECTIONS = 40;
/** How close to the main face, in face sizes, someone disappears when going behind them. */
const BEHIND_DISTANCE = 2;
/** A face that is not detected keeps moving, slower each time: people cross behind others. */
const HIDDEN_SLOWDOWN = 0.8;

const ANCHORS = (() => {
  const anchors = new Float32Array(FACE_CANDIDATES * 2);
  let next = 0;
  for (const [grid, count] of [[16, 2], [8, 6]]) {
    for (let index = 0; index < grid * grid * count; index++) {
      const cell = Math.floor(index / count);
      anchors[next++] = (cell % grid + 0.5) / grid;
      anchors[next++] = (Math.floor(cell / grid) + 0.5) / grid;
    }
  }
  return anchors;
})();

/** Where the frame sits inside the detector's square, which keeps the camera's aspect ratio. */
export function faceInputRect(width: number, height: number): { x: number; y: number; width: number; height: number } {
  const scale = FACE_INPUT_SIZE / Math.max(width, height);
  const fitted = { width: Math.max(1, Math.round(width * scale)), height: Math.max(1, Math.round(height * scale)) };
  return { ...fitted, x: (FACE_INPUT_SIZE - fitted.width) >> 1, y: (FACE_INPUT_SIZE - fitted.height) >> 1 };
}

/** Turns the detector's raw output into faces, best first and without duplicates. */
export function decodeFaces(
  scores: Float32Array, values: Float32Array, rect: { x: number; y: number; width: number; height: number },
): DetectedFace[] {
  const candidates: DetectedFace[] = [];
  for (let index = 0; index < FACE_CANDIDATES; index++) {
    const score = 1 / (1 + Math.exp(-scores[index]));
    if (!(score >= KNOWN_FACE_SCORE)) continue;
    const at = index * FACE_VALUES;
    candidates.push({
      score,
      x: (ANCHORS[index * 2] * FACE_INPUT_SIZE + values[at] - rect.x) / rect.width,
      y: (ANCHORS[index * 2 + 1] * FACE_INPUT_SIZE + values[at + 1] - rect.y) / rect.height,
      width: values[at + 2] / rect.width,
      height: values[at + 3] / rect.height,
    });
  }
  const faces: DetectedFace[] = [];
  for (const face of candidates.sort((a, b) => b.score - a.score)) {
    if (face.width > 0 && face.height > 0 && face.x > 0 && face.x < 1 && face.y > 0 && face.y < 1
      && faces.every(other => overlap(face, other) < SAME_FACE_OVERLAP)) faces.push(face);
  }
  return faces;
}

function overlap(a: CameraFace, b: CameraFace): number {
  const width = Math.min(a.x + a.width / 2, b.x + b.width / 2) - Math.max(a.x - a.width / 2, b.x - b.width / 2);
  const height = Math.min(a.y + a.height / 2, b.y + b.height / 2) - Math.max(a.y - a.height / 2, b.y - b.height / 2);
  if (width <= 0 || height <= 0) return 0;
  const shared = width * height;
  return shared / (a.width * a.height + b.width * b.height - shared);
}

export interface TrackedFace extends CameraFace {
  /** Stays the same while this person is followed. */
  readonly id: number;
  readonly missed: number;
  /** Movement between detections. */
  readonly speedX: number;
  readonly speedY: number;
}

/**
 * Follows the faces of the people in frame between detections: positions are smoothed so the
 * outline does not tremble, and a face that turns away is kept while its person stays there.
 */
export class CameraFaceTracker {
  private tracked: TrackedFace[] = [];
  private mainFace: TrackedFace | null = null;
  private nextId = 1;
  /** Faces with this id or a later one appeared after the main one was last detected. */
  private firstIdAfterMain = 1;
  private rival = { id: 0, detections: 0 };
  private behindFor = 0;

  /** Whether someone disappeared next to the main person a moment ago. */
  public get hiddenBehind(): boolean {
    return this.behindFor > 0;
  }

  public get faces(): readonly TrackedFace[] {
    return this.tracked;
  }

  public reset(): void {
    this.tracked = [];
    this.mainFace = null;
    this.rival = { id: 0, detections: 0 };
    this.behindFor = 0;
  }

  /** `alphaAt` samples the matte of the same frame the faces were detected in. */
  public update(detected: readonly DetectedFace[], alphaAt: (x: number, y: number) => number): void {
    const present = detected.filter(face => alphaAt(face.x, face.y) > PERSON_ALPHA);
    const matches = this.match(present);
    const next: TrackedFace[] = [];
    for (const known of this.tracked) {
      const match = matches.get(known);
      if (match) {
        // Small differences are detector noise; real movement is followed at once.
        const follow = Math.min(1, 0.25 + separation(known, match) * 4);
        const mix = (from: number, to: number) => from + (to - from) * follow;
        const x = mix(known.x, match.x);
        const y = mix(known.y, match.y);
        next.push(this.replace(known, {
          id: known.id, x, y, width: mix(known.width, match.width), height: mix(known.height, match.height), missed: 0,
          speedX: (known.speedX + (x - known.x) / (known.missed + 1)) / 2,
          speedY: (known.speedY + (y - known.y) / (known.missed + 1)) / 2,
        }));
        if (known.id === this.mainFace?.id) this.firstIdAfterMain = this.nextId;
        continue;
      }
      const moved = expected(known);
      if (known.missed < MISSED_DETECTIONS && alphaAt(moved.x, moved.y) > PERSON_ALPHA) {
        next.push(this.replace(known, {
          ...moved, missed: known.missed + 1,
          speedX: known.speedX * HIDDEN_SLOWDOWN, speedY: known.speedY * HIDDEN_SLOWDOWN,
        }));
      } else if (known === this.mainFace) this.mainFace = null;
    }
    const claimed = new Set(matches.values());
    for (const face of present) {
      if (claimed.has(face) || face.score < NEW_FACE_SCORE) continue;
      const { x, y, width, height } = face;
      next.push({ id: this.nextId++, x, y, width, height, missed: 0, speedX: 0, speedY: 0 });
    }
    this.tracked = next;
    this.compareRival();
    const { mainFace } = this;
    if (mainFace && next.some(face => face.missed && face !== mainFace && separation(face, mainFace) < BEHIND_DISTANCE)) {
      this.behindFor = HIDDEN_BEHIND_DETECTIONS;
    } else if (this.behindFor) this.behindFor--;
  }

  /** Pairs known faces with the detected ones, closest first, so people crossing do not swap. */
  private match(present: readonly DetectedFace[]): Map<TrackedFace, DetectedFace> {
    const pairs = this.tracked.flatMap(known => present.map(face => ({
      known, face,
      distance: separation(expected(known), face) + Math.abs(Math.log(face.width / known.width)) * SIZE_PENALTY,
    }))).filter(pair => pair.distance < SAME_FACE_DISTANCE).sort((a, b) => a.distance - b.distance);
    const matches = new Map<TrackedFace, DetectedFace>();
    const claimed = new Set<DetectedFace>();
    for (const { known, face } of pairs) {
      if (matches.has(known) || claimed.has(face)) continue;
      matches.set(known, face);
      claimed.add(face);
    }
    return matches;
  }

  /** Hands the focus over only to someone who stays more prominent for a while. */
  private compareRival(): void {
    const rival = mostProminent(this.tracked);
    const { mainFace } = this;
    if (!mainFace || !rival || prominence(mainFace) >= prominence(rival) * KEEP_RATIO) {
      this.rival = { id: 0, detections: 0 };
      return;
    }
    // Whoever is no longer seen may be gone, so only the time in view counts.
    if (rival.missed) return;
    this.rival = { id: rival.id, detections: this.rival.id === rival.id ? this.rival.detections + 1 : 1 };
    if (this.rival.detections >= TAKEOVER_DETECTIONS) this.mainFace = rival;
  }

  /**
   * The largest and most centered face, normally the person using the camera. The current one
   * keeps the focus while comparably prominent. Without a current one, only a face inside the
   * area already in focus is accepted: the main person may simply not be facing the camera.
   */
  public main(inFocus: ((x: number, y: number) => boolean) | null): TrackedFace | null {
    if (!this.mainFace) {
      this.mainFace = mostProminent(inFocus ? this.tracked.filter(face => inFocus(face.x, face.y)) : this.tracked);
      this.firstIdAfterMain = this.nextId;
    }
    return this.mainFace;
  }

  /**
   * Called when the main person and the others turn out to be the same outline. Someone who
   * moved too fast to be followed leaves their old face behind, which is `dropped` here. When
   * who is there was already being followed, they are standing in front: the main is `covered`.
   */
  public resolveRepeated(): 'dropped' | 'covered' | null {
    const { mainFace } = this;
    const current = this.tracked.filter(face => !face.missed);
    if (!mainFace || !current.length) return null;
    if (!mainFace.missed) {
      if (current.length === this.tracked.length) return null;
      this.tracked = current;
      return 'dropped';
    }
    const nearest = current.reduce((best, face) =>
      (separation(mainFace, face) < separation(mainFace, best) ? face : best));
    if (nearest.id < this.firstIdAfterMain) return 'covered';
    this.mainFace = nearest;
    this.firstIdAfterMain = this.nextId;
    this.tracked = this.tracked.filter(face => face !== mainFace);
    return 'dropped';
  }

  private replace(known: TrackedFace, face: TrackedFace): TrackedFace {
    if (known === this.mainFace) this.mainFace = face;
    return face;
  }
}

/** Where a face should be in the next detection. */
function expected(face: TrackedFace): TrackedFace {
  return { ...face, x: face.x + face.speedX, y: face.y + face.speedY };
}

function mostProminent(faces: readonly TrackedFace[]): TrackedFace | null {
  return faces.reduce<TrackedFace | null>((best, face) =>
    (!best || prominence(face) > prominence(best) ? face : best), null);
}

/** Size of a face, reduced away from the center: the boxes alone cannot settle similar sizes. */
function prominence(face: CameraFace): number {
  return face.width * face.height * (1 - Math.hypot(face.x - 0.5, face.y - 0.5));
}

/** Whether two outlines cover mostly the same area. */
export function isSamePerson(a: Float32Array, b: Float32Array): boolean {
  let shared = 0;
  let areaA = 0;
  let areaB = 0;
  for (let index = 0; index < a.length; index++) {
    const inA = a[index] > 0.5;
    const inB = b[index] > 0.5;
    if (inA) areaA++;
    if (inB) areaB++;
    if (inA && inB) shared++;
  }
  return shared > Math.min(areaA, areaB) * 0.7;
}

/** Distance between two faces, in face sizes. */
function separation(a: CameraFace, b: CameraFace): number {
  return Math.hypot((a.x - b.x) / Math.max(a.width, b.width), (a.y - b.y) / Math.max(a.height, b.height));
}
