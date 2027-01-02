/**
 * Draws the Monky Light icon: the Monky's own logo with a light behind it, so
 * the two programs look related but are told apart in the taskbar.
 *
 * Output, committed: apps/light/resources/monky-light.ico and monky-light.icns.
 * Usage: node scripts/generate-light-icons.js
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildICO, encodePNG, parsePNG } from './icon-files.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const CANVAS = 1024;
const LOGO_SCALE = 0.84;
const DISC_RADIUS = 500;
const OUTLINE = 20;
const OUTLINE_COLOR = [27, 15, 10];
const LIGHT = [255, 221, 102];
const AMBER = [245, 158, 28];
// Apple's icon grid keeps the artwork inside 824 of 1024 px.
const MAC_SCALE = 824 / CANVAS;

// Average of the source area under each pixel, with premultiplied alpha: small
// sizes stay smooth and transparent pixels never darken an edge.
function resize(source, size, scale = 1) {
  const result = Buffer.alloc(size * size * 4);
  const art = size * scale;
  const margin = (size - art) / 2;
  const ratio = source.width / art;
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const left = Math.max(0, (x - margin) * ratio), right = Math.min(source.width, (x + 1 - margin) * ratio);
      const top = Math.max(0, (y - margin) * ratio), bottom = Math.min(source.height, (y + 1 - margin) * ratio);
      const sum = [0, 0, 0, 0];
      for (let sy = Math.floor(top); sy < bottom; sy++) {
        const height = Math.min(bottom, sy + 1) - Math.max(top, sy);
        for (let sx = Math.floor(left); sx < right; sx++) {
          const weight = height * (Math.min(right, sx + 1) - Math.max(left, sx));
          const at = (sy * source.width + sx) * 4;
          const alpha = source.data[at + 3] * weight;
          for (let channel = 0; channel < 3; channel++) sum[channel] += source.data[at + channel] * alpha;
          sum[3] += alpha;
        }
      }
      if (sum[3] === 0) continue;
      const at = (y * size + x) * 4;
      for (let channel = 0; channel < 3; channel++) result[at + channel] = Math.round(sum[channel] / sum[3]);
      result[at + 3] = Math.round(sum[3] / (ratio * ratio));
    }
  }
  return { width: size, height: size, data: result };
}

function draw(logo) {
  const image = resize(logo, CANVAS, LOGO_SCALE);
  const coverage = (radius, distance) => Math.min(1, Math.max(0, radius - distance + 0.5));
  for (let y = 0; y < CANVAS; y++) {
    for (let x = 0; x < CANVAS; x++) {
      const at = (y * CANVAS + x) * 4;
      const distance = Math.hypot(x + 0.5 - CANVAS / 2, y + 0.5 - CANVAS / 2);
      const disc = coverage(DISC_RADIUS, distance);
      const fill = coverage(DISC_RADIUS - OUTLINE, distance);
      const glow = Math.min(1, Math.hypot(x - CANVAS / 2, y - CANVAS * 0.3) / (CANVAS * 0.68));
      const front = image.data[at + 3] / 255;
      const alpha = front + disc * (1 - front);
      if (alpha === 0) continue;
      for (let channel = 0; channel < 3; channel++) {
        const light = LIGHT[channel] + (AMBER[channel] - LIGHT[channel]) * glow;
        const back = OUTLINE_COLOR[channel] * (1 - fill) + light * fill;
        image.data[at + channel] = Math.round(
          (image.data[at + channel] * front + back * disc * (1 - front)) / alpha);
      }
      image.data[at + 3] = Math.round(alpha * 255);
    }
  }
  return image;
}

function png(image, size, scale) {
  return encodePNG(size, size, resize(image, size, scale).data);
}

function buildICNS(image) {
  const types = { icp4: 16, icp5: 32, ic07: 128, ic08: 256, ic09: 512, ic10: 1024, ic11: 32, ic12: 64, ic13: 256, ic14: 512 };
  const entries = Object.entries(types).map(([type, size]) => {
    const body = png(image, size, MAC_SCALE);
    const header = Buffer.alloc(8);
    header.write(type, 'ascii');
    header.writeUInt32BE(body.length + 8, 4);
    return Buffer.concat([header, body]);
  });
  const header = Buffer.alloc(8);
  header.write('icns', 'ascii');
  header.writeUInt32BE(8 + entries.reduce((total, entry) => total + entry.length, 0), 4);
  return Buffer.concat([header, ...entries]);
}

const image = draw(parsePNG(fs.readFileSync(path.join(ROOT, 'images', 'Logo.png'))));
const output = path.join(ROOT, 'apps', 'light', 'resources');
const windowsSizes = [16, 20, 24, 32, 40, 48, 64, 128, 256];
fs.writeFileSync(path.join(output, 'monky-light.ico'),
  buildICO(windowsSizes.map(size => ({ size, buffer: png(image, size) }))));
fs.writeFileSync(path.join(output, 'monky-light.icns'), buildICNS(image));
console.log(`Monky Light icons written to ${output}`);
