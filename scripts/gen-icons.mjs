/**
 * 直接生成 Tauri 所需的全套图标（不需要 tauri icon CLI）。
 * 采用矢量方式在每种尺寸重新渲染，比位图缩放更清晰。
 */
import { deflateSync } from "node:zlib";
import { writeFileSync, mkdirSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = dirname(fileURLToPath(import.meta.url));
const OUT_DIR = resolve(__dirname, "../src-tauri/icons");
mkdirSync(OUT_DIR, { recursive: true });

const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c >>> 0;
  }
  return t;
})();

const crc32 = (buf) => {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
};

const pngChunk = (type, data) => {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length, 0);
  const typeBuf = Buffer.from(type, "ascii");
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(Buffer.concat([typeBuf, data])), 0);
  return Buffer.concat([len, typeBuf, data, crc]);
};

/** 生成闪电 + 粉色圆角的 RGBA 像素阵列。 */
function render(size) {
  const raw = Buffer.alloc(size * (size * 4 + 1));
  const R = size * 0.205;
  const s = size / 1024; // 相对于 1024 设计稿的缩放
  const SS = 3; // 3×3 超采样抗锯齿

  const insideRounded = (x, y) => {
    const cx = Math.min(Math.max(x, R), size - R);
    const cy = Math.min(Math.max(y, R), size - R);
    const dx = x - cx;
    const dy = y - cy;
    return dx * dx + dy * dy <= R * R;
  };

  const BOLT = [
    [0.56, 0.1],
    [0.3, 0.55],
    [0.47, 0.55],
    [0.42, 0.9],
    [0.7, 0.44],
    [0.52, 0.44],
  ];
  const insideBolt = (nx, ny) => {
    let inside = false;
    for (let i = 0, j = BOLT.length - 1; i < BOLT.length; j = i++) {
      const [xi, yi] = BOLT[i];
      const [xj, yj] = BOLT[j];
      if (yi > ny !== yj > ny && nx < ((xj - xi) * (ny - yi)) / (yj - yi) + xi) {
        inside = !inside;
      }
    }
    return inside;
  };

  for (let y = 0; y < size; y++) {
    const rowStart = y * (size * 4 + 1);
    raw[rowStart] = 0;
    for (let x = 0; x < size; x++) {
      // 超采样累积
      let ar = 0,
        ag = 0,
        ab = 0,
        aa = 0;
      for (let sy = 0; sy < SS; sy++) {
        for (let sx = 0; sx < SS; sx++) {
          const px = x + (sx + 0.5) / SS;
          const py = y + (sy + 0.5) / SS;
          const nx = px / size;
          const ny = py / size;

          if (!insideRounded(px, py)) continue;

          let r, g, b;
          const t = nx * 0.65 + ny * 0.35;
          r = 245 - t * 30;
          g = 168 - t * 60;
          b = 206 - t * 40;
          if (ny < 0.3) {
            const hi = (1 - ny / 0.3) * 0.22;
            r = Math.min(255, r + 255 * hi);
            g = Math.min(255, g + 255 * hi);
            b = Math.min(255, b + 255 * hi);
          }
          if (insideBolt(nx, ny)) {
            const shine = Math.max(0, 1 - Math.hypot(nx - 0.42, ny - 0.3) * 2.2);
            r = 255 - shine * 10;
            g = 252 - shine * 20;
            b = 238 - shine * 40;
          }
          ar += r;
          ag += g;
          ab += b;
          aa += 255;
        }
      }
      const n = SS * SS;
      const o = rowStart + 1 + x * 4;
      if (aa === 0) {
        raw[o] = raw[o + 1] = raw[o + 2] = raw[o + 3] = 0;
      } else {
        // 颜色按覆盖像素归一，alpha 反映覆盖率（圆角边缘抗锯齿）
        const cover = aa / (255 * n);
        raw[o] = Math.round(ar / (aa / 255));
        raw[o + 1] = Math.round(ag / (aa / 255));
        raw[o + 2] = Math.round(ab / (aa / 255));
        raw[o + 3] = Math.round(255 * cover);
      }
    }
    void s;
  }
  return raw;
}

function encodePng(size) {
  const raw = render(size);
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(size, 0);
  ihdr.writeUInt32BE(size, 4);
  ihdr[8] = 8;
  ihdr[9] = 6;
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    pngChunk("IHDR", ihdr),
    // 小图标用更高压缩级别，减少体积
    pngChunk("IDAT", deflateSync(raw, { level: 9 })),
    pngChunk("IEND", Buffer.alloc(0)),
  ]);
}

/** 组装 ICO：每条目存 PNG 数据（Vista+ 支持）。 */
function encodeIco(entries) {
  const header = Buffer.alloc(6);
  header.writeUInt16LE(0, 0); // reserved
  header.writeUInt16LE(1, 2); // type: icon
  header.writeUInt16LE(entries.length, 4);

  const dir = Buffer.alloc(16 * entries.length);
  let offset = 6 + dir.length;
  entries.forEach(({ size, data }, i) => {
    const o = i * 16;
    dir[o] = size >= 256 ? 0 : size; // width (0 = 256)
    dir[o + 1] = size >= 256 ? 0 : size; // height
    dir[o + 2] = 0; // palette
    dir[o + 3] = 0; // reserved
    dir.writeUInt16LE(1, o + 4); // planes
    dir.writeUInt16LE(32, o + 6); // bit depth
    dir.writeUInt32LE(data.length, o + 8);
    dir.writeUInt32LE(offset, o + 12);
    offset += data.length;
  });

  return Buffer.concat([header, dir, ...entries.map((e) => e.data)]);
}

const outputs = [];
const pngSizes = [
  [32, "32x32.png"],
  [128, "128x128.png"],
  [256, "128x128@2x.png"],
  [512, "icon.png"],
  [1024, "icon-1024.png"],
];

for (const [size, name] of pngSizes) {
  const data = encodePng(size);
  writeFileSync(resolve(OUT_DIR, name), data);
  outputs.push(`${name} (${size}px, ${(data.length / 1024).toFixed(1)} KB)`);
}

// Windows .ico 多尺寸
const icoEntries = [16, 24, 32, 48, 64, 128, 256].map((size) => ({
  size,
  data: encodePng(size),
}));
const ico = encodeIco(icoEntries);
writeFileSync(resolve(OUT_DIR, "icon.ico"), ico);
outputs.push(`icon.ico (${(ico.length / 1024).toFixed(1)} KB)`);

console.log("generated:\n  " + outputs.join("\n  "));
