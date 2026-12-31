/** How far a picture can be moved while enlarged, and how a pinch changes it. Positions are offsets from the centre. */
export interface Zoom {
  scale: number;
  x: number;
  y: number;
}

export const NO_ZOOM: Readonly<Zoom> = { scale: 1, x: 0, y: 0 };
export const MAX_ZOOM = 6;
export const DOUBLE_TAP_ZOOM = 2.5;

/** Keeps the picture covering the view: no zooming out past its own size, no edge pulled inside. */
export function clampZoom(zoom: Zoom, width: number, height: number): Zoom {
  const scale = Math.max(1, Math.min(MAX_ZOOM, zoom.scale));
  const limitX = (width * (scale - 1)) / 2;
  const limitY = (height * (scale - 1)) / 2;
  return { scale, x: Math.max(-limitX, Math.min(limitX, zoom.x)) + 0, y: Math.max(-limitY, Math.min(limitY, zoom.y)) + 0 };
}

/** Scales around a point of the view (measured from its centre), so what is under the fingers stays there. */
export function zoomAround(from: Zoom, scale: number, point: { x: number; y: number }, width: number, height: number): Zoom {
  const next = Math.max(1, Math.min(MAX_ZOOM, scale));
  const ratio = next / from.scale;
  return clampZoom({ scale: next, x: point.x - (point.x - from.x) * ratio, y: point.y - (point.y - from.y) * ratio }, width, height);
}
