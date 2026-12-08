// Generates the app icons: a chonky hopper drawn with the same SDF
// smooth-min math the creatures use, rendered to PNG with zero deps.
// Run: node scripts/make-icons.mjs

import { deflateSync } from 'node:zlib';
import { writeFileSync, mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const OUT = join(dirname(fileURLToPath(import.meta.url)), '..', 'public', 'icons');
mkdirSync(OUT, { recursive: true });

// ── minimal PNG encoder ──────────────────────────────────────────────────

const CRC_TABLE = new Int32Array(256);
for (let n = 0; n < 256; n++) {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  CRC_TABLE[n] = c;
}

function crc32(...bufs) {
  let c = ~0;
  for (const b of bufs) {
    for (let i = 0; i < b.length; i++) c = CRC_TABLE[(c ^ b[i]) & 0xff] ^ (c >>> 8);
  }
  return ~c >>> 0;
}

function chunk(type, data) {
  const t = Buffer.from(type, 'ascii');
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(t, data));
  return Buffer.concat([len, t, data, crc]);
}

function encodePNG(size, rgba) {
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(size, 0);
  ihdr.writeUInt32BE(size, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // RGBA
  const raw = Buffer.alloc(size * (size * 4 + 1));
  for (let y = 0; y < size; y++) {
    raw[y * (size * 4 + 1)] = 0; // filter: none
    rgba.copy(raw, y * (size * 4 + 1) + 1, y * size * 4, (y + 1) * size * 4);
  }
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', ihdr),
    chunk('IDAT', deflateSync(raw, { level: 9 })),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

// ── 2D SDF toolkit ───────────────────────────────────────────────────────

const circle = (x, y, cx, cy, r) => Math.hypot(x - cx, y - cy) - r;

function capsule(x, y, ax, ay, bx, by, r) {
  const pax = x - ax, pay = y - ay, bax = bx - ax, bay = by - ay;
  const h = Math.min(Math.max((pax * bax + pay * bay) / (bax * bax + bay * bay), 0), 1);
  return Math.hypot(pax - bax * h, pay - bay * h) - r;
}

function smin(a, b, k) {
  const h = Math.min(Math.max(0.5 + (0.5 * (b - a)) / k, 0), 1);
  return b * (1 - h) + a * h - k * h * (1 - h);
}

const smooth = (e0, e1, x) => {
  const t = Math.min(Math.max((x - e0) / (e1 - e0), 0), 1);
  return t * t * (3 - 2 * t);
};

const hex = (s) => [1, 3, 5].map((i) => parseInt(s.slice(i, i + 2), 16));
const mix = (a, b, t) => a.map((v, i) => v + (b[i] - v) * t);

// palette (matches the app's neon blacklight theme)
const PAPER = hex('#150829');
const BUTTER = hex('#ff2e93'); // hot pink sticker circle
const MINT = hex('#39ff14'); // acid green critter
const BELLY = hex('#d8ffb3');
const INK = hex('#0d0522');
const BLUSH = hex('#ff2e93');
const WHITE = hex('#ffffff');

function draw(size) {
  const rgba = Buffer.alloc(size * size * 4);
  const aa = 1.5 / size;
  const ow = 0.014; // ink outline half-width

  for (let py = 0; py < size; py++) {
    for (let px = 0; px < size; px++) {
      const x = (px + 0.5) / size;
      const y = (py + 0.5) / size;

      // ── the critter: body + head + bunny ears + feet, smin-blended ──
      let d = circle(x, y, 0.5, 0.6, 0.21);
      d = smin(d, circle(x, y, 0.5, 0.44, 0.155), 0.07);
      d = smin(d, capsule(x, y, 0.435, 0.33, 0.375, 0.17, 0.048), 0.045);
      d = smin(d, capsule(x, y, 0.565, 0.33, 0.625, 0.17, 0.048), 0.045);
      d = smin(d, circle(x, y, 0.425, 0.795, 0.048), 0.035);
      d = smin(d, circle(x, y, 0.575, 0.795, 0.048), 0.035);

      // background: paper with a butter sun-spot sticker
      let col = mix(BUTTER, PAPER, smooth(0, aa * 2, circle(x, y, 0.5, 0.52, 0.36)));

      // body fill with belly patch + simple top light
      let body = mix(MINT, [255, 255, 255], 0.08 * (1 - smooth(0.3, 0.62, y)));
      body = mix(BELLY, body, smooth(0, 0.05, circle(x, y, 0.5, 0.66, 0.12)));

      // blush cheeks
      body = mix(BLUSH, body, smooth(0, 0.008, circle(x, y, 0.412, 0.5, 0.026)));
      body = mix(BLUSH, body, smooth(0, 0.008, circle(x, y, 0.588, 0.5, 0.026)));

      // eyes + highlights
      body = mix(INK, body, smooth(0, aa, circle(x, y, 0.448, 0.448, 0.03)));
      body = mix(INK, body, smooth(0, aa, circle(x, y, 0.552, 0.448, 0.03)));
      body = mix(WHITE, body, smooth(0, aa, circle(x, y, 0.44, 0.438, 0.011)));
      body = mix(WHITE, body, smooth(0, aa, circle(x, y, 0.544, 0.438, 0.011)));

      // composite: inside -> body, edge band -> ink outline
      col = mix(body, col, smooth(-aa, aa, d));
      col = mix(INK, col, smooth(ow, ow + aa * 2, Math.abs(d)));

      const o = (py * size + px) * 4;
      rgba[o] = col[0];
      rgba[o + 1] = col[1];
      rgba[o + 2] = col[2];
      rgba[o + 3] = 255;
    }
  }
  return rgba;
}

for (const size of [512, 192, 180]) {
  const png = encodePNG(size, draw(size));
  const file = join(OUT, `icon-${size}.png`);
  writeFileSync(file, png);
  console.log(`wrote ${file} (${png.length} bytes)`);
}
