// Draws the app icons (PNG) used when the whiteboard is installed to a phone's
// home screen. No image library needed: the pixels are computed here and
// compressed with Node's built-in zlib.
//
// Run from frontend/:  node scripts/make-icons.mjs
// Writes public/apple-touch-icon.png, icon-192.png, icon-512.png and
// icon-maskable-512.png (same logo as public/icon.svg).

import { writeFileSync } from 'node:fs';
import { deflateSync } from 'node:zlib';

const START = [0x4f, 0x46, 0xe5]; // #4f46e5
const END = [0x7c, 0x3a, 0xed]; // #7c3aed

// The squiggle from icon.svg, sampled as points on a 32x32 grid.
function squiggle() {
  const pts = [];
  // Cubic Bezier segments (absolute), matching the SVG path.
  const segs = [
    [[8, 20], [10.5, 14], [13, 14], [14.5, 18]],
    [[14.5, 18], [16, 22], [18, 22], [20, 16.5]],
    [[20, 16.5], [22, 11], [24, 11], [25, 13]],
  ];
  for (const [p0, p1, p2, p3] of segs) {
    for (let i = 0; i <= 60; i++) {
      const t = i / 60, u = 1 - t;
      pts.push([
        u * u * u * p0[0] + 3 * u * u * t * p1[0] + 3 * u * t * t * p2[0] + t * t * t * p3[0],
        u * u * u * p0[1] + 3 * u * u * t * p1[1] + 3 * u * t * t * p2[1] + t * t * t * p3[1],
      ]);
    }
  }
  return pts;
}
const CURVE = squiggle();

function distToCurve(x, y) {
  let best = Infinity;
  for (let i = 1; i < CURVE.length; i++) {
    const [ax, ay] = CURVE[i - 1], [bx, by] = CURVE[i];
    const dx = bx - ax, dy = by - ay, len = dx * dx + dy * dy;
    const t = len ? Math.max(0, Math.min(1, ((x - ax) * dx + (y - ay) * dy) / len)) : 0;
    best = Math.min(best, Math.hypot(x - (ax + t * dx), y - (ay + t * dy)));
  }
  return best;
}

// Coverage of a rounded square (0..1) with a soft 1px edge.
function roundedSquare(x, y, size, radius) {
  const cx = Math.max(radius, Math.min(size - radius, x));
  const cy = Math.max(radius, Math.min(size - radius, y));
  const d = Math.hypot(x - cx, y - cy) - radius;
  return Math.max(0, Math.min(1, 0.5 - d));
}

// `maskable`: full-bleed background and a smaller logo, because Android
// crops maskable icons to a circle or squircle.
function render(size, { maskable = false, rounded = true } = {}) {
  const px = Buffer.alloc(size * size * 4);
  const logoScale = maskable ? 0.72 : 1;
  const offset = (size * (1 - logoScale)) / 2;
  const unit = (size * logoScale) / 32; // pixels per icon.svg unit
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const t = (x + y) / (2 * size);
      const bg = START.map((s, i) => s + (END[i] - s) * t);
      const alpha = maskable || !rounded ? 1 : roundedSquare(x + 0.5, y + 0.5, size, (9 / 32) * size);
      const ux = (x + 0.5 - offset) / unit, uy = (y + 0.5 - offset) / unit;
      const stroke = Math.max(0, Math.min(1, (1.3 - distToCurve(ux, uy)) * unit + 0.5));
      const i = (y * size + x) * 4;
      px[i] = bg[0] + (255 - bg[0]) * stroke;
      px[i + 1] = bg[1] + (255 - bg[1]) * stroke;
      px[i + 2] = bg[2] + (255 - bg[2]) * stroke;
      px[i + 3] = Math.round(alpha * 255);
    }
  }
  return png(size, size, px);
}

function png(width, height, rgba) {
  const crcTable = Array.from({ length: 256 }, (_, n) => {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    return c >>> 0;
  });
  const crc = (buf) => {
    let c = 0xffffffff;
    for (const b of buf) c = crcTable[(c ^ b) & 0xff] ^ (c >>> 8);
    return (c ^ 0xffffffff) >>> 0;
  };
  const chunk = (type, data) => {
    const len = Buffer.alloc(4);
    len.writeUInt32BE(data.length);
    const td = Buffer.concat([Buffer.from(type, 'ascii'), data]);
    const c = Buffer.alloc(4);
    c.writeUInt32BE(crc(td));
    return Buffer.concat([len, td, c]);
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // RGBA
  const rows = Buffer.alloc((width * 4 + 1) * height);
  for (let y = 0; y < height; y++) {
    rows[y * (width * 4 + 1)] = 0; // no filter
    rgba.copy(rows, y * (width * 4 + 1) + 1, y * width * 4, (y + 1) * width * 4);
  }
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', ihdr),
    chunk('IDAT', deflateSync(rows, { level: 9 })),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

const out = new URL('../public/', import.meta.url);
// iOS adds its own rounded corners, so its icon is a plain square.
writeFileSync(new URL('apple-touch-icon.png', out), render(180, { rounded: false }));
writeFileSync(new URL('icon-192.png', out), render(192));
writeFileSync(new URL('icon-512.png', out), render(512));
writeFileSync(new URL('icon-maskable-512.png', out), render(512, { maskable: true }));
console.log('Wrote apple-touch-icon.png, icon-192.png, icon-512.png, icon-maskable-512.png');
