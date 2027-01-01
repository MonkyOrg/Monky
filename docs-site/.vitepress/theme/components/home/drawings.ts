/** Linhas de onda em perspectiva, do índigo ao âmbar. `pointer` vai de -1 a 1. */
export function drawWaves(context: CanvasRenderingContext2D, width: number, height: number, time: number, pointer: { x: number; y: number }): void {
  const lines = 26;
  const step = Math.max(10, width / 110);
  for (let i = 0; i < lines; i++) {
    const depth = i / (lines - 1);
    const base = height * (0.12 + 1.02 * depth ** 1.7);
    const amplitude = (6 + 46 * depth) * (height / 420);
    const spread = 1.5 - depth * 0.75;
    context.beginPath();
    for (let x = -step; x <= width + step; x += step) {
      const u = (x / width - 0.5) * spread * 7;
      const near = Math.exp(-(((x / width) * 2 - 1 - pointer.x) ** 2) * 6) * 0.9;
      const y = base
        + Math.sin(u + time * 0.55 + depth * 4) * amplitude * 0.55
        + Math.sin(u * 2.3 - time * 0.8 + depth * 7) * amplitude * 0.24
        - near * amplitude * (0.6 - pointer.y * 0.4);
      if (x < 0) context.moveTo(x, y); else context.lineTo(x, y);
    }
    const mix = depth ** 1.4;
    context.strokeStyle = `rgb(${88 + 157 * mix} ${101 + 84 * mix} ${242 - 147 * mix} / ${0.16 + depth * 0.62})`;
    context.lineWidth = 0.8 + depth * 1.3;
    context.stroke();
  }
}
