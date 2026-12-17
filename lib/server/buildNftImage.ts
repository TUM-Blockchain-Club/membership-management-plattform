import 'server-only'

import sharp from 'sharp';
import type { OverlayOptions } from 'sharp';
import path from 'path';
import fs from 'fs';

// Render inputs are served from public/images too; next.config.ts traces them into the NFT routes.
const IMAGES_DIR = path.join(process.cwd(), 'public', 'images');
const NFT_ASSETS_DIR = path.join(IMAGES_DIR, 'nft');
const BRAND_ASSETS_DIR = path.join(IMAGES_DIR, 'brand');

// librsvg ignores embedded SVG fonts and resolves font-family through fontconfig,
// and serverless hosts such as Vercel ship no system fonts (text renders as tofu).
// Point fontconfig at the bundled Raleway files before the first text render so
// every host draws the same glyphs. next.config.ts traces this folder into the routes.
process.env.FONTCONFIG_FILE = path.join(process.cwd(), 'lib', 'server', 'fonts', 'fonts.conf');

// ─── SINGLE SOURCE OF TRUTH FOR CANVAS LAYOUT ───────────────────────────────
// All coordinates are relative to this fixed canvas.
export const CANVAS_W = 1190;
export const CANVAS_H = 1684;

// Avatar window: top-left corner where the photo sits
const AVATAR_TOP  = 0;   
const AVATAR_LEFT = 0;  
const AVATAR_W    = 1190;
const AVATAR_H    = 1118;

// Text row Y positions 
const NICK_Y  = 1284;  
const UNI_Y   = 1414;    
const PROG_Y  = 1558;  

export const DEPT_MAP: Record<string, string> = {
  "Marketing":         "overlay-marketing.png",
  "IT":                "overlay-it-dev.png",
  "IT & Dev":          "overlay-it-dev.png",
  "IT & Development":  "overlay-it-dev.png",
  "Legal":             "overlay-legal-finance.png",
  "Education":         "overlay-education.png",
  "Industry":          "overlay-industry.png",
  "Board":             "overlay-board.png",
  "Web3 Talents":      "overlay-web3-talents.png",
  "External Relations":"overlay-external-relations.png",
};

// ─── SHARED IMAGE BUILDER ────────────────────────────────────────────────────
export async function buildNftImage(params: {
  nickname: string;
  batch: string;
  degreeAtUni: string;
  programs: string;
  department: string;
  membershipStatus?: 'ACTIVE' | 'ALUMNI';
  membershipPeriod?: string;
  imageBuffer?: Buffer | null;
  imageUrl?: string | null;
}): Promise<Buffer> {
  const {
    nickname,
    batch,
    degreeAtUni,
    programs,
    department,
    membershipStatus = 'ACTIVE',
    membershipPeriod = '',
    imageBuffer,
    imageUrl,
  } = params;

  const deptOverlay = DEPT_MAP[department] || "overlay-board.png";

  // ── 1. Base canvas: ALWAYS resize to exact fixed dimensions ──────────────
  const baseCanvasBuffer = await sharp({ create: { width: CANVAS_W, height: CANVAS_H, channels: 4, background: '#000000' } })
    .png()
    .toBuffer();

  // ── 2. Avatar ─────────────────────────────────────────────────────────────
  let avatarBuffer: Buffer | null = imageBuffer
    ? await sharp(imageBuffer, { limitInputPixels: 25_000_000 }).rotate().resize(AVATAR_W, AVATAR_H, { fit: 'cover' }).png().toBuffer()
    : null;
  if (!avatarBuffer && imageUrl) {
    try {
      const res = await fetch(imageUrl);
      if (res.ok) {
        avatarBuffer = await sharp(Buffer.from(await res.arrayBuffer()))
          .resize(AVATAR_W, AVATAR_H, { fit: 'cover', position: 'center' })
          .toBuffer() as Buffer;
      }
    } catch {  }
  }

  // ── 3. Department overlay ─────────────────────────────────────────────────
  let deptBuffer: Buffer | null = null;
  const overlayPath = path.join(NFT_ASSETS_DIR, deptOverlay);
  if (fs.existsSync(overlayPath)) {
    deptBuffer = await sharp(overlayPath)
      .resize(CANVAS_W, CANVAS_H, { fit: 'fill' })
      .toBuffer() as Buffer;
  }

  // ── 4. Icons ──────────────────────────────────────────────────────────────
  const resizeIcon = async (filename: string, customSize: number): Promise<Buffer | null> => {
    const p = path.join(NFT_ASSETS_DIR, filename);
    if (!fs.existsSync(p)) return null;
    
    return sharp(p)
      .resize(customSize, customSize, { 
        fit: 'contain',
        background: { r: 0, g: 0, b: 0, alpha: 0 } 
      })
      .toBuffer() as Promise<Buffer>;
  };

  // Define individual sizes
  const HEX_SIZE = 130; 
  const UNI_SIZE = 100;
  const CUBE_SIZE = 100;

  const [hexIcon, uniIcon, cubeIcon] = await Promise.all([
    resizeIcon('icon-hexagon.png', HEX_SIZE),
    resizeIcon('icon-uni.png', UNI_SIZE),
    resizeIcon('icon-cube.png', CUBE_SIZE),
  ]);

  // ── 5. SVG text layer ─────────────────────────────────────────────────────
  const TEXT_X = 350;
  const programLines = programs; 
  
  const svgText = `
    <svg xmlns="http://www.w3.org/2000/svg" width="${CANVAS_W}" height="${CANVAS_H}">
      <style>
        .batch { 
          font-family: 'Raleway', sans-serif; 
          font-weight: normal; 
          font-size: 56px; 
          fill: #5EA5F6; 
          text-anchor: middle; 
          dominant-baseline: central; 
        }
        .line { 
          font-family: 'Raleway', sans-serif; 
          font-weight: normal; 
          font-size: 58px; 
          fill: rgba(255, 255, 255, 0.9);
          dominant-baseline: middle; 
          letter-spacing: 1px; 
        }
        .status {
          font-family: 'Raleway', sans-serif;
          font-size: 30px;
          font-weight: 700;
          fill: #ffffff;
          letter-spacing: 4px;
          text-anchor: middle;
          dominant-baseline: central;
        }
        .period {
          font-family: 'Raleway', sans-serif;
          font-size: 24px;
          fill: rgba(255, 255, 255, 0.75);
          text-anchor: end;
        }
      </style>

      <rect x="850" y="1145" width="270" height="58" rx="29" fill="${membershipStatus === 'ALUMNI' ? '#047857' : '#1D4ED8'}" />
      <text x="985" y="1174" class="status">${membershipStatus}</text>
      <text x="1120" y="1235" class="period">${escapeXml(membershipPeriod)}</text>
      
      <text x="210" y="1125" class="batch">${escapeXml(batch)}</text>
      
      <text x="${TEXT_X}" y="${NICK_Y}"   class="line">${escapeXml(nickname)}</text>
      <text x="${TEXT_X}" y="${UNI_Y}"    class="line">${escapeXml(degreeAtUni)}</text>
      ${programLines.split('\n').map((ln, i) =>
        `<text x="${TEXT_X}" y="${PROG_Y + i * 70}" class="line">${escapeXml(ln)}</text>`
      ).join('\n')}
    </svg>`;

  // Create a separate SVG just for the background box so we can layer it independently
  const grayBoxSvg = `
    <svg width="${CANVAS_W}" height="${CANVAS_H}">
      <rect x="0" y="1118" width="${CANVAS_W}" height="704" fill="#181818" />
    </svg>`;

  // ── 6. Composite (order = bottom → top) ──────────────────────────────────
  const layers: OverlayOptions[] = [];

  // LAYER 1: The Avatar Photo (Bottom)
  if (avatarBuffer) {
    layers.push({ input: avatarBuffer, top: AVATAR_TOP, left: AVATAR_LEFT });
  }

  // LAYER 2: The Gray Box (Covers the bottom of the photo, sits UNDER the blue line)
  layers.push({ input: Buffer.from(grayBoxSvg), top: 0, left: 0 });

  // LAYER 3: The Department Overlay (Blue line, blue hexagon, "IT & DEV")
  if (deptBuffer) {
    layers.push({ input: deptBuffer, top: 0, left: 0 });
  }

  // LAYER 4: The White Icons (Perfectly center-aligned!)
  const ICON_CENTER_X = 205; 
  if (hexIcon) {
    layers.push({ 
      input: hexIcon,  
      top: NICK_Y - Math.floor(HEX_SIZE / 2),  
      left: ICON_CENTER_X - Math.floor(HEX_SIZE / 2) 
    });
  }
  if (uniIcon) {
    layers.push({ 
      input: uniIcon,  
      top: UNI_Y - Math.floor(UNI_SIZE / 2),  
      left: ICON_CENTER_X - Math.floor(UNI_SIZE / 2) 
    });
  }
  if (cubeIcon) {
    layers.push({ 
      input: cubeIcon, 
      top: PROG_Y - Math.floor(CUBE_SIZE / 2), 
      left: ICON_CENTER_X - Math.floor(CUBE_SIZE / 2) 
    });
  }

  // Rasterize the supplied vector at output resolution, above the portrait.
  const wordmark = await sharp(path.join(BRAND_ASSETS_DIR, 'tbc-wordmark-vector-white.svg'), { density: 288 })
    .resize(270).png().toBuffer();
  layers.push({ input: wordmark, left: CANVAS_W - 330, top: 60 });

  // LAYER 5: The Text (Top)
  layers.push({ input: Buffer.from(svgText), top: 0, left: 0 });

  return sharp(baseCanvasBuffer)
    .composite(layers)
    .png()
    .toBuffer() as Promise<Buffer>;

function escapeXml(str: string): string {
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}
}
