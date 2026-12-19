#!/usr/bin/env node
/**
 * Long-Form Memoir Video Builder (16:9, 35-45 Min, 65+ USA Format)
 * - Calm first-person Kokoro voiceover (0.94x pace)
 * - Bright, natural 0.85x slow-motion landscape nature stock B-roll (Pexels / Pixabay)
 * - Exact rounded-corner dark translucent bottom subtitle box with large crisp white text
 * - Chapter-by-chapter rendering + fast -c:v copy final stitch
 */

const fs = require('fs');
const path = require('path');
const { execSync, spawnSync } = require('child_process');
const puppeteer = require('puppeteer');
const { prepareChapterBroll } = require('./fetch_stock_broll');

const MEMOIR_DIR = path.resolve(__dirname, '..');
const REPO_DIR = path.resolve(MEMOIR_DIR, '..');
const OUTPUT_DIR = path.join(MEMOIR_DIR, 'output');
const TEMP_DIR = path.join(MEMOIR_DIR, 'temp_build');
const KOKORO_SCRIPT = path.join(REPO_DIR, 'scripts', 'kokoro_tts_generator.py');
const REMBG_SCRIPT = path.join(REPO_DIR, 'scripts', 'remove_background.py');
const SUBSCRIBE_BELL_MP4 = path.join(MEMOIR_DIR, 'assets', 'subscribe_bell.mp4');
const SUBSCRIBE_3D_HTML = path.join(MEMOIR_DIR, 'assets', 'subscribe_3d_btn.html');
const TMDB_API_KEY = '09ad47354cf2588cd01875ba6e225d07';

if (!fs.existsSync(OUTPUT_DIR)) fs.mkdirSync(OUTPUT_DIR, { recursive: true });
if (!fs.existsSync(TEMP_DIR)) fs.mkdirSync(TEMP_DIR, { recursive: true });

function getAudioDuration(filePath) {
  const out = execSync(`ffprobe -v error -show_entries format=duration -of default=noprint_wrappers=1:nokey=1 "${filePath}"`).toString().trim();
  return parseFloat(out) || 0;
}

function selectCalmBgm() {
  const customBgmDir = path.join(MEMOIR_DIR, 'assets', 'bgm');
  if (fs.existsSync(customBgmDir)) {
    const customTracks = fs.readdirSync(customBgmDir)
      .filter(f => f.toLowerCase().endsWith('.mp3'))
      .sort()
      .map(f => path.join(customBgmDir, f));
    if (customTracks.length > 0) {
      if (customTracks.length === 1) return customTracks[0];
      const mergedBgm = path.join(TEMP_DIR, 'memoir_bgm_loop.mp3');
      if (fs.existsSync(mergedBgm)) return mergedBgm;
      fs.mkdirSync(TEMP_DIR, { recursive: true });
      const inputs = customTracks.map(t => `-i "${t}"`).join(' ');
      const filter = customTracks.map((_, i) => `[${i}:a]aresample=44100,aformat=sample_fmts=fltp:channel_layouts=stereo[a${i}]`).join(';')
        + ';' + customTracks.map((_, i) => `[a${i}]`).join('') + `concat=n=${customTracks.length}:v=0:a=1[outa]`;
      console.log(`🎵 Building seamless 4-track BGM loop (${customTracks.length} tracks)...`);
      execSync(`ffmpeg -y -loglevel error ${inputs} -filter_complex "${filter}" -map "[outa]" -c:a libmp3lame -b:a 128k "${mergedBgm}"`, { stdio: 'inherit' });
      return mergedBgm;
    }
  }
  const musicDir = path.join(REPO_DIR, 'music');
  const fallback = path.join(REPO_DIR, 'background_music.mp3');
  if (!fs.existsSync(musicDir)) return fallback;
  const tracks = [];
  function scan(d) {
    for (const item of fs.readdirSync(d, { withFileTypes: true })) {
      const full = path.join(d, item.name);
      if (item.isDirectory()) scan(full);
      else if (item.isFile() && item.name.toLowerCase().endsWith('.mp3')) tracks.push(full);
    }
  }
  scan(musicDir);
  tracks.sort();
  return tracks[0] || fallback;
}

function synthesizeCalmNarration(text, gender, outMp3) {
  const cleanText = String(text || '')
    .replace(/\*{1,3}([^*\r\n]+)\*{1,3}/g, '$1')
    .replace(/_{1,3}([^_\r\n]+)_{1,3}/g, '$1')
    .replace(/`([^`\r\n]+)`/g, '$1')
    .replace(/^\s*#{1,6}\s+/gm, '')
    .replace(/[*_`#]/g, '');
  const voice = (gender || 'male').toLowerCase() === 'female' ? 'af_bella' : 'am_michael';
  const rawMp3 = outMp3.replace(/\.mp3$/i, '_raw.mp3');
  const wordsJson = outMp3.replace(/\.mp3$/i, '.json');
  const textFile = outMp3.replace(/\.mp3$/i, '_text.txt');
  fs.writeFileSync(textFile, cleanText, 'utf8');

  const cmd = `uv run --with "torch==2.15.0" --with kokoro --with faster-whisper --with soundfile --with numpy python "${KOKORO_SCRIPT}" "${textFile}" "${voice}" "${rawMp3}" "${wordsJson}"`;
  execSync(cmd, { stdio: 'inherit', maxBuffer: 50 * 1024 * 1024 });
  try { if (fs.existsSync(textFile)) fs.unlinkSync(textFile); } catch (_) {}

  // Slow voice slightly to 0.94x for warm, unhurried 65+ storytelling clarity
  execSync(`ffmpeg -y -loglevel error -i "${rawMp3}" -filter:a "atempo=0.94" -c:a libmp3lame -b:a 192k "${outMp3}"`, { stdio: 'pipe' });
  try { if (fs.existsSync(rawMp3)) fs.unlinkSync(rawMp3); } catch (_) {}

  let boundaries = [];
  if (fs.existsSync(wordsJson)) {
    try {
      const parsed = JSON.parse(fs.readFileSync(wordsJson, 'utf8'));
      boundaries = parsed.map(b => ({
        text: b.text,
        start: (b.start || 0) / 0.94,
        end: (b.end || 0) / 0.94
      }));
    } catch (_) {}
  }

  return { duration: getAudioDuration(outMp3), boundaries };
}

function buildSubtitlePhrases(boundaries, narrationText, duration) {
  const cleanNarration = String(narrationText || '')
    .replace(/\*{1,3}([^*\r\n]+)\*{1,3}/g, '$1')
    .replace(/_{1,3}([^_\r\n]+)_{1,3}/g, '$1')
    .replace(/`([^`\r\n]+)`/g, '$1')
    .replace(/[*_`#]/g, '')
    .trim();

  const buildProportional = (text, startOffset, spanDur) => {
    const out = [];
    const words = text.split(/\s+/).filter(Boolean);
    const chunks = [];
    let idx = 0;
    while (idx < words.length) {
      const grp = [];
      let len = 0;
      while (idx < words.length && grp.length < 10 && len < 62) {
        grp.push(words[idx]);
        len += words[idx].length + 1;
        const isEnd = /[.!?]$/.test(words[idx]);
        idx++;
        if (isEnd && grp.length >= 4) break;
      }
      if (grp.length) chunks.push(grp.join(' '));
    }
    const totalChars = chunks.reduce((a, s) => a + s.length, 0) || 1;
    let cur = startOffset;
    for (const s of chunks) {
      const dur = (s.length / totalChars) * spanDur;
      out.push({ start: cur, end: cur + dur, text: s });
      cur += dur;
    }
    return out;
  };

  let phrases = [];
  if (boundaries && boundaries.length > 3) {
    let i = 0;
    while (i < boundaries.length) {
      const group = [];
      let charLen = 0;
      while (i < boundaries.length && group.length < 11 && charLen < 68) {
        group.push(boundaries[i]);
        charLen += (boundaries[i].text || '').length + 1;
        const isEnd = /[.!?]$/.test((boundaries[i].text || '').trim());
        i++;
        if (isEnd && group.length >= 4) break;
      }
      if (group.length === 0) continue;
      const start = Math.max(0, group[0].start);
      const nextStart = (i < boundaries.length) ? Math.max(start + 0.25, boundaries[i].start) : duration;
      const rawEnd = Math.max(start + 0.35, group[group.length - 1].end + 0.35);
      const end = Math.min(nextStart - 0.02, rawEnd);
      const finalEnd = Math.max(start + 0.18, end);
      phrases.push({ start, end: finalEnd, text: group.map(w => w.text.trim()).join(' ') });
    }

    // Safety check: if Whisper dropped a large chunk (any gap > 5s or < 65% coverage), backfill cleanly from narrationText
    let maxGap = phrases.length > 0 ? phrases[0].start : duration;
    let covered = 0;
    for (let k = 0; k < phrases.length; k++) {
      covered += Math.max(0, phrases[k].end - phrases[k].start);
      const gapAfter = (k + 1 < phrases.length) ? (phrases[k + 1].start - phrases[k].end) : (duration - phrases[k].end);
      if (gapAfter > maxGap) maxGap = gapAfter;
    }
    if (maxGap > 5.0 || covered < duration * 0.55) {
      console.warn(`    ⚠️ Whisper gap detected (maxGap=${maxGap.toFixed(1)}s, covered=${covered.toFixed(1)}s/${duration.toFixed(1)}s) — using proportional caption fallback for complete coverage.`);
      phrases = buildProportional(cleanNarration, 0, duration);
    }
  } else {
    phrases = buildProportional(cleanNarration, 0, duration);
  }

  return phrases;
}

/**
 * Render exact rounded-corner dark translucent subtitle boxes (1920x280 transparent PNGs)
 * matching the clean 65+ TV style, and output an FFmpeg concat track.
 */
async function renderRoundedSubtitleTrack(browser, phrases, chapterDur, tempDir, chIdx) {
  const subDir = path.join(tempDir, `subs_ch_${chIdx}`);
  if (fs.existsSync(subDir)) fs.rmSync(subDir, { recursive: true, force: true });
  fs.mkdirSync(subDir, { recursive: true });

  const page = await browser.newPage();
  await page.setViewport({ width: 1920, height: 340, deviceScaleFactor: 1 });

  await page.setContent(`<!DOCTYPE html>
<html><head><meta charset="utf-8"><style>
  @import url('https://fonts.googleapis.com/css2?family=Outfit:wght@400;500&display=swap');
  * { margin: 0; padding: 0; box-sizing: border-box; }
  html, body {
    width: 1920px; height: 340px; background: transparent;
    display: flex; align-items: flex-end; justify-content: center;
    padding-bottom: 44px; overflow: hidden;
  }
  .sub-box {
    background: rgba(15, 15, 15, 0.80);
    color: #FFFFFF;
    font-family: 'Outfit', 'Segoe UI', Arial, sans-serif;
    font-size: 80px;
    font-weight: 400;
    line-height: 1.20;
    text-align: center;
    padding: 20px 44px;
    border-radius: 22px;
    max-width: 1760px;
    box-shadow: 0 8px 28px rgba(0, 0, 0, 0.35);
    letter-spacing: 0.3px;
  }
</style></head>
<body><div id="box" class="sub-box"></div></body></html>`, { waitUntil: 'load' });

  // Blank transparent frame for any gaps
  const blankPng = path.join(subDir, 'blank.png');
  await page.evaluate(() => { document.getElementById('box').style.display = 'none'; });
  await page.screenshot({ path: blankPng, type: 'png', omitBackground: true });
  await page.evaluate(() => { document.getElementById('box').style.display = 'block'; });

  const concatLines = [];
  let cursor = 0;

  for (let i = 0; i < phrases.length; i++) {
    const p = phrases[i];
    if (p.start > cursor + 0.03) {
      concatLines.push(`file '${blankPng.replace(/\\/g, '/')}'`);
      concatLines.push(`duration ${(p.start - cursor).toFixed(3)}`);
      cursor = p.start;
    }

    const pngPath = path.join(subDir, `sub_${i}.png`);
    await page.evaluate((txt) => { document.getElementById('box').textContent = txt; }, p.text);
    await page.screenshot({ path: pngPath, type: 'png', omitBackground: true });

    const dur = Math.max(0.25, p.end - cursor);
    concatLines.push(`file '${pngPath.replace(/\\/g, '/')}'`);
    concatLines.push(`duration ${dur.toFixed(3)}`);
    cursor += dur;
  }

  if (cursor < chapterDur) {
    concatLines.push(`file '${blankPng.replace(/\\/g, '/')}'`);
    concatLines.push(`duration ${(chapterDur - cursor).toFixed(3)}`);
  }
  concatLines.push(`file '${blankPng.replace(/\\/g, '/')}'`);

  await page.close();

  const concatTxt = path.join(tempDir, `ch_${chIdx}_subs_concat.txt`);
  fs.writeFileSync(concatTxt, concatLines.join('\n'), 'utf8');
  const subsAvi = path.join(tempDir, `ch_${chIdx}_subs.avi`);
  execSync(`ffmpeg -y -loglevel error -f concat -safe 0 -i "${concatTxt}" -vf "fps=30,format=rgba" -c:v utvideo -r 30 "${subsAvi}"`, { stdio: 'inherit' });
  try { fs.unlinkSync(concatTxt); } catch (_) {}
  return { subsAvi, subDir };
}

async function ensureWaveformAssets(browser, idlePngPath, outMovPath) {
  if (fs.existsSync(idlePngPath) && fs.existsSync(outMovPath)) return { idlePngPath, outMovPath };
  const eqDir = path.join(TEMP_DIR, 'eq_frames');
  if (fs.existsSync(eqDir)) fs.rmSync(eqDir, { recursive: true, force: true });
  fs.mkdirSync(eqDir, { recursive: true });

  const eqPage = await browser.newPage();
  await eqPage.setViewport({ width: 1920, height: 85, deviceScaleFactor: 1 });
  await eqPage.setContent(`<!DOCTYPE html>
<html><body style="margin:0;background:transparent;">
  <canvas id="c" width="1920" height="85"></canvas>
  <script>
    const ctx = document.getElementById('c').getContext('2d');
    const N = 96;
    const seeds = Array.from({ length: N }, (_, i) => ({
      f1: 2 + ((i * 7 + 3) % 5),
      f2: 3 + ((i * 11 + 5) % 6),
      f3: 5 + ((i * 13 + 7) % 7),
      p1: (i * 2.39996) % (Math.PI * 2),
      p2: (i * 4.173) % (Math.PI * 2),
      p3: (i * 1.732) % (Math.PI * 2)
    }));
    function drawBars(heights) {
      ctx.clearRect(0, 0, 1920, 85);
      ctx.shadowColor = 'rgba(0, 0, 0, 0.30)';
      ctx.shadowBlur = 4;
      ctx.shadowOffsetY = 1;
      ctx.fillStyle = 'rgba(255, 255, 255, 0.96)';
      for (let i = 0; i < N; i++) {
        const h = heights[i];
        const x = 8 + i * 20;
        const w = 9, r = 4.5;
        ctx.beginPath();
        ctx.moveTo(x, 0); ctx.lineTo(x + w, 0);
        ctx.lineTo(x + w, h - r);
        ctx.arc(x + r, h - r, r, 0, Math.PI, false);
        ctx.lineTo(x, 0); ctx.closePath(); ctx.fill();
      }
    }
    window.drawIdle = () => drawBars(Array(N).fill(6));
    window.drawEq = function(tNorm) {
      const tau = Math.PI * 2;
      const hs = seeds.map(s => {
        const v1 = 0.5 + 0.5 * Math.sin(tNorm * tau * s.f1 + s.p1);
        const v2 = 0.5 + 0.5 * Math.sin(tNorm * tau * s.f2 + s.p2);
        const v3 = 0.5 + 0.5 * Math.cos(tNorm * tau * s.f3 + s.p3);
        const amp = 0.14 + 0.86 * (0.45 * v1 + 0.35 * v2 + 0.20 * v3);
        return Math.round(10 + amp * 72);
      });
      drawBars(hs);
    };
  </script>
</body></html>`, { waitUntil: 'load' });

  await eqPage.evaluate(() => window.drawIdle());
  await eqPage.screenshot({ path: idlePngPath, type: 'png', omitBackground: true });

  const eqFrames = 100; // 4-second seamless loop @ 25fps
  for (let f = 0; f < eqFrames; f++) {
    await eqPage.evaluate((p) => window.drawEq(p), f / eqFrames);
    await eqPage.screenshot({ path: path.join(eqDir, `eq_${String(f).padStart(4, '0')}.png`), type: 'png', omitBackground: true });
  }
  await eqPage.close();

  execSync(`ffmpeg -y -framerate 25 -i "${path.join(eqDir, 'eq_%04d.png')}" -c:v png "${outMovPath}"`, { stdio: 'pipe' });
  try { fs.rmSync(eqDir, { recursive: true, force: true }); } catch (_) {}
  return { idlePngPath, outMovPath };
}

function buildSpeechEnableExpr(boundaries, fallbackDur) {
  if (!boundaries || boundaries.length === 0) return `between(t,0,${Math.max(0, fallbackDur - 0.5).toFixed(2)})`;
  const bursts = [];
  for (const w of boundaries) {
    if (bursts.length === 0 || w.start - bursts[bursts.length - 1].end > 0.25) {
      bursts.push({ start: Math.max(0, w.start - 0.04), end: w.end + 0.06 });
    } else {
      bursts[bursts.length - 1].end = w.end + 0.06;
    }
  }
  return bursts.map(b => `between(t,${b.start.toFixed(2)},${b.end.toFixed(2)})`).join('+') || '0';
}

async function ensureFireGlitterLoop(browser, outMovPath) {
  if (fs.existsSync(outMovPath)) return outMovPath;
  const gDir = path.join(TEMP_DIR, 'glitter_frames');
  if (fs.existsSync(gDir)) fs.rmSync(gDir, { recursive: true, force: true });
  fs.mkdirSync(gDir, { recursive: true });

  const glPage = await browser.newPage();
  await glPage.setViewport({ width: 1920, height: 1080, deviceScaleFactor: 1 });
  await glPage.setContent(`<!DOCTYPE html>
<html><body style="margin:0;background:transparent;">
  <canvas id="c" width="1920" height="1080"></canvas>
  <script>
    const ctx = document.getElementById('c').getContext('2d');
    const embers = Array.from({ length: 65 }, (_, i) => ({
      x: (i * 173 + 40) % 1920,
      y: (i * 257 + 30) % 1080,
      r: 3 + (i % 5) * 2.2,
      speed: 1 + (i % 2),
      phase: (i * 1.9) % (Math.PI * 2),
      isGold: i % 2 === 0
    }));
    window.drawGlitter = function(p) {
      ctx.clearRect(0, 0, 1920, 1080);
      const tau = Math.PI * 2;
      for (const e of embers) {
        const yy = ((e.y - p * 1080 * 0.35 * e.speed) % 1080 + 1080) % 1080;
        const xx = e.x + Math.sin(p * tau + e.phase) * 24;
        const twinkle = 0.16 + 0.24 * (0.5 + 0.5 * Math.sin(p * tau * 3 + e.phase));
        const grad = ctx.createRadialGradient(xx, yy, 0, xx, yy, e.r * 2.4);
        grad.addColorStop(0, e.isGold ? 'rgba(253, 224, 71,' + twinkle.toFixed(2) + ')' : 'rgba(251, 146, 60,' + twinkle.toFixed(2) + ')');
        grad.addColorStop(1, 'rgba(251, 146, 60, 0)');
        ctx.fillStyle = grad;
        ctx.beginPath(); ctx.arc(xx, yy, e.r * 2.4, 0, tau); ctx.fill();
      }
    };
  </script>
</body></html>`, { waitUntil: 'load' });

  for (let f = 0; f < 100; f++) {
    await glPage.evaluate((p) => window.drawGlitter(p), f / 100);
    await glPage.screenshot({ path: path.join(gDir, `g_${String(f).padStart(4, '0')}.png`), type: 'png', omitBackground: true });
  }
  await glPage.close();

  execSync(`ffmpeg -y -framerate 25 -i "${path.join(gDir, 'g_%04d.png')}" -c:v png "${outMovPath}"`, { stdio: 'pipe' });
  try { fs.rmSync(gDir, { recursive: true, force: true }); } catch (_) {}
  return outMovPath;
}

async function ensureSubscribe3dBtnMov(browser, outMovPath) {
  if (fs.existsSync(outMovPath)) return outMovPath;
  if (!fs.existsSync(SUBSCRIBE_3D_HTML)) return null;
  const fDir = path.join(TEMP_DIR, 'sub3d_frames');
  if (fs.existsSync(fDir)) fs.rmSync(fDir, { recursive: true, force: true });
  fs.mkdirSync(fDir, { recursive: true });

  const page = await browser.newPage();
  await page.setViewport({ width: 520, height: 260, deviceScaleFactor: 1 });
  await page.setContent(fs.readFileSync(SUBSCRIBE_3D_HTML, 'utf8'), { waitUntil: 'load' });
  await page.evaluate(() => { if (typeof window.playFullSequence === 'function') window.playFullSequence(); });

  const fps = 25;
  const animFrames = 75; // 3.0s animation
  for (let f = 0; f < animFrames; f++) {
    await page.screenshot({ path: path.join(fDir, `f_${String(f).padStart(4, '0')}.png`), type: 'png', omitBackground: true });
    await new Promise(r => setTimeout(r, 40));
  }
  await page.close();

  // Hold the final SUBSCRIBED frame for the remaining 3.02s (6.02s total)
  const lastFrame = path.join(fDir, `f_${String(animFrames - 1).padStart(4, '0')}.png`);
  for (let f = animFrames; f < 151; f++) {
    fs.copyFileSync(lastFrame, path.join(fDir, `f_${String(f).padStart(4, '0')}.png`));
  }

  execSync(`ffmpeg -y -loglevel error -framerate ${fps} -i "${path.join(fDir, 'f_%04d.png')}" -c:v qtrle -pix_fmt argb "${outMovPath}"`, { stdio: 'inherit' });
  try { fs.rmSync(fDir, { recursive: true, force: true }); } catch (_) {}
  return outMovPath;
}

async function ensureActorCutoutCard(browser, celebName, outPngPath) {
  if (fs.existsSync(outPngPath)) return outPngPath;
  const actorRaw = path.join(TEMP_DIR, 'video_actor_raw.jpg');
  const actorCutout = path.join(TEMP_DIR, 'video_actor_cutout.png');
  let gotActor = false;

  for (let attempt = 1; attempt <= 3 && !gotActor; attempt++) {
    try {
      const tmdbRes = await fetch(`https://api.themoviedb.org/3/search/person?api_key=${TMDB_API_KEY}&query=${encodeURIComponent(celebName)}`);
      const tmdbJson = await tmdbRes.json();
      const profilePath = tmdbJson?.results?.[0]?.profile_path;
      if (profilePath) {
        const imgRes = await fetch(`https://image.tmdb.org/t/p/w780${profilePath}`);
        if (imgRes.ok) {
          fs.writeFileSync(actorRaw, Buffer.from(await imgRes.arrayBuffer()));
          gotActor = true;
        }
      }
    } catch (_) {
      await new Promise(r => setTimeout(r, 800));
    }
  }

  if (!gotActor) {
    try {
      const wikiTitle = celebName.replace(/\s+/g, '_');
      const wRes = await fetch(`https://en.wikipedia.org/w/api.php?action=query&titles=${encodeURIComponent(wikiTitle)}&prop=pageimages&format=json&pithumbsize=1000`, { headers: { 'User-Agent': 'BornTodayHollywood/1.0' } });
      const wJson = await wRes.json();
      const src = Object.values(wJson?.query?.pages || {})[0]?.thumbnail?.source;
      if (src) {
        const imgRes = await fetch(src, { headers: { 'User-Agent': 'BornTodayHollywood/1.0' } });
        if (imgRes.ok) {
          fs.writeFileSync(actorRaw, Buffer.from(await imgRes.arrayBuffer()));
          gotActor = true;
        }
      }
    } catch (_) {}
  }

  if (gotActor) {
    try {
      execSync(`uv run --with rembg --with onnxruntime --with pillow python "${REMBG_SCRIPT}" "${actorRaw}" "${actorCutout}"`, { stdio: 'inherit' });
    } catch (e) {
      console.warn(`    [!] rembg failed, falling back to raw portrait: ${e.message}`);
      fs.copyFileSync(actorRaw, actorCutout);
    }
  }

  const actorB64 = fs.existsSync(actorCutout) ? fs.readFileSync(actorCutout).toString('base64') : '';
  const actorPage = await browser.newPage();
  await actorPage.setViewport({ width: 720, height: 700, deviceScaleFactor: 1 });
  await actorPage.setContent(`<!DOCTYPE html>
<html><head><meta charset="utf-8"><style>
  @import url('https://fonts.googleapis.com/css2?family=Outfit:wght@700;800&display=swap');
  * { margin: 0; padding: 0; box-sizing: border-box; }
  html, body {
    width: 720px; height: 700px; background: transparent;
    display: flex; flex-direction: column; align-items: center; justify-content: flex-end;
    padding-bottom: 12px; overflow: hidden;
  }
  .cutout-wrap {
    width: 600px; height: 560px;
    display: flex; align-items: flex-end; justify-content: center;
    filter: url(#white-border-filter) drop-shadow(0 14px 24px rgba(0, 0, 0, 0.55));
  }
  .cutout-wrap img { max-width: 100%; max-height: 100%; object-fit: contain; object-position: center bottom; display: block; }
  .name-badge {
    margin-top: -12px; z-index: 5;
    background: #4ADE80; color: #052E16;
    font-family: 'Outfit', 'Segoe UI', Arial, sans-serif;
    font-size: 50px; font-weight: 800;
    padding: 14px 42px; border-radius: 20px;
    box-shadow: 0 10px 24px rgba(0, 0, 0, 0.38);
    border: 3.5px solid rgba(255, 255, 255, 0.94);
    white-space: nowrap;
  }
</style></head>
<body>
  <svg width="0" height="0" style="position:absolute;">
    <filter id="white-border-filter" x="-20%" y="-20%" width="140%" height="140%">
      <feMorphology in="SourceAlpha" operator="dilate" radius="6" result="dilated"/>
      <feFlood flood-color="#ffffff" flood-opacity="1" result="white"/>
      <feComposite in="white" in2="dilated" operator="in" result="stroke"/>
      <feMerge><feMergeNode in="stroke"/><feMergeNode in="SourceGraphic"/></feMerge>
    </filter>
  </svg>
  <div class="cutout-wrap">${actorB64 ? `<img src="data:image/png;base64,${actorB64}">` : ''}</div>
  <div class="name-badge">${celebName}</div>
</body></html>`, { waitUntil: 'load' });
  await actorPage.screenshot({ path: outPngPath, type: 'png', omitBackground: true });
  await actorPage.close();

  try { if (fs.existsSync(actorRaw)) fs.unlinkSync(actorRaw); } catch (_) {}
  try { if (fs.existsSync(actorCutout)) fs.unlinkSync(actorCutout); } catch (_) {}
  return outPngPath;
}

async function buildChapter(browser, chapter, idx, gender, bgmPath, eqAssets, glitterMov, actorCardPng, usedIds, isLastChapter = false, subState = { count: 0 }, sub3dMov = null) {
  console.log(`\n📖 [Chapter ${idx + 1}] ${chapter.title}`);
  const chVoice = path.join(TEMP_DIR, `ch_${idx}_voice.mp3`);
  const chBrollConcat = path.join(TEMP_DIR, `ch_${idx}_broll_list.txt`);
  const chOut = path.join(TEMP_DIR, `chapter_${idx}_final.mp4`);

  const { duration: voiceDur, boundaries } = synthesizeCalmNarration(chapter.narration_text, gender, chVoice);
  const chapterDur = voiceDur + 1.2;
  console.log(`    🎙️ Narration ready (${voiceDur.toFixed(1)}s)`);

  const clips = await prepareChapterBroll(chapter.stock_queries || ['calm ocean waves beach', 'sunny coastal shoreline'], chapterDur, TEMP_DIR, idx, usedIds);

  const concatLines = [];
  let covered = 0;
  let ci = 0;
  while (covered < chapterDur) {
    const clip = clips[ci % clips.length];
    concatLines.push(`file '${clip.path.replace(/\\/g, '/')}'`);
    covered += clip.duration;
    ci++;
  }
  fs.writeFileSync(chBrollConcat, concatLines.join('\n'), 'utf8');

  const phrases = buildSubtitlePhrases(boundaries, chapter.narration_text, voiceDur);
  const { subsAvi, subDir } = await renderRoundedSubtitleTrack(browser, phrases, chapterDur, TEMP_DIR, idx);

  const enableExpr = buildSpeechEnableExpr(boundaries, voiceDur);

  // Detect up to 3 Subscribe/Like/Bell triggers: 0.8s before "subscribe" is spoken, plus closing minute on last chapter
  const subTriggers = [];
  if (fs.existsSync(SUBSCRIBE_BELL_MP4) && subState.count < 3) {
    for (const b of boundaries) {
      if (subState.count >= 3) break;
      if (/\bsubscrib/i.test(b.text || '')) {
        const t0 = Math.max(0, (b.start || 0) - 0.8);
        if (subTriggers.length === 0 || t0 - subTriggers[subTriggers.length - 1] > 30) {
          subTriggers.push(t0);
          subState.count++;
        }
      }
    }
    if (isLastChapter && subState.count < 3) {
      const endT0 = Math.max(0, chapterDur - 18);
      if (subTriggers.length === 0 || Math.abs(endT0 - subTriggers[subTriggers.length - 1]) > 30) {
        subTriggers.push(endT0);
        subState.count++;
      }
    }
  }

  const args = [
    '-y', '-loglevel', 'warning',
    '-f', 'concat', '-safe', '0', '-i', chBrollConcat,
    '-i', subsAvi,
    '-i', chVoice,
    '-stream_loop', '-1', '-i', bgmPath,
    '-loop', '1', '-t', chapterDur.toFixed(2), '-i', eqAssets.idlePngPath,
    '-stream_loop', '-1', '-i', eqAssets.outMovPath,
    '-stream_loop', '-1', '-i', glitterMov,
    '-loop', '1', '-t', chapterDur.toFixed(2), '-i', actorCardPng
  ];
  for (const t0 of subTriggers) {
    args.push('-itsoffset', t0.toFixed(2), '-i', SUBSCRIBE_BELL_MP4);
  }
  const sub3dStartIdx = 8 + subTriggers.length;
  if (sub3dMov) {
    for (const t0 of subTriggers) {
      args.push('-itsoffset', t0.toFixed(2), '-i', sub3dMov);
    }
  }

  let filterComplex =
    `[0:v]eq=brightness=-0.05:contrast=1.03,vignette=PI/5[bg_v];` +
    `[bg_v][6:v]overlay=0:0:shortest=1[v_glit];` +
    `[v_glit][7:v]overlay=1180:50:shortest=1[v_act];` +
    `[v_act][1:v]overlay=0:740:eof_action=pass[v_subs];` +
    `[v_subs][4:v]overlay=0:0:enable='not(${enableExpr})'[v_idle];` +
    `[v_idle][5:v]overlay=0:0:shortest=1:enable='${enableExpr}'[v_eq];`;

  let lastV = '[v_eq]';
  subTriggers.forEach((t0, sIdx) => {
    const inIdx = 8 + sIdx;
    const isLastTrigger = sIdx === subTriggers.length - 1;
    const bellOut = (!sub3dMov && isLastTrigger) ? '[v_sub_done]' : `[v_bell_${sIdx}]`;
    filterComplex += `[${inIdx}:v]colorkey=0x00FF00:0.28:0.10,scale=680:-1,format=rgba[sub_k_${sIdx}];`;
    filterComplex += `${lastV}[sub_k_${sIdx}]overlay=80:(H-h)/2:enable='between(t,${t0.toFixed(2)},${(t0 + 6.02).toFixed(2)})':eof_action=pass${bellOut};`;
    lastV = bellOut;
    if (sub3dMov) {
      const btnInIdx = sub3dStartIdx + sIdx;
      const btnOut = isLastTrigger ? '[v_sub_done]' : `[v_btn_${sIdx}]`;
      filterComplex += `${lastV}[${btnInIdx}:v]overlay=160:(H-h)/2-175:enable='between(t,${t0.toFixed(2)},${(t0 + 6.02).toFixed(2)})':eof_action=pass${btnOut};`;
      lastV = btnOut;
    }
  });

  let audioMixInputs = `[v][b]`;
  let subAudioFilters = '';
  subTriggers.forEach((t0, sIdx) => {
    const inIdx = 8 + sIdx;
    const delayMs = Math.round(t0 * 1000);
    subAudioFilters += `[${inIdx}:a]adelay=${delayMs}|${delayMs},volume=0.82[sub_a_${sIdx}];`;
    audioMixInputs += `[sub_a_${sIdx}]`;
  });

  filterComplex +=
    `${lastV}format=yuv420p[vout];` +
    `[2:a]volume=1.25,apad=pad_dur=1.5[v];` +
    `[3:a]volume=0.076[b];` +
    subAudioFilters +
    `${audioMixInputs}amix=inputs=${2 + subTriggers.length}:duration=first:dropout_transition=0:normalize=0,afade=t=out:st=${Math.max(0, chapterDur - 0.6).toFixed(2)}:d=0.6[aout]`;

  args.push(
    '-filter_complex', filterComplex,
    '-map', '[vout]', '-map', '[aout]',
    '-t', chapterDur.toFixed(2),
    '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '22',
    '-c:a', 'aac', '-b:a', '192k',
    chOut
  );

  const res = spawnSync('ffmpeg', args, { stdio: 'pipe', maxBuffer: 100 * 1024 * 1024 });
  if (res.status !== 0) {
    throw new Error(`Chapter ${idx + 1} FFmpeg failed: ${res.stderr ? res.stderr.toString() : res.status}`);
  }

  for (const c of clips) { try { fs.unlinkSync(c.path); } catch (_) {} }
  try { fs.rmSync(subDir, { recursive: true, force: true }); } catch (_) {}
  for (const tmp of [chVoice, chBrollConcat, subsAvi, chVoice.replace(/\.mp3$/i, '.json')]) {
    try { if (fs.existsSync(tmp)) fs.unlinkSync(tmp); } catch (_) {}
  }

  console.log(`    ✅ Chapter ${idx + 1} rendered (${chapterDur.toFixed(1)}s)`);
  return chOut;
}

async function main() {
  const inputFile = process.argv[2] ? path.resolve(process.argv[2]) : path.join(MEMOIR_DIR, 'story_template.json');
  if (!fs.existsSync(inputFile)) {
    console.error(`[!] Story JSON not found: ${inputFile}`);
    process.exit(1);
  }

  const story = JSON.parse(fs.readFileSync(inputFile, 'utf8'));
  const celebName = story.celebrity_name || 'Hollywood_Legend';
  const safeName = celebName.replace(/[^a-zA-Z0-9]/g, '_');
  const chapters = story.chapters || [];
  if (chapters.length === 0) throw new Error('No chapters found in story JSON.');

  const bgmPath = selectCalmBgm();
  const usedIds = new Set();
  const chapterMp4s = [];

  const browser = await puppeteer.launch({
    headless: 'new',
    args: ['--no-sandbox', '--disable-setuid-sandbox', '--disable-dev-shm-usage']
  });

  console.log(`🎬 BUILDING LONG-FORM MEMOIR: ${celebName} (${chapters.length} chapters)`);
  let eqAssets = null;
  let glitterMov = null;
  let actorCardPng = null;
  let sub3dMov = null;
  try {
    eqAssets = await ensureWaveformAssets(browser, path.join(TEMP_DIR, 'eq_idle.png'), path.join(TEMP_DIR, 'eq_loop.mov'));
    glitterMov = await ensureFireGlitterLoop(browser, path.join(TEMP_DIR, 'glitter_loop.mov'));
    actorCardPng = await ensureActorCutoutCard(browser, celebName, path.join(TEMP_DIR, `${safeName}_actor_card.png`));
    sub3dMov = await ensureSubscribe3dBtnMov(browser, path.join(TEMP_DIR, 'sub_3d_btn.mov'));
    const subState = { count: 0 };
    for (let i = 0; i < chapters.length; i++) {
      const chMp4 = await buildChapter(browser, chapters[i], i, story.gender || 'male', bgmPath, eqAssets, glitterMov, actorCardPng, usedIds, i === chapters.length - 1, subState, sub3dMov);
      chapterMp4s.push(chMp4);
    }
  } finally {
    await browser.close();
  }
  if (eqAssets) {
    try { if (fs.existsSync(eqAssets.idlePngPath)) fs.unlinkSync(eqAssets.idlePngPath); } catch (_) {}
    try { if (fs.existsSync(eqAssets.outMovPath)) fs.unlinkSync(eqAssets.outMovPath); } catch (_) {}
  }
  try { if (glitterMov && fs.existsSync(glitterMov)) fs.unlinkSync(glitterMov); } catch (_) {}
  try { if (actorCardPng && fs.existsSync(actorCardPng)) fs.unlinkSync(actorCardPng); } catch (_) {}
  try { if (sub3dMov && fs.existsSync(sub3dMov)) fs.unlinkSync(sub3dMov); } catch (_) {}

  const masterList = path.join(TEMP_DIR, 'master_concat.txt');
  fs.writeFileSync(masterList, chapterMp4s.map(p => `file '${p.replace(/\\/g, '/')}'`).join('\n'), 'utf8');

  const finalOut = path.join(OUTPUT_DIR, `${safeName}_Memoir_1080p.mp4`);
  execSync(`ffmpeg -y -loglevel warning -f concat -safe 0 -i "${masterList}" -c copy -movflags +faststart "${finalOut}"`, { stdio: 'inherit' });

  for (const p of chapterMp4s) { try { fs.unlinkSync(p); } catch (_) {} }
  try { fs.unlinkSync(masterList); } catch (_) {}

  const dur = getAudioDuration(finalOut);
  const sizeMb = (fs.statSync(finalOut).size / (1024 * 1024)).toFixed(2);
  console.log(`\n🎉 LONG-FORM MEMOIR COMPLETE: ${finalOut} (${(dur / 60).toFixed(1)} min, ${sizeMb} MB)`);
}

main().catch(err => {
  console.error('❌ Memoir Build Error:', err.message);
  process.exit(1);
});
