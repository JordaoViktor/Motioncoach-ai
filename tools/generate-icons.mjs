#!/usr/bin/env node
/** Generates dependency-free PNG icons for the PWA manifest. */
import { deflateSync } from "node:zlib";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const outDir = join(root, "apps/web/public/icons");
mkdirSync(outDir, { recursive: true });

const CRC_TABLE = new Uint32Array(256);
for (let n = 0; n < 256; n += 1) {
  let c = n;
  for (let k = 0; k < 8; k += 1) {
    c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  }
  CRC_TABLE[n] = c >>> 0;
}
function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i += 1) {
    c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}
function chunk(type, data) {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length, 0);
  const typeBuf = Buffer.from(type, "ascii");
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(Buffer.concat([typeBuf, data])), 0);
  return Buffer.concat([len, typeBuf, data, crc]);
}
function encodePng(width, height, rgba) {
  const sig = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8;
  ihdr[9] = 6;
  const stride = width * 4 + 1;
  const raw = Buffer.alloc(stride * height);
  for (let y = 0; y < height; y += 1) {
    raw[y * stride] = 0;
    rgba.copy(raw, y * stride + 1, y * width * 4, (y + 1) * width * 4);
  }
  return Buffer.concat([
    sig,
    chunk("IHDR", ihdr),
    chunk("IDAT", deflateSync(raw, { level: 9 })),
    chunk("IEND", Buffer.alloc(0)),
  ]);
}

function distToSegment(px, py, ax, ay, bx, by) {
  const vx = bx - ax;
  const vy = by - ay;
  const wx = px - ax;
  const wy = py - ay;
  const len2 = vx * vx + vy * vy || 1;
  let t = (wx * vx + wy * vy) / len2;
  t = Math.max(0, Math.min(1, t));
  const cx = ax + t * vx;
  const cy = ay + t * vy;
  return Math.hypot(px - cx, py - cy);
}

function renderIcon(size, maskable) {
  const rgba = Buffer.alloc(size * size * 4);
  const s = size / 512;
  const bg = [11, 18, 32, 255];
  const accent = [255, 122, 26, 255];
  const accent2 = [45, 212, 191, 255];
  const bones = [
    [200, 130, 170, 220],
    [170, 220, 250, 290],
    [250, 290, 190, 370],
    [250, 290, 340, 250],
    [340, 250, 400, 170],
    [200, 130, 310, 140],
    [310, 140, 400, 170],
  ];
  const joints = [
    [200, 130],
    [310, 140],
    [400, 170],
    [170, 220],
    [250, 290],
    [340, 250],
    [190, 370],
  ];
  const corner = maskable ? 0 : 96 * s;
  for (let y = 0; y < size; y += 1) {
    for (let x = 0; x < size; x += 1) {
      const px = x / s;
      const py = y / s;
      // Rounded square mask for non-maskable icons.
      let inside = true;
      if (corner > 0) {
        const ix = Math.min(x, size - 1 - x);
        const iy = Math.min(y, size - 1 - y);
        const cx = ix < corner ? corner - ix : 0;
        const cy = iy < corner ? corner - iy : 0;
        if (cx * cx + cy * cy > corner * corner) inside = false;
      }
      let color = inside ? bg : [0, 0, 0, 0];
      if (inside) {
        const grad = 0.5 + 0.5 * (py / 512);
        color = [
          Math.round(11 + 10 * (1 - grad)),
          Math.round(18 + 14 * grad),
          Math.round(32 + 22 * grad),
          255,
        ];
        const scale = maskable ? 0.82 : 1;
        const ox = (512 - 512 * scale) / 2;
        const oy = (512 - 512 * scale) / 2;
        const tx = (px - ox) / scale;
        const ty = (py - oy) / scale;
        for (const [ax, ay, bx, by] of bones) {
          if (distToSegment(tx, ty, ax, ay, bx, by) < 11) {
            color = accent;
          }
        }
        for (const [jx, jy] of joints) {
          if (Math.hypot(tx - jx, ty - jy) < 20) color = accent2;
        }
        // Motion bars bottom-left.
        for (let i = 0; i < 3; i += 1) {
          const bx = 130 + i * 44;
          const bh = 40 + i * 32;
          if (tx >= bx && tx <= bx + 26 && ty >= 470 - bh && ty <= 470) {
            color = accent;
          }
        }
      }
      const idx = (y * size + x) * 4;
      rgba[idx] = color[0];
      rgba[idx + 1] = color[1];
      rgba[idx + 2] = color[2];
      rgba[idx + 3] = color[3];
    }
  }
  return encodePng(size, size, rgba);
}

const outputs = [
  ["icon-192.png", 192, false],
  ["icon-512.png", 512, false],
  ["maskable-192.png", 192, true],
  ["maskable-512.png", 512, true],
  ["apple-touch-icon.png", 180, true],
];
for (const [name, size, maskable] of outputs) {
  writeFileSync(join(outDir, name), renderIcon(size, maskable));
  console.log(`wrote apps/web/public/icons/${name}`);
}

// favicon.ico with a single 32x32 PNG-compressed image (supported by modern browsers).
const favSize = 32;
const favPng = renderIcon(favSize, true);
const icoHeader = Buffer.alloc(6);
icoHeader.writeUInt16LE(0, 0);
icoHeader.writeUInt16LE(1, 2);
icoHeader.writeUInt16LE(1, 4);
const icoEntry = Buffer.alloc(16);
icoEntry[0] = favSize;
icoEntry[1] = favSize;
icoEntry[2] = 0;
icoEntry[3] = 0;
icoEntry.writeUInt16LE(1, 4);
icoEntry.writeUInt16LE(32, 6);
icoEntry.writeUInt32LE(favPng.length, 8);
icoEntry.writeUInt32LE(22, 12);
writeFileSync(join(root, "apps/web/public/favicon.ico"), Buffer.concat([icoHeader, icoEntry, favPng]));
console.log("wrote apps/web/public/favicon.ico");
