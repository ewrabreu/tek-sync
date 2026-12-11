// Generates assets/icon.png (256x256) and assets/icon.ico (256x256 PNG-in-ICO)
// Pure Node.js with zero external dependencies.
const fs = require('fs');
const path = require('path');
const zlib = require('zlib');

const assetsDir = path.join(__dirname, '..', 'assets');
fs.mkdirSync(assetsDir, { recursive: true });

function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    c ^= buf[i];
    for (let k = 0; k < 8; k++) {
      c = (c >>> 1) ^ (0xedb88320 & -(c & 1));
    }
  }
  return (c ^ 0xffffffff) >>> 0;
}

function makeChunk(type, data) {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length, 0);
  const typeBuf = Buffer.from(type, 'ascii');
  const crcBuf = Buffer.alloc(4);
  const combined = Buffer.concat([typeBuf, data]);
  crcBuf.writeUInt32BE(crc32(combined), 0);
  return Buffer.concat([len, typeBuf, data, crcBuf]);
}

function createPng(size, drawPixel) {
  const raw = Buffer.alloc(size * (size * 4 + 1));
  for (let y = 0; y < size; y++) {
    const rowStart = y * (size * 4 + 1);
    raw[rowStart] = 0; // filter none
    for (let x = 0; x < size; x++) {
      const [r, g, b, a] = drawPixel(x, y, size);
      const idx = rowStart + 1 + x * 4;
      raw[idx] = r;
      raw[idx + 1] = g;
      raw[idx + 2] = b;
      raw[idx + 3] = a;
    }
  }

  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(size, 0);
  ihdr.writeUInt32BE(size, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // RGBA
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;

  const compressed = zlib.deflateSync(raw, { level: 9 });
  const sig = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
  return Buffer.concat([
    sig,
    makeChunk('IHDR', ihdr),
    makeChunk('IDAT', compressed),
    makeChunk('IEND', Buffer.alloc(0))
  ]);
}

function drawTekSyncIcon(x, y, size) {
  const nx = (x + 0.5) / size; // 0..1
  const ny = (y + 0.5) / size; // 0..1
  const cx = nx - 0.5;
  const cy = ny - 0.5;

  // Rounded square mask (squircle-like)
  const r = 0.22;
  const bx = Math.max(Math.abs(cx) - (0.46 - r), 0);
  const by = Math.max(Math.abs(cy) - (0.46 - r), 0);
  const dist = Math.hypot(bx, by) - r;

  if (dist > 0.01) return [0, 0, 0, 0];
  const edgeAlpha = dist > -0.01 ? Math.round(((0.01 - dist) / 0.02) * 255) : 255;

  // Deep violet -> Stremio indigo -> cyan gradient
  const t = Math.min(1, Math.max(0, (nx * 0.65 + ny * 0.55)));
  let bgR = Math.round(123 * (1 - t) + 64 * t);
  let bgG = Math.round(91 * (1 - t) + 46 * t);
  let bgB = Math.round(245 * (1 - t) + 178 * t);

  // Subtle top highlight glow
  const glow = Math.max(0, 1 - Math.hypot(nx - 0.35, ny - 0.25) * 1.8);
  bgR = Math.min(255, Math.round(bgR + glow * 45));
  bgG = Math.min(255, Math.round(bgG + glow * 35));
  bgB = Math.min(255, Math.round(bgB + glow * 55));

  // Sync ring arc around play button
  const ringDist = Math.hypot(cx, cy);
  const inRing = Math.abs(ringDist - 0.31) < 0.036;
  const angle = Math.atan2(cy, cx); // -PI..PI
  const isGap = (angle > -0.35 && angle < 0.25) || (angle > 2.75 || angle < -2.85);
  if (inRing && !isGap) {
    // Bright cyan-lavender sync ring
    return [165, 243, 252, edgeAlpha];
  }

  // White Play Triangle centered slightly right
  const px = nx - 0.43;
  const py = ny - 0.5;
  if (px >= -0.08 && px <= 0.22) {
    const progress = (px + 0.08) / 0.30; // 0..1
    const halfH = 0.19 * (1 - progress);
    if (Math.abs(py) <= halfH) {
      return [255, 255, 255, edgeAlpha];
    }
  }

  return [bgR, bgG, bgB, edgeAlpha];
}

function pngToIco(pngBuffers) {
  const count = pngBuffers.length;
  const header = Buffer.alloc(6);
  header.writeUInt16LE(0, 0); // reserved
  header.writeUInt16LE(1, 2); // icon type
  header.writeUInt16LE(count, 4);

  const dirEntries = [];
  let offset = 6 + count * 16;

  for (const { size, data } of pngBuffers) {
    const entry = Buffer.alloc(16);
    entry[0] = size >= 256 ? 0 : size;
    entry[1] = size >= 256 ? 0 : size;
    entry[2] = 0; // color palette
    entry[3] = 0; // reserved
    entry.writeUInt16LE(1, 4); // planes
    entry.writeUInt16LE(32, 6); // bpp
    entry.writeUInt32LE(data.length, 8);
    entry.writeUInt32LE(offset, 12);
    dirEntries.push(entry);
    offset += data.length;
  }

  return Buffer.concat([header, ...dirEntries, ...pngBuffers.map(p => p.data)]);
}

const png256 = createPng(256, drawTekSyncIcon);
const png64 = createPng(64, drawTekSyncIcon);
const png32 = createPng(32, drawTekSyncIcon);
const png16 = createPng(16, drawTekSyncIcon);

fs.writeFileSync(path.join(assetsDir, 'icon.png'), png256);
fs.writeFileSync(path.join(assetsDir, 'tray.png'), png32);
fs.writeFileSync(
  path.join(assetsDir, 'icon.ico'),
  pngToIco([
    { size: 256, data: png256 },
    { size: 64, data: png64 },
    { size: 32, data: png32 },
    { size: 16, data: png16 }
  ])
);

console.log('Generated assets/icon.png, assets/tray.png, and assets/icon.ico');
