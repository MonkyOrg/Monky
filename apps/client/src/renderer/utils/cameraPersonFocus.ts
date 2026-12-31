import { CameraEffectError } from './cameraEffects';
import type { CameraFace } from './cameraFaces';

/** Alpha above this marks a cell as part of a person when separating people. */
const PERSON_ALPHA = 0.4;
/** Cells kept around the selected person so soft hair and edges are not clipped. */
const EDGE_CELLS = 2;
/** The person already in focus keeps it while at least this fraction of the largest. */
const KEEP_RATIO = 0.6;
/** How sure an outline must be to claim a cell, and how much the previous owner is favored. */
const CLAIM = 0.5;
const OWNER_BIAS = 0.15;
/** A part nobody claimed is someone else when larger than this fraction of the main person. */
const STRANGER_RATIO = 0.2;
/** Above the chin only a raised hand fits, so the limit is lower. */
const HIGH_STRANGER_RATIO = 0.1;
/** A part that was already kept may grow this much over the limit. */
const KEPT_SLACK = 1.75;
/** Whoever is certainly someone else only gets in through the outline; below this it is a loose edge. */
const LOOSE_RATIO = 0.02;

const BACKGROUND = 0;
/** Claimed by the main person's outline. */
const MAIN = 1;
/** Kept as a part of the main person that the outline missed, such as an arm. */
const PART = 2;
const DROPPED = 3;

export interface PersonFocusInput {
  /** Matte of everyone in frame, and the outlines of the main person and of the others. */
  readonly alpha: Float32Array;
  readonly main?: Float32Array | null;
  readonly others?: Float32Array | null;
  readonly mainFace?: CameraFace | null;
  /** Someone else is standing in front of the main person, so both outlines are of that person. */
  readonly covered?: boolean;
  /** Someone went behind the main person and may show up again beside their head. */
  readonly hiddenBehind?: boolean;
  readonly otherFaces?: readonly CameraFace[];
  readonly width: number;
  readonly height: number;
}

export interface PersonFocusWeights {
  /** Cells that stay in focus. */
  readonly keep: Float32Array;
  /** Cells on the border with someone else, where the full-size outlines decide. */
  readonly border: Float32Array;
}

/**
 * Keeps only the main person of a low-resolution matte. When their face is known, an outline
 * drawn from it separates them even from someone touching them. Without a face it falls back
 * to the largest connected region, which is normally the person closest to the camera. The
 * current person keeps the focus while still comparable in size, so it does not jump.
 */
export class ProminentPersonTracker {
  private selected: Uint8Array | null = null;
  private dropped: Uint8Array | null = null;
  /** Where the main person was before someone stood in front of them. */
  private uncovered: Uint8Array | null = null;
  private width = 0;
  private height = 0;

  public reset(): void {
    this.selected = null;
    this.dropped = null;
    this.uncovered = null;
  }

  /** Whether a point (0..1) belongs to the person in focus; null before anyone is. */
  public get inFocus(): ((x: number, y: number) => boolean) | null {
    const { selected, width, height } = this;
    if (!selected) return null;
    return (x, y) => selected[cellAt(x, y, width, height)] === 1;
  }

  public select(input: PersonFocusInput): PersonFocusWeights {
    const { alpha, width, height } = input;
    const cells = width * height;
    if (!Number.isInteger(width) || !Number.isInteger(height) || width < 1 || height < 1
      || [alpha, input.main, input.others].some(values => values && values.length !== cells)) {
      throw new CameraEffectError('processing');
    }
    if (width !== this.width || height !== this.height) {
      this.reset();
      this.width = width;
      this.height = height;
    }
    const owners = (input.covered && input.others && this.behind(alpha, input.others))
      || (input.main && input.mainFace && this.fromOutline(input, input.main, input.mainFace))
      || this.fromRegions(alpha, input.others ?? null) || (input.others && this.fromRegions(alpha, null));
    if (!owners) {
      // Nobody is clearly present: leave the faint matte untouched rather than guessing.
      this.reset();
      return { keep: new Float32Array(cells).fill(1), border: new Float32Array(cells) };
    }
    this.selected = owners.map(owner => (owner === MAIN || owner === PART ? 1 : 0));
    this.dropped = owners.map(owner => (owner === DROPPED ? 1 : 0));
    if (!input.covered) this.uncovered = this.selected;
    return softenEdges(owners, width, height);
  }

  /** Splits the matte with the outlines, then decides who owns the parts nobody claimed. */
  private fromOutline(input: PersonFocusInput, main: Float32Array, face: CameraFace): Uint8Array | null {
    const { alpha, width, height } = input;
    const others = input.others ?? null;
    const claims = new Uint8Array(alpha.length);
    for (let index = 0; index < alpha.length; index++) {
      if (!(alpha[index] > PERSON_ALPHA)) continue;
      const bias = this.selected?.[index] ? OWNER_BIAS : this.dropped?.[index] ? -OWNER_BIAS : 0;
      const mine = main[index] + bias;
      const theirs = others ? others[index] : 0;
      if (mine > CLAIM && mine >= theirs) claims[index] = MAIN;
      else if (theirs - bias > CLAIM) claims[index] = DROPPED;
    }
    // The outline can leak onto someone further away; only the area of the face is certain.
    const claimed = labelRegions(index => claims[index] === MAIN, width, height);
    const body = claimed.labels[cellAt(face.x, face.y, width, height)] || largestOf(claimed.areas) + 1;
    if (!body) return null;
    const mainArea = claimed.areas[body - 1];
    const owners = claims.map((claim, index) => (claim === MAIN && claimed.labels[index] !== body ? BACKGROUND : claim));
    const parts = labelRegions(index => alpha[index] > PERSON_ALPHA && owners[index] === BACKGROUND, width, height);
    const facts = parts.areas.map(area => ({
      area, high: 0, main: 0, under: 0, others: 0, outline: 0, kept: 0, dropped: 0, side: false,
    }));
    const chin = Math.floor((face.y + face.height / 2) * height) * width;
    for (let index = 0; index < alpha.length; index++) {
      const label = parts.labels[index];
      if (!label) continue;
      const fact = facts[label - 1];
      if (index < chin) fact.high++;
      if (index % width === 0 || index % width === width - 1) fact.side = true;
      if (main[index] > CLAIM) fact.outline++;
      if (this.selected?.[index]) fact.kept++;
      if (this.dropped?.[index]) fact.dropped++;
      if (index >= width && owners[index - width] === MAIN) fact.under++;
      forEachNeighbor(index, width, alpha.length, neighbor => {
        if (owners[neighbor] === MAIN) fact.main++;
        else if (owners[neighbor] === DROPPED) fact.others++;
      });
    }
    const torso = torsoParts(face, parts.labels, width, height);
    const otherTorsos = (input.otherFaces ?? []).map(other => (
      { face: other, parts: torsoParts(other, parts.labels, width, height) }));
    // With a body already outlined, what is left in front of it is someone else's arm.
    const bodyArea = owners.reduce((area, owner, index) => area + (owner === MAIN && index >= chin ? 1 : 0), 0);
    const hasBody = bodyArea > face.width * width * face.height * height;
    const isMain = facts.map((fact, index) => {
      const label = index + 1;
      const mine = torso.has(label);
      if (otherTorsos.some(other => other.parts.has(label))) return mine && !hasBody ? 'shared' : false;
      if (mine) return true;
      if (fact.others > fact.main) return false;
      const kept = fact.kept * 2 > fact.area;
      // A hand can enter from below, but what comes in from the side is someone else, even if
      // the outline leaks onto them.
      if (fact.outline * 2 > fact.area) return fact.main > 0 || kept || !fact.side;
      if (!fact.main) return false;
      const high = fact.high * 2 > fact.area;
      if (fact.dropped * 2 > fact.area || (high && input.hiddenBehind)) return fact.area <= mainArea * LOOSE_RATIO;
      // What hangs below the outline is the rest of the body; someone else stands beside it.
      if (fact.under * 3 > fact.main) return true;
      return fact.area <= mainArea * (high ? HIGH_STRANGER_RATIO : STRANGER_RATIO) * (kept ? KEPT_SLACK : 1);
    });
    for (let index = 0; index < alpha.length; index++) {
      const label = parts.labels[index];
      if (!label) continue;
      let mine = isMain[label - 1];
      if (mine === 'shared') {
        // The bodies of people who touch can be a single part: each keeps their side.
        const x = (index % width + 0.5) / width;
        const distance = sideDistance(face, x);
        mine = otherTorsos.every(other => !other.parts.has(label) || distance <= sideDistance(other.face, x));
      }
      owners[index] = mine ? PART : DROPPED;
    }
    return owners;
  }

  /** What still shows of the main person around whoever stands in front. */
  private behind(alpha: Float32Array, others: Float32Array): Uint8Array {
    const { width, height, uncovered } = this;
    const { labels, areas } = labelRegions(
      index => alpha[index] > PERSON_ALPHA && others[index] <= CLAIM, width, height);
    const mine = new Uint32Array(areas.length);
    labels.forEach((label, index) => { if (label && uncovered?.[index]) mine[label - 1]++; });
    return Uint8Array.from(alpha, (value, index) => {
      const label = labels[index];
      if (label) return mine[label - 1] * 2 > areas[label - 1] ? PART : DROPPED;
      return value > PERSON_ALPHA ? DROPPED : BACKGROUND;
    });
  }

  private fromRegions(alpha: Float32Array, others: Float32Array | null): Uint8Array | null {
    const { width, height } = this;
    const { labels, areas } = labelRegions(
      index => alpha[index] > PERSON_ALPHA && !(others && others[index] > CLAIM), width, height);
    if (!areas.length) return null;
    const largest = largestOf(areas);
    let chosen = largest;
    if (this.selected) {
      const overlap = new Uint32Array(areas.length);
      for (let index = 0; index < labels.length; index++) {
        if (this.selected[index] && labels[index]) overlap[labels[index] - 1]++;
      }
      const kept = largestOf(overlap);
      if (overlap[kept] && areas[kept] >= areas[largest] * KEEP_RATIO) chosen = kept;
    }
    if (others) {
      // Leftovers of someone else are not the main person, who has probably left.
      const othersArea = alpha.reduce((area, value, index) =>
        area + (value > PERSON_ALPHA && others[index] > CLAIM ? 1 : 0), 0);
      if (areas[chosen] < othersArea * KEEP_RATIO) return null;
    }
    return Uint8Array.from(alpha, (value, index) =>
      (labels[index] === chosen + 1 ? PART : value > PERSON_ALPHA ? DROPPED : BACKGROUND));
  }
}

function cellAt(x: number, y: number, width: number, height: number): number {
  const column = Math.min(width - 1, Math.max(0, Math.floor(x * width)));
  return Math.min(height - 1, Math.max(0, Math.floor(y * height))) * width + column;
}

function largestOf(values: ArrayLike<number>): number {
  let largest = values.length ? 0 : -1;
  for (let index = 1; index < values.length; index++) if (values[index] > values[largest]) largest = index;
  return largest;
}

/** How far to the side of a face a column is, in face sizes. */
function sideDistance(face: CameraFace, x: number): number {
  return Math.abs(x - face.x) / face.width;
}

/** Parts that fill the area right below a face, where its own torso has to be. */
function torsoParts(face: CameraFace, labels: Int32Array, width: number, height: number): Set<number> {
  const counts = new Map<number, number>();
  let total = 0;
  const left = Math.max(0, Math.floor((face.x - face.width / 4) * width));
  const right = Math.min(width - 1, Math.floor((face.x + face.width / 4) * width));
  const bottom = Math.min(height - 1, Math.floor((face.y + face.height * 1.6) * height));
  for (let y = Math.max(0, Math.floor((face.y + face.height * 0.7) * height)); y <= bottom; y++) {
    for (let x = left; x <= right; x++) {
      total++;
      const label = labels[y * width + x];
      if (label) counts.set(label, (counts.get(label) ?? 0) + 1);
    }
  }
  return new Set([...counts].filter(([, count]) => count * 3 > total).map(([label]) => label));
}

function softenEdges(owners: Uint8Array, width: number, height: number): PersonFocusWeights {
  const keep = new Float32Array(owners.length);
  const border = new Float32Array(owners.length);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const index = y * width + x;
      const owner = owners[index];
      if (owner === PART) { keep[index] = 1; continue; }
      let mine = Infinity;
      let theirs = Infinity;
      let outlined = false;
      for (let dy = -EDGE_CELLS; dy <= EDGE_CELLS; dy++) {
        const row = y + dy;
        if (row < 0 || row >= height) continue;
        for (let dx = -EDGE_CELLS; dx <= EDGE_CELLS; dx++) {
          const column = x + dx;
          if (column < 0 || column >= width) continue;
          const other = owners[row * width + column];
          const distance = Math.max(Math.abs(dx), Math.abs(dy));
          if (other === DROPPED) theirs = Math.min(theirs, distance);
          else if (other !== BACKGROUND) mine = Math.min(mine, distance);
          if (other === MAIN) outlined = true;
        }
      }
      if (owner === MAIN) (theirs <= EDGE_CELLS ? border : keep)[index] = 1;
      else if (owner === DROPPED) { if (outlined) border[index] = 1; }
      // The margin never reaches into another person.
      else if (mine <= EDGE_CELLS && mine < theirs) keep[index] = 1;
      else if (mine <= EDGE_CELLS && mine === theirs) (outlined ? border : keep)[index] = 1;
    }
  }
  return { keep, border };
}

function forEachNeighbor(index: number, width: number, length: number, visit: (neighbor: number) => void): void {
  const x = index % width;
  if (x > 0) visit(index - 1);
  if (x < width - 1) visit(index + 1);
  if (index >= width) visit(index - width);
  if (index < length - width) visit(index + width);
}

/** Labels 4-connected regions of the matching cells; label n has area areas[n - 1]. */
function labelRegions(
  matches: (index: number) => boolean, width: number, height: number,
): { labels: Int32Array; areas: number[] } {
  const length = width * height;
  const labels = new Int32Array(length);
  const areas: number[] = [];
  const stack = new Int32Array(length);
  for (let start = 0; start < length; start++) {
    if (labels[start] || !matches(start)) continue;
    const label = areas.length + 1;
    let area = 0;
    let top = 0;
    stack[top++] = start;
    labels[start] = label;
    while (top) {
      area++;
      forEachNeighbor(stack[--top], width, length, neighbor => {
        if (labels[neighbor] || !matches(neighbor)) return;
        labels[neighbor] = label;
        stack[top++] = neighbor;
      });
    }
    areas.push(area);
  }
  return { labels, areas };
}
