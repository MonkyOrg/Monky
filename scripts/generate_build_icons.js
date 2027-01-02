import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { buildICO, encodePNG, parsePNG } from './icon-files.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

// Resize image with high quality bilinear interpolation and aspect fit into target square size
function resizeAndCenter(srcImg, targetSize) {
  const targetBuf = Buffer.alloc(targetSize * targetSize * 4, 0); // transparent background

  // Calculate aspect-fit box with a small margin (e.g. 90% of targetSize)
  const maxDim = targetSize * 0.92;
  const scale = Math.min(maxDim / srcImg.width, maxDim / srcImg.height);
  const scaledW = Math.round(srcImg.width * scale);
  const scaledH = Math.round(srcImg.height * scale);
  const offsetX = Math.round((targetSize - scaledW) / 2);
  const offsetY = Math.round((targetSize - scaledH) / 2);

  for (let dy = 0; dy < scaledH; dy++) {
    const sy = (dy / scaledH) * srcImg.height;
    const sy0 = Math.floor(sy);
    const sy1 = Math.min(srcImg.height - 1, sy0 + 1);
    const yFrac = sy - sy0;

    for (let dx = 0; dx < scaledW; dx++) {
      const sx = (dx / scaledW) * srcImg.width;
      const sx0 = Math.floor(sx);
      const sx1 = Math.min(srcImg.width - 1, sx0 + 1);
      const xFrac = sx - sx0;

      const idx00 = (sy0 * srcImg.width + sx0) * 4;
      const idx10 = (sy0 * srcImg.width + sx1) * 4;
      const idx01 = (sy1 * srcImg.width + sx0) * 4;
      const idx11 = (sy1 * srcImg.width + sx1) * 4;

      const dstIdx = ((offsetY + dy) * targetSize + (offsetX + dx)) * 4;

      for (let c = 0; c < 4; c++) {
        const top = srcImg.data[idx00 + c] * (1 - xFrac) + srcImg.data[idx10 + c] * xFrac;
        const bot = srcImg.data[idx01 + c] * (1 - xFrac) + srcImg.data[idx11 + c] * xFrac;
        targetBuf[dstIdx + c] = Math.round(top * (1 - yFrac) + bot * yFrac);
      }
    }
  }

  return targetBuf;
}

/**
 * macOS icons follow Apple's icon grid: the artwork must sit inside an 824x824
 * "safe area" on a 1024x1024 canvas. Our source logo is nearly full-bleed, so
 * on macOS the dock icon renders visibly larger than every other app (#307).
 * This crops the logo to its opaque bounds and re-centers it with that margin.
 */
function buildMacIcon(srcImg, canvasSize = 1024, safeSize = 824) {
  let minX = srcImg.width, maxX = 0, minY = srcImg.height, maxY = 0;
  for (let y = 0; y < srcImg.height; y++) {
    for (let x = 0; x < srcImg.width; x++) {
      if (srcImg.data[(y * srcImg.width + x) * 4 + 3] > 10) {
        if (x < minX) minX = x;
        if (x > maxX) maxX = x;
        if (y < minY) minY = y;
        if (y > maxY) maxY = y;
      }
    }
  }

  const boxW = maxX - minX + 1;
  const boxH = maxY - minY + 1;
  const scale = Math.min(safeSize / boxW, safeSize / boxH);
  const scaledW = Math.round(boxW * scale);
  const scaledH = Math.round(boxH * scale);
  const offsetX = Math.round((canvasSize - scaledW) / 2);
  const offsetY = Math.round((canvasSize - scaledH) / 2);

  const out = Buffer.alloc(canvasSize * canvasSize * 4, 0);

  for (let dy = 0; dy < scaledH; dy++) {
    const sy = minY + (dy / scaledH) * boxH;
    const sy0 = Math.floor(sy);
    const sy1 = Math.min(srcImg.height - 1, sy0 + 1);
    const yFrac = sy - sy0;

    for (let dx = 0; dx < scaledW; dx++) {
      const sx = minX + (dx / scaledW) * boxW;
      const sx0 = Math.floor(sx);
      const sx1 = Math.min(srcImg.width - 1, sx0 + 1);
      const xFrac = sx - sx0;

      const idx00 = (sy0 * srcImg.width + sx0) * 4;
      const idx10 = (sy0 * srcImg.width + sx1) * 4;
      const idx01 = (sy1 * srcImg.width + sx0) * 4;
      const idx11 = (sy1 * srcImg.width + sx1) * 4;
      const dstIdx = ((offsetY + dy) * canvasSize + (offsetX + dx)) * 4;

      for (let c = 0; c < 4; c++) {
        const top = srcImg.data[idx00 + c] * (1 - xFrac) + srcImg.data[idx10 + c] * xFrac;
        const bot = srcImg.data[idx01 + c] * (1 - xFrac) + srcImg.data[idx11 + c] * xFrac;
        out[dstIdx + c] = Math.round(top * (1 - yFrac) + bot * yFrac);
      }
    }
  }

  return { rgba: out, scaledW, scaledH };
}

const logoPath = path.join(__dirname, '../images/Logo.png');
const srcLogo = parsePNG(fs.readFileSync(logoPath));
console.log('Parsed source Logo:', srcLogo.width, 'x', srcLogo.height);

const buildDir = path.join(__dirname, '../apps/client/build');
const iconsDir = path.join(buildDir, 'icons');
fs.mkdirSync(iconsDir, { recursive: true });

const sizes = [16, 24, 32, 48, 64, 128, 256, 512];
const pngsForIco = [];

for (const size of sizes) {
  const rgba = resizeAndCenter(srcLogo, size);
  const pngBuf = encodePNG(size, size, rgba);
  fs.writeFileSync(path.join(iconsDir, `${size}x${size}.png`), pngBuf);
  if (size <= 256) {
    pngsForIco.push({ size, buffer: pngBuf });
  }
  if (size === 512) {
    fs.writeFileSync(path.join(buildDir, 'icon.png'), pngBuf);
  }
}

const icoBuf = buildICO(pngsForIco);
fs.writeFileSync(path.join(buildDir, 'icon.ico'), icoBuf);

const mac = buildMacIcon(srcLogo);
const macPng = encodePNG(1024, 1024, mac.rgba);
for (const target of ['../apps/client/build']) {
  const dir = path.join(__dirname, target);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'icon-mac.png'), macPng);
}
console.log(`macOS icon: artwork ${mac.scaledW}x${mac.scaledH} centered on 1024x1024 (824px safe area)`);

console.log('Build resources generated successfully in', buildDir);
