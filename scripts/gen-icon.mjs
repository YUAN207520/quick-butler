/**
 * 生成 1024×1024 的应用源图标（PNG）。
 * 无第三方依赖：直接手写 PNG 编码（zlib 由 Node 内置提供）。
 */
import { deflateSync } from "node:zlib";
import { writeFileSync, mkdirSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const SIZE = 1024;
const __dirname = dirname(fileURLToPath(import.meta.url));

/** 圆角矩形内判定 */
function insideRoundedRect(x, y, w, h, r) {
  const cx = Math.min(Math.max(x, r), w - r);
  const cy = Math.min(Math.max(y, r), h - r);
  const dx = x - cx;
  const dy = y - cy;
  return dx * dx + dy * dy <= r * r;
}

/** 闪电多边形（相对坐标 0..1） */
const BOLT = [
  [0.56, 0.1],
  [0.3, 0.55],
  [0.47, 0.55],
  [0.42, 0.9],
  [0.7, 0.44],
  [0.52, 0.44],
];
function insideBolt(nx, ny) {
  let inside = false;
  for (let i = 0, j = BOLT.length - 1; i < BOLT.length; j = i++) {
    const [xi, yi] = BOLT[i];
    const [xj, yj] = BOLT[j];
    if (yi > ny !== yj > ny && nx < ((xj - xi) * (ny - yi)) / (yj - yi) + xi) {
      inside = !inside;
    }
  }
  return inside;
}

const raw = Buffer.alloc(SIZE * (SIZE * 4 + 1));
const R = 210;

for (let y = 0; y < SIZE; y++) {
  const rowStart = y * (SIZE * 4 + 1);
  raw[rowStart] = 0; // filter: none
  for (let x = 0; x < SIZE; x++) {
    const o = rowStart + 1 + x * 4;
    const nx = x / SIZE;
    const ny = y / SIZE;

    let r = 0,
      g = 0,
      b = 0,
      a = 0;

    if (insideRoundedRect(x, y, SIZE, SIZE, R)) {
      // 粉色渐变背景（左上→右下）
      const t = nx * 0.65 + ny * 0.35;
      r = Math.round(245 - t * 30);
      g = Math.round(168 - t * 60);
      b = Math.round(206 - t * 40);
      a = 255;

      // 顶部高光
      if (ny < 0.3) {
        const hi = (1 - ny / 0.3) * 0.22;
        r = Math.min(255, Math.round(r + 255 * hi));
        g = Math.min(255, Math.round(g + 255 * hi));
        b = Math.min(255, Math.round(b + 255 * hi));
      }

      // 闪电图形
      if (insideBolt(nx, ny)) {
        const shine = Math.max(0, 1 - Math.hypot(nx - 0.42, ny - 0.3) * 2.2);
        r = Math.round(255 - shine * 10);
        g = Math.round(252 - shine * 20);
        b = Math.round(238 - shine * 40);
        a = 255;
      }
    }

    raw[o] = r;
    raw[o + 1] = g;
    raw[o + 2] = b;
    raw[o + 3] = a;
  }
}

// ---- PNG 编码 ----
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
  for (let i = 0; i < buf.length; i++) c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function chunk(type, data) {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length, 0);
  const typeBuf = Buffer.from(type, "ascii");
  const crcBuf = Buffer.alloc(4);
  crcBuf.writeUInt32BE(crc32(Buffer.concat([typeBuf, data])), 0);
  return Buffer.concat([len, typeBuf, data, crcBuf]);
}

const ihdr = Buffer.alloc(13);
ihdr.writeUInt32BE(SIZE, 0);
ihdr.writeUInt32BE(SIZE, 4);
ihdr[8] = 8; // bit depth
ihdr[9] = 6; // RGBA
ihdr[10] = 0;
ihdr[11] = 0;
ihdr[12] = 0;

const png = Buffer.concat([
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
  chunk("IHDR", ihdr),
  chunk("IDAT", deflateSync(raw, { level: 9 })),
  chunk("IEND", Buffer.alloc(0)),
]);

const out = resolve(__dirname, "../src-tauri/icon-source.png");
mkdirSync(dirname(out), { recursive: true });
writeFileSync(out, png);
console.log(`icon-source.png written: ${png.length} bytes -> ${out}`);
