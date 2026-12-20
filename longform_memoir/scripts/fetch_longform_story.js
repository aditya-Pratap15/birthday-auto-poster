#!/usr/bin/env node
/**
 * Fetches today's Long-Form Memoir JSON (via Google Apps Script fileId or direct Drive/local fallback),
 * normalizes it into the chapter schema for build_memoir_video.js & build_memoir_thumbnails.js,
 * and prepares temp_build/actor_cutout.png via TMDB + rembg.
 */

const fs = require('fs');
const path = require('path');
const https = require('https');
const { execSync } = require('child_process');

const MEMOIR_DIR = path.resolve(__dirname, '..');
const REPO_DIR = path.resolve(MEMOIR_DIR, '..');
const TEMP_DIR = path.join(MEMOIR_DIR, 'temp_build');
const REMBG_SCRIPT = path.join(REPO_DIR, 'scripts', 'remove_background.py');

const DEFAULT_APPS_SCRIPT_URL = 'https://script.google.com/macros/s/AKfycbx7i_FHyxyLfpP3lETPAeWberFu6Q4oW5OCJBzpTy8XHu9FYSFjBkqkYth-yHXLoHECQg/exec';
const TMDB_API_KEY = (process.env.TMDB_API_KEY || '09ad47354cf2588cd01875ba6e225d07').trim();

const CHAPTER_STOCK_QUERIES = [
  ['misty forest morning', 'vintage highway road', 'quiet coastal ocean'],
  ['sunlit autumn trees', 'calm lake reflection', 'golden hour clouds'],
  ['rain on window night', 'quiet mountain valley', 'evening ocean waves'],
  ['peaceful meadow breeze', 'starry night sky', 'sunrise fog hills'],
  ['flowing river stones', 'warm forest sunbeams', 'calm desert twilight'],
  ['cherry blossom wind', 'quiet lighthouse shore', 'soft snowfall pines']
];

function httpsGetText(url, maxRedirects = 6) {
  return new Promise((resolve, reject) => {
    https.get(url, { headers: { 'User-Agent': 'BornTodayHollywood-Memoir/1.0' } }, res => {
      if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location && maxRedirects > 0) {
        return resolve(httpsGetText(res.headers.location, maxRedirects - 1));
      }
      let data = '';
      res.on('data', c => data += c);
      res.on('end', () => {
        if (res.statusCode >= 200 && res.statusCode < 300) resolve(data);
        else reject(new Error(`HTTP ${res.statusCode}: ${data.slice(0, 200)}`));
      });
    }).on('error', reject);
  });
}

function sanitizeNarrationText(text) {
  return String(text || '')
    // Strip Markdown bold/italic/code/headings while keeping the inner words intact
    .replace(/\*{1,3}([^*\r\n]+)\*{1,3}/g, '$1')
    .replace(/_{1,3}([^_\r\n]+)_{1,3}/g, '$1')
    .replace(/`([^`\r\n]+)`/g, '$1')
    .replace(/^\s*#{1,6}\s+/gm, '')
    .replace(/[*_`#]/g, '')
    .replace(/[ \t]+/g, ' ')
    .trim();
}

function splitScriptIntoChapters(scriptText, targetWordsPerChapter = 800) {
  const paragraphs = sanitizeNarrationText(scriptText)
    .split(/\r?\n\s*\r?\n|\r?\n/)
    .map(p => p.trim())
    .filter(Boolean);

  if (paragraphs.length === 0) return [];

  const chapters = [];
  let buf = [];
  let words = 0;

  for (const p of paragraphs) {
    const pw = p.split(/\s+/).filter(Boolean).length;
    buf.push(p);
    words += pw;
    if (words >= targetWordsPerChapter) {
      const idx = chapters.length;
      chapters.push({
        title: `Chapter ${idx + 1}`,
        mood: idx % 2 === 0 ? 'reflective' : 'calm',
        stock_queries: CHAPTER_STOCK_QUERIES[idx % CHAPTER_STOCK_QUERIES.length],
        narration_text: buf.join('\n\n')
      });
      buf = [];
      words = 0;
    }
  }

  if (buf.length > 0) {
    if (chapters.length > 0 && words < 220) {
      chapters[chapters.length - 1].narration_text += '\n\n' + buf.join('\n\n');
    } else {
      const idx = chapters.length;
      chapters.push({
        title: `Chapter ${idx + 1}`,
        mood: idx % 2 === 0 ? 'reflective' : 'calm',
        stock_queries: CHAPTER_STOCK_QUERIES[idx % CHAPTER_STOCK_QUERIES.length],
        narration_text: buf.join('\n\n')
      });
    }
  }

  return chapters;
}

function getExplicitGender(raw) {
  const candidates = [
    raw.gender,
    raw.celebrity_gender,
    raw.voice_gender,
    raw.sex,
    raw.metadata && raw.metadata.gender,
    raw.youtube_metadata && raw.youtube_metadata.gender
  ];
  for (const val of candidates) {
    if (typeof val === 'string') {
      const v = val.trim().toLowerCase();
      if (v === 'female' || v === 'f' || v === 'woman') return 'female';
      if (v === 'male' || v === 'm' || v === 'man') return 'male';
    }
  }
  return null;
}

function inferGenderFromText(text) {
  const t = (text || '').toLowerCase();
  const fMatches = (t.match(/\b(actress|she|her|hers|herself|woman|girl|female)\b/g) || []).length;
  const mMatches = (t.match(/\b(actor|he|his|him|himself|man|boy|male)\b/g) || []).length;
  if (fMatches > mMatches) return 'female';
  if (mMatches > fMatches) return 'male';
  return null;
}

function inferGenderFromWiki(celebName) {
  return new Promise(resolve => {
    const url = `https://en.wikipedia.org/api/rest_v1/page/summary/${encodeURIComponent(celebName)}`;
    const req = https.get(url, { headers: { 'User-Agent': 'BirthdayAutoPoster/1.0' } }, res => {
      let data = '';
      res.on('data', chunk => { data += chunk; });
      res.on('end', () => {
        try {
          if (res.statusCode !== 200) return resolve(null);
          const json = JSON.parse(data);
          resolve(inferGenderFromText(json.extract || ''));
        } catch (_) {
          resolve(null);
        }
      });
    });
    req.on('error', () => resolve(null));
    req.setTimeout(8000, () => { req.destroy(); resolve(null); });
  });
}

function inferGender(raw) {
  const explicit = getExplicitGender(raw);
  if (explicit) return explicit;
  const text = `${raw.title || ''} ${raw.youtube_metadata?.title || ''} ${raw.youtube_metadata?.description || ''} ${raw.description || ''}`;
  return inferGenderFromText(text) || null;
}

function normalizeStory(raw) {
  const celebName = raw.celebrity_name || raw.name || 'Hollywood Legend';
  const yt = raw.youtube_metadata || {};
  const title = raw.title || yt.title || `${celebName}'s Untold Life Story`;
  const description = raw.description || yt.description || '';
  const tags = raw.tags || (Array.isArray(yt.hashtags) ? yt.hashtags.map(h => h.replace(/^#/, '')) : ['classic hollywood', 'biography', 'documentary']);
  const disclaimer = raw.disclaimer || `A dramatized first-person biographical tribute inspired by the life and career of ${celebName}.`;

  let chapters = Array.isArray(raw.chapters) && raw.chapters.length > 0
    ? raw.chapters.map(ch => ({ ...ch, narration_text: sanitizeNarrationText(ch.narration_text || ch.text || '') }))
    : null;
  if (!chapters && raw.story_script) {
    if (Array.isArray(raw.story_script)) {
      chapters = raw.story_script;
    } else if (Array.isArray(raw.story_script.chapters)) {
      chapters = raw.story_script.chapters;
    } else if (typeof raw.story_script === 'string') {
      chapters = splitScriptIntoChapters(raw.story_script, 800);
    }
  }

  return {
    ...raw,
    celebrity_name: celebName,
    gender: inferGender(raw),
    publish_date: raw.date || raw.publish_date || new Date().toISOString().slice(0, 10),
    title,
    description,
    tags,
    disclaimer,
    chapters: chapters || []
  };
}

async function ensureActorCutout(celebName, outCutoutPath) {
  if (fs.existsSync(outCutoutPath)) return outCutoutPath;
  const rawImg = path.join(TEMP_DIR, 'thumb_actor_raw.jpg');
  let got = false;

  try {
    const tmdbRaw = await httpsGetText(`https://api.themoviedb.org/3/search/person?api_key=${TMDB_API_KEY}&query=${encodeURIComponent(celebName)}`);
    const tmdbJson = JSON.parse(tmdbRaw);
    const profilePath = tmdbJson?.results?.[0]?.profile_path;
    if (profilePath) {
      const res = await fetch(`https://image.tmdb.org/t/p/w780${profilePath}`);
      if (res.ok) {
        fs.writeFileSync(rawImg, Buffer.from(await res.arrayBuffer()));
        got = true;
      }
    }
  } catch (_) {}

  if (!got) {
    try {
      const wikiTitle = celebName.replace(/\s+/g, '_');
      const wRes = await fetch(`https://en.wikipedia.org/w/api.php?action=query&titles=${encodeURIComponent(wikiTitle)}&prop=pageimages&format=json&pithumbsize=1000`, { headers: { 'User-Agent': 'BornTodayHollywood/1.0' } });
      const wJson = await wRes.json();
      const src = Object.values(wJson?.query?.pages || {})[0]?.thumbnail?.source;
      if (src) {
        const imgRes = await fetch(src, { headers: { 'User-Agent': 'BornTodayHollywood/1.0' } });
        if (imgRes.ok) {
          fs.writeFileSync(rawImg, Buffer.from(await imgRes.arrayBuffer()));
          got = true;
        }
      }
    } catch (_) {}
  }

  if (got) {
    try {
      execSync(`uv run --with rembg --with onnxruntime --with pillow python "${REMBG_SCRIPT}" "${rawImg}" "${outCutoutPath}"`, { stdio: 'inherit' });
    } catch (e) {
      console.warn(`[!] rembg failed for thumbnail cutout, using raw portrait: ${e.message}`);
      fs.copyFileSync(rawImg, outCutoutPath);
    }
    try { if (fs.existsSync(rawImg)) fs.unlinkSync(rawImg); } catch (_) {}
  }
  return outCutoutPath;
}

async function main() {
  fs.mkdirSync(TEMP_DIR, { recursive: true });
  const fileId = (process.argv[2] || process.env.DRIVE_FILE_ID || '').trim();
  const appsScriptUrl = (process.env.APPS_SCRIPT_URL || process.env.GOOGLE_DRIVE_WEBHOOK_URL || DEFAULT_APPS_SCRIPT_URL).trim();

  let rawStory = null;

  if (fileId) {
    console.log(`📥 Fetching long-form story via Apps Script (fileId=${fileId})...`);
    try {
      const respText = await httpsGetText(`${appsScriptUrl}?fileId=${encodeURIComponent(fileId)}`);
      const parsed = JSON.parse(respText);
      if (parsed && parsed.success && parsed.base64) {
        rawStory = JSON.parse(Buffer.from(parsed.base64, 'base64').toString('utf8'));
        console.log(`✅ Loaded from Drive via Apps Script: ${parsed.name || fileId}`);
      }
    } catch (err) {
      console.warn(`⚠️ Apps Script fetch failed (${err.message}), trying direct Drive download...`);
      try {
        const directText = await httpsGetText(`https://drive.usercontent.google.com/download?id=${encodeURIComponent(fileId)}&export=download&confirm=t`);
        rawStory = JSON.parse(directText);
        console.log(`✅ Loaded via direct Drive download.`);
      } catch (e2) {
        console.warn(`⚠️ Direct Drive download failed: ${e2.message}`);
      }
    }
  } else {
    const todayIst = new Date(Date.now() + 5.5 * 3600 * 1000).toISOString().slice(0, 10);
    console.log(`📥 Auto-fetching today's long-form story (${todayIst}) via Apps Script...`);
    try {
      const respText = await httpsGetText(`${appsScriptUrl}?action=get_longform_story&date=${encodeURIComponent(todayIst)}`);
      const parsed = JSON.parse(respText);
      if (parsed && parsed.success && parsed.base64) {
        rawStory = JSON.parse(Buffer.from(parsed.base64, 'base64').toString('utf8'));
        console.log(`✅ Auto-loaded from Drive: ${parsed.name}`);
      }
    } catch (err) {
      console.warn(`⚠️ Auto-fetch failed: ${err.message}`);
    }
  }

  if (!rawStory) {
    const localCandidates = fs.readdirSync(MEMOIR_DIR)
      .filter(f => /^celebrity_longform_story_.*\.json$/i.test(f))
      .sort()
      .reverse();
    const fallbackPath = localCandidates.length > 0
      ? path.join(MEMOIR_DIR, localCandidates[0])
      : path.join(MEMOIR_DIR, 'story_template.json');
    console.log(`📂 Using local story JSON: ${fallbackPath}`);
    rawStory = JSON.parse(fs.readFileSync(fallbackPath, 'utf8'));
  }

  const normalized = normalizeStory(rawStory);
  if (!getExplicitGender(rawStory)) {
    const wikiGender = await inferGenderFromWiki(normalized.celebrity_name);
    if (wikiGender) {
      normalized.gender = wikiGender;
      console.log(`🔎 Detected gender from Wikipedia for ${normalized.celebrity_name}: ${wikiGender}`);
    }
  }
  if (!normalized.gender) normalized.gender = 'male';
  if (!normalized.chapters || normalized.chapters.length === 0) {
    throw new Error('Normalized story has 0 chapters.');
  }

  const activePath = path.join(TEMP_DIR, 'active_story.json');
  fs.writeFileSync(activePath, JSON.stringify(normalized, null, 2), 'utf8');
  console.log(`📝 Normalized story saved: ${activePath}`);
  console.log(`   Celebrity: ${normalized.celebrity_name} | Gender: ${normalized.gender} | Chapters: ${normalized.chapters.length}`);

  const cutoutPath = path.join(TEMP_DIR, 'actor_cutout.png');
  await ensureActorCutout(normalized.celebrity_name, cutoutPath);
  if (fs.existsSync(cutoutPath)) {
    console.log(`🖼️ Prepared thumbnail cutout: ${cutoutPath}`);
  }
}

main().catch(err => {
  console.error('❌ Fetch Longform Story Error:', err.message);
  process.exit(1);
});
