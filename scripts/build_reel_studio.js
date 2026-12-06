/**
 * 🎬 BORN TODAY HOLLYWOOD - REEL STUDIO ENGINE (v2.3 Master Production)
 * ---------------------------------------------------------------------
 * Automated Vertical Video Generator for Facebook Reels / Instagram Reels (1080x1920)
 *
 * Polished Capabilities:
 *  1. Background Music: Pure solo acoustic piano ("Heartwarming" by Kevin MacLeod) at 25% (+7% boost).
 *  2. Voiceover: Boosted to 180% (volume=1.8) for loud, crystal-clear narration.
 *  3. Captions:
 *     - Smooth 180ms fade-in bloom (\fad(180,60))
 *     - Correct period on numbered lists (1. and 2.) cleanly grouped with sentence
 *     - Progressive 2-line flow (Line 2 appears below Line 1)
 *     - Golden bold highlight words (&H0024D8FF&, 72pt)
 *  4. Single Unified Outro Screen (2.80s):
 *     - Black backdrop
 *     - Smooth spring pop-up for circular luxury logo (0.25s entrance)
 *     - Smooth spring pop-up for Google Fonts CTA text below logo (0.70s entrance)
 *     - Both logo and text stay permanently visible together until the video ends.
 *  5. Exact timing: slideshow stops the instant narrator finishes speaking.
 */

const fs = require('fs');
const path = require('path');
const https = require('https');
const http = require('http');
const { URL } = require('url');
const { execSync, spawnSync } = require('child_process');
const puppeteer = require('puppeteer');
const { EdgeTTS } = require('node-edge-tts');

// Project Paths
const ROOT_DIR = path.resolve(__dirname, '..');
const TODAY_POSTS_PATH = path.join(ROOT_DIR, 'today_posts.json');
const REELS_DIR = path.join(ROOT_DIR, 'reels');
const TEMP_DIR = path.join(ROOT_DIR, 'temp_reel_assets');
const MUSIC_DIR = path.join(ROOT_DIR, 'music');
const DEFAULT_BGM_PATH = path.join(ROOT_DIR, 'background_music.mp3');

// Helper to retrieve all available background music tracks from music/
function getAvailableMusicTracks() {
  if (!fs.existsSync(MUSIC_DIR)) {
    return fs.existsSync(DEFAULT_BGM_PATH) ? [DEFAULT_BGM_PATH] : [];
  }
  const tracks = [];
  function scan(dir) {
    const items = fs.readdirSync(dir, { withFileTypes: true });
    for (const item of items) {
      const full = path.join(dir, item.name);
      if (item.isDirectory()) {
        scan(full);
      } else if (item.isFile() && item.name.toLowerCase().endsWith('.mp3')) {
        tracks.push(full);
      }
    }
  }
  scan(MUSIC_DIR);
  tracks.sort();
  if (tracks.length === 0 && fs.existsSync(DEFAULT_BGM_PATH)) {
    tracks.push(DEFAULT_BGM_PATH);
  }
  return tracks;
}

// Selects background music dynamically so each reel in a batch gets a different track,
// rotating daily across the library so all tracks get featured evenly.
function selectBgmForReel(reelIndex = 1) {
  const tracks = getAvailableMusicTracks();
  if (tracks.length === 0) return DEFAULT_BGM_PATH;
  const now = new Date();
  const startOfYear = new Date(now.getFullYear(), 0, 0);
  const dayOfYear = Math.floor((now - startOfYear) / (1000 * 60 * 60 * 24));
  const trackIndex = (dayOfYear * 3 + (reelIndex - 1)) % tracks.length;
  return tracks[trackIndex];
}
const PAGE_LOGO_PATH = path.join(ROOT_DIR, 'page_logo.png');

if (!fs.existsSync(REELS_DIR)) fs.mkdirSync(REELS_DIR, { recursive: true });
if (!fs.existsSync(TEMP_DIR)) fs.mkdirSync(TEMP_DIR, { recursive: true });

function downloadFile(url, destPath, retries = 2, maxRedirects = 5) {
  return new Promise((resolve, reject) => {
    try {
      url = url.replace('https://media.themoviedb.org/', 'https://image.tmdb.org/');
      url = url.replace('https://thumb.wikimedia.org/', 'https://upload.wikimedia.org/');
      const parsed = new URL(url);
      const client = parsed.protocol === 'http:' ? http : https;
      const headers = {
        'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36 BornTodayHollywoodBot/1.0',
        'Accept': 'image/avif,image/webp,image/apng,image/svg+xml,image/*,*/*;q=0.8'
      };

      const req = client.get(url, { headers, timeout: 15000 }, res => {
        if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location && maxRedirects > 0) {
          const redirectUrl = new URL(res.headers.location, url).toString();
          return resolve(downloadFile(redirectUrl, destPath, retries, maxRedirects - 1));
        }
        if (res.statusCode === 429 && retries > 0) {
          setTimeout(() => {
            resolve(downloadFile(url, destPath, retries - 1, maxRedirects));
          }, 1500);
          return;
        }
        if (res.statusCode !== 200) {
          return reject(new Error(`Failed to download ${url}: HTTP ${res.statusCode}`));
        }
        const stream = fs.createWriteStream(destPath);
        res.pipe(stream);
        stream.on('finish', () => stream.close(resolve));
        stream.on('error', (err) => {
          try { fs.unlinkSync(destPath); } catch (e) { }
          reject(err);
        });
      });
      req.on('timeout', () => { req.destroy(); reject(new Error(`Timeout downloading ${url}`)); });
      req.on('error', reject);
    } catch (err) {
      reject(err);
    }
  });
}

function cleanMarkdown(text) {
  if (!text) return '';
  return text.replace(/\*\*(.*?)\*\*/g, '$1')
    .replace(/&/g, ' and ')
    .replace(/[<>]/g, '')
    .replace(/__(.*?)__/g, '$1')
    .replace(/[#*_~`]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

function getAudioDuration(filePath) {
  const cmd = `ffprobe -i "${filePath}" -show_entries format=duration -v quiet -of csv="p=0"`;
  const stdout = execSync(cmd).toString().trim();
  return parseFloat(stdout) || 20;
}

/**
 * Generate a luxury circular page logo with a radiant gold border
 */
async function ensureStyledLogo() {
  const styledLogoPath = path.join(TEMP_DIR, 'styled_logo.png');
  if (fs.existsSync(styledLogoPath)) {
    try { fs.unlinkSync(styledLogoPath); } catch (e) { }
  }

  if (!fs.existsSync(PAGE_LOGO_PATH)) {
    throw new Error(`Page logo not found at: ${PAGE_LOGO_PATH}`);
  }

  console.log(`    ⭐ Rendering luxury circular logo (enlarged)...`);
  const logoBase64 = fs.readFileSync(PAGE_LOGO_PATH).toString('base64');
  const browser = await puppeteer.launch({
    headless: 'new',
    args: ['--no-sandbox', '--disable-setuid-sandbox', '--disable-dev-shm-usage']
  });
  const page = await browser.newPage();
  await page.setViewport({ width: 440, height: 440, deviceScaleFactor: 2 });

  const html = `
    <!DOCTYPE html>
    <html>
    <head>
      <style>
        body {
          margin: 0;
          padding: 0;
          background: transparent;
          display: flex;
          align-items: center;
          justify-content: center;
          width: 440px;
          height: 440px;
        }
        .logo-wrap {
          width: 360px;
          height: 360px;
          border-radius: 50%;
          border: 8px solid #d4af37;
          box-shadow: 0 0 55px rgba(212, 175, 55, 0.8), 0 0 22px rgba(255, 215, 0, 0.55);
          overflow: hidden;
          display: flex;
          align-items: center;
          justify-content: center;
          background: #0d0f14;
        }
        img {
          width: 100%;
          height: 100%;
          object-fit: cover;
        }
      </style>
    </head>
    <body>
      <div class="logo-wrap">
        <img src="data:image/png;base64,${logoBase64}" />
      </div>
    </body>
    </html>
  `;

  await page.setContent(html);
  await page.screenshot({ path: styledLogoPath, omitBackground: true });
  await browser.close();
  return styledLogoPath;
}

/**
 * Generate subtle, semi-transparent circular watermark logo for top-right corner branding
 */
async function ensureWatermarkLogo() {
  const watermarkPath = path.join(TEMP_DIR, 'watermark_logo.png');
  if (fs.existsSync(watermarkPath)) {
    return watermarkPath;
  }

  if (!fs.existsSync(PAGE_LOGO_PATH)) {
    return null;
  }

  console.log('    🎨 Rendering subtle top-right watermark logo (35% opacity)...');
  const logoBase64 = fs.readFileSync(PAGE_LOGO_PATH).toString('base64');
  const browser = await puppeteer.launch({
    headless: 'new',
    args: ['--no-sandbox', '--disable-setuid-sandbox', '--disable-dev-shm-usage']
  });
  const page = await browser.newPage();
  await page.setViewport({ width: 240, height: 240, deviceScaleFactor: 2 });

  const html = `
    <!DOCTYPE html>
    <html>
    <head>
      <style>
        body {
          margin: 0;
          padding: 0;
          background: transparent;
          display: flex;
          align-items: center;
          justify-content: center;
          width: 240px;
          height: 240px;
        }
        .watermark-wrap {
          width: 180px;
          height: 180px;
          border-radius: 50%;
          border: 4px solid rgba(212, 175, 55, 0.7);
          box-shadow: 0 4px 15px rgba(0, 0, 0, 0.45);
          overflow: hidden;
          display: flex;
          align-items: center;
          justify-content: center;
          background: rgba(13, 15, 20, 0.45);
          opacity: 0.35;
        }
        img {
          width: 100%;
          height: 100%;
          object-fit: cover;
        }
      </style>
    </head>
    <body>
      <div class="watermark-wrap">
        <img src="data:image/png;base64,${logoBase64}" />
      </div>
    </body>
    </html>
  `;

  await page.setContent(html);
  await page.screenshot({ path: watermarkPath, omitBackground: true });
  await browser.close();
  return watermarkPath;
}

/**
 * Robust gender detector:
 * 1. Checks post.gender explicitly from daily scheduler payload
 * 2. Falls back to pronoun & actor/actress heuristic if missing
 */
function detectGender(post) {
  if (post && post.gender && typeof post.gender === 'string') {
    const g = post.gender.trim().toLowerCase();
    if (g === 'female' || g === 'f' || g === 'woman') return 'female';
    if (g === 'male' || g === 'm' || g === 'man') return 'male';
  }

  const text = `${post.celebrity_name || ''} ${post.caption || ''} ${post.comment || ''}`.toLowerCase();
  const femaleMatches = (text.match(/\b(she|her|hers|actress|woman|female)\b/g) || []).length;
  const maleMatches = (text.match(/\b(he|him|his|actor|man|male)\b/g) || []).length;

  return femaleMatches > maleMatches ? 'female' : 'male';
}

/**
 * Synthesize voiceover using Studio Kokoro AI (with Whisper alignment & Edge-TTS fallback)
 */

async function generateVoiceover(rawText, gender, outputPath, maxRetries = 3) {
  const text = (rawText || '').replace(/&/g, ' and ').replace(/[<>]/g, '').trim();
  const isFemale = gender && gender.toLowerCase() === 'female';
  const kokoroVoice = isFemale ? 'af_bella' : 'am_adam';
  const edgeVoice = isFemale ? 'en-US-JennyNeural' : 'en-US-ChristopherNeural';
  const voiceLabel = `${kokoroVoice} (${isFemale ? 'Female' : 'Male'})`;

  // --- ENGINE 1 (Studio Primary): Free Kokoro AI TTS (with Faster-Whisper millisecond alignment) ---
  const kokoroScript = path.join(__dirname, 'kokoro_tts_generator.py');
  if (fs.existsSync(kokoroScript)) {
    const tempTextPath = outputPath + '.txt';
    const subJsonPath = outputPath + '.json';
    fs.writeFileSync(tempTextPath, text, 'utf8');

    const kokoroCommands = [
      `uv run --with kokoro --with faster-whisper --with soundfile --with numpy python "${kokoroScript}" "${tempTextPath}" "${kokoroVoice}" "${outputPath}" "${subJsonPath}"`,
      `python3 "${kokoroScript}" "${tempTextPath}" "${kokoroVoice}" "${outputPath}" "${subJsonPath}"`,
      `python "${kokoroScript}" "${tempTextPath}" "${kokoroVoice}" "${outputPath}" "${subJsonPath}"`
    ];

    for (const cmd of kokoroCommands) {
      try {
        console.log(`    🎙️ Synthesizing neural narration with Kokoro AI [${kokoroVoice}]...`);
        execSync(cmd, { stdio: 'pipe', timeout: 300000 });
        if (fs.existsSync(outputPath) && fs.statSync(outputPath).size > 1000) {
          let boundaries = [];
          if (fs.existsSync(subJsonPath)) {
            try {
              boundaries = JSON.parse(fs.readFileSync(subJsonPath, 'utf8'));
              fs.unlinkSync(subJsonPath);
            } catch (e) { }
          }
          try { fs.unlinkSync(tempTextPath); } catch (e) { }
          const duration = getAudioDuration(outputPath);
          console.log(`    ✅ Studio Kokoro AI Voiceover created (${duration.toFixed(1)}s, ${boundaries.length} word boundaries) [Kokoro Engine]`);
          return { duration, boundaries };
        }
      } catch (e) {
        // Fall through to next command
      }
    }
    try { if (fs.existsSync(tempTextPath)) fs.unlinkSync(tempTextPath); } catch (e) { }
  }

  // --- ENGINE 2 (Fallback): Python Edge-TTS with millisecond word boundaries ---
  const pyScript = path.join(__dirname, 'edge_tts_generator.py');
  if (fs.existsSync(pyScript)) {
    const tempTextPath = outputPath + '.txt';
    const subJsonPath = outputPath + '.json';
    fs.writeFileSync(tempTextPath, text, 'utf8');

    const pyCommands = [
      `uv run --with edge-tts python "${pyScript}" "${tempTextPath}" "${edgeVoice}" "${outputPath}" "${subJsonPath}"`,
      `python3 "${pyScript}" "${tempTextPath}" "${edgeVoice}" "${outputPath}" "${subJsonPath}"`,
      `python "${pyScript}" "${tempTextPath}" "${edgeVoice}" "${outputPath}" "${subJsonPath}"`
    ];

    for (const cmd of pyCommands) {
      try {
        console.log(`    🎙️ Synthesizing neural narration with ${edgeVoice} via Python Edge-TTS fallback...`);
        execSync(cmd, { stdio: 'pipe', timeout: 30000 });
        if (fs.existsSync(outputPath) && fs.statSync(outputPath).size > 1000) {
          let boundaries = [];
          if (fs.existsSync(subJsonPath)) {
            try {
              boundaries = JSON.parse(fs.readFileSync(subJsonPath, 'utf8'));
              fs.unlinkSync(subJsonPath);
            } catch (e) { }
          }
          try { fs.unlinkSync(tempTextPath); } catch (e) { }
          const duration = getAudioDuration(outputPath);
          console.log(`    ✅ Neural Voiceover created (${duration.toFixed(1)}s, ${boundaries.length} word boundaries) [Edge-TTS Fallback]`);
          return { duration, boundaries };
        }
      } catch (e) {
        // Fall through
      }
    }
    try { if (fs.existsSync(tempTextPath)) fs.unlinkSync(tempTextPath); } catch (e) { }
  }

  // --- ENGINE 3: Native Node.js EdgeTTS (with generous 60s timeout and retries) ---
  for (let attempt = 1; attempt <= maxRetries; attempt++) {
    try {
      console.log(`    🎙️ Synthesizing narration with ${edgeVoice} via Node Engine [Attempt ${attempt}/${maxRetries}]...`);
      const tts = new EdgeTTS({
        voice: edgeVoice,
        lang: 'en-US',
        outputFormat: 'audio-24khz-96kbitrate-mono-mp3',
        saveSubtitles: true,
        timeout: 60000
      });

      await tts.ttsPromise(text, outputPath);

      const subJsonPath = outputPath + '.json';
      let boundaries = [];
      if (fs.existsSync(subJsonPath)) {
        try {
          const cues = JSON.parse(fs.readFileSync(subJsonPath, 'utf8'));
          boundaries = cues.map(c => ({
            text: (c.part || '').trim(),
            start: c.start / 1000,
            end: c.end / 1000
          })).filter(b => b.text.length > 0);
          fs.unlinkSync(subJsonPath);
        } catch (e) { }
      }

      const duration = getAudioDuration(outputPath);
      console.log(`    ✅ Neural Voiceover created (${duration.toFixed(1)}s, ${boundaries.length} word boundaries) [Node Engine]`);
      return { duration, boundaries };
    } catch (err) {
      console.warn(`    [!] Node TTS Attempt ${attempt} failed: ${err.message}`);
      if (attempt < maxRetries) {
        await new Promise(r => setTimeout(r, 2000));
      }
    }
  }

  throw new Error(`Failed to synthesize voiceover with ${voiceLabel} after all neural engines were exhausted.`);
}

function formatAssTime(seconds) {
  const h = Math.floor(seconds / 3600);
  const m = Math.floor((seconds % 3600) / 60);
  const s = Math.floor(seconds % 60);
  const cs = Math.floor((seconds % 1) * 100);
  return `${h}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}.${String(cs).padStart(2, '0')}`;
}

/**
 * Build dynamic ASS subtitles matching Captune Studio Pro "Yellow Retro Caption":
 *  - Font: Arial Black (ExtraBold 800/900 weight)
 *  - Casing: ALL UPPERCASE
 *  - Active/Spoken words: Vibrant Retro Yellow (&H0000E6FF& / #FFE600)
 *  - Upcoming words: Crisp White (&H00FFFFFF&)
 *  - Outline: Heavy 6px solid black outline (&H00000000&)
 *  - Drop Shadow: Deep 3px shadow (&HB0000000&)
 *  - Locked baseline: \an2\pos(540,1060) zero-jitter positioning
 */
function hexToAssColor(hex, fallback = '&H0015CCFA&') {
  if (!hex || typeof hex !== 'string') return fallback;
  const clean = hex.trim().replace(/^#/, '');
  if (!/^[0-9a-fA-F]{6}$/.test(clean)) return fallback;
  const r = clean.slice(0, 2);
  const g = clean.slice(2, 4);
  const b = clean.slice(4, 6);
  return `&H00${b}${g}${r}&`.toUpperCase();
}

function createSubtitlesAss(boundaries, rawComment, fullNarration, voiceDuration, outroStartTime, totalDuration, assPath, hookText = '', animatedCaptions = []) {
  const events = [];

  const COLOR_YELLOW = '&H0015CCFA&'; // #FACC15 High-Contrast Yellow (AABBGGRR)
  const COLOR_WHITE = '&H00FFFFFF&';  // #FFFFFF Crisp White

  if (Array.isArray(animatedCaptions) && animatedCaptions.length > 0) {
    // Use pre-chunked 1-3 word ALL CAPS captions with power-word color highlights
    const parsedChunks = animatedCaptions
      .map(c => ({
        text: String(c && c.text ? c.text : '').trim().toUpperCase(),
        powerWords: new Set(
          (Array.isArray(c && c.power_words) ? c.power_words : [])
            .map(w => String(w).trim().toUpperCase().replace(/[^A-Z0-9']/g, ''))
            .filter(Boolean)
        ),
        highlightAss: hexToAssColor(c && c.highlight_color, COLOR_YELLOW)
      }))
      .filter(c => c.text.length > 0);

    const normWord = s => String(s || '').toUpperCase().replace(/[^A-Z0-9']/g, '');
    const totalCapWords = parsedChunks.reduce((acc, c) => acc + c.text.split(/\s+/).filter(Boolean).length, 0);
    const hasBoundaries = boundaries && boundaries.length > 3;
    const bList = hasBoundaries ? boundaries.map(b => ({
      start: b.start !== undefined ? b.start : (b.offset || 0) / 10000000,
      end: b.end !== undefined ? b.end : ((b.offset || 0) + (b.duration || 0)) / 10000000,
      norm: normWord(b.text)
    })) : [];

    // Pass 1: Lock each chunk onto exact spoken word timestamps (never drifting if word counts differ)
    const timedChunks = [];
    let bCursor = 0;
    let capWordCursor = 0;

    for (let c = 0; c < parsedChunks.length; c++) {
      const cap = parsedChunks[c];
      const capWords = cap.text.split(/\s+/).filter(Boolean);
      const wc = Math.max(1, capWords.length);

      let rawStart, rawEnd;
      if (hasBoundaries && bList.length > 0) {
        let matchedStartIdx = -1;
        let matchedEndIdx = -1;

        for (let wi = 0; wi < capWords.length; wi++) {
          const target = normWord(capWords[wi]);
          if (!target) continue;
          const searchLimit = Math.min(bList.length, bCursor + 6);
          for (let bi = bCursor; bi < searchLimit; bi++) {
            if (bList[bi].norm === target || (target.length >= 3 && bList[bi].norm.startsWith(target.slice(0, 3)))) {
              if (matchedStartIdx === -1) matchedStartIdx = bi;
              matchedEndIdx = bi;
              bCursor = bi + 1;
              break;
            }
          }
        }

        if (matchedStartIdx === -1) {
          // Proportional fallback if words were paraphrased
          matchedStartIdx = Math.min(bList.length - 1, Math.floor((capWordCursor / Math.max(1, totalCapWords)) * bList.length));
          matchedEndIdx = Math.min(bList.length - 1, Math.max(matchedStartIdx, Math.floor(((capWordCursor + wc) / Math.max(1, totalCapWords)) * bList.length) - 1));
          bCursor = Math.max(bCursor, matchedEndIdx + 1);
        }

        rawStart = bList[matchedStartIdx].start;
        rawEnd = bList[matchedEndIdx].end;
      } else {
        const wordDur = voiceDuration / Math.max(1, totalCapWords);
        rawStart = capWordCursor * wordDur;
        rawEnd = (capWordCursor + wc) * wordDur;
      }

      capWordCursor += wc;
      timedChunks.push({ cap, capWords, rawStart, rawEnd });
    }

    // Pass 2: Lead by 60ms for instant visual sync and clamp ends strictly before next chunk
    for (let c = 0; c < timedChunks.length; c++) {
      const item = timedChunks[c];
      const chunkStart = Math.max(0, item.rawStart - 0.06);
      let chunkEnd = (c + 1 < timedChunks.length)
        ? Math.min(Math.max(item.rawEnd + 0.02, chunkStart + 0.18), Math.max(chunkStart + 0.15, timedChunks[c + 1].rawStart - 0.07))
        : Math.min(voiceDuration + 0.12, Math.max(item.rawEnd + 0.15, chunkStart + 0.25));

      if (chunkEnd <= chunkStart) chunkEnd = chunkStart + 0.18;

      const styledWords = item.capWords.map(w => {
        const norm = normWord(w);
        if (norm && item.cap.powerWords.has(norm)) {
          return `{\\c${item.cap.highlightAss}\\b1}${w}{\\c${COLOR_WHITE}}`;
        }
        return `{\\c${COLOR_WHITE}}${w}`;
      }).join(' ');

      // Center-middle placement with instant 45ms pop-in (zero fade-in lag)
      events.push(
        `Dialogue: 0,${formatAssTime(chunkStart)},${formatAssTime(chunkEnd)},Default,,0,0,0,,` +
        `{\\an5\\pos(540,980)\\fs82\\b1\\fscx92\\fscy92\\t(0,45,\\fscx100\\fscy100)\\fad(0,15)}${styledWords}`
      );
    }
  } else if (boundaries && boundaries.length > 5) {
    const words = boundaries.map(b => {
      let rawWord = b.text.trim();

      // Check if this word is a list number missing its period (e.g. '1' -> '1.')
      if (/^\d+$/.test(rawWord) && (rawComment.includes(rawWord + '.') || rawComment.includes(rawWord + '. '))) {
        rawWord = rawWord + '.';
      }

      const isListNum = /^\d+\.$/.test(rawWord);
      // Punctuation break points
      const isSentenceEnd = isListNum ? false : /[.!?…]+['"”’)*_~]*$/.test(rawWord);
      const isClauseEnd = /[,;:\-—]$/.test(rawWord);

      return {
        start: b.start !== undefined ? b.start : (b.offset || 0) / 10000000,
        end: b.end !== undefined ? b.end : ((b.offset || 0) + (b.duration || 0)) / 10000000,
        raw: rawWord.toUpperCase(),
        isSentenceEnd,
        isClauseEnd,
        isListNum
      };
    });

    // Group words into clean single-line chunks (1-2 words, or max 3 short words <= 17 chars)
    // Ensures captions never wrap onto 2 lines even at enlarged 70pt font size!
    const chunks = [];
    let i = 0;
    while (i < words.length) {
      const chunk = [];
      let charLen = 0;
      while (i < words.length && chunk.length < 3) {
        if (chunk.length > 0 && words[i].isListNum) break;
        if (chunk.length >= 1 && (charLen + words[i].raw.length > 17)) break;
        chunk.push(words[i]);
        charLen += words[i].raw.length + 1;
        const isEnd = words[i].isSentenceEnd || (chunk.length >= 2 && words[i].isClauseEnd);
        i++;
        if (isEnd) break;
      }
      if (chunk.length > 0) {
        chunks.push(chunk);
      }
    }

    // Emit each chunk with progressive Yellow Retro word highlighting
    // Every single line sits on the EXACT same horizontal baseline, completely preventing vertical bouncing!
    for (let c = 0; c < chunks.length; c++) {
      const curChunk = chunks[c];
      const chunkStart = curChunk[0].start;
      const lastWord = curChunk[curChunk.length - 1];

      let chunkEnd;
      if (c + 1 < chunks.length) {
        const nextStart = chunks[c + 1][0].start;
        // If this chunk ends a sentence (full stop), clear screen with a natural pause before new sentence appears
        if (lastWord.isSentenceEnd) {
          chunkEnd = Math.min(nextStart - 0.06, lastWord.end + 0.18);
        } else if (nextStart - lastWord.end > 0.35) {
          chunkEnd = lastWord.end + 0.15;
        } else {
          chunkEnd = Math.max(lastWord.end + 0.05, nextStart - 0.02);
        }
      } else {
        chunkEnd = Math.min(voiceDuration + 0.1, lastWord.end + 0.3);
      }

      if (chunkEnd <= chunkStart) chunkEnd = chunkStart + 0.3;

      // Word-by-word progressive retro yellow highlighting within the chunk
      for (let j = 0; j < curChunk.length; j++) {
        const stepStart = curChunk[j].start;
        const stepEnd = (j + 1 < curChunk.length) ? curChunk[j + 1].start : chunkEnd;

        if (stepEnd <= stepStart) continue;

        // Build text: words 0..j are Yellow, remaining words are White
        const textParts = curChunk.map((w, idx) => {
          const colorTag = idx <= j ? `{\\c${COLOR_YELLOW}}` : `{\\c${COLOR_WHITE}}`;
          return `${colorTag}${w.raw}`;
        });
        const lineText = textParts.join(' ');

        // Apply subtle entrance fade on first word, exit fade on last word
        let fadTag = '';
        if (j === 0 && j === curChunk.length - 1) {
          fadTag = '\\fad(70,40)';
        } else if (j === 0) {
          fadTag = '\\fad(70,0)';
        } else if (j === curChunk.length - 1) {
          fadTag = '\\fad(0,40)';
        }

        events.push(
          `Dialogue: 0,${formatAssTime(stepStart)},${formatAssTime(stepEnd)},Default,,0,0,0,,{\\an2\\pos(540,1060)${fadTag}}${lineText}`
        );
      }
    }
  } else {
    // Robust fallback: NEVER show 3-4 lines all at once. Break on full stop or max 3 words!
    const allWords = fullNarration.split(/\s+/).filter(Boolean);
    const wordDur = voiceDuration / Math.max(1, allWords.length);
    const fallbackChunks = [];
    let cur = [];
    for (const w of allWords) {
      cur.push(w.toUpperCase());
      const isEnd = /[.!?…]+['"”’)*_~]*$/.test(w) || cur.length >= 3;
      if (isEnd) {
        fallbackChunks.push(cur);
        cur = [];
      }
    }
    if (cur.length > 0) fallbackChunks.push(cur);

    let runningTime = 0;
    fallbackChunks.forEach((grp) => {
      const start = runningTime;
      const dur = grp.length * wordDur;
      const end = Math.min(voiceDuration, start + dur);
      runningTime = end;
      const text = grp.join(' ');
      events.push(`Dialogue: 0,${formatAssTime(start)},${formatAssTime(end)},Default,,0,0,0,,{\\an2\\pos(540,1060)\\fad(80,40)\\c${COLOR_YELLOW}}${text}`);
    });
  }

  // Subtle in-story CTA banner during the last 2.2 seconds while narrator finishes speaking (no standalone end card)
  const ctaStart = Math.max(0, voiceDuration - 2.20);
  const ctaEnd = totalDuration;
  events.push(
    `Dialogue: 0,${formatAssTime(ctaStart)},${formatAssTime(ctaEnd)},Default,,0,0,0,,` +
    `{\\an5\\pos(540,1460)\\fscx0\\fscy0\\t(0,220,\\fscx100\\fscy100)\\fad(120,80)\\b1\\fsize38\\c${COLOR_YELLOW}}Follow for daily Hollywood birthday stories! 🎬`
  );

  const assContent = `[Script Info]
ScriptType: v4.00+
PlayResX: 1080
PlayResY: 1920

[V4+ Styles]
Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding
Style: Default,Arial Black,70,&H0000E6FF,&H000000FF,&H00000000,&HB0000000,-1,0,0,0,100,100,1,0,1,6.5,3.5,2,50,50,0,1

[Events]
Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text
${events.join('\n')}
`;

  fs.writeFileSync(assPath, assContent, 'utf8');
}

// -------------------------------------------------------------
// Resolve Cutout and Character Role for Cameo Slide
// -------------------------------------------------------------
function resolveCutoutAndRole(post, safeName) {
  let cutoutPath = null;
  if (post.thematic_asset && post.thematic_asset.asset_cutout_path) {
    const direct = path.resolve(ROOT_DIR, post.thematic_asset.asset_cutout_path);
    if (fs.existsSync(direct)) cutoutPath = direct;
  }
  if (!cutoutPath) {
    const direct = path.join(ROOT_DIR, 'assets', 'thematic_assets', `${safeName}_character_cutout.png`);
    if (fs.existsSync(direct)) cutoutPath = direct;
  }
  if (!cutoutPath) {
    const themDir = path.join(ROOT_DIR, 'assets', 'thematic_assets');
    if (fs.existsSync(themDir)) {
      const files = fs.readdirSync(themDir);
      const nameFirst = safeName.split('_')[0].toLowerCase();
      const match = files.find(f => f.toLowerCase().includes(safeName.toLowerCase()) || f.toLowerCase().includes(nameFirst));
      if (match) cutoutPath = path.join(themDir, match);
    }
  }
  if (!cutoutPath) {
    const cutDir = path.join(ROOT_DIR, 'assets', 'cutouts');
    if (fs.existsSync(cutDir)) {
      const files = fs.readdirSync(cutDir);
      const nameFirst = safeName.split('_')[0].toLowerCase();
      const match = files.find(f => f.toLowerCase().includes(safeName.toLowerCase()) || f.toLowerCase().includes(nameFirst));
      if (match) cutoutPath = path.join(cutDir, match);
    }
  }

  let role = 'ICONIC ROLE';
  if (post.viral_teaser && post.viral_teaser.punchline_red) {
    const pr = post.viral_teaser.punchline_red;
    role = (Array.isArray(pr) ? pr.join(' ') : String(pr)).trim();
  } else if (post.teaserCard && post.teaserCard.punchline_red) {
    const pr = post.teaserCard.punchline_red;
    role = (Array.isArray(pr) ? pr.join(' ') : String(pr)).trim();
  } else if (post.thematic_asset && post.thematic_asset.drive_file_name) {
    const nameMatch = post.thematic_asset.drive_file_name.replace(/\.[^/.]+$/, '').split('_');
    const idx2 = nameMatch.indexOf('transparent');
    if (idx2 !== -1 && nameMatch.length > 5) {
      role = nameMatch.slice(4, -1).join(' ').toUpperCase();
    }
  }
  return { cutoutPath, role };
}

// -------------------------------------------------------------
// Resolve Original Celebrity Cutout for Starting Slide (Slide 0)
// -------------------------------------------------------------
function resolveCelebCutout(safeName, photo1Path) {
  const direct = path.join(ROOT_DIR, 'assets', 'cutouts', `${safeName}_cutout.png`);
  if (fs.existsSync(direct) && fs.statSync(direct).size > 1000) return direct;
  const cutDir = path.join(ROOT_DIR, 'assets', 'cutouts');
  if (fs.existsSync(cutDir)) {
    const files = fs.readdirSync(cutDir);
    const firstName = safeName.split('_')[0].toLowerCase();
    const match = files.find(f => f.toLowerCase().includes(firstName) && f.endsWith('_cutout.png') && !f.includes('character'));
    if (match) return path.join(cutDir, match);
  }
  if (photo1Path && fs.existsSync(photo1Path)) {
    const targetOut = path.join(ROOT_DIR, 'assets', 'cutouts', `${safeName}_cutout.png`);
    const pyScript = path.join(ROOT_DIR, 'scripts', 'remove_background.py');
    console.log(`    ✂️ Auto-generating cutout for ${safeName} via rembg...`);
    try {
      execSync(`uv run --with rembg --with onnxruntime --with pillow python "${pyScript}" "${photo1Path}" "${targetOut}"`, { stdio: 'pipe' });
      if (fs.existsSync(targetOut) && fs.statSync(targetOut).size > 1000) return targetOut;
    } catch (e) {
      try {
        execSync(`python3 "${pyScript}" "${photo1Path}" "${targetOut}"`, { stdio: 'pipe' });
        if (fs.existsSync(targetOut) && fs.statSync(targetOut).size > 1000) return targetOut;
      } catch (err2) {
        try {
          execSync(`python "${pyScript}" "${photo1Path}" "${targetOut}"`, { stdio: 'pipe' });
          if (fs.existsSync(targetOut) && fs.statSync(targetOut).size > 1000) return targetOut;
        } catch (err3) {}
      }
    }
  }
  return null;
}

// -------------------------------------------------------------
// Iconic 3D Red Vector Arrow Generator (Canonical Center Alignment)
// -------------------------------------------------------------
function buildCanonicalArrowSVG(scale = 1.05) {
  // Canonical arrow pointing RIGHT (0 deg) with razor-sharp tip exactly at (0, 0)
  const L = 220 * scale;          // total shaft length
  const headLen = 95 * scale;     // head length along pointing axis
  const headHalfW = 60 * scale;   // head half width (total 120px)
  const shaftHalfW = 24 * scale;  // shaft half width (total 48px)
  const barbRetract = 22 * scale; // hooked back barb past notch

  // Exact 7-vertex canonical path (Tip at 0, 0, shaft extending to negative X)
  const pathD = `M 0 0 ` +
    `L ${(-headLen).toFixed(1)} ${(-headHalfW).toFixed(1)} ` +
    `L ${(-headLen + barbRetract).toFixed(1)} ${(-shaftHalfW).toFixed(1)} ` +
    `L ${(-L).toFixed(1)} ${(-shaftHalfW).toFixed(1)} ` +
    `L ${(-L).toFixed(1)} ${(shaftHalfW).toFixed(1)} ` +
    `L ${(-headLen + barbRetract).toFixed(1)} ${(shaftHalfW).toFixed(1)} ` +
    `L ${(-headLen).toFixed(1)} ${(headHalfW).toFixed(1)} ` +
    `Z`;

  // Dynamically sized square canvas ensures tip at (cx, cy) rotates 360 deg without clipping
  const boxSize = Math.max(520, Math.ceil((scale * 500) / 20) * 20);
  const cx = boxSize / 2;
  const cy = boxSize / 2;

  // 3D Extrusion slices (stacked offsets for physical solid 3D depth)
  const depthSteps = 8;
  const stepOffset = 1.6;
  const bevelLayers = [];
  for (let i = depthSteps; i >= 1; i--) {
    const ox = (i * stepOffset).toFixed(1);
    const oy = (i * stepOffset).toFixed(1);
    const shade = i === depthSteps ? '#0a0a0a' : (i > 4 ? '#181818' : '#300a0a');
    bevelLayers.push(`<path d="${pathD}" transform="translate(${ox}, ${oy})" fill="${shade}" stroke="#0a0a0a" stroke-width="2" stroke-linejoin="round" />`);
  }

  const svg = `
    <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${boxSize} ${boxSize}" width="${boxSize}" height="${boxSize}">
      <defs>
        <filter id="arrow-depth-shadow" x="-40%" y="-40%" width="180%" height="180%">
          <feDropShadow dx="6" dy="14" stdDeviation="10" flood-color="rgba(0,0,0,0.65)" />
        </filter>
        <linearGradient id="arrow-face-grad" x1="0%" y1="0%" x2="100%" y2="100%">
          <stop offset="0%" stop-color="#ff3344" />
          <stop offset="60%" stop-color="#e60000" />
          <stop offset="100%" stop-color="#b80000" />
        </linearGradient>
      </defs>
      <g filter="url(#arrow-depth-shadow)">
        <g transform="translate(${cx}, ${cy})">
          <!-- 3D Extruded Block Base -->
          ${bevelLayers.join('\n          ')}
          <!-- Crisp Red Face with Dark Border -->
          <path d="${pathD}" fill="url(#arrow-face-grad)" stroke="#1a0000" stroke-width="3" stroke-linejoin="miter" stroke-miterlimit="5" />
          <!-- Inner Top-Edge Rim Highlight for 3D Specular Sheen -->
          <path d="M ${(-L).toFixed(1)} ${(-shaftHalfW + 2).toFixed(1)} L ${(-headLen + barbRetract).toFixed(1)} ${(-shaftHalfW + 2).toFixed(1)} L ${(-headLen + 4).toFixed(1)} ${(-headHalfW + 3).toFixed(1)} L 0 0" fill="none" stroke="rgba(255,255,255,0.45)" stroke-width="2" stroke-linecap="round" />
        </g>
      </g>
    </svg>
  `;

  return { svg, boxSize, cx, cy };
}

// -------------------------------------------------------------
// Render 4 Luxury Milestone Slide Cards via Puppeteer
// -------------------------------------------------------------
async function renderSlideCards(photos, cutoutPath, characterRole, safeName, celebCutoutPath) {
  console.log('    🎨 Rendering 4 high-end slide cards via Puppeteer...');
  const browser = await puppeteer.launch({
    headless: 'new',
    args: ['--no-sandbox', '--disable-setuid-sandbox', '--disable-dev-shm-usage']
  });

  const page = await browser.newPage();
  await page.setViewport({ width: 1080, height: 1920, deviceScaleFactor: 1 });

  let cleanCutoutB64 = null;
  let renderedCutoutPath = null;
  let renderedArrowPath = null;
  let arrowAnimConfig = null;

  let renderedCelebCutoutPath = null;
  let renderedCelebArrowPath = null;
  let celebArrowAnimConfig = null;

  // Process Starting Slide Celebrity Cutout (if available)
  if (celebCutoutPath && fs.existsSync(celebCutoutPath)) {
    console.log(`    🌟 Rendering celebrity cutout (proportional to 20% smaller frame) with white border & shadow for Slide 1...`);
    const celebCutoutW = 662;
    const celebCutoutH = 994;
    const celebRawB64 = fs.readFileSync(celebCutoutPath).toString('base64');
    await page.setViewport({ width: celebCutoutW, height: celebCutoutH });
    const celebOverlayHtml = `
      <!DOCTYPE html>
      <html>
      <head>
        <meta charset="utf-8">
        <style>
          body, html { width: ${celebCutoutW}px; height: ${celebCutoutH}px; margin: 0; padding: 0; background: transparent; overflow: hidden; }
          .celeb-stroke {
            position: absolute;
            left: 20px; bottom: 0px;
            width: ${celebCutoutW - 40}px; height: ${celebCutoutH}px;
            filter: url(#white-border-filter) drop-shadow(0 20px 45px rgba(0, 0, 0, 0.60)) drop-shadow(0 4px 15px rgba(0, 0, 0, 0.40));
          }
          .celeb-stroke img {
            width: 100%; height: 100%; object-fit: contain; object-position: center bottom; display: block;
          }
        </style>
      </head>
      <body>
        <svg width="0" height="0" style="position:absolute;">
          <filter id="white-border-filter" x="-20%" y="-20%" width="140%" height="140%">
            <feMorphology in="SourceAlpha" operator="dilate" radius="5" result="dilated"/>
            <feFlood flood-color="#ffffff" flood-opacity="1" result="white"/>
            <feComposite in="white" in2="dilated" operator="in" result="stroke"/>
            <feMerge>
              <feMergeNode in="stroke"/>
              <feMergeNode in="SourceGraphic"/>
            </feMerge>
          </filter>
        </svg>
        <div class="celeb-stroke">
          <img src="data:image/png;base64,${celebRawB64}" />
        </div>
      </body>
      </html>
    `;
    await page.setContent(celebOverlayHtml);
    renderedCelebCutoutPath = path.join(TEMP_DIR, `${safeName}_celeb_cutout_clean.png`);
    await page.screenshot({ path: renderedCelebCutoutPath, omitBackground: true });

    // Measure pixel contour for adaptive center-method arrow placement
    const celebMetrics = await page.evaluate((vw, vh) => {
      const img = document.querySelector('.celeb-stroke img');
      const rect = img.getBoundingClientRect();
      const canvas = document.createElement('canvas');
      canvas.width = vw; canvas.height = vh;
      const ctx = canvas.getContext('2d');
      ctx.drawImage(img, rect.left, rect.top, rect.width, rect.height);
      const data = ctx.getImageData(0, 0, canvas.width, canvas.height).data;
      let minX = canvas.width, maxX = 0, minY = canvas.height, maxY = 0;
      const rowMaxX = {}, rowMinX = {};
      for (let y = 0; y < canvas.height; y++) {
        for (let x = 0; x < canvas.width; x++) {
          if (data[(y * canvas.width + x) * 4 + 3] > 15) {
            if (x < minX) minX = x;
            if (x > maxX) maxX = x;
            if (y < minY) minY = y;
            if (y > maxY) maxY = y;
            if (rowMaxX[y] === undefined || x > rowMaxX[y]) rowMaxX[y] = x;
            if (rowMinX[y] === undefined || x < rowMinX[y]) rowMinX[y] = x;
          }
        }
      }
      return { minX, maxX, minY, maxY, rowMinX, rowMaxX };
    }, celebCutoutW, celebCutoutH);

    const celebCutoutLeft = Math.round((1080 - celebCutoutW) / 2); // 209px
    const celebCutoutTop = 358; // grounded inside 20% smaller card frame at Y=1352 (358 + 994 = 1352)

    const screenTop = celebCutoutTop + celebMetrics.minY;
    const screenH = (celebCutoutTop + celebMetrics.maxY) - screenTop;
    const headRelY = celebMetrics.minY + Math.round(0.18 * screenH);
    const headContourLeft = celebCutoutLeft + (celebMetrics.rowMinX[headRelY] || celebMetrics.minX);
    const headContourRight = celebCutoutLeft + (celebMetrics.rowMaxX[headRelY] || celebMetrics.maxX);
    const headTargetX = 540;
    const headTargetY = screenTop + Math.round(0.20 * screenH);

    // Center method trajectory (Attachment 1 blueprint):
    // P0: upper left of head pointing down-right towards face
    const p0_x = Math.max(240, headContourLeft - 40);
    const p0_y = screenTop + 30;
    let p0_angle = (Math.atan2(headTargetY - p0_y, headTargetX - p0_x) * 180) / Math.PI;
    if (p0_angle < 0) p0_angle += 360;

    // P1: overhead apex above crown
    const p1_x = 540;
    const p1_y = Math.max(140, screenTop - 120);
    const p1_angle = 90.0;

    // P2: upper right of head pointing down-left towards face
    const p2_x = Math.min(840, headContourRight + 40);
    const p2_y = screenTop + 30;
    let p2_angle = (Math.atan2(headTargetY - p2_y, headTargetX - p2_x) * 180) / Math.PI;
    if (p2_angle < 0) p2_angle += 360;

    const celebArrow = buildCanonicalArrowSVG(0.95);
    await page.setViewport({ width: celebArrow.boxSize, height: celebArrow.boxSize });
    await page.setContent(`<!DOCTYPE html><html><body style="margin:0; background:transparent; overflow:hidden;">${celebArrow.svg}</body></html>`);
    renderedCelebArrowPath = path.join(TEMP_DIR, `${safeName}_celeb_arrow_clean.png`);
    await page.screenshot({ path: renderedCelebArrowPath, omitBackground: true });

    celebArrowAnimConfig = {
      boxSize: celebArrow.boxSize,
      cx: celebArrow.cx,
      cy: celebArrow.cy,
      p0: { x: p0_x, y: p0_y, angle: p0_angle },
      p1: { x: p1_x, y: p1_y, angle: p1_angle },
      p2: { x: p2_x, y: p2_y, angle: p2_angle },
      nudgeAmp: 20,
      cutoutW: celebCutoutW,
      cutoutH: celebCutoutH,
      cutoutLeft: celebCutoutLeft,
      cutoutTop: celebCutoutTop
    };
    console.log(`    🎯 Center-Method 3D Arrow generated for Slide 1 (P0=[${p0_x},${p0_y}], P1=[${p1_x},${p1_y}], P2=[${p2_x},${p2_y}])`);
  }

  if (cutoutPath && fs.existsSync(cutoutPath)) {
    const rawB64 = fs.readFileSync(cutoutPath).toString('base64');
    cleanCutoutB64 = await page.evaluate(async (b64) => {
      return new Promise(resolve => {
        const img = new Image();
        img.onload = () => {
          const c = document.createElement('canvas');
          c.width = img.width; c.height = img.height;
          const ctx = c.getContext('2d');
          ctx.drawImage(img, 0, 0);
          const id = ctx.getImageData(0, 0, c.width, c.height);
          const d = id.data;
          for (let y = 0; y < c.height; y++) {
            for (let x = 0; x < c.width; x++) {
              const idx = (y * c.width + x) * 4;
              // 1. Clean trapped white studio background between legs
              if (y >= 680 && y <= 940 && x >= 360 && x <= 560) {
                if (d[idx + 3] > 0 && d[idx] > 215 && d[idx + 1] > 210 && d[idx + 2] > 205) {
                  d[idx + 3] = 0;
                }
              }
              // 2. Clean floor shadow (below shoe soles y > 950, and floor shadow patch right of foot x > 685)
              if (y > 950) {
                d[idx + 3] = 0;
              }
              if (y > 910 && x > 685) {
                d[idx + 3] = 0;
              }
              if (d[idx + 3] < 60) {
                d[idx + 3] = 0;
              }
            }
          }
          ctx.putImageData(id, 0, 0);
          let minX = c.width, minY = c.height, maxX = 0, maxY = 0, found = false;
          for (let y = 0; y < c.height; y++) {
            for (let x = 0; x < c.width; x++) {
              if (d[(y * c.width + x) * 4 + 3] > 15) {
                if (x < minX) minX = x;
                if (x > maxX) maxX = x;
                if (y < minY) minY = y;
                if (y > maxY) maxY = y;
                found = true;
              }
            }
          }
          if (!found) return resolve(b64);
          const cropW = maxX - minX + 1;
          const cropH = maxY - minY + 1;
          const outCanvas = document.createElement('canvas');
          outCanvas.width = cropW;
          outCanvas.height = cropH;
          outCanvas.getContext('2d').drawImage(c, minX, minY, cropW, cropH, 0, 0, cropW, cropH);
          resolve(outCanvas.toDataURL('image/png').replace(/^data:image\/png;base64,/, ''));
        };
        img.src = 'data:image/png;base64,' + b64;
      });
    }, rawB64);

    // Render standalone transparent cutout overlay with dynamic dimensions & metrics
    // Shifted right to 120px and up to cutoutBottom 300px to maintain exact overlap with 20% smaller frame
    const cutoutW = 580;
    const cutoutH = 840;
    const cutoutLeft = 120;
    const cutoutBottom = 300;
    const cutoutTop = 1920 - cutoutH - cutoutBottom; // 780 in 1080x1920 space

    await page.setViewport({ width: cutoutW, height: cutoutH });
    const cutoutOverlayHtml = `
      <!DOCTYPE html>
      <html>
      <head>
        <meta charset="utf-8">
        <style>
          body, html { width: ${cutoutW}px; height: ${cutoutH}px; margin: 0; padding: 0; background: transparent; overflow: hidden; }
          .cutout-stroke {
            position: absolute;
            left: 15px; bottom: 15px;
            width: ${cutoutW - 30}px; height: ${cutoutH - 30}px;
            filter: url(#white-border-filter) drop-shadow(0 20px 35px rgba(0, 0, 0, 0.85));
          }
          .cutout-stroke img {
            width: 100%; height: 100%; object-fit: contain; object-position: left bottom; display: block;
          }
        </style>
      </head>
      <body>
        <svg width="0" height="0" style="position:absolute;">
          <filter id="white-border-filter" x="-20%" y="-20%" width="140%" height="140%">
            <feMorphology in="SourceAlpha" operator="dilate" radius="4" result="dilated"/>
            <feFlood flood-color="#ffffff" flood-opacity="1" result="white"/>
            <feComposite in="white" in2="dilated" operator="in" result="stroke"/>
            <feMerge>
              <feMergeNode in="stroke"/>
              <feMergeNode in="SourceGraphic"/>
            </feMerge>
          </filter>
        </svg>
        <div class="cutout-stroke">
          <img src="data:image/png;base64,${cleanCutoutB64}" />
        </div>
      </body>
      </html>
    `;
    await page.setContent(cutoutOverlayHtml);
    renderedCutoutPath = path.join(TEMP_DIR, `${safeName}_cameo_cutout_clean.png`);
    await page.screenshot({ path: renderedCutoutPath, omitBackground: true });

    // Measure exact pixel contour and non-transparent boundary inside the rendered cutout
    const assetMetrics = await page.evaluate((vw, vh) => {
      const img = document.querySelector('.cutout-stroke img');
      const rect = img.getBoundingClientRect();
      const canvas = document.createElement('canvas');
      canvas.width = vw;
      canvas.height = vh;
      const ctx = canvas.getContext('2d');
      ctx.drawImage(img, rect.left, rect.top, rect.width, rect.height);
      const data = ctx.getImageData(0, 0, canvas.width, canvas.height).data;

      let minX = canvas.width, maxX = 0, minY = canvas.height, maxY = 0;
      const rowMaxX = {};
      for (let y = 0; y < canvas.height; y++) {
        for (let x = 0; x < canvas.width; x++) {
          if (data[(y * canvas.width + x) * 4 + 3] > 15) {
            if (x < minX) minX = x;
            if (x > maxX) maxX = x;
            if (y < minY) minY = y;
            if (y > maxY) maxY = y;
            if (rowMaxX[y] === undefined || x > rowMaxX[y]) rowMaxX[y] = x;
          }
        }
      }
      return { minX, maxX, minY, maxY, rowMaxX };
    }, cutoutW, cutoutH);

    // Compute exact on-screen coordinates in 1080x1920 video canvas
    const screenLeft = cutoutLeft + assetMetrics.minX;
    const screenRight = cutoutLeft + assetMetrics.maxX;
    const screenTop = cutoutTop + assetMetrics.minY;
    const screenBottom = cutoutTop + assetMetrics.maxY;
    const screenW = screenRight - screenLeft;
    const screenH = screenBottom - screenTop;

    // Baseline reference: Frank Reynolds at 580x840 gives screenW=539, screenH=701
    const BASE_W = 539;
    const BASE_H = 701;
    const scaleRatio = Math.max(0.7, screenW / BASE_W);

    // Dynamic Adaptive Arrow Trajectory Points:
    // P0: Start of arc / Blink position (above and to the right of head)
    const p0_y = screenTop - Math.round(53 * (screenH / BASE_H));
    const headRelY = assetMetrics.minY + Math.round(0.12 * screenH);
    const headContourX = cutoutLeft + (assetMetrics.rowMaxX[headRelY] || assetMetrics.maxX);
    const p0_x = headContourX + Math.round(216 * scaleRatio);
    const headTargetX = screenLeft + 0.55 * screenW;
    const headTargetY = screenTop + 0.12 * screenH;
    let p0_angle = (Math.atan2(headTargetY - p0_y, headTargetX - p0_x) * 180) / Math.PI;
    if (p0_angle < 0) p0_angle += 360;

    // P1: Apex of outer curved arc (maintains safe clearance beyond the rightmost pixel)
    const p1_y = screenTop + Math.round(0.181 * screenH);
    const p1_x = screenRight + Math.round(101 * scaleRatio);
    const torsoTargetX = screenLeft + 0.50 * screenW;
    const torsoTargetY = screenTop + 0.35 * screenH;
    let p1_angle = (Math.atan2(torsoTargetY - p1_y, torsoTargetX - p1_x) * 180) / Math.PI;
    if (p1_angle < 0) p1_angle += 360;

    // P2: Settled resting position (maintains exact clearance from body contour)
    const p2_y = screenTop + Math.round(0.438 * screenH);
    const bodyRelY = assetMetrics.minY + Math.round(0.438 * screenH);
    const bodyContourX = cutoutLeft + (assetMetrics.rowMaxX[bodyRelY] || assetMetrics.maxX);
    const p2_x = bodyContourX + Math.round(152 * scaleRatio);
    let p2_angle = (Math.atan2(torsoTargetY - p2_y, torsoTargetX - p2_x) * 180) / Math.PI;
    if (p2_angle < 0) p2_angle += 360;

    // Arrow scale adapts proportionally with asset size
    const arrowScale = 1.05 * Math.max(0.85, Math.min(1.4, scaleRatio));
    const arrow = buildCanonicalArrowSVG(arrowScale);
    await page.setViewport({ width: arrow.boxSize, height: arrow.boxSize });
    await page.setContent(`<!DOCTYPE html><html><body style="margin:0; background:transparent; overflow:hidden;">${arrow.svg}</body></html>`);
    renderedArrowPath = path.join(TEMP_DIR, `${safeName}_arrow_clean.png`);
    await page.screenshot({ path: renderedArrowPath, omitBackground: true });
    console.log(`    🎯 Adaptive 3D Arrow generated: ${arrow.boxSize}x${arrow.boxSize} (scale: ${arrowScale.toFixed(2)})`);
    console.log(`    📏 Asset metrics: ${screenW}x${screenH} at [${screenLeft}, ${screenTop}]. Arrow clearance: P0=${p0_x - headContourX}px, P1=${p1_x - screenRight}px, P2=${p2_x - bodyContourX}px`);

    arrowAnimConfig = {
      boxSize: arrow.boxSize,
      cx: arrow.cx,
      cy: arrow.cy,
      p0: { x: p0_x, y: p0_y, angle: p0_angle },
      p1: { x: p1_x, y: p1_y, angle: p1_angle },
      p2: { x: p2_x, y: p2_y, angle: p2_angle },
      nudgeAmp: Math.round(20 * scaleRatio),
      cutoutW,
      cutoutH,
      cutoutLeft,
      cutoutTop
    };
  }

  // Reset viewport to 1080x1920 for base slide cards
  await page.setViewport({ width: 1080, height: 1920, deviceScaleFactor: 1 });
  const photoB64s = photos.map(p => fs.readFileSync(p).toString('base64'));

  const slidePaths = [];

  for (let i = 0; i < 4; i++) {
    const photoB64 = photoB64s[i % photoB64s.length];
    const isCreamCard = (i === 0 && celebCutoutPath);
    const html = `
      <!DOCTYPE html>
      <html>
      <head>
        <meta charset="utf-8">
        <style>
          * { box-sizing: border-box; margin: 0; padding: 0; }
          body, html {
            width: 1080px;
            height: 1920px;
            overflow: hidden;
            background: #08080c;
            font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Helvetica, Arial, sans-serif;
          }

          /* Ambient Background */
          ${isCreamCard ? `
          .bg-layer {
            position: absolute;
            top: -40px; left: -40px;
            width: 1160px; height: 2000px;
            background: radial-gradient(circle at 50% 40%, #EDE6D8 0%, #D4C7B2 45%, #7C715F 80%, #302A22 100%);
            filter: blur(42px) brightness(0.68) saturate(1.2);
            transform: scale(1.10);
          }
          ` : `
          .bg-layer {
            position: absolute;
            top: -40px; left: -40px;
            width: 1160px; height: 2000px;
            background-image: url('data:image/jpeg;base64,${photoB64}');
            background-size: cover;
            background-position: center 25%;
            filter: blur(42px) brightness(0.70) saturate(1.35);
            transform: scale(1.10);
          }
          `}

          /* Smooth Subtle Vignette Overlay for Depth & Text Readability */
          .vignette-overlay {
            position: absolute;
            top: 0; left: 0;
            width: 1080px; height: 1920px;
            background: radial-gradient(circle at 50% 50%, rgba(0,0,0,0.06) 30%, rgba(0,0,0,0.50) 100%),
                        linear-gradient(180deg, rgba(0,0,0,0.65) 0%, rgba(0,0,0,0) 18%, rgba(0,0,0,0) 75%, rgba(0,0,0,0.75) 100%);
          }

          /* Central Golden Card Frame with Luxury Cream or Photo Backdrop (20% reduced size) */
          .card-container {
            position: absolute;
            top: 200px;
            left: 152px;
            width: 776px;
            height: 1152px;
            border-radius: 28px;
            border: 3.5px solid rgba(212, 175, 55, 0.92);
            box-shadow: 0 40px 90px rgba(0, 0, 0, 0.75), 0 0 50px rgba(212, 175, 55, 0.28), inset 0 0 40px rgba(0, 0, 0, 0.25);
            overflow: hidden;
            background: ${isCreamCard ? 'radial-gradient(circle at 50% 35%, #FFFDF9 0%, #FAF5EA 50%, #ECE4D0 85%, #DFD5BE 100%)' : '#111'};
          }

          ${isCreamCard ? `
          .studio-spotlight {
            position: absolute;
            top: 0; left: 0; right: 0; bottom: 0;
            background: radial-gradient(ellipse at 50% 28%, rgba(255,255,255,0.75) 0%, rgba(255,255,255,0) 65%);
            pointer-events: none;
          }
          ` : `
          .card-photo {
            width: 100%;
            height: 100%;
            object-fit: cover;
            object-position: center 20%;
            display: block;
          }
          `}

          .card-sheen {
            position: absolute;
            top: 0; left: 0; right: 0; bottom: 0;
            border-radius: 28px;
            box-shadow: inset 0 0 32px rgba(212, 175, 55, 0.30);
            pointer-events: none;
          }
        </style>
      </head>
      <body>
        <!-- Background -->
        <div class="bg-layer"></div>
        <div class="vignette-overlay"></div>

        <!-- Central Card Frame -->
        <div class="card-container">
          ${isCreamCard ? '<div class="studio-spotlight"></div>' : `<img class="card-photo" src="data:image/jpeg;base64,${photoB64}" />`}
          <div class="card-sheen"></div>
        </div>
      </body>
      </html>
    `;

    await page.setContent(html);
    const dest = path.join(TEMP_DIR, `${safeName}_slide_${i + 1}.png`);
    await page.screenshot({ path: dest });
    slidePaths.push(dest);
    console.log(`    📸 Slide ${i + 1} generated -> ${dest}`);
  }

  await browser.close();
  return {
    slidePaths,
    renderedCutoutPath,
    renderedArrowPath,
    arrowAnimConfig,
    renderedCelebCutoutPath,
    renderedCelebArrowPath,
    celebArrowAnimConfig
  };
}

/**
 * Main Reel Builder: Generates the Full High-End Vertical Video Reel
 */
async function buildReel(post, index = 1) {
  const celebName = post.celebrity_name || `Celebrity_${index}`;
  const safeName = celebName.replace(/[^a-zA-Z0-9]/g, '_');
  console.log(`\n======================================================`);
  console.log(`🎬 CREATING VERTICAL REEL: ${celebName}`);
  console.log(`======================================================`);

  const rawComment = post.reel_script || post.comment || post.caption || '';
  const narration = cleanMarkdown(rawComment);

  const voicePath = path.join(TEMP_DIR, `${safeName}_voice.mp3`);
  const finalVideoPath = path.join(REELS_DIR, `${safeName}_Reel.mp4`);

  // 1. Ensure Watermark Logo (visible throughout entire Short; no standalone outro card)
  const watermarkLogoPath = await ensureWatermarkLogo();

  // 2. Synthesize Narration Voiceover with Smart Gender Detection
  const gender = detectGender(post);
  const { duration: voiceDuration, boundaries } = await generateVoiceover(narration, gender, voicePath);

  // 3. Exact Timing Synchronization:
  // Exactly 4 Slides for the 4 Celebrity Photos:
  const slideshowContentDuration = voiceDuration + 0.15;
  const numEraSlides = 4;
  const eraSlideDuration = slideshowContentDuration / numEraSlides;
  let framesPerSlide = Math.round(eraSlideDuration * 25);

  // Zero standalone outro screen: cut immediately after final story beat for seamless re-watch loop
  const OUTRO_DURATION = 0;
  const outroStartTime = slideshowContentDuration;
  const totalDuration = slideshowContentDuration;

  console.log(`    ⏱️ Timing Sync:`);
  console.log(`       - 4 Milestone Slides x ${eraSlideDuration.toFixed(2)}s (${framesPerSlide} frames) = ${slideshowContentDuration.toFixed(2)}s`);
  console.log(`       - Slideshow Ends at: ${slideshowContentDuration.toFixed(2)}s (Narration: ${voiceDuration.toFixed(2)}s)`);
  console.log(`       - Outro Duration: ${OUTRO_DURATION.toFixed(2)}s`);
  console.log(`       - Total Reel Duration: ${totalDuration.toFixed(2)}s`);

  // 4. Subtitles (Locked vertical baseline at Y=1060)
  const localAssPath = path.join(TEMP_DIR, 'current_subs.ass');
  let hookCandidate = '';
  if (post.viral_teaser) {
    const vt = post.viral_teaser;
    const punch = vt.punchline_red || vt.redLines || [];
    const punchStr = (Array.isArray(punch) ? punch.join(' ') : String(punch || '')).trim();
    hookCandidate = `${vt.line1 || ''} ${vt.line2 || ''} ${punchStr}`.replace(/\s+/g, ' ').trim();
  } else if (post.teaserCard) {
    const tc = post.teaserCard;
    const punch = tc.punchline_red || tc.redLines || [];
    const punchStr = (Array.isArray(punch) ? punch.join(' ') : String(punch || '')).trim();
    hookCandidate = `${tc.line1 || ''} ${tc.line2 || ''} ${punchStr}`.replace(/\s+/g, ' ').trim();
  } else if (post.reel_hook) {
    hookCandidate = post.reel_hook;
  } else {
    hookCandidate = narration.split(/[.!?]/)[0] || '';
  }
  createSubtitlesAss(boundaries, rawComment, narration, voiceDuration, outroStartTime, totalDuration, localAssPath, hookCandidate, post.animated_captions || []);

  // 5. Collect 4 Era Photos
  const rawUrls = post.photo_urls || [];
  const localEraImages = [];

  for (let i = 0; i < Math.min(4, rawUrls.length); i++) {
    const imgDest = path.join(TEMP_DIR, `${safeName}_photo_${i + 1}.jpg`);
    try {
      if (!fs.existsSync(imgDest) || fs.statSync(imgDest).size < 1000) {
        console.log(`    📥 Downloading fresh photo ${i + 1}...`);
        const rawDest = path.join(TEMP_DIR, `${safeName}_raw_${i + 1}`);
        await downloadFile(rawUrls[i], rawDest);
        try {
          execSync(`ffmpeg -y -v error -i "${rawDest}" -vframes 1 -q:v 2 "${imgDest}"`);
          try { fs.unlinkSync(rawDest); } catch (e) { }
        } catch (convErr) {
          fs.renameSync(rawDest, imgDest);
        }
      }
      localEraImages.push(imgDest);
    } catch (e) {
      console.warn(`    [!] Could not download photo ${i + 1}: ${e.message}`);
    }
  }
  if (localEraImages.length === 0) {
    throw new Error(`No era images available to create reel for ${celebName}`);
  }
  console.log(`    📸 Collected ${localEraImages.length} era photos for slideshow.`);

  // 6. Resolve Cutout and Role for Cameo Slide + Celebrity Cutout for Starting Slide
  const { cutoutPath, role } = resolveCutoutAndRole(post, safeName);
  const celebCutoutPath = resolveCelebCutout(safeName, localEraImages[0]);
  if (celebCutoutPath) {
    console.log(`    🌟 Using celebrity cutout for starting slide: ${path.basename(celebCutoutPath)}`);
  }
  if (cutoutPath) {
    console.log(`    👑 Using character cutout: ${path.basename(cutoutPath)} (Role: ${role})`);
  } else {
    console.log(`    ℹ️ No character cutout found for ${celebName}; rendering classic slide cards.`);
  }

  // 7. Render 4 Milestone Slide Cards with Puppeteer
  const {
    slidePaths: slideCardPaths,
    renderedCutoutPath,
    renderedArrowPath,
    arrowAnimConfig,
    renderedCelebCutoutPath,
    renderedCelebArrowPath,
    celebArrowAnimConfig
  } = await renderSlideCards(localEraImages, cutoutPath, role, safeName, celebCutoutPath);

  // 8. Compose Slide Inputs with Ken Burns Motion, Animated Cameo & Smooth Transitions
  const D_trans = 0.40; // 0.40s visual crossfade transition overlap between consecutive slides
  const slideInDur = eraSlideDuration + D_trans;
  framesPerSlide = Math.round(slideInDur * 25);

  const inputs = [];
  let filterComplex = '';

  for (let k = 0; k < numEraSlides; k++) {
    inputs.push(['-loop', '1', '-t', slideInDur.toFixed(2), '-i', slideCardPaths[k]]);
  }

  let celebCutoutInputIdx = -1;
  let celebArrowInputIdx = -1;
  if (renderedCelebCutoutPath && renderedCelebArrowPath) {
    celebCutoutInputIdx = inputs.length;
    inputs.push(['-loop', '1', '-t', slideInDur.toFixed(2), '-i', renderedCelebCutoutPath]);
    celebArrowInputIdx = inputs.length;
    inputs.push(['-loop', '1', '-t', slideInDur.toFixed(2), '-i', renderedCelebArrowPath]);
  }

  let cutoutInputIdx = -1;
  let arrowInputIdx = -1;
  if (renderedCutoutPath && renderedArrowPath) {
    cutoutInputIdx = inputs.length;
    inputs.push(['-loop', '1', '-t', slideInDur.toFixed(2), '-i', renderedCutoutPath]);
    arrowInputIdx = inputs.length;
    inputs.push(['-loop', '1', '-t', slideInDur.toFixed(2), '-i', renderedArrowPath]);
  }

  for (let k = 0; k < numEraSlides; k++) {
    if (k === 0 && celebCutoutInputIdx !== -1 && celebArrowInputIdx !== -1) {
      // Slide 0: Starting slide with Cream Background, Centered Celebrity Cutout with entrance & exit transitions, Center-Method Arrow, and Synced Pop SFX!
      const cfg = celebArrowAnimConfig;
      const cx = cfg.cx;
      const cy = cfg.cy;
      const p0 = cfg.p0;
      const p1 = cfg.p1;
      const p2 = cfg.p2;
      const nudgeAmp = cfg.nudgeAmp;
      const radP2 = (p2.angle * Math.PI) / 180;
      const nudgeX = (nudgeAmp * Math.cos(radP2)).toFixed(2);
      const nudgeY = (nudgeAmp * Math.sin(radP2)).toFixed(2);

      const tInStart = 0.45;
      const tInEnd = 0.90;
      const tOutStart = (eraSlideDuration - 0.65).toFixed(2);
      const tOutEnd = (eraSlideDuration - 0.05).toFixed(2);
      const slideRise = 180;
      const cutoutSettledY = cfg.cutoutTop;

      const uIn = `min(1,max(0,(t-${tInStart})/0.45))`;
      const easeIn = `(1-pow(1-${uIn},3))`;
      const uOut = `min(1,max(0,(t-${tOutStart})/0.60))`;
      const easeOut = `pow(${uOut},3)`;

      const cutoutYExpr = `if(lt(t,${tInStart}), ${cutoutSettledY + slideRise}, if(lt(t,${tInEnd}), ${cutoutSettledY} + ${slideRise}*(1-${easeIn}), if(lt(t,${tOutStart}), ${cutoutSettledY}, ${cutoutSettledY} + ${slideRise}*${easeOut})))`;

      // Arrow Center-Method Trajectory:
      const tArcStart = 1.35;
      const tArcDur = 1.20;
      const tArcEnd = 2.55;

      const uArc = `min(1,max(0,(t-${tArcStart})/${tArcDur}))`;
      const sArc = `(3*pow(${uArc},2)-2*pow(${uArc},3))`;
      const b0 = `pow(1-${sArc},2)`;
      const b1 = `2*(1-${sArc})*${sArc}`;
      const b2 = `pow(${sArc},2)`;

      const angleArcDeg = `(${b0}*${p0.angle} + ${b1}*${p1.angle} + ${b2}*${p2.angle})`;
      const rotExpr = `if(lt(t,${tArcStart}), ${p0.angle}*PI/180, if(lt(t,${tArcEnd}), (${angleArcDeg})*PI/180, ${p2.angle}*PI/180))`;

      const tipXArc = `(${b0}*${p0.x} + ${b1}*${p1.x} + ${b2}*${p2.x})`;
      const tipYArc = `(${b0}*${p0.y} + ${b1}*${p1.y} + ${b2}*${p2.y})`;

      const pulseExpr = `pow(max(0,sin(3.14159*mod(t-${tArcEnd},0.65)/0.65)),2)`;
      const tipXSettled = `(${p2.x} + (${nudgeX})*${pulseExpr})`;
      const tipYSettled = `(${p2.y} + (${nudgeY})*${pulseExpr})`;

      const arrowXExpr = `if(lt(t,${tArcStart}), ${p0.x - cx}, if(lt(t,${tArcEnd}), ${tipXArc} - ${cx}, ${tipXSettled} - ${cx}))`;
      const arrowYExpr = `if(lt(t,${tArcStart}), ${p0.y - cy}, if(lt(t,${tArcEnd}), ${tipYArc} - ${cy}, ${tipYSettled} - ${cy}))`;

      const arrowEnableExpr = `gte(t,0.95)*(if(lt(t,1.35),lt(mod(t-0.95,0.16),0.09),lt(t,${tOutEnd})))`;

      filterComplex +=
        `[${k}:v]zoompan=z='min(zoom+0.00040,1.07)':x='iw/2-(iw/zoom/2)':y='ih/2-(ih/zoom/2)':d=${framesPerSlide}:s=1080x1920:fps=25,setsar=1[base_zoom0];` +
        `[${celebCutoutInputIdx}:v]format=yuva420p,fade=t=in:st=${tInStart}:d=0.35:alpha=1,fade=t=out:st=${tOutStart}:d=0.55:alpha=1[celeb_fade];` +
        `[${celebArrowInputIdx}:v]rotate=a='${rotExpr}':ow=${cfg.boxSize}:oh=${cfg.boxSize}:c=none,format=yuva420p,fade=t=out:st=${tOutStart}:d=0.55:alpha=1[celeb_arrow_rot];` +
        `[base_zoom0][celeb_fade]overlay=x=${cfg.cutoutLeft}:y='${cutoutYExpr}':enable='between(t,${tInStart},${tOutEnd})'[with_celeb];` +
        `[with_celeb][celeb_arrow_rot]overlay=x='${arrowXExpr}':y='${arrowYExpr}':enable='${arrowEnableExpr}',setsar=1[slide${k}];`;
    } else if (k === 1) {
      filterComplex += `[${k}:v]zoompan=z='max(1.07-0.00040*on,1.0)':x='iw/2-(iw/zoom/2)':y='ih/2-(ih/zoom/2)':d=${framesPerSlide}:s=1080x1920:fps=25,setsar=1[slide${k}];`;
    } else if (k === 2 && cutoutInputIdx !== -1 && arrowInputIdx !== -1) {
      // Slide 2 is the Cameo Slide:
      // Base zoompan + Cameo slide-in from left + Iconic 3D Red Arrow (blinking -> curved orbital sweep with dynamic rotation -> settled rhythmic nudge)
      const cfg = arrowAnimConfig || {
        boxSize: 520,
        cx: 260,
        cy: 260,
        p0: { x: 550, y: 1080, angle: 135 },
        p1: { x: 680, y: 1260, angle: 165 },
        p2: { x: 520, y: 1440, angle: 205 },
        nudgeAmp: 20
      };

      const cx = cfg.cx;
      const cy = cfg.cy;
      const p0 = cfg.p0;
      const p1 = cfg.p1;
      const p2 = cfg.p2;
      const nudgeAmp = cfg.nudgeAmp;
      const radP2 = (p2.angle * Math.PI) / 180;
      const nudgeX = (nudgeAmp * Math.cos(radP2)).toFixed(2);
      const nudgeY = (nudgeAmp * Math.sin(radP2)).toFixed(2);

      // Smooth normalized cubic easing parameter s in [0, 1] for t in [0.85s, 2.20s] (duration 1.35s)
      const uExpr = `min(1,max(0,(t-0.85)/1.35))`;
      const sExpr = `(3*pow(${uExpr},2)-2*pow(${uExpr},3))`;
      const b0 = `pow(1-${sExpr},2)`;
      const b1 = `2*(1-${sExpr})*${sExpr}`;
      const b2 = `pow(${sExpr},2)`;

      // Dynamic rotation angle (degrees along arc, converted to radians for FFmpeg rotate filter)
      const angleArcDeg = `(${b0}*${p0.angle} + ${b1}*${p1.angle} + ${b2}*${p2.angle})`;
      const rotExpr = `if(lt(t,0.85), ${p0.angle}*PI/180, if(lt(t,2.20), (${angleArcDeg})*PI/180, ${p2.angle}*PI/180))`;

      // Bézier trajectory for arrow tip
      const tipXArc = `(${b0}*${p0.x} + ${b1}*${p1.x} + ${b2}*${p2.x})`;
      const tipYArc = `(${b0}*${p0.y} + ${b1}*${p1.y} + ${b2}*${p2.y})`;

      // Settled rhythmic pulse nudge along pointing axis
      const pulseExpr = `pow(max(0,sin(3.14159*mod(t-2.20,0.65)/0.65)),2)`;
      const tipXSettled = `(${p2.x} + (${nudgeX})*${pulseExpr})`;
      const tipYSettled = `(${p2.y} + (${nudgeY})*${pulseExpr})`;

      // Overlay coordinates in video space (Tip - (cx, cy))
      const xExpr = `if(lt(t,0.85), ${p0.x - cx}, if(lt(t,2.20), ${tipXArc} - ${cx}, ${tipXSettled} - ${cx}))`;
      const yExpr = `if(lt(t,0.85), ${p0.y - cy}, if(lt(t,2.20), ${tipYArc} - ${cy}, ${tipYSettled} - ${cy}))`;

      // Dynamic slide-in & slide-out transitions matching actual asset container dimensions
      const slideStartX = -(cfg.cutoutW || 580);
      const slideEndX = cfg.cutoutLeft !== undefined ? cfg.cutoutLeft : 25;
      const cutoutPosY = cfg.cutoutTop !== undefined ? cfg.cutoutTop : 1010;

      const tOutStart = (eraSlideDuration - 0.65).toFixed(2);
      const tOutEnd = (eraSlideDuration - 0.05).toFixed(2);

      // Entrance: 0s to 0.45s (cubic ease-out slide in from left)
      // Exit: tOutStart to tOutEnd (cubic ease-in slide back to left + fade out)
      const uIn = `min(1,max(0,t/0.45))`;
      const easeIn = `(1-pow(1-${uIn},3))`;
      const uExit = `min(1,max(0,(t-${tOutStart})/0.60))`;
      const easeExit = `pow(${uExit},3)`;

      const slideDist = Math.abs(slideStartX) + slideEndX;
      const cutoutXExpr = `if(lt(t,0.45), ${slideStartX} + (${slideDist})*${easeIn}, if(lt(t,${tOutStart}), ${slideEndX}, ${slideEndX} - (${slideDist})*${easeExit}))`;

      // Visibility: Arrow blinks 3x between 0.45s and 0.85s, then stays visible until tOutEnd.
      const arrowEnableExpr = `gte(t,0.45)*(if(lt(t,0.85),lt(mod(t-0.45,0.16),0.09),lt(t,${tOutEnd})))`;

      filterComplex +=
        `[${k}:v]zoompan=z='min(zoom+0.00040,1.07)':x='iw/2-(iw/zoom/2)':y='ih/2-(ih/zoom/2)':d=${framesPerSlide}:s=1080x1920:fps=25,setsar=1[base_zoom2];` +
        `[${cutoutInputIdx}:v]format=yuva420p,fade=t=out:st=${tOutStart}:d=0.55:alpha=1[cameo_fade];` +
        `[${arrowInputIdx}:v]rotate=a='${rotExpr}':ow=${cfg.boxSize}:oh=${cfg.boxSize}:c=none,format=yuva420p,fade=t=out:st=${tOutStart}:d=0.55:alpha=1[rot_arrow_fade];` +
        `[base_zoom2][cameo_fade]overlay=x='${cutoutXExpr}':y='${cutoutPosY}':enable='between(t,0,${tOutEnd})'[with_cameo];` +
        `[with_cameo][rot_arrow_fade]overlay=x='${xExpr}':y='${yExpr}':enable='${arrowEnableExpr}',setsar=1[slide${k}];`;
    } else {
      filterComplex += `[${k}:v]zoompan=z='min(zoom+0.00040,1.07)':x='iw/2-(iw/zoom/2)':y='ih/2-(ih/zoom/2)':d=${framesPerSlide}:s=1080x1920:fps=25,setsar=1[slide${k}];`;
    }
  }

  // Black lead-in input for the opening entrance transition (no standalone outro card)
  const blackIntroIdx = inputs.length;
  inputs.push(['-f', 'lavfi', '-t', D_trans.toFixed(2), '-i', 'color=c=black:s=1080x1920:r=25']);

  let watermarkIdx = -1;
  if (watermarkLogoPath && fs.existsSync(watermarkLogoPath)) {
    watermarkIdx = inputs.length;
    inputs.push(['-loop', '1', '-t', totalDuration.toFixed(2), '-i', watermarkLogoPath]);
  }

  // Visual Transitions across the 4 story slides using xfade (ends cleanly on slide3 for seamless loop)
  const off1 = eraSlideDuration.toFixed(2);
  const off2 = (eraSlideDuration * 2).toFixed(2);
  const off3 = (eraSlideDuration * 3).toFixed(2);

  filterComplex +=
    `[${blackIntroIdx}:v][slide0]xfade=transition=circleopen:duration=${D_trans}:offset=0[x0];` +
    `[x0][slide1]xfade=transition=smoothleft:duration=${D_trans}:offset=${off1}[x1];` +
    `[x1][slide2]xfade=transition=smoothleft:duration=${D_trans}:offset=${off2}[x2];` +
    `[x2][slide3]xfade=transition=smoothleft:duration=${D_trans}:offset=${off3},setsar=1[vbase];`;

  const escapedAss = localAssPath.replace(/\\/g, '/').replace(/:/g, '\\:');
  if (watermarkIdx !== -1) {
    filterComplex += `[vbase]ass='${escapedAss}'[v_subs];` +
      `[${watermarkIdx}:v]scale=120:120,setsar=1[wm];` +
      `[v_subs][wm]overlay=W-w-50:75[vout];`;
  } else {
    filterComplex += `[vbase]ass='${escapedAss}'[vout];`;
  }

  // Dynamically select background music track for this reel
  const selectedBgmPath = selectBgmForReel(index);
  const bgmFileName = path.basename(selectedBgmPath);
  console.log(`    🎵 Background Music: ${bgmFileName} (Reel #${index})`);

  // Audio Inputs: Voiceover + Selected BGM + Procedural SFX Tracks
  const voiceInputIndex = inputs.length;
  inputs.push(['-i', voicePath]);
  const bgmInputIndex = inputs.length;
  inputs.push(['-stream_loop', '-1', '-i', selectedBgmPath]);

  const AUDIO_DIR = path.join(ROOT_DIR, 'assets', 'audio');
  const sfxHookScratchPath = path.join(AUDIO_DIR, 'sfx_hook_scratch.wav');
  const sfxWhooshPath = path.join(AUDIO_DIR, 'sfx_whoosh.wav');
  const sfxCameoPopPath = path.join(AUDIO_DIR, 'sfx_cameo_pop_ding.wav');
  const sfxChimePath = path.join(AUDIO_DIR, 'winner_chime.mp3');

  const sfxHookIdx = inputs.length;
  inputs.push(['-i', sfxHookScratchPath]);
  const sfxWhooshIdx = inputs.length;
  inputs.push(['-i', sfxWhooshPath]);
  const sfxCameoPopIdx = inputs.length;
  inputs.push(['-i', sfxCameoPopPath]);

  // SFX Timing Offsets: Synced to Every Image Transition & Event
  const t_hook_ms = 0;
  const t_celeb_ms = 450;
  const t_trans1_ms = Math.round(eraSlideDuration * 1000);
  const t_trans2_ms = Math.round(eraSlideDuration * 2 * 1000);
  const t_cameo_ms = Math.round((eraSlideDuration * 2 + 0.45) * 1000);
  const t_trans3_ms = Math.round(eraSlideDuration * 3 * 1000);

  console.log(`    🔊 SFX Design: Scratch at 0.0s | Celeb Pop at ${(t_celeb_ms / 1000).toFixed(2)}s | Whoosh 1 at ${(t_trans1_ms / 1000).toFixed(2)}s | Whoosh 2 at ${(t_trans2_ms / 1000).toFixed(2)}s | Cameo Pop at ${(t_cameo_ms / 1000).toFixed(2)}s | Whoosh 3 at ${(t_trans3_ms / 1000).toFixed(2)}s`);

  // Audio Filters:
  // - Voiceover boosted: volume=1.30 (commanding, crystal-clear, steady presence)
  // - BGM: volume=0.14 (soft acoustic background bed)
  // - Transition Whoosh SFX set to 30%: volume=0.30
  // - Other SFX decreased by 20%: volume=0.46-0.50 (subtle, crisp accents)
  // - amix: normalize=0:dropout_transition=0 (prevents volume dip in beginning/middle and sudden jump at end)
  // - alimiter: prevents digital clipping peaks across all combined tracks
  // - Ultra-short 0.12s fade out at video end to preserve seamless loop
  const fadeOutStart = Math.max(0, totalDuration - 0.12).toFixed(2);
  filterComplex +=
    `[${voiceInputIndex}:a]volume=1.30,apad=pad_dur=0.5[v_boosted];` +
    `[${bgmInputIndex}:a]volume=0.14[b_gentle];` +
    `[${sfxWhooshIdx}:a]asplit=3[w1][w2][w3];` +
    `[${sfxCameoPopIdx}:a]asplit=2[pop_celeb_raw][pop_cameo_raw];` +
    `[${sfxHookIdx}:a]adelay=${t_hook_ms}|${t_hook_ms},volume=0.46[sfx_hook];` +
    `[pop_celeb_raw]adelay=${t_celeb_ms}|${t_celeb_ms},volume=0.50[sfx_celeb];` +
    `[w1]adelay=${t_trans1_ms}|${t_trans1_ms},volume=0.30[sfx_w1];` +
    `[w2]adelay=${t_trans2_ms}|${t_trans2_ms},volume=0.30[sfx_w2];` +
    `[pop_cameo_raw]adelay=${t_cameo_ms}|${t_cameo_ms},volume=0.50[sfx_cameo];` +
    `[w3]adelay=${t_trans3_ms}|${t_trans3_ms},volume=0.30[sfx_w3];` +
    `[v_boosted][b_gentle][sfx_hook][sfx_celeb][sfx_w1][sfx_w2][sfx_cameo][sfx_w3]amix=inputs=8:duration=first:dropout_transition=0:normalize=0[amixed];` +
    `[amixed]alimiter=limit=0.95:attack=5:release=50,afade=t=out:st=${fadeOutStart}:d=0.12[aout]`;

  const flatInputs = inputs.flat();
  const ffmpegArgs = [
    '-y', '-loglevel', 'warning',
    ...flatInputs,
    '-filter_complex', filterComplex,
    '-map', '[vout]',
    '-map', '[aout]',
    '-t', totalDuration.toFixed(2),
    '-c:v', 'libx264',
    '-preset', 'fast',
    '-crf', '21',
    '-pix_fmt', 'yuv420p',
    '-c:a', 'aac',
    '-b:a', '192k',
    '-movflags', '+faststart',
    finalVideoPath
  ];

  console.log(`    ⚡ Encoding vertical reel with FFmpeg...`);
  const res = spawnSync('ffmpeg', ffmpegArgs, { stdio: 'pipe', maxBuffer: 100 * 1024 * 1024 });
  if (res.status !== 0) {
    const errText = res.stderr ? res.stderr.toString() : (res.error ? res.error.message : 'Unknown ffmpeg error');
    console.error('    [!] FFmpeg STDERR:', errText);
    throw new Error(`FFmpeg failed with exit code ${res.status}: ${errText}`);
  }

  try { if (fs.existsSync(localAssPath)) fs.unlinkSync(localAssPath); } catch (e) { }
  const finalSizeMb = (fs.statSync(finalVideoPath).size / (1024 * 1024)).toFixed(2);
  console.log(`    ✅ SUCCESS! Vertical Reel Generated: ${finalVideoPath} (${finalSizeMb} MB, ${totalDuration.toFixed(1)}s)`);
  return finalVideoPath;
}

async function main() {
  if (!fs.existsSync(TODAY_POSTS_PATH)) {
    console.error(`[!] today_posts.json not found at: ${TODAY_POSTS_PATH}`);
    process.exit(1);
  }

  const data = JSON.parse(fs.readFileSync(TODAY_POSTS_PATH, 'utf8'));
  const posts = (data.posts && data.posts.length > 0) ? data.posts : (data.celebrities || []);

  if (posts.length === 0) {
    console.log(`[!] No posts found in today_posts.json`);
    return;
  }

  const args = process.argv.slice(2);
  const isAll = args.includes('--all') || args.includes('all') || (args.length === 0);

  if (isAll) {
    const targetPosts = posts.slice(0, 3);
    console.log(`\n======================================================`);
    console.log(`🎬 BATCH MODE: Generating Vertical Reels for ${posts.length} Celebrities`);
    console.log(`======================================================\n`);

    for (let i = 0; i < targetPosts.length; i++) {
      const p = targetPosts[i];
      try {
        const reelFile = await buildReel(p, i + 1);
        p.reel_path = path.relative(ROOT_DIR, reelFile).replace(/\\/g, '/');
        if (data.celebrities && data.celebrities[i]) {
          data.celebrities[i].reel_path = p.reel_path;
        }
        fs.writeFileSync(TODAY_POSTS_PATH, JSON.stringify(data, null, 2), 'utf8');
      } catch (err) {
        console.error(`[!] Error building reel for ${p.celebrity_name || `Post ${i + 1}`}:`, err.message);
      }
    }
  } else {
    let targetIndex = 0;
    if (args.includes('--index')) {
      const idx = parseInt(args[args.indexOf('--index') + 1], 10);
      if (!isNaN(idx)) targetIndex = idx - 1;
    } else if (args[0] && !isNaN(parseInt(args[0], 10))) {
      targetIndex = parseInt(args[0], 10) - 1;
    }
    const targetPost = posts[targetIndex] || posts[0];
    const reelFile = await buildReel(targetPost, targetIndex + 1);
    targetPost.reel_path = path.relative(ROOT_DIR, reelFile).replace(/\\/g, '/');
    if (data.celebrities && data.celebrities[targetIndex]) {
      data.celebrities[targetIndex].reel_path = targetPost.reel_path;
    }
    fs.writeFileSync(TODAY_POSTS_PATH, JSON.stringify(data, null, 2), 'utf8');
  }

  console.log(`\n🎉 Reel studio generation finished successfully!`);
}

module.exports = { buildReel };

if (require.main === module) {
  main().catch(err => {
    console.error('[!] Fatal Error in Reel Maker:', err);
    process.exit(1);
  });
}

