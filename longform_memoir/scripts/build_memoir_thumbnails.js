#!/usr/bin/env node
/**
 * Standalone Long-Form Memoir Thumbnail Generator (1280x720 YouTube 16:9)
 * Generates 3 variants in longform_memoir/output/ with Name + Date + Option naming:
 *   - <Name>_<YYYY-MM-DD>_Option_C_Primary.jpg       (Primary uploaded automatically by runner)
 *   - <Name>_<YYYY-MM-DD>_Option_A_BoldPunch.jpg     (A/B test variant for manual Test & Compare)
 *   - <Name>_<YYYY-MM-DD>_Option_B_HybridStoryCard.jpg (A/B test variant for manual Test & Compare)
 */

const fs = require('fs');
const path = require('path');
const puppeteer = require('puppeteer');

const MEMOIR_DIR = path.resolve(__dirname, '..');
const OUTPUT_DIR = path.join(MEMOIR_DIR, 'output');
const THUMB_BGS_DIR = path.join(MEMOIR_DIR, 'assets', 'thumbnail_bgs');
const RED_ARROW_PATH = path.join(MEMOIR_DIR, 'assets', 'red_arrow.png');
const MEMORIAL_CANDLE_PATH = path.join(MEMOIR_DIR, 'assets', 'memorial_candle.png');
const MEMORIAL_FLOWERS_PATH = path.join(MEMOIR_DIR, 'assets', 'memorial_flowers.png');

function pickRandomBackgroundPath() {
  if (!fs.existsSync(THUMB_BGS_DIR)) return null;
  const files = fs.readdirSync(THUMB_BGS_DIR).filter(f => /\.(png|jpe?g|webp)$/i.test(f));
  if (files.length === 0) return null;
  const picked = files[Math.floor(Math.random() * files.length)];
  return path.join(THUMB_BGS_DIR, picked);
}

function fileToDataUri(filePath) {
  if (!filePath || !fs.existsSync(filePath)) return null;
  const ext = path.extname(filePath).toLowerCase().replace('.', '');
  const mime = ext === 'jpg' || ext === 'jpeg' ? 'image/jpeg' : ext === 'webp' ? 'image/webp' : 'image/png';
  const buf = fs.readFileSync(filePath);
  return `data:${mime};base64,${buf.toString('base64')}`;
}

function escapeHtml(str) {
  return String(str || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

/**
 * Derives punchy 2-3 line thumbnail hook text from story.thumbnail_hook or story.title
 */
function deriveHookLines(story) {
  if (Array.isArray(story.thumbnail_hook_lines) && story.thumbnail_hook_lines.length > 0) {
    return story.thumbnail_hook_lines.slice(0, 3);
  }
  if (story.thumbnail_hook) {
    const parts = String(story.thumbnail_hook).split(/\r?\n|\|/).map(s => s.trim().toUpperCase()).filter(Boolean);
    if (parts.length > 0) return parts.slice(0, 3);
  }
  const raw = (story.title || 'My Untold Life Story').split(/[—–-]/)[0].trim();
  const words = raw.replace(/^I Was /i, '').split(/\s+/).filter(Boolean).slice(0, 7);
  if (words.length <= 2) return [words.join(' ').toUpperCase()];
  if (words.length <= 5) {
    const mid = Math.ceil(words.length / 2);
    return [words.slice(0, mid).join(' ').toUpperCase(), words.slice(mid).join(' ').toUpperCase()];
  }
  return [
    words.slice(0, 2).join(' ').toUpperCase(),
    words.slice(2, 5).join(' ').toUpperCase(),
    words.slice(5, 7).join(' ').toUpperCase()
  ];
}

const SOFT_BG_PALETTES = [
  { name: 'Soft Sky Blue', bg: 'radial-gradient(circle at 35% 40%, #d8f0ff 0%, #9fd8fb 58%, #7ec3f2 100%)' },
  { name: 'Soft Parrot Green', bg: 'radial-gradient(circle at 35% 40%, #dcffe8 0%, #98f2b8 58%, #6ee49b 100%)' },
  { name: 'Soft Blush Pink', bg: 'radial-gradient(circle at 35% 40%, #ffe2ee 0%, #fcb6d2 58%, #f594bc 100%)' },
  { name: 'Soft Buttercream Gold', bg: 'radial-gradient(circle at 35% 40%, #fff6d6 0%, #fde293 58%, #f7cf68 100%)' },
  { name: 'Soft Lavender Lilac', bg: 'radial-gradient(circle at 35% 40%, #efe6ff 0%, #ceb8fc 58%, #b395f5 100%)' },
  { name: 'Soft Peach Coral', bg: 'radial-gradient(circle at 35% 40%, #ffe8dc 0%, #ffc1a6 58%, #f8a27e 100%)' }
];

function pickRandomSoftPalette(seedIndex = null) {
  if (typeof seedIndex === 'number' && seedIndex >= 0) {
    return SOFT_BG_PALETTES[seedIndex % SOFT_BG_PALETTES.length];
  }
  return SOFT_BG_PALETTES[Math.floor(Math.random() * SOFT_BG_PALETTES.length)];
}

function parseColorSpec(item, fallbackColor = '#FFFFFF') {
  if (item && typeof item === 'object') {
    const hex = item.hex || item.text_hex;
    const hlBg = item.highlight_bg || item.highlightBg || (item.bg_highlight ? '#DC2626' : null);
    if (hex) {
      return hlBg ? { color: hex, highlightBg: hlBg } : { color: hex };
    }
  }
  const s = String((item && item.color) || item || '');
  const isHighlight = /red\s*brush\s*highlight/i.test(s);
  const matches = [...s.matchAll(/#([0-9a-fA-F]{6}|[0-9a-fA-F]{3})/g)].map(m => `#${m[1]}`);
  if (isHighlight) {
    return {
      color: matches[0] || '#FFFFFF',
      highlightBg: matches[1] || '#DC2626'
    };
  }
  return { color: matches[0] || fallbackColor };
}

function deriveOptionCPanel(story) {
  const vC = story.thumbnail_ab_variants && story.thumbnail_ab_variants.variant_c_full_story_panel;
  const rawLines = vC && (vC.text_lines || vC.panel_lines || vC.lines);
  if (Array.isArray(rawLines) && rawLines.length > 0) {
    const lines = rawLines.slice(0, 6).map(item => {
      const parsed = parseColorSpec(item, '#FFFFFF');
      return { text: item.text, ...parsed };
    });
    const banner = (vC.bottom_banner && vC.bottom_banner.text) || vC.bottom_banner || `${(story.celebrity_name || 'HOLLYWOOD').toUpperCase()} — UNTOLD STORY`;
    return { lines, banner };
  }
  if (vC && (vC.line_1 || vC.line_2)) {
    const lines = [];
    for (let i = 1; i <= 6; i++) {
      const text = vC[`line_${i}`];
      if (!text || typeof text !== 'string') continue;
      const colorName = String(vC[`line_${i}_color_name`] || '');
      const hex = String(vC[`line_${i}_hex`] || '');
      const bgHex = vC[`line_${i}_bg_hex`] || vC[`line_${i}_highlight_bg`] || null;
      if (bgHex) {
        lines.push({ text, color: hex || '#FFFFFF', highlightBg: bgHex });
      } else if (/red/i.test(colorName) || /^#?dc2626$/i.test(hex) || /^#?ff0000$/i.test(hex)) {
        lines.push({ text, color: '#FFFFFF', highlightBg: '#DC2626' });
      } else {
        const fallback = i % 2 === 0 ? '#FACC15' : '#FFFFFF';
        const parsed = parseColorSpec({ hex: hex || undefined, color: colorName }, fallback);
        lines.push({ text, ...parsed });
      }
    }
    if (lines.length > 0) {
      const banner = (vC.bottom_banner && vC.bottom_banner.text) || vC.bottom_banner || `${(story.celebrity_name || 'HOLLYWOOD').toUpperCase()} — UNTOLD STORY`;
      return { lines, banner };
    }
  }
  if (Array.isArray(story.thumbnail_panel_lines) && story.thumbnail_panel_lines.length > 0) {
    return {
      lines: story.thumbnail_panel_lines.slice(0, 6),
      banner: story.thumbnail_bottom_banner || `${(story.celebrity_name || 'HOLLYWOOD').toUpperCase()} — UNTOLD STORY`
    };
  }
  const hook = deriveHookLines(story);
  return {
    lines: hook.map((t, i) => ({ text: t, color: i % 2 === 0 ? '#FACC15' : '#FFFFFF' })),
    banner: story.thumbnail_bottom_banner || `${(story.celebrity_name || 'HOLLYWOOD').toUpperCase()} — TRUE STORY`
  };
}

function buildOptionCHtml({ cutoutUri, softPalette, bgUri, arrowUri, isDeceased, candleUri, flowersUri, panelLines, bottomBanner }) {
  const palette = softPalette || pickRandomSoftPalette();
  const lines = (panelLines && panelLines.length ? panelLines : DEFAULT_PANEL_LINES).slice(0, 6);
  const banner = bottomBanner || DEFAULT_BOTTOM_BANNER;
  const bgStyle = bgUri
    ? `background-image: url('${bgUri}'); background-size: cover; background-position: center;`
    : `background: ${palette.bg};`;

  const linesHtml = lines.map(item => {
    const color = item.color || '#FFFFFF';
    if (item.highlightBg) {
      return `<div class="story-line" style="color: ${escapeHtml(color)};"><span class="brush-hl" style="background: ${escapeHtml(item.highlightBg)};">${escapeHtml(item.text)}</span></div>`;
    }
    return `<div class="story-line" style="color: ${escapeHtml(color)};">${escapeHtml(item.text)}</div>`;
  }).join('\n      ');

  return `<!DOCTYPE html>
<html>
<head>
<meta charset="utf-8" />
<style>
  @import url('https://fonts.googleapis.com/css2?family=Rubik:wght@700;800&display=swap');
  * { box-sizing: border-box; margin: 0; padding: 0; }
  body {
    width: 1280px;
    height: 720px;
    overflow: hidden;
    position: relative;
    ${bgStyle}
    font-family: 'Rubik', Arial, sans-serif;
  }
  .soft-glow {
    position: absolute;
    inset: 0;
    background: radial-gradient(ellipse at 72% 48%, rgba(255, 255, 255, 0.35) 0%, rgba(255, 255, 255, 0) 70%);
    pointer-events: none;
  }
  .left-beige-scrim {
    position: absolute;
    left: 0;
    top: 0;
    bottom: 0;
    width: 100%;
    background: linear-gradient(90deg,
      rgba(0, 0, 0, 1) 0%,
      rgba(0, 0, 0, 1) 34%,
      rgba(0, 0, 0, 0.96) 42%,
      rgba(0, 0, 0, 0.85) 50%,
      rgba(0, 0, 0, 0.65) 58%,
      rgba(0, 0, 0, 0.40) 66%,
      rgba(0, 0, 0, 0.18) 74%,
      rgba(0, 0, 0, 0.05) 82%,
      rgba(0, 0, 0, 0) 90%);
    pointer-events: none;
    z-index: 2;
  }
  .left-story-panel {
    position: absolute;
    left: 16px;
    top: 8px;
    bottom: 136px;
    width: 770px;
    display: flex;
    flex-direction: column;
    justify-content: center;
    z-index: 4;
  }
  .story-lines {
    display: flex;
    flex-direction: column;
    gap: 7px;
  }
  .story-line {
    font-family: 'Rubik', Arial, sans-serif;
    font-weight: 800;
    font-size: 36px;
    line-height: 1.12;
    letter-spacing: 0.2px;
    text-transform: uppercase;
    text-shadow: 0 3px 10px rgba(0, 0, 0, 0.72);
  }
  .story-line:has(.brush-hl) {
    margin: 2px 0;
  }
  .story-line:last-child {
    padding-right: 155px;
  }
  .brush-hl {
    display: inline;
    box-decoration-break: clone;
    -webkit-box-decoration-break: clone;
    padding: 2px 12px;
    border-radius: 6px;
    box-shadow: 0 4px 12px rgba(0, 0, 0, 0.45);
    text-shadow: 0 2px 5px rgba(0, 0, 0, 0.45);
  }
  .bottom-banner {
    align-self: flex-start;
    max-width: 100%;
    background: #DC2626;
    color: #FFFFFF;
    font-family: 'Rubik', Arial, sans-serif;
    font-weight: 800;
    font-size: 36px;
    line-height: 1.15;
    letter-spacing: 0.2px;
    text-transform: uppercase;
    padding: 8px 18px;
    border-radius: 10px;
    border: 3px solid #111827;
    box-shadow: 0 8px 20px rgba(0, 0, 0, 0.38);
    text-shadow: 0 2px 6px rgba(0, 0, 0, 0.45);
  }
  .actor-stage {
    position: absolute;
    right: 0;
    bottom: 0;
    width: 540px;
    height: 700px;
    display: flex;
    align-items: flex-end;
    justify-content: flex-end;
    z-index: 5;
    filter: url(#white-border-filter) drop-shadow(0 14px 24px rgba(0, 0, 0, 0.55));
  }
  .true-story-brush {
    position: absolute;
    left: 0;
    bottom: 0;
    width: 830px;
    height: 126px;
    z-index: 4;
    display: flex;
    align-items: center;
    padding-left: 34px;
    filter: drop-shadow(0 6px 14px rgba(0, 0, 0, 0.45));
  }
  .true-story-brush svg {
    position: absolute;
    inset: 0;
    width: 100%;
    height: 100%;
    z-index: 0;
  }
  .true-story-text {
    position: relative;
    z-index: 1;
    color: #FFFFFF;
    font-family: 'Rubik', Arial, sans-serif;
    font-weight: 800;
    font-size: 76px;
    letter-spacing: 6px;
    text-transform: uppercase;
    text-shadow: 5px 4px 0 #000000;
  }
  .pointer-arrow {
    position: absolute;
    width: 150px;
    height: 112px;
    z-index: 6;
    pointer-events: none;
    filter: drop-shadow(0 6px 14px rgba(0, 0, 0, 0.72));
  }
  .pointer-arrow img {
    width: 100%;
    height: 100%;
    object-fit: contain;
    transform: scale(-1, -1) rotate(-48deg);
    display: block;
  }
  .memorial-tribute {
    position: absolute;
    right: 4px;
    bottom: 0;
    width: 500px;
    height: 195px;
    display: flex;
    align-items: flex-end;
    justify-content: space-between;
    z-index: 6;
    pointer-events: none;
  }
  .memorial-candle {
    height: 184px;
    width: auto;
    object-fit: contain;
    filter: drop-shadow(0 0 12px rgba(255, 190, 90, 0.55)) drop-shadow(0 6px 12px rgba(0, 0, 0, 0.75));
    z-index: 3;
  }
  .memorial-candle.right {
    transform: scaleX(-1);
  }
  .memorial-flowers-wrap {
    position: absolute;
    left: 50%;
    bottom: 0;
    transform: translateX(-50%);
    width: 410px;
    height: 135px;
    display: flex;
    align-items: flex-end;
    justify-content: center;
    z-index: 1;
  }
  .memorial-flowers-back {
    position: absolute;
    bottom: -6px;
    width: 245px;
    height: auto;
    max-height: 112px;
    object-fit: contain;
    filter: drop-shadow(0 6px 14px rgba(0, 0, 0, 0.78));
    z-index: 1;
  }
  .memorial-flowers-back.left {
    left: 10px;
    transform: scaleX(-1);
  }
  .memorial-flowers-back.right {
    right: 10px;
  }
  .memorial-flowers-front {
    position: relative;
    bottom: -8px;
    width: 260px;
    height: auto;
    max-height: 118px;
    object-fit: contain;
    filter: drop-shadow(0 6px 14px rgba(0, 0, 0, 0.78));
    z-index: 2;
  }
  .rip-text {
    position: absolute;
    left: 50%;
    bottom: 18px;
    transform: translateX(-50%);
    font-family: 'Rubik', Arial, sans-serif;
    font-weight: 800;
    font-size: 58px;
    line-height: 1;
    letter-spacing: 3px;
    color: #DC2626;
    -webkit-text-stroke: 8px #FACC15;
    paint-order: stroke fill;
    filter: drop-shadow(0 5px 12px rgba(0, 0, 0, 0.85));
    z-index: 4;
    white-space: nowrap;
  }
  .actor-img {
    max-width: 100%;
    max-height: 100%;
    object-fit: contain;
    object-position: right bottom;
    display: block;
  }
</style>
</head>
<body>
  <svg width="0" height="0" style="position:absolute;">
    <filter id="white-border-filter" x="-20%" y="-20%" width="140%" height="140%">
      <feMorphology in="SourceAlpha" operator="dilate" radius="6" result="dilated"/>
      <feFlood flood-color="#ffffff" flood-opacity="1" result="white"/>
      <feComposite in="white" in2="dilated" operator="in" result="stroke"/>
      <feMerge><feMergeNode in="stroke"/><feMergeNode in="SourceGraphic"/></feMerge>
    </filter>
  </svg>
  <div class="soft-glow"></div>
  <div class="left-beige-scrim"></div>
  <div class="left-story-panel">
    <div class="story-lines">
      ${linesHtml}
      <div class="story-line" style="color: #FFFFFF;"><span class="brush-hl" style="background: #DC2626;">${escapeHtml(banner)}</span></div>
    </div>
  </div>
  <div class="true-story-brush">
    <svg viewBox="0 0 830 126" preserveAspectRatio="none" xmlns="http://www.w3.org/2000/svg">
      <path d="M 0,0 L 758,0 Q 772,1 768,5 L 716,18 Q 711,20 717,21 L 802,25 Q 810,27 802,30 L 724,38 Q 718,40 725,42 L 762,48 Q 768,51 761,54 L 732,62 Q 727,65 734,67 L 780,75 Q 788,78 780,81 L 742,89 Q 737,92 744,94 L 792,102 Q 800,104 792,107 L 750,113 Q 744,115 751,117 L 818,121 Q 826,123 818,126 L 0,126 Z" fill="#22ff00"/>
    </svg>
    <div class="true-story-text">- TRUE STORY -</div>
  </div>
  ${arrowUri ? `<div class="pointer-arrow" id="pointer-arrow"><img src="${arrowUri}" /></div>` : ''}
  <div class="actor-stage">
    ${cutoutUri ? `<img class="actor-img" src="${cutoutUri}" />` : ''}
  </div>
  ${isDeceased && candleUri && flowersUri ? `
  <div class="memorial-tribute">
    <div class="memorial-flowers-wrap">
      <img class="memorial-flowers-back left" src="${flowersUri}" />
      <img class="memorial-flowers-back right" src="${flowersUri}" />
      <img class="memorial-flowers-front" src="${flowersUri}" />
    </div>
    <img class="memorial-candle left" src="${candleUri}" />
    <div class="rip-text">R.I.P</div>
    <img class="memorial-candle right" src="${candleUri}" />
  </div>` : ''}
</body>
</html>`;
}

function buildOptionAHtml({ celebName, hookLines, bgUri, cutoutUri }) {
  const line1 = escapeHtml(hookLines[0] || 'FIRED AT 25');
  const line2 = escapeHtml(hookLines[1] || 'MY STORY');
  const bgCss = bgUri
    ? `background-image: url('${bgUri}'); background-size: cover; background-position: center;`
    : `background: radial-gradient(circle at 30% 40%, #4b1d1d 0%, #11131a 70%);`;

  return `<!DOCTYPE html>
<html>
<head>
<meta charset="utf-8" />
<style>
  @import url('https://fonts.googleapis.com/css2?family=Montserrat:wght@800;900&display=swap');
  * { box-sizing: border-box; margin: 0; padding: 0; }
  body { width: 1280px; height: 720px; overflow: hidden; position: relative; font-family: 'Montserrat', Arial, sans-serif; background: #0a0b0f; }
  .bg-layer { position: absolute; inset: 0; ${bgCss} filter: brightness(0.65) contrast(1.18); }
  .scrim { position: absolute; inset: 0; background: linear-gradient(90deg, rgba(0,0,0,0.90) 0%, rgba(0,0,0,0.55) 52%, rgba(0,0,0,0.12) 100%); }
  .left { position: absolute; left: 56px; top: 70px; bottom: 60px; width: 650px; display: flex; flex-direction: column; justify-content: center; gap: 18px; z-index: 3; }
  .tag { display: inline-block; align-self: flex-start; background: #ef4444; color: #fff; font-weight: 900; font-size: 24px; letter-spacing: 2px; padding: 10px 22px; border-radius: 8px; text-transform: uppercase; box-shadow: 0 6px 18px rgba(0,0,0,0.6); }
  .big1 { color: #ffffff; font-weight: 900; font-size: 86px; line-height: 0.98; text-transform: uppercase; text-shadow: 0 8px 22px rgba(0,0,0,0.95); }
  .big2 { color: #fde047; font-weight: 900; font-size: 86px; line-height: 0.98; text-transform: uppercase; text-shadow: 0 8px 22px rgba(0,0,0,0.95); }
  .sub { color: #e5e7eb; font-weight: 800; font-size: 32px; letter-spacing: 1.5px; text-transform: uppercase; margin-top: 8px; }
  .actor-stage { position: absolute; right: 16px; bottom: 0; width: 580px; height: 705px; display: flex; align-items: flex-end; justify-content: center; z-index: 2; }
  .actor-img { max-width: 100%; max-height: 100%; object-fit: contain; object-position: bottom center; filter: drop-shadow(0 0 4px #fde047) drop-shadow(0 18px 34px rgba(0,0,0,0.9)); }
</style>
</head>
<body>
  <div class="bg-layer"></div>
  <div class="scrim"></div>
  <div class="left">
    <div class="tag">TRUE LIFE MEMOIR</div>
    <div class="big1">${line1}</div>
    <div class="big2">${line2}</div>
    <div class="sub">${escapeHtml(celebName)}</div>
  </div>
  <div class="actor-stage">${cutoutUri ? `<img class="actor-img" src="${cutoutUri}" />` : ''}</div>
</body>
</html>`;
}

function buildOptionBHtml({ celebName, hookLines, subtext, bgUri, cutoutUri }) {
  const line1 = escapeHtml(hookLines[0] || 'THE UNTOLD');
  const line2 = escapeHtml(hookLines[1] || 'LIFE STORY');
  const cardBg = bgUri
    ? `background-image: url('${bgUri}'); background-size: cover; background-position: center;`
    : `background: linear-gradient(135deg, #273447, #10151e);`;

  return `<!DOCTYPE html>
<html>
<head>
<meta charset="utf-8" />
<style>
  @import url('https://fonts.googleapis.com/css2?family=Montserrat:wght@700;800;900&display=swap');
  * { box-sizing: border-box; margin: 0; padding: 0; }
  body { width: 1280px; height: 720px; overflow: hidden; position: relative; font-family: 'Montserrat', Arial, sans-serif; background: linear-gradient(135deg, #131823 0%, #0a0d14 100%); }
  .photo-card {
    position: absolute;
    left: 42px;
    top: 44px;
    width: 440px;
    height: 360px;
    border-radius: 16px;
    border: 6px solid #f4efe6;
    ${cardBg}
    box-shadow: 0 18px 40px rgba(0,0,0,0.75);
    transform: rotate(-2.5deg);
    z-index: 2;
  }
  .text-zone {
    position: absolute;
    left: 48px;
    bottom: 44px;
    width: 680px;
    z-index: 4;
  }
  .h1 { color: #ffffff; font-weight: 900; font-size: 62px; line-height: 1.02; text-transform: uppercase; text-shadow: 0 6px 18px rgba(0,0,0,0.9); }
  .h2 { color: #4ade80; font-weight: 900; font-size: 66px; line-height: 1.02; text-transform: uppercase; text-shadow: 0 6px 18px rgba(0,0,0,0.9); }
  .meta-row { display: flex; align-items: center; gap: 14px; margin-top: 14px; }
  .pill { background: #f5c451; color: #111; font-weight: 900; font-size: 22px; padding: 8px 20px; border-radius: 999px; text-transform: uppercase; white-space: nowrap; flex-shrink: 0; }
  .sub { color: #d1d5db; font-weight: 700; font-size: 21px; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
  .actor-stage { position: absolute; right: 20px; bottom: 0; width: 570px; height: 705px; display: flex; align-items: flex-end; justify-content: center; z-index: 3; }
  .actor-img { max-width: 100%; max-height: 100%; object-fit: contain; object-position: bottom center; filter: drop-shadow(0 0 3px #ffffff) drop-shadow(0 16px 32px rgba(0,0,0,0.88)); }
</style>
</head>
<body>
  <div class="photo-card"></div>
  <div class="text-zone">
    <div class="h1">${line1}</div>
    <div class="h2">${line2}</div>
    <div class="meta-row">
      <div class="pill">${escapeHtml(celebName)}</div>
      <div class="sub">${escapeHtml(subtext.slice(0, 42))}</div>
    </div>
  </div>
  <div class="actor-stage">${cutoutUri ? `<img class="actor-img" src="${cutoutUri}" />` : ''}</div>
</body>
</html>`;
}

async function generateThumbnails(story, options = {}) {
  fs.mkdirSync(OUTPUT_DIR, { recursive: true });
  const celebName = story.celebrity_name || 'Hollywood Legend';
  const safeName = celebName.replace(/[^a-zA-Z0-9]+/g, '_').replace(/^_+|_+$/g, '');
  const dateStr = (options.dateStr || story.publish_date || new Date().toISOString().slice(0, 10)).replace(/[^0-9-]/g, '');

  const hookLines = deriveHookLines(story);
  const subtext = story.thumbnail_subtext || 'First-person biographical tribute — the quiet truth behind the legend.';
  const badgeText = story.thumbnail_badge || 'MY UNTOLD LIFE STORY';
  const durationLabel = story.thumbnail_duration_label || 'FULL AUDIO MEMOIR';

  const pickedBgPath = pickRandomBackgroundPath() || options.bgPath || story.longform_thumbnail_bg;
  if (pickedBgPath) console.log(`🌿 Thumbnail Background: ${path.basename(pickedBgPath)}`);
  const bgUri = fileToDataUri(pickedBgPath);
  const arrowUri = fileToDataUri(RED_ARROW_PATH);
  const candleUri = fileToDataUri(MEMORIAL_CANDLE_PATH);
  const flowersUri = fileToDataUri(MEMORIAL_FLOWERS_PATH);
  const isDeceased = story.is_alive === false || Boolean(story.death_date) || /deceased|late|passed|died|rip/i.test(String(story.life_status || ''));
  if (isDeceased) console.log('🕯️ Deceased tribute mode: adding bottom candles & flowers');
  const rawCutoutUri = fileToDataUri(options.cutoutPath || story.actor_cutout);
  const softPalette = pickRandomSoftPalette(options.paletteIndex);

  const outDir = options.outputDir || OUTPUT_DIR;
  fs.mkdirSync(outDir, { recursive: true });

  const browser = await puppeteer.launch({
    headless: 'new',
    args: ['--no-sandbox', '--disable-setuid-sandbox']
  });

  const results = {};
  try {
    const page = await browser.newPage();
    await page.setViewport({ width: 1280, height: 720, deviceScaleFactor: 1 });

    // Trim transparent margins from the rembg cutout so it touches the right & bottom edges cleanly with zero gap
    let cutoutUri = rawCutoutUri;
    if (rawCutoutUri) {
      cutoutUri = await page.evaluate(async (src) => {
        const img = new Image();
        img.src = src;
        await new Promise((res, rej) => { img.onload = res; img.onerror = rej; });
        const c = document.createElement('canvas');
        c.width = img.naturalWidth;
        c.height = img.naturalHeight;
        const ctx = c.getContext('2d');
        ctx.drawImage(img, 0, 0);
        const { data, width, height } = ctx.getImageData(0, 0, c.width, c.height);
        let minX = width, minY = height, maxX = 0, maxY = 0;
        for (let y = 0; y < height; y++) {
          for (let x = 0; x < width; x++) {
            if (data[(y * width + x) * 4 + 3] > 12) {
              if (x < minX) minX = x;
              if (y < minY) minY = y;
              if (x > maxX) maxX = x;
              if (y > maxY) maxY = y;
            }
          }
        }
        if (maxX <= minX || maxY <= minY) return src;
        const out = document.createElement('canvas');
        out.width = maxX - minX + 1;
        out.height = maxY - minY + 1;
        out.getContext('2d').drawImage(c, minX, minY, out.width, out.height, 0, 0, out.width, out.height);
        return out.toDataURL('image/png');
      }, rawCutoutUri);
    }

    console.log(`🎨 Option C Soft Background Palette: ${softPalette.name}`);
    const optionCPanel = deriveOptionCPanel(story);
    const variants = [
      {
        key: 'option_c',
        filename: `${safeName}_${dateStr}_Option_C_Primary.jpg`,
        html: buildOptionCHtml({ cutoutUri, softPalette, bgUri, arrowUri, isDeceased, candleUri, flowersUri, panelLines: optionCPanel.lines, bottomBanner: optionCPanel.banner })
      },
      {
        key: 'option_a',
        filename: `${safeName}_${dateStr}_Option_A_BoldPunch.jpg`,
        html: buildOptionAHtml({ celebName, hookLines, bgUri, cutoutUri })
      },
      {
        key: 'option_b',
        filename: `${safeName}_${dateStr}_Option_B_HybridStoryCard.jpg`,
        html: buildOptionBHtml({ celebName, hookLines, subtext, bgUri, cutoutUri })
      }
    ];

    for (const v of variants) {
      await page.setContent(v.html, { waitUntil: 'networkidle0' });
      if (v.key === 'option_c') {
        await page.evaluate(async () => {
          if (document.fonts && document.fonts.ready) await document.fonts.ready;
          const panel = document.querySelector('.left-story-panel');
          const lines = document.querySelectorAll('.story-line');
          if (!panel || !lines.length) return;
          let low = 20, high = 56, best = 28;
          while (low <= high) {
            const mid = Math.floor((low + high) / 2);
            lines.forEach(el => { el.style.fontSize = `${mid}px`; });
            if (panel.scrollHeight <= panel.clientHeight) {
              best = mid;
              low = mid + 1;
            } else {
              high = mid - 1;
            }
          }
          lines.forEach(el => { el.style.fontSize = `${best}px`; });
          const arrow = document.getElementById('pointer-arrow');
          const lastLine = lines[lines.length - 1];
          if (arrow && lastLine) {
            const hl = lastLine.querySelector('.brush-hl') || lastLine;
            const fullRect = hl.getBoundingClientRect();
            // Always sit cleanly outside the right edge of the overall last red box, centered vertically on it
            const arrowLeft = Math.min(645, Math.round(fullRect.right + 14));
            const arrowTop = Math.min(476, Math.round(fullRect.top + (fullRect.height / 2) - 56));
            arrow.style.left = `${arrowLeft}px`;
            arrow.style.top = `${arrowTop}px`;
          }
        });
      }
      const outPath = path.join(outDir, v.filename);
      await page.screenshot({ path: outPath, type: 'jpeg', quality: 92 });
      results[v.key] = outPath;
      console.log(`🖼️ Generated ${v.key}: ${outPath}`);
    }
  } finally {
    await browser.close();
  }

  return results;
}

if (require.main === module) {
  const storyPath = process.argv[2] ? path.resolve(process.argv[2]) : path.join(MEMOIR_DIR, 'story_template.json');
  const cutoutPath = process.argv[3] ? path.resolve(process.argv[3]) : null;
  const bgPath = process.argv[4] ? path.resolve(process.argv[4]) : null;
  const story = JSON.parse(fs.readFileSync(storyPath, 'utf8'));
  generateThumbnails(story, { cutoutPath, bgPath })
    .then(() => console.log('✅ All 3 thumbnail variants generated!'))
    .catch(err => { console.error('❌ Thumbnail Error:', err); process.exit(1); });
}

module.exports = { generateThumbnails };
