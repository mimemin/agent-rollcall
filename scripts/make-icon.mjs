#!/usr/bin/env node
// Draws media/icon.png, the extension icon: a roll-call list on a blue-to-indigo rounded square.
// Each row is a session; the marks are the panel's own state shapes (diamond: waiting for you,
// dot: your turn, ring: working). media/icon.svg is the same glyph in one colour, for the panel.
// Plain Node, no dependencies: the shapes are measured with signed distances, each pixel is
// sampled 4 × 4 times for smooth edges, and the PNG is written by hand.
//
//   node scripts/make-icon.mjs
import { writeFileSync } from 'node:fs';
import { deflateSync } from 'node:zlib';

/** The drawing is laid out on a 128-unit square and written at twice that, for dense screens. */
const UNITS = 128;
const SIZE = 256;
const SAMPLES = 4;
const CORNER = 28;

const GROUND_FROM = [0x14, 0x47, 0xe6]; // top left
const GROUND_TO = [0x37, 0x2a, 0xac]; // bottom right
const WHITE = [0xff, 0xff, 0xff];
const ORANGE = [0xff, 0xb4, 0x54];
const GREEN = [0xa5, 0xec, 0xaa];
/** How strongly the bars of the second and third rows cover the ground. */
const QUIET = 0.6;

/** Signed distance from (px, py) to a rounded rectangle: negative inside. */
function roundedBox(px, py, x, y, w, h, r) {
  const qx = Math.abs(px - (x + w / 2)) - (w / 2 - r);
  const qy = Math.abs(py - (y + h / 2)) - (h / 2 - r);
  return Math.hypot(Math.max(qx, 0), Math.max(qy, 0)) + Math.min(Math.max(qx, qy), 0) - r;
}

const circle = (px, py, cx, cy, r) => Math.hypot(px - cx, py - cy) - r;
/** A square standing on its corner: `half` from its centre to the middle of a side, corners rounded by `round`. */
function diamond(px, py, cx, cy, half, round) {
  const u = (px - cx + (py - cy)) / Math.SQRT2;
  const v = (px - cx - (py - cy)) / Math.SQRT2;
  return roundedBox(u, v, -half, -half, 2 * half, 2 * half, round);
}

/** The marks and bars, front to back: where `inside` holds, `colour` covers the ground by `cover`. */
const SHAPES = [
  { colour: ORANGE, cover: 1, inside: (x, y) => diamond(x, y, 36, 36, 11, 2.5) <= 0 },
  { colour: WHITE, cover: 1, inside: (x, y) => circle(x, y, 36, 64, 11) <= 0 },
  { colour: GREEN, cover: 1, inside: (x, y) => Math.abs(circle(x, y, 36, 92, 8.5)) <= 3 },
  { colour: WHITE, cover: 1, inside: (x, y) => roundedBox(x, y, 62, 31, 46, 10, 5) <= 0 },
  { colour: WHITE, cover: QUIET, inside: (x, y) => roundedBox(x, y, 62, 59, 32, 10, 5) <= 0 },
  { colour: WHITE, cover: QUIET, inside: (x, y) => roundedBox(x, y, 62, 87, 40, 10, 5) <= 0 },
];

const mix = (from, to, t) => from.map((v, i) => v + (to[i] - v) * t);

/** The colour at one point of the 128-unit drawing, or undefined where the icon is transparent. */
function colourAt(x, y) {
  if (roundedBox(x, y, 0, 0, UNITS, UNITS, CORNER) > 0) return undefined;
  const ground = mix(GROUND_FROM, GROUND_TO, (x + y) / (2 * UNITS));
  const shape = SHAPES.find((s) => s.inside(x, y));
  return shape === undefined ? ground : mix(ground, shape.colour, shape.cover);
}

const pixels = Buffer.alloc(SIZE * (SIZE * 4 + 1)); // each row starts with filter byte 0
const step = UNITS / SIZE / SAMPLES;
for (let y = 0; y < SIZE; y++) {
  for (let x = 0; x < SIZE; x++) {
    let r = 0, g = 0, b = 0, a = 0;
    for (let sy = 0; sy < SAMPLES; sy++) {
      for (let sx = 0; sx < SAMPLES; sx++) {
        const colour = colourAt((x * SAMPLES + sx + 0.5) * step, (y * SAMPLES + sy + 0.5) * step);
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
console.log(`media/icon.png: ${SIZE} × ${SIZE}, ${png.length} bytes`);
