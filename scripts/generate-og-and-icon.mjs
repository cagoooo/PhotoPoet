#!/usr/bin/env node
/**
 * 產出「夜讀影詩 · 星夜月光」風格社群分享圖與網站圖示：
 *   public/og.png         1200×630   社群分享預覽（LINE / FB / Twitter / Discord 通用）
 *   src/app/icon.png      512×512    Next.js App Router 圖示
 *   public/icon.png       512×512    PWA manifest & OG fallback 同源圖示
 *   src/app/favicon.ico   32/48/256  標準多解析度 ICO（PNG-in-ICO）
 *
 * 中文字 100% 使用 scripts/fonts/NotoSansTC-Subset.ttf 既有字元渲染，
 * 零缺字、零 tofu，Windows / Linux CI 結果一致。
 */
import {writeFileSync, mkdirSync, existsSync} from 'node:fs';
import {createHash} from 'node:crypto';
import {resolve, dirname} from 'node:path';
import {fileURLToPath} from 'node:url';
import {createCanvas, GlobalFonts} from '@napi-rs/canvas';

const __dirname = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(__dirname, '..');
const FONT_PATH = resolve(__dirname, 'fonts', 'NotoSansTC-Subset.ttf');
const OG_OUT = resolve(ROOT, 'public', 'og.png');
const APP_ICON_OUT = resolve(ROOT, 'src', 'app', 'icon.png');
const PUBLIC_ICON_OUT = resolve(ROOT, 'public', 'icon.png');
const FAVICON_OUT = resolve(ROOT, 'src', 'app', 'favicon.ico');

if (!existsSync(FONT_PATH)) {
  console.error('❌ 找不到 subset 字型，請先執行：node scripts/subset-og-font.mjs');
  process.exit(1);
}
GlobalFonts.registerFromPath(FONT_PATH, 'NotoSansTC');

mkdirSync(dirname(OG_OUT), {recursive: true});
mkdirSync(dirname(APP_ICON_OUT), {recursive: true});

function roundRect(ctx, x, y, w, h, r) {
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.arcTo(x + w, y, x + w, y + h, r);
  ctx.arcTo(x + w, y + h, x, y + h, r);
  ctx.arcTo(x, y + h, x, y, r);
  ctx.arcTo(x, y, x + w, y, r);
  ctx.closePath();
}

function drawMoon(ctx, cx, cy, r) {
  // 外層柔和月暈
  const halo = ctx.createRadialGradient(cx, cy, r * 0.4, cx, cy, r * 2.8);
  halo.addColorStop(0, 'rgba(240, 228, 184, 0.34)');
  halo.addColorStop(0.45, 'rgba(184, 154, 74, 0.14)');
  halo.addColorStop(1, 'rgba(6, 7, 13, 0)');
  ctx.fillStyle = halo;
  ctx.beginPath();
  ctx.arc(cx, cy, r * 2.8, 0, Math.PI * 2);
  ctx.fill();

  // 月亮本體
  const moonGrad = ctx.createRadialGradient(cx - r * 0.28, cy - r * 0.28, r * 0.15, cx, cy, r);
  moonGrad.addColorStop(0, '#fff8de');
  moonGrad.addColorStop(0.55, '#f0e4b8');
  moonGrad.addColorStop(1, '#b89a4a');
  ctx.fillStyle = moonGrad;
  ctx.beginPath();
  ctx.arc(cx, cy, r, 0, Math.PI * 2);
  ctx.fill();

  // 細緻月面陰影
  ctx.fillStyle = 'rgba(120, 90, 40, 0.16)';
  ctx.beginPath();
  ctx.arc(cx - r * 0.22, cy - r * 0.18, r * 0.16, 0, Math.PI * 2);
  ctx.fill();
  ctx.beginPath();
  ctx.arc(cx + r * 0.24, cy + r * 0.22, r * 0.11, 0, Math.PI * 2);
  ctx.fill();
  ctx.beginPath();
  ctx.arc(cx - r * 0.32, cy + r * 0.28, r * 0.08, 0, Math.PI * 2);
  ctx.fill();
}

function drawStarField(ctx, w, h, count = 72) {
  for (let i = 0; i < count; i++) {
    const x = ((i * 197 + 43) % (w - 40)) + 20;
    const y = ((i * 131 + 29) % (h - 40)) + 20;
    const r = i % 7 === 0 ? 2.2 : i % 3 === 0 ? 1.5 : 1.0;
    const alpha = 0.22 + ((i * 17) % 65) / 100;
    ctx.fillStyle = `rgba(240, 228, 184, ${alpha.toFixed(2)})`;
    ctx.beginPath();
    ctx.arc(x, y, r, 0, Math.PI * 2);
    ctx.fill();
  }
}

// ─────────────────────────────────────────────────────────────────
// 1) OG image  1200 × 630  星夜月光美學
// ─────────────────────────────────────────────────────────────────
function drawOg() {
  const W = 1200;
  const H = 630;
  const canvas = createCanvas(W, H);
  const ctx = canvas.getContext('2d');

  // 深藍夜空底色 + 頂部藍暈 + 底部微金光
  ctx.fillStyle = '#06070d';
  ctx.fillRect(0, 0, W, H);

  const topGlow = ctx.createRadialGradient(W * 0.5, -60, 20, W * 0.5, 80, 720);
  topGlow.addColorStop(0, 'rgba(42, 60, 112, 0.65)');
  topGlow.addColorStop(0.55, 'rgba(20, 28, 56, 0.35)');
  topGlow.addColorStop(1, 'rgba(6, 7, 13, 0)');
  ctx.fillStyle = topGlow;
  ctx.fillRect(0, 0, W, H);

  const bottomGlow = ctx.createRadialGradient(W * 0.5, H + 80, 20, W * 0.5, H, 520);
  bottomGlow.addColorStop(0, 'rgba(184, 154, 74, 0.20)');
  bottomGlow.addColorStop(1, 'rgba(6, 7, 13, 0)');
  ctx.fillStyle = bottomGlow;
  ctx.fillRect(0, 0, W, H);

  drawStarField(ctx, W, H, 78);

  // 內外雙金框＋角落雕飾
  const m = 34;
  ctx.strokeStyle = 'rgba(184, 154, 74, 0.42)';
  ctx.lineWidth = 1.5;
  ctx.strokeRect(m, m, W - m * 2, H - m * 2);
  ctx.strokeStyle = 'rgba(184, 154, 74, 0.18)';
  ctx.lineWidth = 1;
  ctx.strokeRect(m + 8, m + 8, W - (m + 8) * 2, H - (m + 8) * 2);

  // 四角亮金折線
  const cLen = 22;
  ctx.strokeStyle = '#f0e4b8';
  ctx.lineWidth = 2;
  for (const [x, y, sx, sy] of [
    [m, m, 1, 1],
    [W - m, m, -1, 1],
    [m, H - m, 1, -1],
    [W - m, H - m, -1, -1],
  ]) {
    ctx.beginPath();
    ctx.moveTo(x, y + sy * cLen);
    ctx.lineTo(x, y);
    ctx.lineTo(x + sx * cLen, y);
    ctx.stroke();
  }

  // 右上滿月星光
  drawMoon(ctx, 975, 170, 56);

  // 頂部英文斜體引子（使用 Georgia 穩定渲染）
  ctx.fillStyle = '#b89a4a';
  ctx.font = 'italic 28px Georgia, serif';
  ctx.textAlign = 'left';
  ctx.textBaseline = 'middle';
  ctx.fillText('by night, a verse', 98, 128);

  // 主標題「點亮詩意 Pro」（暖金柔光）
  ctx.save();
  ctx.font = '700 96px "NotoSansTC"';
  ctx.shadowColor = 'rgba(240, 228, 184, 0.32)';
  ctx.shadowBlur = 28;
  ctx.fillStyle = '#f5ecd2';
  ctx.fillText('點亮詩意', 94, 240);
  const zhWidth = ctx.measureText('點亮詩意').width;
  ctx.fillStyle = '#d4b362';
  ctx.fillText(' Pro', 94 + zhWidth + 6, 240);
  ctx.restore();

  // 金色細分隔線 + ✦
  const lineY = 324;
  const lineGrad = ctx.createLinearGradient(96, lineY, 760, lineY);
  lineGrad.addColorStop(0, '#b89a4a');
  lineGrad.addColorStop(0.75, 'rgba(184, 154, 74, 0.45)');
  lineGrad.addColorStop(1, 'rgba(184, 154, 74, 0)');
  ctx.strokeStyle = lineGrad;
  ctx.lineWidth = 1.5;
  ctx.beginPath();
  ctx.moveTo(96, lineY);
  ctx.lineTo(760, lineY);
  ctx.stroke();

  // 副標題
  ctx.fillStyle = '#e7e4d8';
  ctx.font = '500 34px "NotoSansTC"';
  ctx.fillText('上傳照片 · 為你寫一首繁體中文詩', 96, 384);

  // 特色暗金細框膠囊
  const pills = ['多種詩風', '雲端歷史', '社群詩牆', '早安長輩圖'];
  let px = 96;
  const py = 432;
  ctx.font = '500 22px "NotoSansTC"';
  for (const label of pills) {
    const tw = ctx.measureText(label).width;
    const pw = tw + 34;
    const ph = 42;
    ctx.fillStyle = 'rgba(184, 154, 74, 0.12)';
    ctx.strokeStyle = 'rgba(184, 154, 74, 0.48)';
    ctx.lineWidth = 1.2;
    roundRect(ctx, px, py, pw, ph, 6);
    ctx.fill();
    ctx.stroke();
    ctx.fillStyle = '#f0e4b8';
    ctx.textAlign = 'center';
    ctx.fillText(label, px + pw / 2, py + ph / 2 + 1);
    px += pw + 14;
  }

  // 右下金色圓形「詩」印章
  const sealX = 1042;
  const sealY = 472;
  const sealR = 46;
  const sealGrad = ctx.createRadialGradient(sealX - 12, sealY - 12, 6, sealX, sealY, sealR);
  sealGrad.addColorStop(0, '#f0e4b8');
  sealGrad.addColorStop(1, '#b89a4a');
  ctx.fillStyle = sealGrad;
  ctx.beginPath();
  ctx.arc(sealX, sealY, sealR, 0, Math.PI * 2);
  ctx.fill();
  ctx.fillStyle = '#0c0f1a';
  ctx.font = '700 46px "NotoSansTC"';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText('詩', sealX, sealY + 2);

  // 左下網址與副標
  ctx.textAlign = 'left';
  ctx.fillStyle = '#a8a290';
  ctx.font = '500 22px "NotoSansTC"';
  ctx.fillText('cagoooo.github.io/PhotoPoet  ·  PhotoPoet Pro', 96, 544);

  const buf = canvas.toBuffer('image/png');
  writeFileSync(OG_OUT, buf);
  const hash = createHash('sha256').update(buf).digest('hex').slice(0, 12);
  console.log(`✨ OG image: ${OG_OUT} (${W}×${H}, ${(buf.length / 1024).toFixed(1)} KB, sha=${hash})`);
  return hash;
}

// ─────────────────────────────────────────────────────────────────
// 2) Icon 512×512（星夜圓角底＋月光金「詩」）＋標準多尺寸 favicon.ico
// ─────────────────────────────────────────────────────────────────
function renderIconCanvas(size) {
  const canvas = createCanvas(size, size);
  const ctx = canvas.getContext('2d');
  const r = size * 0.22;

  // 星夜藍黑圓角底
  const bg = ctx.createLinearGradient(0, 0, size, size);
  bg.addColorStop(0, '#18213d');
  bg.addColorStop(0.55, '#0c1020');
  bg.addColorStop(1, '#06070d');
  ctx.fillStyle = bg;
  roundRect(ctx, 0, 0, size, size, r);
  ctx.fill();

  // 內側細金框
  const inset = size * 0.065;
  ctx.strokeStyle = 'rgba(240, 228, 184, 0.45)';
  ctx.lineWidth = Math.max(1.5, size * 0.012);
  roundRect(ctx, inset, inset, size - inset * 2, size - inset * 2, r * 0.78);
  ctx.stroke();

  // 中央柔光月暈
  const halo = ctx.createRadialGradient(size * 0.5, size * 0.45, size * 0.05, size * 0.5, size * 0.5, size * 0.42);
  halo.addColorStop(0, 'rgba(240, 228, 184, 0.25)');
  halo.addColorStop(1, 'rgba(6, 7, 13, 0)');
  ctx.fillStyle = halo;
  ctx.fillRect(0, 0, size, size);

  // 右上角小月亮點綴
  const mx = size * 0.76;
  const my = size * 0.23;
  const mr = size * 0.065;
  const mg = ctx.createRadialGradient(mx - mr * 0.25, my - mr * 0.25, mr * 0.1, mx, my, mr);
  mg.addColorStop(0, '#fff8de');
  mg.addColorStop(1, '#b89a4a');
  ctx.fillStyle = mg;
  ctx.beginPath();
  ctx.arc(mx, my, mr, 0, Math.PI * 2);
  ctx.fill();

  // 幾顆微星
  ctx.fillStyle = 'rgba(240, 228, 184, 0.85)';
  for (const [sx, sy, sr] of [
    [0.24, 0.22, 0.016],
    [0.82, 0.36, 0.012],
    [0.21, 0.76, 0.013],
  ]) {
    ctx.beginPath();
    ctx.arc(size * sx, size * sy, Math.max(1, size * sr), 0, Math.PI * 2);
    ctx.fill();
  }

  // 中央暖金「詩」字
  ctx.save();
  ctx.font = `700 ${Math.round(size * 0.54)}px "NotoSansTC"`;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.shadowColor = 'rgba(240, 228, 184, 0.35)';
  ctx.shadowBlur = size * 0.05;
  ctx.fillStyle = '#f5ecd2';
  ctx.fillText('詩', size / 2, size / 2 + size * 0.03);
  ctx.restore();

  return canvas.toBuffer('image/png');
}

function packPngIco(images) {
  // ICONDIR header (6 bytes) + ICONDIRENTRY (16 bytes each) + PNG payloads
  const headerSize = 6 + images.length * 16;
  const totalSize = headerSize + images.reduce((s, img) => s + img.buf.length, 0);
  const out = Buffer.alloc(totalSize);
  out.writeUInt16LE(0, 0); // reserved
  out.writeUInt16LE(1, 2); // type = ICO
  out.writeUInt16LE(images.length, 4);

  let offset = headerSize;
  images.forEach((img, idx) => {
    const pos = 6 + idx * 16;
    out.writeUInt8(img.size >= 256 ? 0 : img.size, pos);
    out.writeUInt8(img.size >= 256 ? 0 : img.size, pos + 1);
    out.writeUInt8(0, pos + 2);
    out.writeUInt8(0, pos + 3);
    out.writeUInt16LE(1, pos + 4);
    out.writeUInt16LE(32, pos + 6);
    out.writeUInt32LE(img.buf.length, pos + 8);
    out.writeUInt32LE(offset, pos + 12);
    img.buf.copy(out, offset);
    offset += img.buf.length;
  });
  return out;
}

const ogHash = drawOg();
const icon512 = renderIconCanvas(512);
writeFileSync(APP_ICON_OUT, icon512);
writeFileSync(PUBLIC_ICON_OUT, icon512);
const ico = packPngIco([
  {size: 32, buf: renderIconCanvas(32)},
  {size: 48, buf: renderIconCanvas(48)},
  {size: 256, buf: renderIconCanvas(256)},
]);
writeFileSync(FAVICON_OUT, ico);
console.log(`⭐ Icon 512px saved to ${APP_ICON_OUT} & ${PUBLIC_ICON_OUT}`);
console.log(`⭐ Favicon ICO saved to ${FAVICON_OUT} (${(ico.length / 1024).toFixed(1)} KB)`);
console.log(`OG_HASH=${ogHash}`);
