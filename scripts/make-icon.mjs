#!/usr/bin/env node
// Draws media/icon.png, the 128 × 128 extension icon, from the same four-card glyph as
// media/icon.svg (the panel icon): light outlines on a dark rounded square, the filled card in
// orange. Plain Node, no dependencies: the shapes are measured with signed distances, each pixel
// is sampled 8 × 8 times for smooth edges, and the PNG is written by hand.
//
//   node scripts/make-icon.mjs
import { writeFileSync } from 'node:fs';
import { deflateSync } from 'node:zlib';

const SIZE = 128;
const SAMPLES = 8;
const BACKGROUND = [0x1e, 0x2a, 0x3a];
const OUTLINE = [0xe6, 0xed, 0xf3];
const FILLED = [0xf0, 0xa0, 0x4b];
const CORNER = 22;

// The glyph of media/icon.svg, in its 16 × 16 units: x, y, width, height, corner radius; stroke width 1.
const CARDS = [
  { x: 1.5, y: 2.5, w: 5.5, h: 4.5, filled: false },
  { x: 9, y: 2.5, w: 5.5, h: 4.5, filled: false },
  { x: 1.5, y: 9, w: 5.5, h: 4.5, filled: false },
  { x: 9, y: 9, w: 5.5, h: 4.5, filled: true },
];
const RADIUS = 1;
const STROKE = 1;
/** Glyph units to pixels, and the glyph's centre (8, 8) moved to the icon's centre. */
const SCALE = 6.5;
const toPx = (v) => SIZE / 2 + (v - 8) * SCALE;

/** Signed distance from (px, py) to a rounded rectangle: negative inside. */
function roundedBox(px, py, x0, y0, x1, y1, r) {
  const qx = Math.abs(px - (x0 + x1) / 2) - ((x1 - x0) / 2 - r);
  const qy = Math.abs(py - (y0 + y1) / 2) - ((y1 - y0) / 2 - r);
  return Math.hypot(Math.max(qx, 0), Math.max(qy, 0)) + Math.min(Math.max(qx, qy), 0) - r;
}

/** The colour at one sample point, or undefined where the icon is transparent. */
function colourAt(px, py) {
  if (roundedBox(px, py, 0, 0, SIZE, SIZE, CORNER) > 0) return undefined;
  const half = (STROKE * SCALE) / 2;
  for (const c of CARDS) {
    const d = roundedBox(px, py, toPx(c.x), toPx(c.y), toPx(c.x + c.w), toPx(c.y + c.h), RADIUS * SCALE);
    if (c.filled ? d <= half : Math.abs(d) <= half) return c.filled ? FILLED : OUTLINE;
  }
  return BACKGROUND;
}

const pixels = Buffer.alloc(SIZE * (SIZE * 4 + 1)); // each row starts with filter byte 0
for (let y = 0; y < SIZE; y++) {
  for (let x = 0; x < SIZE; x++) {
    let r = 0, g = 0, b = 0, a = 0;
    for (let sy = 0; sy < SAMPLES; sy++) {
      for (let sx = 0; sx < SAMPLES; sx++) {
        const colour = colourAt(x + (sx + 0.5) / SAMPLES, y + (sy + 0.5) / SAMPLES);
        if (colour === undefined) continue;
        r += colour[0];
        g += colour[1];
        b += colour[2];
        a++;
      }
    }
    const at = y * (SIZE * 4 + 1) + 1 + x * 4;
    if (a > 0) {
      pixels[at] = Math.round(r / a);
      pixels[at + 1] = Math.round(g / a);
      pixels[at + 2] = Math.round(b / a);
      pixels[at + 3] = Math.round((a / (SAMPLES * SAMPLES)) * 255);
    }
  }
}

const CRC_TABLE = Array.from({ length: 256 }, (_, n) => {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c >>> 0;
});
function crc32(bytes) {
  let c = 0xffffffff;
  for (const byte of bytes) c = CRC_TABLE[(c ^ byte) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}
function chunk(type, data) {
  const head = Buffer.alloc(8);
  head.writeUInt32BE(data.length, 0);
  head.write(type, 4, 'latin1');
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(Buffer.concat([head.subarray(4), data])), 0);
  return Buffer.concat([head, data, crc]);
}

const header = Buffer.alloc(13);
header.writeUInt32BE(SIZE, 0);
header.writeUInt32BE(SIZE, 4);
header[8] = 8; // bit depth
header[9] = 6; // RGBA
const png = Buffer.concat([
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
  chunk('IHDR', header),
  chunk('IDAT', deflateSync(pixels, { level: 9 })),
  chunk('IEND', Buffer.alloc(0)),
]);
writeFileSync(new URL('../media/icon.png', import.meta.url), png);
process.stdout.write(`media/icon.png: ${SIZE} × ${SIZE}, ${png.length} bytes\n`);
