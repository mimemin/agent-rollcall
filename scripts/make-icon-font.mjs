#!/usr/bin/env node
// Writes media/agent-rollcall.ttf: a TrueType font with one glyph, the roll-call list of
// media/icon.svg, at U+E001. VS Code shows a status bar icon only from a font, so the manifest
// contributes this one (`contributes.icons`) and the status bar item names it.
// Plain Node, no dependencies: the outlines and every table are written by hand.
//
//   node scripts/make-icon-font.mjs
import { writeFileSync } from 'node:fs';

const UNITS_PER_EM = 1000;
/** The glyph is laid out on the 16-unit grid of media/icon.svg, y pointing down. */
const GRID = 16;
const CODE_POINT = 0xe001;
const FAMILY = 'Agent Rollcall Icons';
const POSTSCRIPT_NAME = 'AgentRollcallIcons';
const VERSION = 'Version 1.0';
/** Seconds between 1904-01-01, where font dates start, and 1970-01-01; then a fixed date, so the file never changes by itself. */
const FONT_DATE = BigInt(Date.UTC(2026, 10, 12) / 1000 + 2082844800);

// ---- Outlines, in grid units. Outer contours run clockwise as seen, holes the other way. -------

const rad = (deg) => (deg * Math.PI) / 180;

/**
 * Points of a circular arc from angle `from` to `to` (degrees; with y down, a rising angle turns
 * clockwise as seen), in steps of 45°: an on-curve point, then the control point of each step.
 * The last on-curve point is left out when `closed`, because the contour returns to the first.
 */
function arc(cx, cy, r, from, to, closed = false) {
  const steps = Math.round(Math.abs(to - from) / 45);
  const step = (to - from) / steps;
  const control = r / Math.cos(rad(Math.abs(step) / 2));
  const points = [];
  for (let i = 0; i < steps; i++) {
    const a = from + i * step;
    points.push({ x: cx + r * Math.cos(rad(a)), y: cy + r * Math.sin(rad(a)), on: true });
    points.push({ x: cx + control * Math.cos(rad(a + step / 2)), y: cy + control * Math.sin(rad(a + step / 2)), on: false });
  }
  if (!closed) points.push({ x: cx + r * Math.cos(rad(to)), y: cy + r * Math.sin(rad(to)), on: true });
  return points;
}

const disc = (cx, cy, r) => arc(cx, cy, r, 0, 360, true);
const hole = (cx, cy, r) => arc(cx, cy, r, 0, -360, true);
/** A bar from x0 to x1 with round ends of radius r: along the top, round the right end, back along the bottom, round the left end. */
const bar = (x0, x1, cy, r) => [...arc(x1, cy, r, -90, 90), ...arc(x0, cy, r, 90, 270)];
const corner = (x, y) => ({ x, y, on: true });

const CONTOURS = [
  // Waiting for you: a square on its corner.
  [corner(3.5, 1.6), corner(5.4, 3.5), corner(3.5, 5.4), corner(1.6, 3.5)],
  // Your turn: a dot.
  disc(3.5, 8, 1.7),
  // Working: a ring.
  disc(3.5, 12.5, 1.9),
  hole(3.5, 12.5, 0.9),
  // One line per session.
  bar(7.5, 14.5, 3.5, 0.6),
  bar(7.5, 12.5, 8, 0.6),
  bar(7.5, 13.5, 12.5, 0.6),
];

/** Grid units to font units; the font's y points up from the baseline at the bottom of the grid. */
const scale = (v) => Math.round((v * UNITS_PER_EM) / GRID);
const contours = CONTOURS.map((points) => points.map((p) => ({ x: scale(p.x), y: scale(GRID - p.y), on: p.on })));
const allPoints = contours.flat();
const xs = allPoints.map((p) => p.x);
const ys = allPoints.map((p) => p.y);
const box = { xMin: Math.min(...xs), yMin: Math.min(...ys), xMax: Math.max(...xs), yMax: Math.max(...ys) };

// ---- Binary helpers ------------------------------------------------------------------------

const u8 = (...values) => Buffer.from(values);
const u16 = (...values) => { const b = Buffer.alloc(values.length * 2); values.forEach((v, i) => b.writeUInt16BE(v & 0xffff, i * 2)); return b; };
const i16 = (...values) => { const b = Buffer.alloc(values.length * 2); values.forEach((v, i) => b.writeInt16BE(v, i * 2)); return b; };
const u32 = (...values) => { const b = Buffer.alloc(values.length * 4); values.forEach((v, i) => b.writeUInt32BE(v >>> 0, i * 4)); return b; };
const i64 = (value) => { const b = Buffer.alloc(8); b.writeBigInt64BE(value); return b; };
const pad4 = (buffer) => (buffer.length % 4 === 0 ? buffer : Buffer.concat([buffer, Buffer.alloc(4 - (buffer.length % 4))]));

function checksum(buffer) {
  const padded = pad4(buffer);
  let sum = 0;
  for (let i = 0; i < padded.length; i += 4) sum = (sum + padded.readUInt32BE(i)) >>> 0;
  return sum;
}

// ---- Tables ---------------------------------------------------------------------------------

/** One simple glyph: contour ends, no instructions, one flag per point, then x and y as 16-bit steps. */
function glyphTable() {
  let last = -1;
  const ends = contours.map((points) => (last += points.length));
  const flags = allPoints.map((p) => (p.on ? 1 : 0));
  const steps = (key) => allPoints.map((p, i) => p[key] - (i === 0 ? 0 : allPoints[i - 1][key]));
  return pad4(Buffer.concat([
    i16(contours.length, box.xMin, box.yMin, box.xMax, box.yMax),
    u16(...ends),
    u16(0),
    u8(...flags),
    i16(...steps('x')),
    i16(...steps('y')),
  ]));
}

const glyf = glyphTable();
// Glyph 0 is the empty "missing" glyph every font starts with; glyph 1 is the icon.
const loca = u32(0, 0, glyf.length);
const ADVANCE = UNITS_PER_EM;

const head = Buffer.concat([
  u32(0x00010000, 0x00010000, 0 /* checkSumAdjustment, filled in below */, 0x5f0f3cf5),
  u16(0x0003, UNITS_PER_EM),
  i64(FONT_DATE), i64(FONT_DATE),
  i16(box.xMin, box.yMin, box.xMax, box.yMax),
  u16(0, 8),
  i16(2, 1 /* loca holds 32-bit offsets */, 0),
]);

const hhea = Buffer.concat([
  u32(0x00010000),
  i16(UNITS_PER_EM, 0, 0),
  u16(ADVANCE),
  i16(box.xMin, ADVANCE - box.xMax, box.xMax, 1, 0, 0, 0, 0, 0, 0, 0),
  u16(2),
]);

const hmtx = Buffer.concat([u16(ADVANCE), i16(0), u16(ADVANCE), i16(box.xMin)]);

const maxp = Buffer.concat([u32(0x00010000), u16(2, allPoints.length, contours.length, 0, 0, 2, 0, 0, 0, 0, 0, 0, 0, 0)]);

/** One Windows Unicode subtable (format 4) with two segments: the code point, and the closing 0xFFFF. */
const cmapSubtable = Buffer.concat([
  u16(4, 32, 0, 4, 4, 1, 0),
  u16(CODE_POINT, 0xffff),
  u16(0),
  u16(CODE_POINT, 0xffff),
  u16(1 - CODE_POINT, 1),
  u16(0, 0),
]);
const cmap = Buffer.concat([u16(0, 1), u16(3, 1), u32(12), cmapSubtable]);

function nameTable() {
  const entries = [[1, FAMILY], [2, 'Regular'], [3, `${FAMILY} ${VERSION}`], [4, FAMILY], [5, VERSION], [6, POSTSCRIPT_NAME]];
  const strings = entries.map(([, text]) => Buffer.from(text, 'utf16le').swap16());
  let offset = 0;
  const records = entries.map(([id], i) => {
    const record = u16(3, 1, 0x0409, id, strings[i].length, offset);
    offset += strings[i].length;
    return record;
  });
  return Buffer.concat([u16(0, entries.length, 6 + entries.length * 12), ...records, ...strings]);
}
const name = nameTable();

const os2 = Buffer.concat([
  u16(4), i16(ADVANCE), u16(400, 5, 0),
  i16(650, 700, 0, 140, 650, 700, 0, 480, 50, 250),
  i16(0),
  Buffer.alloc(10),
  u32(0, 1 << 28 /* private use area */, 0, 0),
  Buffer.from('    ', 'latin1'),
  u16(0x0040, CODE_POINT, CODE_POINT),
  i16(UNITS_PER_EM, 0, 0),
  u16(UNITS_PER_EM, 0),
  u32(1, 0),
  i16(0, 0),
  u16(0, 0x20, 0),
]);

const post = Buffer.concat([u32(0x00030000, 0), i16(-100, 50), u32(0, 0, 0, 0, 0)]);

// ---- The file: a directory of the tables in tag order, then the tables, each padded to 4 bytes --

const tables = [['OS/2', os2], ['cmap', cmap], ['glyf', glyf], ['head', head], ['hhea', hhea], ['hmtx', hmtx], ['loca', loca], ['maxp', maxp], ['name', name], ['post', post]];
const count = tables.length;
const power = 2 ** Math.floor(Math.log2(count));
const directory = [u32(0x00010000), u16(count, power * 16, Math.log2(power), count * 16 - power * 16)];
const bodies = [];
let position = 12 + count * 16;
let headPosition = 0;
for (const [tag, data] of tables) {
  if (tag === 'head') headPosition = position;
  directory.push(Buffer.from(tag, 'latin1'), u32(checksum(data), position, data.length));
  const body = pad4(data);
  bodies.push(body);
  position += body.length;
}
const font = Buffer.concat([...directory, ...bodies]);
font.writeUInt32BE((0xb1b0afba - checksum(font)) >>> 0, headPosition + 8);

writeFileSync(new URL('../media/agent-rollcall.ttf', import.meta.url), font);
console.log(`media/agent-rollcall.ttf: ${allPoints.length} points in ${contours.length} contours, ${font.length} bytes`);
