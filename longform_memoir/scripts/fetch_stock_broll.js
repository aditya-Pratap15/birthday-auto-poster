const fs = require('fs');
const path = require('path');
const https = require('https');
const { execSync } = require('child_process');

// Load local longform_memoir/.env if present (never committed to Git)
function loadLocalEnv() {
  const envPath = path.resolve(__dirname, '..', '.env');
  if (!fs.existsSync(envPath)) return;
  for (const line of fs.readFileSync(envPath, 'utf8').split(/\r?\n/)) {
    const m = line.match(/^\s*([A-Za-z0-9_]+)\s*=\s*(.*)\s*$/);
    if (m && !process.env[m[1]] && m[2]) {
      process.env[m[1]] = m[2].replace(/^['"]|['"]$/g, '').trim();
    }
  }
}
loadLocalEnv();

const DEFAULT_APPS_SCRIPT_URL = 'https://script.google.com/macros/s/AKfycbx7i_FHyxyLfpP3lETPAeWberFu6Q4oW5OCJBzpTy8XHu9FYSFjBkqkYth-yHXLoHECQg/exec';

function httpsGetJson(url, headers = {}, maxRedirects = 5) {
  return new Promise((resolve) => {
    https.get(url, { headers: { 'User-Agent': 'BornTodayHollywood-Memoir/1.0', ...headers } }, res => {
      if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location && maxRedirects > 0) {
        return resolve(httpsGetJson(res.headers.location, headers, maxRedirects - 1));
      }
      let data = '';
      res.on('data', c => data += c);
      res.on('end', () => {
        try { resolve(JSON.parse(data)); } catch (_) { resolve(null); }
      });
    }).on('error', () => resolve(null));
  });
}

function httpsPostJson(url, payloadObj, maxRedirects = 5) {
  const body = JSON.stringify(payloadObj);
  return new Promise((resolve, reject) => {
    const u = new URL(url);
    const req = https.request({
      hostname: u.hostname,
      port: 443,
      path: u.pathname + u.search,
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Content-Length': Buffer.byteLength(body),
        'User-Agent': 'BornTodayHollywood-Memoir/1.0'
      }
    }, res => {
      if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location && maxRedirects > 0) {
        res.resume();
        return resolve(httpsGetJson(res.headers.location, {}, maxRedirects - 1));
      }
      let data = '';
      res.on('data', c => data += c);
      res.on('end', () => {
        try { resolve(JSON.parse(data)); } catch (_) { resolve(null); }
      });
    });
    req.on('error', reject);
    req.write(body);
    req.end();
  });
}

function downloadFile(url, destPath, headers = {}, maxRedirects = 6) {
  return new Promise((resolve, reject) => {
    const file = fs.createWriteStream(destPath);
    https.get(url, { headers: { 'User-Agent': 'BornTodayHollywood-Memoir/1.0', ...headers } }, res => {
      if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location && maxRedirects > 0) {
        file.close();
        try { fs.unlinkSync(destPath); } catch (_) {}
        return resolve(downloadFile(res.headers.location, destPath, headers, maxRedirects - 1));
      }
      if (res.statusCode !== 200) {
        file.close();
        try { fs.unlinkSync(destPath); } catch (_) {}
        return reject(new Error(`HTTP ${res.statusCode}`));
      }
      res.pipe(file);
      file.on('finish', () => file.close(() => resolve(destPath)));
    }).on('error', err => {
      file.close();
      try { fs.unlinkSync(destPath); } catch (_) {}
      reject(err);
    });
  });
}

// -------------------------------------------------------------
// Pexels & Pixabay Stock Fetchers
// -------------------------------------------------------------
async function fetchFromPexels(query, apiKey, usedIds) {
  if (!apiKey) return [];
  const url = `https://api.pexels.com/videos/search?query=${encodeURIComponent(query)}&orientation=landscape&per_page=8`;
  const data = await httpsGetJson(url, { Authorization: apiKey });
  if (!data || !Array.isArray(data.videos)) return [];
  const results = [];
  for (const v of data.videos) {
    const uid = `pexels_${v.id}`;
    if (usedIds.has(uid)) continue;
    const files = (v.video_files || []).filter(f => f.width >= f.height && f.width >= 1280 && f.width <= 1920);
    const chosen = files.sort((a, b) => b.width - a.width)[0] || (v.video_files || [])[0];
    if (chosen && chosen.link) results.push({ id: uid, url: chosen.link });
  }
  return results;
}

async function fetchFromPixabay(query, apiKey, usedIds) {
  if (!apiKey) return [];
  const url = `https://pixabay.com/api/videos/?key=${encodeURIComponent(apiKey)}&q=${encodeURIComponent(query)}&category=nature&safesearch=true&min_width=1280&per_page=8`;
  const data = await httpsGetJson(url);
  if (!data || !Array.isArray(data.hits)) return [];
  const results = [];
  for (const h of data.hits) {
    const uid = `pixabay_${h.id}`;
    if (usedIds.has(uid)) continue;
    const vids = h.videos || {};
    const chosen = (vids.medium && vids.medium.width >= 1280 ? vids.medium : null)
      || (vids.large && vids.large.width <= 1920 ? vids.large : null)
      || vids.medium || vids.small;
    if (chosen && chosen.url) results.push({ id: uid, url: chosen.url });
  }
  return results;
}

/**
 * Normalize a raw stock clip to 1920x1080, 25fps, yuv420p, dreamy 0.60x slow-motion (setpts=1.6667*PTS),
 * and apply a gentle Ken Burns motion effect (0: zoom in, 1: zoom out, 2: pan right, 3: pan left).
 */
function normalizeSlowMotionClip(rawPath, outPath, motionIdx = 0, ptsFactor = 1.6667) {
  const mode = motionIdx % 4;
  let motionFilter = '';
  if (mode === 0) {
    // Slow zoom in
    motionFilter = `scale=w='1920+192*min(t/15,1)':h='1080+108*min(t/15,1)':eval=frame,crop=1920:1080`;
  } else if (mode === 1) {
    // Slow zoom out
    motionFilter = `scale=w='2112-192*min(t/15,1)':h='1188-108*min(t/15,1)':eval=frame,crop=1920:1080`;
  } else if (mode === 2) {
    // Slow pan right
    motionFilter = `scale=2112:1188:force_original_aspect_ratio=increase,crop=2112:1188,crop=1920:1080:'192*min(t/15,1)':54`;
  } else {
    // Slow pan left
    motionFilter = `scale=2112:1188:force_original_aspect_ratio=increase,crop=2112:1188,crop=1920:1080:'192*(1-min(t/15,1))':54`;
  }

  const cmd =
    `ffmpeg -y -loglevel error -i "${rawPath}" ` +
    `-vf "scale=1920:1080:force_original_aspect_ratio=increase,crop=1920:1080,setpts=${ptsFactor}*PTS,${motionFilter},fps=25,format=yuv420p" ` +
    `-an -c:v libx264 -preset veryfast -crf 22 "${outPath}"`;
  execSync(cmd, { stdio: 'pipe', maxBuffer: 50 * 1024 * 1024 });
}

function createCalmFallbackClip(outPath, durationSec = 10, seed = 0) {
  const colors = ['#0f172a', '#1e1b4b', '#172554', '#1f2937'];
  const c = colors[seed % colors.length];
  const cmd =
    `ffmpeg -y -loglevel error -f lavfi -i "color=c=${c}:s=1920x1080:d=${durationSec}:r=25" ` +
    `-vf "vignette=PI/4,format=yuv420p" -an -c:v libx264 -preset ultrafast -crf 24 "${outPath}"`;
  execSync(cmd, { stdio: 'pipe' });
}

/**
 * Fetch and normalize enough 0.85x slow-motion stock clips to cover targetDurationSec:
 * 1. Pulls random reusable normalized clips from the 'Nature_BRoll_Bank' subfolder via Apps Script Bridge.
 * 2. Fetches fresh clips from Pixabay/Pexels, normalizes them, and uploads new clips (< 22 MB) back to 'Nature_BRoll_Bank'.
 */
async function prepareChapterBroll(queries, targetDurationSec, tempDir, chapterIdx, usedIds = new Set()) {
  const pexelsKey = (process.env.PEXELS_API_KEY || '').trim();
  const pixabayKey = (process.env.PIXABAY_API_KEY || '').trim();
  const bridgeUrl = (process.env.APPS_SCRIPT_URL || DEFAULT_APPS_SCRIPT_URL).trim();

  const normClips = [];
  let accumulatedSec = 0;
  let clipCounter = 0;
  let driveBankCount = 0;

  // 1. Reuse existing normalized clips from 'Nature_BRoll_Bank' subfolder via Apps Script Bridge
  if (bridgeUrl) {
    try {
      const listRes = await httpsGetJson(`${bridgeUrl}?action=list_broll`);
      if (listRes && listRes.success && Array.isArray(listRes.files)) {
        driveBankCount = listRes.files.length;
        const available = listRes.files.filter(f => !usedIds.has(`drive_${f.id}`)).sort(() => Math.random() - 0.5);
        const bankTarget = targetDurationSec * 0.65;
        for (const f of available) {
          if (accumulatedSec >= bankTarget) break;
          usedIds.add(`drive_${f.id}`);
          usedIds.add(f.name.replace(/\.mp4$/i, ''));
          const rawDrivePath = path.join(tempDir, `ch${chapterIdx}_drv_raw_${clipCounter}.mp4`);
          const localDrivePath = path.join(tempDir, `ch${chapterIdx}_drv_${clipCounter}.mp4`);
          try {
            await downloadFile(f.downloadUrl, rawDrivePath);
            normalizeSlowMotionClip(rawDrivePath, localDrivePath, clipCounter, 1.38);
            try { if (fs.existsSync(rawDrivePath)) fs.unlinkSync(rawDrivePath); } catch (_) {}
            const dur = parseFloat(execSync(`ffprobe -v error -show_entries format=duration -of csv=p=0 "${localDrivePath}"`).toString().trim()) || 0;
            if (dur > 2) {
              normClips.push({ path: localDrivePath, duration: dur });
              accumulatedSec += dur;
              clipCounter++;
            }
          } catch (_) {
            try { if (fs.existsSync(localDrivePath)) fs.unlinkSync(localDrivePath); } catch (__) {}
          }
        }
        if (normClips.length > 0) {
          console.log(`    ☁️ Reused ${normClips.length} normalized clips from Drive 'Nature_BRoll_Bank'.`);
        }
      }
    } catch (e) {
      console.warn(`    [!] Apps Script B-Roll Bank list skipped: ${e.message}`);
    }
  }

  // 2. Fetch fresh clips from Pixabay / Pexels & archive to 'Nature_BRoll_Bank' subfolder
  if (pexelsKey || pixabayKey) {
    for (const q of queries) {
      if (accumulatedSec >= targetDurationSec) break;
      const pex = await fetchFromPexels(q, pexelsKey, usedIds);
      const pix = await fetchFromPixabay(q, pixabayKey, usedIds);
      const combined = [...pix, ...pex];

      for (const item of combined) {
        if (accumulatedSec >= targetDurationSec) break;
        usedIds.add(item.id);
        const rawPath = path.join(tempDir, `ch${chapterIdx}_raw_${clipCounter}.mp4`);
        const normPath = path.join(tempDir, `ch${chapterIdx}_norm_${clipCounter}.mp4`);
        try {
          await downloadFile(item.url, rawPath);
          normalizeSlowMotionClip(rawPath, normPath, clipCounter);
          const durStr = execSync(`ffprobe -v error -show_entries format=duration -of csv=p=0 "${normPath}"`).toString().trim();
          const dur = parseFloat(durStr) || 0;
          if (dur > 2) {
            normClips.push({ path: normPath, duration: dur });
            accumulatedSec += dur;
            clipCounter++;

            // Archive new normalized 0.85x clip to Drive subfolder (cap at 100 clips & < 22 MB for Apps Script)
            const sizeBytes = fs.statSync(normPath).size;
            if (bridgeUrl && driveBankCount < 100 && sizeBytes < 22 * 1024 * 1024) {
              try {
                const b64 = fs.readFileSync(normPath).toString('base64');
                const upRes = await httpsPostJson(bridgeUrl, {
                  action: 'upload_broll',
                  fileName: `${item.id}.mp4`,
                  base64: b64
                });
                if (upRes && upRes.success) {
                  driveBankCount++;
                  console.log(`    ☁️ Archived ${item.id}.mp4 to Drive 'Nature_BRoll_Bank' (${driveBankCount}/100).`);
                }
              } catch (upErr) {
                console.warn(`    [!] Drive archive skipped for ${item.id}: ${upErr.message}`);
              }
            }
          }
        } catch (err) {
          console.warn(`    [!] Skipping clip ${item.id}: ${err.message}`);
        } finally {
          try { if (fs.existsSync(rawPath)) fs.unlinkSync(rawPath); } catch (_) {}
        }
      }
    }
  }

  if (normClips.length === 0) {
    console.log(`    ℹ️ Using calm fallback atmospheric plate for Chapter ${chapterIdx + 1}.`);
    const fbPath = path.join(tempDir, `ch${chapterIdx}_fallback.mp4`);
    createCalmFallbackClip(fbPath, 12, chapterIdx);
    normClips.push({ path: fbPath, duration: 12 });
  }

  return normClips;
}

module.exports = { prepareChapterBroll };
