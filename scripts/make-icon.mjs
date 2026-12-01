import { deflateSync } from 'node:zlib';
import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';

const root = path.dirname(new URL(import.meta.url).pathname).replace(/^\/([A-Za-z]:)/, '$1');
const OUT_PNG = path.join(root, '..', 'resources', 'icon.png');
const OUT_ICO = path.join(root, '..', 'build', 'icon.ico');

const SIZE = 256;
const SS = 3; // supersampling factor

/* ------------------------------------------------------------------ */
/* tiny PNG encoder                                                    */
/* ------------------------------------------------------------------ */

const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c >>> 0;
  }
  return t;
})();

function crc32(buf) {
  let c = 0xffffffff;
  for (const b of buf) c = CRC_TABLE[(c ^ b) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function chunk(type, data) {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length);
  const typeBuf = Buffer.from(type, 'ascii');
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(Buffer.concat([typeBuf, data])));
  return Buffer.concat([len, typeBuf, data, crc]);
}

function encodePng(width, height, rgba) {
  const sig = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8;
  ihdr[9] = 6;
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;
  const stride = width * 4;
  const raw = Buffer.alloc((stride + 1) * height);
  for (let y = 0; y < height; y++) {
    raw[y * (stride + 1)] = 0;
    rgba.copy(raw, y * (stride + 1) + 1, y * stride, y * stride + stride);
  }
  const idat = deflateSync(raw, { level: 9 });
  return Buffer.concat([sig, chunk('IHDR', ihdr), chunk('IDAT', idat), chunk('IEND', Buffer.alloc(0))]);
}

/* ------------------------------------------------------------------ */
/* artwork                                                             */
/* ------------------------------------------------------------------ */

function smoothstep(a, b, x) {
  const t = Math.max(0, Math.min(1, (x - a) / (b - a)));
  return t * t * (3 - 2 * t);
}

function shade(x, y) {
  // x,y in 0..1
  const cx = 0.5;
  const cy = 0.48;
  const dx = x - cx;
  const dy = y - cy;
  const d = Math.hypot(dx, dy);

  // rounded-square background mask
  const r = 0.22;
  const qx = Math.abs(x - 0.5) - (0.5 - r);
  const qy = Math.abs(y - 0.5) - (0.5 - r);
  const outside = Math.hypot(Math.max(qx, 0), Math.max(qy, 0)) + Math.min(Math.max(qx, qy), 0) - r;
  const bgAlpha = 1 - smoothstep(-0.004, 0.004, outside);
  if (bgAlpha <= 0) return [0, 0, 0, 0];

  // base gradient
  let red = 7 + 9 * y;
  let green = 12 + 16 * y;
  let blue = 24 + 30 * y;

  // outer glow
  const glow = Math.exp(-Math.pow(d / 0.34, 2) * 2.2);
  red += 10 * glow;
  green += 90 * glow;
  blue += 120 * glow;

  // outer ring
  const ring = Math.exp(-Math.pow((d - 0.335) / 0.008, 2));
  red += 20 * ring;
  green += 150 * ring;
  blue += 190 * ring;

  // inner ring (violet)
  const ring2 = Math.exp(-Math.pow((d - 0.245) / 0.006, 2));
  red += 90 * ring2;
  green += 60 * ring2;
  blue += 190 * ring2;

  // energised core
  const core = 1 - smoothstep(0.1, 0.152, d);
  if (core > 0) {
    const hl = Math.exp(-Math.pow((x - 0.455) / 0.06, 2) - Math.pow((y - 0.42) / 0.06, 2));
    red += (70 + 170 * hl) * core;
    green += (150 + 90 * hl) * core;
    blue += (160 + 80 * hl) * core;
  }

  // faint vertical scan lines
  const scan = 0.03 * Math.sin(y * 160);
  red += scan * 20;
  green += scan * 40;
  blue += scan * 60;

  return [Math.min(255, red), Math.min(255, green), Math.min(255, blue), bgAlpha * 255];
}

const big = SIZE * SS;
const pixels = Buffer.alloc(SIZE * SIZE * 4);
const acc = new Float64Array(4);

for (let y = 0; y < SIZE; y++) {
  for (let x = 0; x < SIZE; x++) {
    acc.fill(0);
    for (let sy = 0; sy < SS; sy++) {
      for (let sx = 0; sx < SS; sx++) {
        const [r, g, b, a] = shade((x + (sx + 0.5) / SS) / SIZE, (y + (sy + 0.5) / SS) / SIZE);
        acc[0] += (r * a) / 255;
        acc[1] += (g * a) / 255;
        acc[2] += (b * a) / 255;
        acc[3] += a;
      }
    }
    const n = SS * SS;
    const alpha = acc[3] / n;
    const idx = (y * SIZE + x) * 4;
    if (alpha > 0.1) {
      pixels[idx] = Math.round(Math.min(255, acc[0] / (alpha / 255) / n));
      pixels[idx + 1] = Math.round(Math.min(255, acc[1] / (alpha / 255) / n));
      pixels[idx + 2] = Math.round(Math.min(255, acc[2] / (alpha / 255) / n));
    }
    pixels[idx + 3] = Math.round(alpha);
  }
}

const png = encodePng(SIZE, SIZE, pixels);

mkdirSync(path.dirname(OUT_PNG), { recursive: true });
mkdirSync(path.dirname(OUT_ICO), { recursive: true });
writeFileSync(OUT_PNG, png);

// ICO with a single 256x256 PNG-compressed image
const header = Buffer.alloc(6);
header.writeUInt16LE(0, 0);
header.writeUInt16LE(1, 2);
header.writeUInt16LE(1, 4);
const entry = Buffer.alloc(16);
entry[0] = 0;
entry[1] = 0;
entry[2] = 0;
entry[3] = 0;
entry.writeUInt16LE(1, 4);
entry.writeUInt16LE(32, 6);
entry.writeUInt32LE(png.length, 8);
entry.writeUInt32LE(22, 12);
writeFileSync(OUT_ICO, Buffer.concat([header, entry, png]));

console.log('icon written:', OUT_PNG, OUT_ICO);
void big;
