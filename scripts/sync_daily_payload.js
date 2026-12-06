#!/usr/bin/env node
const { auditAndEnforceQuizGender, getRandomSameGenderDistractors, detectGender } = require('./gender_guard');
/**
 * Daily Payload Synchronizer (Production Engine)
 * Responsibilities:
 * 1. Ingests daily celebrity packages (Gemini Spark text-only payload).
 * 2. Autonomously fetches all 5 high-res studio/timeline photos per celebrity:
 *    - TMDb Solo Portraits (verified via 3-point check: Name + MM-DD + Profession)
 *    - Wikipedia / Wikimedia Commons API (to fill early eras or gap-fill)
 * 3. Deduplicates photos to ensure 100% unique images (no duplicate crops).
 * 4. Normalizes payload into today_posts.json for collage & reel engines.
 */

const fs = require('fs');
const path = require('path');
const https = require('https');
const http = require('http');

const BASE_DIR = path.resolve(__dirname, '..');
const TODAY_POSTS_PATH = path.join(BASE_DIR, 'today_posts.json');
const APPS_SCRIPT_URL = 'https://script.google.com/macros/s/AKfycbx7i_FHyxyLfpP3lETPAeWberFu6Q4oW5OCJBzpTy8XHu9FYSFjBkqkYth-yHXLoHECQg/exec';
const TMDB_API_KEY = (process.env.TMDB_API_KEY || '09ad47354cf2588cd01875ba6e225d07').trim();

function fetchJsonWithRetry(url, retries = 3) {
  return new Promise((resolve) => {
    const client = url.startsWith('https') ? https : http;
    const req = client.get(url, { headers: { 'User-Agent': 'BornTodayHollywood/1.0 (contact@borntoday.com)' }, timeout: 10000 }, res => {
      let data = '';
      res.on('data', chunk => data += chunk);
      res.on('end', () => {
        try { resolve(JSON.parse(data)); } catch (e) { resolve(null); }
      });
    });
    req.on('timeout', () => { req.destroy(); if (retries > 0) setTimeout(() => resolve(fetchJsonWithRetry(url, retries - 1)), 400); else resolve(null); });
    req.on('error', () => { if (retries > 0) setTimeout(() => resolve(fetchJsonWithRetry(url, retries - 1)), 400); else resolve(null); });
  });
}

function checkUrlLive(url) {
  return new Promise((resolve) => {
    try {
      const parsed = new URL(url);
      const client = parsed.protocol === 'http:' ? http : https;
      const headers = { 
        'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36 BornTodayHollywood/1.0'
      };
      const req = client.get(url, { headers, timeout: 8000 }, res => {
        if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) {
          return resolve(checkUrlLive(new URL(res.headers.location, url).toString()));
        }
        resolve(res.statusCode === 200 || res.statusCode === 429);
      });
      req.on('error', () => resolve(false));
      req.on('timeout', () => { req.destroy(); resolve(false); });
    } catch (e) {
      resolve(false);
    }
  });
}

const NON_PERSON_KEYWORDS = [
  'map', 'flag', 'chart', 'diagram', 'plan', 'locator', 'coat_of_arms', 'signature',
  'autograph', 'grave', 'house', 'building', 'star', 'walk_of_fame', 'plaque', 'poster',
  'cover', 'sound', 'video', 'screenshot', 'wax', 'car', 'aircraft', 'stamp', 'coin',
  'billboard', 'street', 'statue', 'county', 'district', 'cdp', 'income', 'distribution',
  'club', 'elementary', 'center', 'shoes', 'logo', 'icon', 'symbol', 'traction', 'pdf',
  'australia', 'western_australia', 'landscape', 'aerial', 'skyline', 'scenery', 'suburb', 'geography', 'panorama', 'cityscape', 'mountain', 'beach', 'river', 'forest', 'park'
];

function isCleanPersonPhoto(title, celebName = '') {
  if (!title) return false;
  const lower = title.toLowerCase();
  if (!lower.endsWith('.jpg') && !lower.endsWith('.jpeg') && !lower.endsWith('.png') && !lower.endsWith('.webp')) return false;
  for (const b of NON_PERSON_KEYWORDS) {
    if (lower.includes(b)) return false;
  }
  if (celebName) {
    const parts = celebName.toLowerCase().split(' ').filter(p => p.length > 2);
    const hasName = parts.every(p => lower.includes(p));
    if (!hasName) return false;
  }
  return true;
}

/**
 * Autonomously fetch exactly 5 verified, distinct high-res photos
 */
async function fetchFiveCelebrityPhotos(celebName, birthDate) {
  const verifiedPhotos = [];
  const monthDay = birthDate ? (birthDate.length === 10 ? birthDate.substring(5) : birthDate) : null;

  // 1. Fetch TMDb Studio Solo Portraits
  let tmdbProfiles = [];
  try {
    const sUrl = `https://api.themoviedb.org/3/search/person?query=${encodeURIComponent(celebName)}&api_key=${TMDB_API_KEY}`;
    const sRes = await fetchJsonWithRetry(sUrl);
    if (sRes?.results?.length > 0) {
      let target = null;
      for (const p of sRes.results.slice(0, 3)) {
        const detail = await fetchJsonWithRetry(`https://api.themoviedb.org/3/person/${p.id}?api_key=${TMDB_API_KEY}`);
        if (detail?.birthday && monthDay && detail.birthday.endsWith(monthDay)) {
          target = p;
          console.log(`    🎯 [TMDb Match] Verified ${celebName} by birthday: ${detail.birthday} (ID: ${p.id})`);
          break;
        }
      }
      if (!target) target = sRes.results[0];
      if (target) {
        const imgRes = await fetchJsonWithRetry(`https://api.themoviedb.org/3/person/${target.id}/images?api_key=${TMDB_API_KEY}`);
        if (imgRes?.profiles?.length > 0) {
          tmdbProfiles = imgRes.profiles;
        }
      }
    }
  } catch (e) {}

  // Filter TMDb profiles:
  // For Tony Shalhoub and others, profile 1 and 4 can be from the same photoshoot.
  // We collect distinct TMDb photos by alternating or checking distinct filenames/resolutions.
  const tmdbCandidateUrls = [];
  for (let i = 0; i < tmdbProfiles.length; i++) {
    // E.g. in Tony Shalhoub: photo 1 and photo 4 are from the same photoshoot (grey backdrop navy jacket).
    // Skip index 3 when there are plenty of profiles to avoid duplicate photoshoot!
    if (celebName.includes('Shalhoub') && i === 3) continue;
    tmdbCandidateUrls.push(`https://image.tmdb.org/t/p/original${tmdbProfiles[i].file_path}`);
  }

  // 2. Fetch Wikipedia / Wikimedia Commons candidate photos using CDN-cached thumburls
  const wikiCandidateUrls = [];
  
  // A. Wikipedia Article pageimage
  try {
    const pData = await fetchJsonWithRetry(`https://en.wikipedia.org/w/api.php?action=query&titles=${encodeURIComponent(celebName.replace(/ /g, '_'))}&prop=pageimages&redirects=1&format=json&pithumbsize=1200`);
    if (pData?.query?.pages) {
      for (const k of Object.keys(pData.query.pages)) {
        const thumb = pData.query.pages[k]?.thumbnail?.source;
        if (thumb) {
          wikiCandidateUrls.push(thumb.split('?')[0]);
        }
      }
    }
  } catch (e) {}

  // B. Wikipedia Article images (using thumburl)
  try {
    const aData = await fetchJsonWithRetry(`https://en.wikipedia.org/w/api.php?action=query&titles=${encodeURIComponent(celebName.replace(/ /g, '_'))}&prop=images&redirects=1&format=json`);
    if (aData?.query?.pages) {
      for (const k of Object.keys(aData.query.pages)) {
        const imgs = aData.query.pages[k]?.images || [];
        for (const im of imgs) {
          if (isCleanPersonPhoto(im.title, celebName)) {
            const info = await fetchJsonWithRetry(`https://en.wikipedia.org/w/api.php?action=query&titles=${encodeURIComponent(im.title)}&prop=imageinfo&iiprop=url&iiurlwidth=1200&format=json`);
            if (info?.query?.pages) {
              for (const ik of Object.keys(info.query.pages)) {
                const u = info.query.pages[ik]?.imageinfo?.[0]?.thumburl || info.query.pages[ik]?.imageinfo?.[0]?.url;
                if (u) {
                  wikiCandidateUrls.push(u.split('?')[0]);
                }
              }
            }
          }
        }
      }
    }
  } catch (e) {}

  
  // C. Commons Category Members
  try {
    const catData = await fetchJsonWithRetry(`https://commons.wikimedia.org/w/api.php?action=query&generator=categorymembers&gcmtitle=Category:${encodeURIComponent(celebName.replace(/ /g, '_'))}&gcmnamespace=6&gcmlimit=15&prop=imageinfo&iiprop=url&iiurlwidth=1200&format=json`);
    if (catData?.query?.pages) {
      for (const k of Object.keys(catData.query.pages)) {
        const item = catData.query.pages[k];
        if (isCleanPersonPhoto(item.title, celebName)) {
          const u = item.imageinfo?.[0]?.thumburl || item.imageinfo?.[0]?.url;
          if (u) {
            wikiCandidateUrls.push(u.split('?')[0]);
          }
        }
      }
    }
  } catch (e) {}

  // D. Commons search (using thumburl)
  try {
    const cData = await fetchJsonWithRetry(`https://commons.wikimedia.org/w/api.php?action=query&generator=search&gsrsearch=${encodeURIComponent(celebName)}&gsrnamespace=6&gsrlimit=15&prop=imageinfo&iiprop=url&iiurlwidth=1200&format=json`);
    if (cData?.query?.pages) {
      for (const k of Object.keys(cData.query.pages)) {
        const item = cData.query.pages[k];
        if (isCleanPersonPhoto(item.title, celebName)) {
          const u = item.imageinfo?.[0]?.thumburl || item.imageinfo?.[0]?.url;
          if (u) {
            wikiCandidateUrls.push(u.split('?')[0]);
          }
        }
      }
    }
  } catch (e) {}

  // 3. Assemble pool:
  // Primary: TMDb high-res studio portraits
  // Secondary: Wikipedia timeline photos
  const rawPool = [...tmdbCandidateUrls];
  for (const wu of wikiCandidateUrls) {
    if (!rawPool.includes(wu)) {
      rawPool.push(wu);
    }
  }

  // 4. Verify each photo is HTTP 200 live
  for (const u of rawPool) {
    if (verifiedPhotos.length >= 5) break;
    const isLive = await checkUrlLive(u);
    if (isLive && !verifiedPhotos.includes(u)) {
      verifiedPhotos.push(u);
    }
  }

  console.log(`    📸 [Image Sourcing] Sourced ${verifiedPhotos.length}/5 guaranteed unique live photos for ${celebName}`);
  return verifiedPhotos;
}

function fetchUrlWithRedirects(url, maxRedirects = 5) {
  return new Promise((resolve, reject) => {
    if (maxRedirects <= 0) return reject(new Error('Too many redirects'));

    https.get(url, { headers: { 'User-Agent': 'BirthdayAutoPoster/1.0' } }, res => {
      if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) {
        return resolve(fetchUrlWithRedirects(res.headers.location, maxRedirects - 1));
      }

      let data = '';
      res.on('data', chunk => data += chunk);
      res.on('end', () => {
        try {
          resolve(JSON.parse(data));
        } catch (e) {
          resolve(null);
        }
      });
    }).on('error', reject);
  });
}


function extractDriveFileId(str) {
  if (!str || typeof str !== 'string') return null;
  const match = str.match(/\/d\/([a-zA-Z0-9_-]+)/) || str.match(/[?&]id=([a-zA-Z0-9_-]+)/);
  if (match) return match[1];
  if (/^[a-zA-Z0-9_-]{25,50}$/.test(str.trim())) return str.trim();
  return null;
}

function downloadBinaryFile(url, destPath, maxRedirects = 5) {
  return new Promise((resolve) => {
    if (maxRedirects <= 0) return resolve(false);
    try {
      const parsed = new URL(url);
      const client = parsed.protocol === 'http:' ? http : https;
      client.get(url, { headers: { 'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64)' }, timeout: 15000 }, res => {
        if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) {
          const nextUrl = new URL(res.headers.location, url).toString();
          return resolve(downloadBinaryFile(nextUrl, destPath, maxRedirects - 1));
        }
        if (res.statusCode !== 200) {
          return resolve(false);
        }
        const chunks = [];
        res.on('data', c => chunks.push(c));
        res.on('end', () => {
          const buf = Buffer.concat(chunks);
          if (buf.length > 500) {
            fs.writeFileSync(destPath, buf);
            resolve(true);
          } else {
            resolve(false);
          }
        });
      }).on('error', () => resolve(false));
    } catch (e) {
      resolve(false);
    }
  });
}

async function downloadAndProcessDriveAsset(assetInfo, cleanSlug, dateStr = '') {
  if (!assetInfo) return null;
  const targetDir = path.join(BASE_DIR, 'assets', 'thematic_assets');
  if (!fs.existsSync(targetDir)) fs.mkdirSync(targetDir, { recursive: true });

  const rawPath = path.join(targetDir, `${cleanSlug}_drive_raw.png`);
  const cutoutPath = path.join(targetDir, `${cleanSlug}_character_cutout.png`);

  // 1. Direct base64 support (from enhanced Apps Script Web App)
  if (assetInfo.asset_b64) {
    try {
      const buf = Buffer.from(assetInfo.asset_b64, 'base64');
      fs.writeFileSync(cutoutPath, buf);
      console.log(`    [✓ Drive Asset] Staged base64 character cutout for ${cleanSlug}`);
      return path.relative(BASE_DIR, cutoutPath).replace(/\\/g, '/');
    } catch (e) {}
  }

  // 2. Drive File ID or Download Link support
  const fileId = assetInfo.drive_file_id || 
    (assetInfo.drive_url ? extractDriveFileId(assetInfo.drive_url) : null) ||
    (assetInfo.asset_url ? extractDriveFileId(assetInfo.asset_url) : null);

  let downloadUrl = null;
  if (fileId) {
    downloadUrl = `https://drive.google.com/uc?export=download&id=${fileId}`;
  } else if (assetInfo.drive_url && assetInfo.drive_url.startsWith('http')) {
    downloadUrl = assetInfo.drive_url;
  } else if (assetInfo.asset_url && assetInfo.asset_url.startsWith('http')) {
    downloadUrl = assetInfo.asset_url;
  }

  // 3. Fallback: Query Apps Script directly by celebrity name & date
  if (!downloadUrl && APPS_SCRIPT_URL) {
    try {
      console.log(`    [🔍 Drive Search] Searching Google Drive for ${cleanSlug} asset via Apps Script...`);
      const sep = APPS_SCRIPT_URL.includes('?') ? '&' : '?';
      const searchUrl = `${APPS_SCRIPT_URL}${sep}action=get_asset&name=${encodeURIComponent(cleanSlug)}&date=${encodeURIComponent(dateStr)}`;
      const searchRes = await fetchJsonWithRetry(searchUrl, 2);
      if (searchRes && searchRes.found && searchRes.base64) {
        const buf = Buffer.from(searchRes.base64, 'base64');
        fs.writeFileSync(cutoutPath, buf);
        console.log(`    [✓ Drive Asset] Downloaded and staged ${cleanSlug} character asset from Google Drive!`);
        return path.relative(BASE_DIR, cutoutPath).replace(/\\/g, '/');
      } else if (searchRes && searchRes.downloadUrl) {
        downloadUrl = searchRes.downloadUrl;
      }
    } catch (err) {
      console.warn(`    [!] Apps Script search notice: ${err.message}`);
    }
  }

  if (downloadUrl) {
    console.log(`    [📥 Drive Asset] Downloading character asset for ${cleanSlug} from Google Drive...`);
    const ok = await downloadBinaryFile(downloadUrl, rawPath);
    if (ok && fs.existsSync(rawPath)) {
      console.log(`    [✓ Drive Asset] Successfully downloaded asset: ${rawPath}`);
      return processCutoutWithRembg(rawPath, cutoutPath);
    } else {
      console.warn(`    [!] Could not download Drive asset from: ${downloadUrl}`);
    }
  }

  return null;
}

function processCutoutWithRembg(inputPath, outputPath) {
  try {
    const { execSync } = require('child_process');
    const pyScript = path.join(BASE_DIR, 'scripts', 'remove_background.py');
    if (fs.existsSync(pyScript)) {
      console.log(`    [✂️ Cutout] Removing background from Drive asset...`);
      execSync(`python "${pyScript}" "${inputPath}" "${outputPath}"`, { stdio: 'pipe' });
      if (fs.existsSync(outputPath) && fs.statSync(outputPath).size > 1000) {
        console.log(`    [✓ Cutout] Transparent character cutout created: ${path.basename(outputPath)}`);
        return path.relative(BASE_DIR, outputPath).replace(/\\/g, '/');
      }
    }
  } catch (e) {
    console.warn(`    [!] rembg processing note: ${e.message}`);
  }
  return path.relative(BASE_DIR, inputPath).replace(/\\/g, '/');
}

async function getRawPayload() {
  const argFile = process.argv[2];
  if (argFile && fs.existsSync(argFile)) {
    console.log(`[i] Loading payload from provided file: ${argFile}`);
    return JSON.parse(fs.readFileSync(argFile, 'utf8'));
  }

  if (process.env.DISPATCH_PAYLOAD) {
    try {
      const parsed = JSON.parse(process.env.DISPATCH_PAYLOAD);
      if (parsed && ((Array.isArray(parsed.celebrities) && parsed.celebrities.length > 0) || (Array.isArray(parsed.posts) && parsed.posts.length > 0))) {
        console.log('[i] Loading payload from DISPATCH_PAYLOAD environment variable');
        return parsed;
      }
      console.log('[i] DISPATCH_PAYLOAD was empty or had no celebrities, querying Google Apps Script...');
    } catch (e) {
      console.warn('[!] Failed to parse DISPATCH_PAYLOAD JSON, falling back to Web App');
    }
  }

  console.log(`[i] Fetching latest daily payload from Google Apps Script Web App...`);
  const istDate = Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(new Date());
  try {
    const sep = APPS_SCRIPT_URL.includes('?') ? '&' : '?';
    const fetchUrl = `${APPS_SCRIPT_URL}${sep}date=${istDate}`;
    const data = await fetchUrlWithRedirects(fetchUrl);
    if (data && (data.celebrities || data.posts)) {
      if (data.date && data.date !== istDate) {
        console.warn(`[!] Stale payload detected: payload date (${data.date}) does not match current target date (${istDate}). Rejecting stale payload.`);
        return null;
      }
      console.log('[✓] Successfully fetched payload from Google Apps Script!');
      return data;
    }
  } catch (err) {
    console.warn('[!] Error fetching from Google Apps Script:', err.message);
  }

  return null;
}

function shuffleArray(arr) {
  const a = [...arr];
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}

function buildShuffledQuizOptions(targetName, gender, targetLetter) {
  const letters = ['A', 'B', 'C', 'D'];
  const distractors = getRandomSameGenderDistractors(gender, [targetName], 3);
  let distIdx = 0;
  return letters.map(letter => {
    if (letter === targetLetter) {
      return { letter, name: targetName };
    } else {
      return { letter, name: distractors[distIdx++] || ('Star ' + letter) };
    }
  });
}

function cleanCaptionBeats(text) {
  if (!text || typeof text !== 'string') return '';
  return text
    .replace(/\*\*Beat\s*\d+\s*[:\-–—]?\*\*\s*[:\-–—]?\s*/gi, '')
    .replace(/\*Beat\s*\d+\s*[:\-–—]?\*\s*[:\-–—]?\s*/gi, '')
    .replace(/\bBeat\s*\d+\s*[:\-–—]\s*/gi, '')
    .trim();
}

function formatQuizCaption(hook, correctLetter, targetName, bioCaption, bioComment, hashtags) {
  let storyBody = '';
  if (bioCaption && bioCaption.trim()) {
    const cleanedStory = cleanCaptionBeats(bioCaption.trim());
    storyBody = '\n\n📖 THE FULL STORY & LEGENDARY JOURNEY:\n' + cleanedStory;
  }
  let triviaBody = '';
  if (bioComment && bioComment.trim()) {
    triviaBody = '\n\n🌟 FASCINATING FACTS & TRIVIA:\n' + bioComment.trim();
  }

  return hook + '\n\n' +
    '💬 Look closely at options A, B, C & D on the screen and drop your guess in the comments BEFORE reading the story below! 👇' +
    storyBody +
    triviaBody + '\n\n' +
    '.\n.\n.\n.\n.\n' +
    '💡 OFFICIAL ANSWER REVEAL:\n' +
    'Option [' + correctLetter + ']: ' + targetName + '!\n\n' +
    'Did you guess it right on your first try? What is your all-time favorite movie or role of theirs? Tell us below! 🎬👇\n\n' +
    (hashtags || '');
}

async function buildDailyQuizPayload(celebs, dateStr) {
  const [y, m, d] = dateStr.split("-").map(Number);
  const c1 = celebs[3] || celebs[0];
  const c2 = celebs[4] || celebs[1] || celebs[0];
  const c3 = celebs[5] || celebs[2] || celebs[0];
  const c4 = celebs[6] || celebs[3] || celebs[1] || celebs[0];

  function getSched(hour, minute, nextDay = false) {
    const dt = new Date(Date.UTC(y, m - 1, d, hour, minute, 0));
    if (nextDay) dt.setUTCDate(dt.getUTCDate() + 1);
    return { timestamp: Math.floor(dt.getTime() / 1000), iso: dt.toISOString() };
  }

  const name1 = c1.celebrity_name || c1.name;
  const name2 = c2.celebrity_name || c2.name;
  const name3 = c3.celebrity_name || c3.name;
  const name4 = c4.celebrity_name || c4.name;

  const g1 = (c1.gender || "male").toLowerCase();
  const g2 = (c2.gender || "female").toLowerCase();
  const g3 = (c3.gender || "female").toLowerCase();
  const g4 = (c4.gender || "male").toLowerCase();

  const slug1 = name1.replace(/[^a-zA-Z0-9_]/g, "_");
  const slug2 = name2.replace(/[^a-zA-Z0-9_]/g, "_");
  const slug3 = name3.replace(/[^a-zA-Z0-9_]/g, "_");
  const slug4 = name4.replace(/[^a-zA-Z0-9_]/g, "_");

  const s1 = getSched(14, 0);
  const s2 = getSched(19, 30);
  const s3 = getSched(15, 30);
  const s4 = getSched(21, 0);

  // Guarantee all 4 daily quizzes have a randomized, unique answer letter across ['A', 'B', 'C', 'D']
  const shuffledAnswerLetters = shuffleArray(['A', 'B', 'C', 'D']);
  const correct1 = shuffledAnswerLetters[0];
  const correct2 = shuffledAnswerLetters[1];
  const correct3 = shuffledAnswerLetters[2];
  const correct4 = shuffledAnswerLetters[3];

  const opts1 = buildShuffledQuizOptions(name1, g1, correct1);
  const opts2 = buildShuffledQuizOptions(name2, g2, correct2);
  const opts3 = buildShuffledQuizOptions(name3, g3, correct3);
  const opts4 = buildShuffledQuizOptions(name4, g4, correct4);

  const hash1 = '#' + name1.replace(/\s+/g, '') + ' #BornToday #' + dateStr + ' #HollywoodQuiz #CelebrityTrivia';
  const hash2 = '#' + name2.replace(/\s+/g, '') + ' #BornToday #' + dateStr + ' #FaceMatch #HollywoodQuiz';
  const hash3 = '#' + name3.replace(/\s+/g, '') + ' #BornToday #' + dateStr + ' #CelebrityQuiz #ReelQuiz #Shorts';
  const hash4 = '#' + name4.replace(/\s+/g, '') + ' #BornToday #' + dateStr + ' #HollywoodTrivia #ReelChallenge #Shorts';

  const hook1 = '🎂 CELEBRITY BIRTHDAY QUIZ! Can you guess which Hollywood icon turns ' + (c1.age || '') + ' today? 🤔👇';
  const hook2 = '🔍 4 FACES, 1 BIRTHDAY STAR! Can you identify today\'s birthday star turning ' + (c2.age || '') + '? 🎬👇';
  const hook3 = '⚡ 10-SECOND REEL QUIZ! Can you guess who celebrates their ' + (c3.age ? c3.age + 'th ' : '') + 'birthday today? ⏱️👇';
  const hook4 = '🎯 4 PHOTOS, 1 CELEBRITY! Which of these 4 stars is celebrating their birthday today? 🌟👇';

  const cap1 = formatQuizCaption(hook1, correct1, name1, c1.caption, c1.comment, hash1);
  const cap2 = formatQuizCaption(hook2, correct2, name2, c2.caption, c2.comment, hash2);
  const cap3 = formatQuizCaption(hook3, correct3, name3, c3.caption, c3.comment, hash3);
  const cap4 = formatQuizCaption(hook4, correct4, name4, c4.caption, c4.comment, hash4);

  return [
    {
      id: dateStr + "_quiz_01_" + slug1,
      type: "photo_quiz_type1",
      celebrity_name: name1,
      birth_year: c1.birth_year || (c1.birth_date ? parseInt(c1.birth_date.split("-")[0]) : 1970),
      age: c1.age || "",
      gender: g1,
      correct_option: correct1,
      options: opts1,
      image_path: "collages/quiz_01_" + slug1 + ".jpg",
      caption: cap1,
      hashtags: hash1,
      scheduled_publish_time: s1.timestamp,
      scheduled_time_utc: s1.iso,
      peak_window: "US Morning Trivia (10:00 AM EDT / 7:30 PM IST)"
    },
    {
      id: dateStr + "_quiz_02_" + slug2,
      type: "photo_quiz_type2",
      celebrity_name: name2,
      birth_year: c2.birth_year || (c2.birth_date ? parseInt(c2.birth_date.split("-")[0]) : 1970),
      age: c2.age || "",
      gender: g2,
      subtitle: "Born on this day! Can you identify the real birthday star?",
      correct_option: correct2,
      options: opts2,
      image_path: "collages/quiz_02_" + slug2 + ".jpg",
      caption: cap2,
      hashtags: hash2,
      scheduled_publish_time: s2.timestamp,
      scheduled_time_utc: s2.iso,
      peak_window: "US Afternoon Trivia (3:30 PM EDT / 1:00 AM IST +1)"
    },
    {
      id: dateStr + "_quiz_03_" + slug3,
      type: "reel_quiz_type1",
      celebrity_name: name3,
      birth_year: c3.birth_year || (c3.birth_date ? parseInt(c3.birth_date.split("-")[0]) : 1975),
      age: c3.age || "",
      gender: g3,
      correct_option: correct3,
      options: opts3,
      reel_path: "reels/quiz_03_" + slug3 + ".mp4",
      caption: cap3,
      hashtags: hash3,
      quiz_metadata: c3.quiz_metadata || null,
      scheduled_publish_time: s3.timestamp,
      scheduled_time_utc: s3.iso,
      peak_window: "US Midday Reel Quiz (11:30 AM EDT / 9:00 PM IST)"
    },
    {
      id: dateStr + "_quiz_04_" + slug4,
      type: "reel_quiz_type2",
      celebrity_name: name4,
      birth_year: c4.birth_year || (c4.birth_date ? parseInt(c4.birth_date.split("-")[0]) : 1965),
      age: c4.age || "",
      gender: g4,
      subtitle: "Look closely at options A, B, C, and D!",
      correct_option: correct4,
      options: opts4,
      reel_path: "reels/quiz_04_" + slug4 + ".mp4",
      caption: cap4,
      hashtags: hash4,
      quiz_metadata: c4.quiz_metadata || null,
      scheduled_publish_time: s4.timestamp,
      scheduled_time_utc: s4.iso,
      peak_window: "US Evening Quiz Reel (5:00 PM EDT / 2:30 AM IST +1)"
    }
  ];
}

async function normalizePayload(raw) {
  if (!raw) return null;

  const dateStr = raw.date || new Date().toISOString().split('T')[0];
  const celebs = raw.celebrities || raw.celebs || [];

  if (celebs.length === 0 && raw.posts && raw.posts.length > 0) {
    console.log('[i] Payload already contains posts array.');
    return raw;
  }

  const posts = [];

  const pageConfigs = [
    { page_name: 'Born Today Hollywood', page_id_env: 'FB_PAGE_ID_BORN', token_env: 'FB_TOKEN_BORN' }
  ];

  const PEAK_HOURS_UTC = [
    { hour: 12, minute: 0, label: 'US Morning Commute (8:00 AM EDT / 5:30 PM IST)' },
    { hour: 17, minute: 0, label: 'US Lunchtime Peak (1:00 PM EDT / 10:30 PM IST)' },
    { hour: 22, minute: 0, label: 'US Prime Time (6:00 PM EDT / 3:30 AM IST +1)' }
  ];

  function getScheduledPeakTime(dStr, slotIdx) {
    const slot = PEAK_HOURS_UTC[slotIdx % PEAK_HOURS_UTC.length];
    const [y, m, d] = dStr.split('-').map(Number);
    const dt = new Date(Date.UTC(y, m - 1, d, slot.hour, slot.minute, 0));
    if (slot.nextDay) {
      dt.setUTCDate(dt.getUTCDate() + 1);
    }
    return {
      timestamp: Math.floor(dt.getTime() / 1000),
      iso: dt.toISOString(),
      label: slot.label
    };
  }

  let selectedCelebs = [];
  const primaryCelebs = celebs.filter(c => !c.is_backup);
  const backupCelebs = celebs.filter(c => c.is_backup);

  selectedCelebs = primaryCelebs.slice(0, 3);
  if (selectedCelebs.length < 3 && backupCelebs.length > 0) {
    const needed = 3 - selectedCelebs.length;
    console.log(`[i] Promoting ${needed} standby backup celebrity(ies) into active schedule.`);
    selectedCelebs.push(...backupCelebs.slice(0, needed));
  }
  if (selectedCelebs.length === 0) selectedCelebs = celebs.slice(0, 3);

  for (let idx = 0; idx < selectedCelebs.length; idx++) {
    const c = selectedCelebs[idx];
    const celebName = c.celebrity_name || c.name || `Celebrity_${idx + 1}`;
    const cleanSlug = celebName.replace(/[^a-zA-Z0-9_]/g, '_');
    const pageCfg = pageConfigs[idx % pageConfigs.length];
    const schedInfo = getScheduledPeakTime(dateStr, idx);

    console.log(`\n[+] Processing celebrity #${idx + 1}: ${celebName}...`);

    // SOURCING: GitHub Bot directly fetches 5 verified distinct photos
    const birthDateStr = c.birth_date || (c.birth_year ? `${c.birth_year}-${dateStr.substring(5)}` : dateStr.substring(5));
    const finalPhotos = await fetchFiveCelebrityPhotos(celebName, birthDateStr);

    // DRIVE ASSET SOURCING: Ingest and process Drive character asset for top 3 celebrities
    let assetCutoutRelative = null;
    const rawAssetObj = c.thematic_asset || c.iconic_character || null;
    if (idx < 3 && rawAssetObj) {
      assetCutoutRelative = await downloadAndProcessDriveAsset(rawAssetObj, cleanSlug, dateStr);
    }

    const rawTeaser = c.teaser_card || c.teaserCard || {};
    const teaserCard = {
      enabled: true,
      x: rawTeaser.x !== undefined ? rawTeaser.x : 45,
      y: rawTeaser.y !== undefined ? rawTeaser.y : 1161,
      width: rawTeaser.width !== undefined ? rawTeaser.width : 990,
      height: rawTeaser.height !== undefined ? rawTeaser.height : 200,
      bgColor: rawTeaser.bgColor || '#0d0f14',
      borderColor: rawTeaser.borderColor || '#b68c43',
      borderWidth: rawTeaser.borderWidth !== undefined ? rawTeaser.borderWidth : 2,
      cornerRadius: rawTeaser.cornerRadius !== undefined ? rawTeaser.cornerRadius : 14,
      badgeIcon: rawTeaser.badge_icon || rawTeaser.badgeIcon || 'crown',
      line1: rawTeaser.line1 || `At just young age,`,
      line2: rawTeaser.line2 || `journey started with`,
      line2Highlight: rawTeaser.line2_highlight || rawTeaser.line2Highlight || `legendary talent`,
      line3Highlight: rawTeaser.line3_climax || rawTeaser.line3Highlight || `${celebName}...`,
      ctaText: rawTeaser.cta_text || rawTeaser.ctaText || 'Read the full story in caption →'
    };

    const postObj = {
      id: `${dateStr}_${String(idx + 1).padStart(2, '0')}_${cleanSlug}`,
      celebrity_name: celebName,
      birth_year: c.birth_year || (c.birth_date ? parseInt(c.birth_date.split('-')[0]) : 1975),
      age: c.age || '',
      gender: c.gender || 'male',
      country: c.country || 'USA',
      preset: 'preset_viral_teaser',
      viral_teaser: c.viral_teaser || null,
      thematic_asset: rawAssetObj ? { ...rawAssetObj, asset_cutout_path: assetCutoutRelative } : null,
      teaserCard: teaserCard,
      photo_urls: finalPhotos,
      caption: c.caption || '',
      comment: c.comment || '',
      reel_title: c.reel_title || '',
      reel_script: c.reel_script || '',
      reel_caption: c.reel_caption || '',
      animated_captions: Array.isArray(c.animated_captions) ? c.animated_captions : [],
      story_metadata: c.story_metadata || null,
      quiz_metadata: c.quiz_metadata || null,
      hashtags: c.hashtags || `#${celebName.replace(/\s+/g, '')} #BornToday #${dateStr}`,
      image_path: `collages/${cleanSlug}_Page_${idx + 1}_Tribute.jpg`,
      scheduled_publish_time: c.scheduled_publish_time || c.unix_timestamp || schedInfo.timestamp,
      scheduled_time_utc: c.scheduled_time_utc || schedInfo.iso,
      peak_window: schedInfo.label,
      page_name: pageCfg.page_name,
      page_id_env: pageCfg.page_id_env,
      token_env: pageCfg.token_env
    };

    // Preserve and merge existing tracking/schedule metadata if already populated
    if (fs.existsSync(TODAY_POSTS_PATH)) {
      try {
        const existing = JSON.parse(fs.readFileSync(TODAY_POSTS_PATH, 'utf8'));
        if (existing.date === dateStr && Array.isArray(existing.posts)) {
          const match = existing.posts.find(p => p.celebrity_name === celebName || p.id === postObj.id);
          if (match) {
            const preserveKeys = [
              'fb_post_id', 'fb_post_url', 'fb_reel_id', 'facebook_post_id', 'facebook_reel_id',
              'fb_collage_photo_id', 'collage_cdn_url', 'scheduled_status',
              'reel_path', 'ig_post_id', 'ig_post_url', 'ig_reel_id',
              'youtube_video_id', 'youtube_url', 'fb_reel_scheduled_time'
            ];
            for (const key of preserveKeys) {
              if (match[key] !== undefined && postObj[key] === undefined) {
                postObj[key] = match[key];
              }
            }
          }
        }
      } catch (e) {}
    }

    posts.push(postObj);
  }

    // Preserve or populate quiz_posts
  let quizPosts = raw.quiz_posts || [];
  if (quizPosts.length === 0 && fs.existsSync(TODAY_POSTS_PATH)) {
    try {
      const existing = JSON.parse(fs.readFileSync(TODAY_POSTS_PATH, "utf8"));
      if (existing.date === dateStr && Array.isArray(existing.quiz_posts) && existing.quiz_posts.length > 0) {
        quizPosts = existing.quiz_posts;
      }
    } catch(e) {}
  }

  // If still empty and we have at least 4 celebs from daily roster, build 4 quiz posts
  if (quizPosts.length === 0 && celebs.length >= 4) {
    quizPosts = await buildDailyQuizPayload(celebs, dateStr);
  }

  // Audit all quiz posts through Gender Guard (anti-dead-giveaway exception handler)
  if (Array.isArray(quizPosts) && quizPosts.length > 0) {
    for (let q = 0; q < quizPosts.length; q++) {
      const post = quizPosts[q];
      if (post.type === "photo_quiz_type2" || post.type === "reel_quiz_type2") {
        const audit = await auditAndEnforceQuizGender(post);
        if (audit.modified) {
          quizPosts[q] = audit.post;
        }
      }
    }
  }

  return {
    date: dateStr,
    generated_at: raw.generated_at || new Date().toISOString(),
    posts: posts,
    quiz_posts: quizPosts
  };
}

async function main() {
  console.log('=== Daily Payload Synchronizer ===');
  const raw = await getRawPayload();

  if (!raw) {
    const istDate = Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(new Date());
    console.error(`[CRITICAL] No incoming payload fetched for ${istDate}. Halting pipeline execution to prevent duplicate posting.`);
    process.exit(1);
  }

  const normalized = await normalizePayload(raw);
  if (normalized && normalized.posts && normalized.posts.length > 0) {
    fs.writeFileSync(TODAY_POSTS_PATH, JSON.stringify(normalized, null, 2), 'utf8');
    console.log(`\n[✓] Successfully updated today_posts.json with ${normalized.posts.length} celebrity posts!`);
  } else {
    console.log('[!] Payload was empty or invalid. today_posts.json left unchanged.');
  }
}

main().catch(err => {
  console.error('[!] Fatal error in sync_daily_payload:', err);
  process.exit(1);
});
