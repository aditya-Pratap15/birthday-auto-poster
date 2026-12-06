#!/usr/bin/env node
/**
 * YouTube Shorts Auto Poster & Scheduler (Node.js)
 * Automatically uploads top daily headliner vertical reels to YouTube Shorts
 * via YouTube Data API v3 Resumable Upload protocol.
 */

const fs = require('fs');
const path = require('path');
const https = require('https');

const BASE_DIR = path.resolve(__dirname, '..');
const TODAY_POSTS_PATH = path.join(BASE_DIR, 'today_posts.json');

function cleanCaptionBeats(text) {
  if (!text || typeof text !== 'string') return '';
  return text
    .replace(/\*\*Beat\s*\d+\s*[:\-–—]?\*\*\s*[:\-–—]?\s*/gi, '')
    .replace(/\*Beat\s*\d+\s*[:\-–—]?\*\s*[:\-–—]?\s*/gi, '')
    .replace(/\bBeat\s*\d+\s*[:\-–—]?\s*/gi, '')
    .split(/\r?\n+/)
    .map(line => line.trim())
    .filter(Boolean)
    .join(' ')
    .replace(/\s{2,}/g, ' ')
    .trim();
}

function formatUnicodeBold(text) {
  if (!text || typeof text !== 'string') return '';
  return text.replace(/\*\*(.+?)\*\*/g, (_, s) => {
    return Array.from(s).map(c => {
      const code = c.charCodeAt(0);
      if (code >= 65 && code <= 90) return String.fromCodePoint(0x1D5D4 + code - 65);   // A-Z
      if (code >= 97 && code <= 122) return String.fromCodePoint(0x1D5EE + code - 97);  // a-z
      if (code >= 48 && code <= 57) return String.fromCodePoint(0x1D7EC + code - 48);   // 0-9
      return c;
    }).join('');
  });
}


// Verified OAuth credentials (configurable via GitHub Secrets)
const DEFAULT_CLIENT_ID = (process.env.YOUTUBE_CLIENT_ID || '').trim();
const DEFAULT_CLIENT_SECRET = (process.env.YOUTUBE_CLIENT_SECRET || '').trim();
const DEFAULT_REFRESH_TOKEN = (process.env.YOUTUBE_REFRESH_TOKEN || '').trim();

/**
 * Compute day-of-week-aware YouTube Shorts publish timestamp (seconds)
 * based on YouTube Studio "When your viewers are on YouTube" (IST) insights,
 * with human-like minute & second jitter (never landing on exact :00 or :30).
 */
function getHumanYouTubeScheduleTs(dateStr, slotIndex) {
  const nowTs = Math.floor(Date.now() / 1000);
  const baseDateStr = (dateStr && /^\d{4}-\d{2}-\d{2}$/.test(dateStr))
    ? dateStr
    : new Date(Date.now() + 5.5 * 3600 * 1000).toISOString().slice(0, 10);

  // Midnight IST for baseDateStr
  const midnightIstMs = new Date(`${baseDateStr}T00:00:00+05:30`).getTime();
  const istDay = new Date(`${baseDateStr}T12:00:00+05:30`).getUTCDay(); // 0=Sun..6=Sat

  // Base offsets in minutes from midnight IST (slots 0..4: H1, Q1, H2, Q2, H3)
  let baseMinutesBySlot;
  if (istDay === 0 || istDay === 5 || istDay === 6) {
    // Sun / Fri / Sat: strong 10 PM -> 5 AM peak tail
    baseMinutesBySlot = [22 * 60 + 10, 23 * 60 + 45, 25 * 60 + 20, 26 * 60 + 50, 28 * 60 + 25];
  } else if (istDay === 1) {
    // Mon: ultra-bright 11 PM -> 5 AM window
    baseMinutesBySlot = [22 * 60 + 25, 23 * 60 + 50, 25 * 60 + 15, 26 * 60 + 45, 28 * 60 + 15];
  } else {
    // Tue / Wed / Thu: brightest core 11 PM -> 4 AM before 5 AM fade
    baseMinutesBySlot = [22 * 60 + 40, 24 * 60 + 5, 25 * 60 + 25, 26 * 60 + 40, 27 * 60 + 55];
  }

  const baseMin = baseMinutesBySlot[slotIndex] ?? (22 * 60 + 15 + slotIndex * 90);
  // Random jitter: -12 to +12 minutes, avoiding :00 and :30
  let jitterMin = Math.floor(Math.random() * 25) - 12;
  let finalTotalMin = baseMin + jitterMin;
  let modMin = ((finalTotalMin % 60) + 60) % 60;
  if (modMin === 0 || modMin === 30) {
    finalTotalMin += (Math.random() < 0.5 ? 3 : -4);
  }

  // Random seconds: 4 to 56 (never :00)
  const randSec = 4 + Math.floor(Math.random() * 53);
  const targetTs = Math.floor(midnightIstMs / 1000) + finalTotalMin * 60 + randSec;

  return Math.max(targetTs, nowTs + 900);
}

/**
 * Exchange refresh token for fresh OAuth access token
 */
async function getYouTubeAccessToken(clientId, clientSecret, refreshToken) {
  const postData = new URLSearchParams({
    client_id: clientId,
    client_secret: clientSecret,
    refresh_token: refreshToken,
    grant_type: 'refresh_token'
  }).toString();

  return new Promise((resolve, reject) => {
    const req = https.request({
      hostname: 'oauth2.googleapis.com',
      port: 443,
      path: '/token',
      method: 'POST',
      headers: {
        'Content-Type': 'application/x-www-form-urlencoded',
        'Content-Length': Buffer.byteLength(postData)
      }
    }, res => {
      let data = '';
      res.on('data', chunk => data += chunk);
      res.on('end', () => {
        try {
          const parsed = JSON.parse(data);
          if (parsed.access_token) {
            resolve(parsed.access_token);
          } else {
            reject(new Error(`Failed to refresh token: ${data}`));
          }
        } catch (e) {
          reject(new Error(`Invalid JSON in token refresh response: ${data}`));
        }
      });
    });

    req.on('error', err => reject(err));
    req.write(postData);
    req.end();
  });
}

/**
 * Upload video to YouTube using Resumable Upload
 */
async function uploadYouTubeShort(accessToken, videoPath, metadata, scheduledPublishTime = null) {
  if (!fs.existsSync(videoPath)) {
    return { success: false, error: `Video file not found at ${videoPath}` };
  }

  const fileSize = fs.statSync(videoPath).size;
  const nowTs = Math.floor(Date.now() / 1000);

  // 1. Prepare video resource metadata
  const isScheduled = scheduledPublishTime && (scheduledPublishTime > nowTs + 600);
  const statusObj = {
    privacyStatus: isScheduled ? 'private' : 'public',
    selfDeclaredMadeForKids: false
  };

  if (isScheduled) {
    statusObj.publishAt = new Date(scheduledPublishTime * 1000).toISOString();
  }

  const resourceBody = JSON.stringify({
    snippet: {
      title: metadata.title.slice(0, 100),
      description: metadata.description,
      tags: metadata.tags || ['shorts', 'borntoday', 'hollywood', 'celebrity'],
      categoryId: '24' // Entertainment
    },
    status: statusObj
  });

  // 2. Initialize Resumable Upload session
  const uploadUrl = await new Promise((resolve, reject) => {
    const req = https.request({
      hostname: 'www.googleapis.com',
      port: 443,
      path: '/upload/youtube/v3/videos?uploadType=resumable&part=snippet,status',
      method: 'POST',
      headers: {
        'Authorization': `Bearer ${accessToken}`,
        'Content-Type': 'application/json; charset=UTF-8',
        'X-Upload-Content-Length': String(fileSize),
        'X-Upload-Content-Type': 'video/mp4'
      }
    }, res => {
      let data = '';
      res.on('data', chunk => data += chunk);
      res.on('end', () => {
        const location = res.headers['location'];
        if (location) {
          resolve(location);
        } else {
          reject(new Error(`Upload init failed (${res.statusCode}): ${data}`));
        }
      });
    });

    req.on('error', err => reject(err));
    req.write(resourceBody);
    req.end();
  });

  // 3. Upload binary video stream
  return new Promise((resolve, reject) => {
    const parsedUrl = new URL(uploadUrl);
    const videoStream = fs.createReadStream(videoPath);

    const req = https.request({
      hostname: parsedUrl.hostname,
      port: 443,
      path: parsedUrl.pathname + parsedUrl.search,
      method: 'PUT',
      headers: {
        'Content-Length': fileSize,
        'Content-Type': 'video/mp4'
      }
    }, res => {
      let data = '';
      res.on('data', chunk => data += chunk);
      res.on('end', () => {
        try {
          const video = JSON.parse(data);
          if (video.id) {
            resolve({
              success: true,
              id: video.id,
              url: `https://www.youtube.com/shorts/${video.id}`,
              isScheduled: isScheduled
            });
          } else {
            resolve({ success: false, error: data });
          }
        } catch (e) {
          resolve({ success: false, error: data });
        }
      });
    });

    req.on('error', err => resolve({ success: false, error: err.message }));
    videoStream.pipe(req);
  });
}

function deleteVideo(accessToken, videoId) {
  return new Promise((resolve) => {
    const req = https.request({
      hostname: 'www.googleapis.com',
      port: 443,
      path: `/youtube/v3/videos?id=${videoId}`,
      method: 'DELETE',
      headers: { 'Authorization': `Bearer ${accessToken}` }
    }, res => {
      let data = '';
      res.on('data', chunk => data += chunk);
      res.on('end', () => {
        console.log(`    [🗑️] YouTube delete result for ${videoId}: HTTP ${res.statusCode}`);
        resolve(res.statusCode === 204 || res.statusCode === 200 || res.statusCode === 404);
      });
    });
    req.on('error', err => {
      console.warn(`    [!] Error deleting video ${videoId}:`, err.message);
      resolve(false);
    });
    req.end();
  });
}

function youtubeGetJson(accessToken, apiPath) {
  return new Promise((resolve) => {
    https.get({
      hostname: 'www.googleapis.com',
      port: 443,
      path: apiPath,
      headers: { 'Authorization': 'Bearer ' + accessToken }
    }, res => {
      let data = '';
      res.on('data', chunk => data += chunk);
      res.on('end', () => {
        try {
          resolve(JSON.parse(data));
        } catch (e) {
          resolve(null);
        }
      });
    }).on('error', () => resolve(null));
  });
}

/**
 * Fetch the last 25 uploaded videos using channels.list (1 unit) + playlistItems.list (1 unit)
 * instead of search.list (100 units), saving 98 quota units per run.
 */
async function searchMyRecentVideos(accessToken) {
  const channelData = await youtubeGetJson(
    accessToken,
    '/youtube/v3/channels?part=contentDetails&mine=true'
  );
  const uploadsPlaylistId =
    channelData &&
    channelData.items &&
    channelData.items[0] &&
    channelData.items[0].contentDetails &&
    channelData.items[0].contentDetails.relatedPlaylists &&
    channelData.items[0].contentDetails.relatedPlaylists.uploads;

  if (!uploadsPlaylistId) return [];

  const playlistData = await youtubeGetJson(
    accessToken,
    `/youtube/v3/playlistItems?part=snippet&playlistId=${encodeURIComponent(uploadsPlaylistId)}&maxResults=25`
  );
  const items = (playlistData && playlistData.items) || [];

  // Normalize to the { id: { videoId }, snippet } shape expected by callers
  return items
    .filter(item => item && item.snippet && item.snippet.resourceId && item.snippet.resourceId.videoId)
    .map(item => ({
      id: { videoId: item.snippet.resourceId.videoId },
      snippet: item.snippet
    }));
}

async function main() {
  console.log('======================================================');
  console.log('🎬 YouTube Shorts Auto Poster - Born Today Hollywood');
  console.log('======================================================\n');

  const isForce = process.argv.includes('--force') || process.argv.includes('--replace') || process.env.FORCE_REPLACE === 'true' || process.env.FORCE_RUN === 'true';
  if (isForce) {
    console.log('[⚡] FORCE RE-UPLOAD ACTIVE: Existing YouTube Shorts will be deleted and replaced with new reels.\n');
  }

  if (!fs.existsSync(TODAY_POSTS_PATH)) {
    console.error(`[!] today_posts.json not found at ${TODAY_POSTS_PATH}`);
    process.exit(1);
  }

    if (!DEFAULT_CLIENT_ID || !DEFAULT_CLIENT_SECRET || !DEFAULT_REFRESH_TOKEN) {
    console.error('[!] Missing YouTube credentials. Please set YOUTUBE_CLIENT_ID, YOUTUBE_CLIENT_SECRET, and YOUTUBE_REFRESH_TOKEN in environment / GitHub Secrets.');
    process.exit(1);
  }

  const data = JSON.parse(fs.readFileSync(TODAY_POSTS_PATH, 'utf8'));
  const posts = data.posts || [];

  const istDateStr = Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(new Date());
  if (data.date && data.date !== istDateStr && !isForce) {
    console.warn(`[SAFETY GUARD] today_posts.json date (${data.date}) does not match current IST date (${istDateStr}). Halting YouTube upload to prevent duplicate/stale uploads!`);
    process.exit(0);
  }

  if (posts.length === 0) {
    console.log('[i] No posts found for today in today_posts.json.');
    process.exit(0);
  }

  console.log('[🔑] Refreshing Google OAuth Access Token...');
  let accessToken;
  try {
    accessToken = await getYouTubeAccessToken(DEFAULT_CLIENT_ID, DEFAULT_CLIENT_SECRET, DEFAULT_REFRESH_TOKEN);
    console.log('[✅] Google OAuth Access Token refreshed successfully!\n');
  } catch (err) {
    console.error(`[!] Failed to authenticate with YouTube:`, err.message);
    process.exit(1);
  }

  // Live Channel Video Sync: Prevent duplicate upload attempts if already scheduled on channel
  let recentUploads = [];
  try {
    recentUploads = await searchMyRecentVideos(accessToken);
    if (recentUploads.length > 0) {
      console.log(`[🛡️ YouTube Protection] Found ${recentUploads.length} recent videos on YouTube Channel.`);
    }
  } catch (e) {
    console.warn(`[!] Could not fetch channel recent videos: ${e.message}`);
  }

  // Top 3 headliners only for YouTube Shorts to prevent algorithm cannibalization
  const topHeadliners = posts.slice(0, 3);
  console.log(`[i] Processing top ${topHeadliners.length} headliners for YouTube Shorts...\n`);

  for (let i = 0; i < topHeadliners.length; i++) {
    const post = topHeadliners[i];
    const celebName = post.celebrity_name;
    const safeName = (celebName || '').replace(/[^a-zA-Z0-9]/g, '_');

    // Adopt already-uploaded Short if found on channel
    if (!post.youtube_video_id && recentUploads.length > 0 && !isForce) {
      const storyTitle = (post.story_metadata && post.story_metadata.title) || post.reel_title || '';
      const blindPrefix = storyTitle.replace(/#shorts/gi, '').trim().toLowerCase().slice(0, 25);
      const match = recentUploads.find(item => {
        const title = ((item.snippet && item.snippet.title) || '').toLowerCase();
        return title.includes(celebName.toLowerCase()) || (blindPrefix && title.includes(blindPrefix));
      });
      if (match && match.id && match.id.videoId) {
        post.youtube_video_id = match.id.videoId;
        post.youtube_url = `https://www.youtube.com/shorts/${match.id.videoId}`;
        console.log(`[🛡️ Adopted] Short already uploaded to YouTube Channel for ${celebName}: ${match.id.videoId}`);
        fs.writeFileSync(TODAY_POSTS_PATH, JSON.stringify(data, null, 2), 'utf8');
      }
    }

    if (isForce && post.youtube_video_id) {
      console.log(`[🔄] Force replace active: deleting old YouTube Short for ${celebName} (${post.youtube_video_id})...`);
      await deleteVideo(accessToken, post.youtube_video_id);
      delete post.youtube_video_id;
      delete post.youtube_url;
      fs.writeFileSync(TODAY_POSTS_PATH, JSON.stringify(data, null, 2), 'utf8');
    } else if (post.youtube_video_id) {
      console.log(`[i] YouTube Short for ${celebName} already uploaded (${post.youtube_video_id}), skipping.`);
      continue;
    }

    let reelPath = post.reel_path ? path.resolve(BASE_DIR, post.reel_path) : '';
    if (!reelPath || !fs.existsSync(reelPath)) {
      const fallbackReel = path.join(BASE_DIR, 'reels', `${safeName}_Reel.mp4`);
      if (fs.existsSync(fallbackReel)) reelPath = fallbackReel;
    }

    if (!reelPath || !fs.existsSync(reelPath)) {
      console.log(`[i] No vertical reel found for ${celebName}, skipping YouTube Short.`);
      continue;
    }

    // Day-of-week-aware YouTube peak scheduling (slots 0, 2, 4) with human-like minute & second jitter
    const ytSchedTs = getHumanYouTubeScheduleTs(data.date, i * 2);
    const ytIstStr = new Date(ytSchedTs * 1000).toLocaleString('en-IN', { timeZone: 'Asia/Kolkata', hour12: true });

    // Part 1: Story Metadata (intrigue-driven title + keyword-rich description + 3-5 focused hashtags)
    const storyMeta = post.story_metadata || {};
    let rawTitle = (storyMeta.title || post.reel_title || '').trim();
    if (!rawTitle) {
      rawTitle = `The Wild True Story Behind This Hollywood Legend #shorts`;
    } else if (!/#shorts/i.test(rawTitle)) {
      rawTitle = `${rawTitle} #shorts`;
    }
    const title = rawTitle.slice(0, 95);

    const storyHashtagsArr = Array.isArray(storyMeta.hashtags)
      ? storyMeta.hashtags.map(h => h.startsWith('#') ? h : `#${h}`)
      : (typeof storyMeta.hashtags === 'string' && storyMeta.hashtags.trim()
        ? storyMeta.hashtags.trim().split(/\s+/)
        : ['#shorts', '#borntoday', `#${safeName.replace(/_/g, '')}`, '#hollywoodhistory', '#movietrivia']);
    const storyHashtagLine = storyHashtagsArr.slice(0, 5).join(' ');

    let rawDescription;
    if (storyMeta.description && storyMeta.description.trim()) {
      rawDescription = `${storyMeta.description.trim()}\n\n${storyHashtagLine}`;
    } else {
      const debatePrompt = cleanCaptionBeats(post.comment || '');
      const cleanedCaption = cleanCaptionBeats(post.reel_caption || post.caption || '');
      rawDescription =
        (debatePrompt ? `💬 ${debatePrompt}\n\n` : '') +
        (cleanedCaption ? `${cleanedCaption}\n\n` : '') +
        `Subscribe to Born Today Hollywood for daily celebrity birthdays and untold cinema stories!\n\n` +
        storyHashtagLine;
    }
    const description = formatUnicodeBold(rawDescription);

    const tags = Array.from(new Set([
      ...storyHashtagsArr.map(h => h.replace(/^#/, '').toLowerCase()),
      celebName,
      'hollywood history',
      'movie trivia'
    ])).slice(0, 10);

    console.log(`[📤] Uploading YouTube Short for: ${celebName} (Scheduled: ${ytIstStr} IST)...`);
    const uploadRes = await uploadYouTubeShort(accessToken, reelPath, {
      title,
      description,
      tags
    }, ytSchedTs);

    if (uploadRes.success && uploadRes.id) {
      post.youtube_video_id = uploadRes.id;
      post.youtube_url = uploadRes.url;
      if (uploadRes.isScheduled) {
        console.log(`    [✅] SUCCESS! Short Scheduled on YouTube! ID: ${uploadRes.id}`);
        console.log(`    [🔗] Short Link: ${uploadRes.url}`);
      } else {
        console.log(`    [✅] SUCCESS! Short Published live to YouTube! ID: ${uploadRes.id}`);
        console.log(`    [🔗] Short Link: ${uploadRes.url}`);
      }

      fs.writeFileSync(TODAY_POSTS_PATH, JSON.stringify(data, null, 2), 'utf8');
    } else {
      console.error(`    [!] YouTube Upload Error:`, uploadRes.error || uploadRes);
    }

    // Polite 5s delay between YouTube uploads
    if (i < topHeadliners.length - 1) {
      console.log(`    Waiting 5 seconds before next upload...`);
      await new Promise(r => setTimeout(r, 5000));
    }
  }

    // -------------------------------------------------------------
  // Video Quiz Reels for YouTube Shorts (Type 1 & Type 2)
  // -------------------------------------------------------------
  const quizPosts = data.quiz_posts || [];
  const videoQuizzes = quizPosts.filter(q => q.type && q.type.startsWith('reel_'));

  if (videoQuizzes.length > 0) {
    console.log(`\n======================================================`);
    console.log(`🎬 Processing ${videoQuizzes.length} Video Quiz Reels for YouTube Shorts...`);
    console.log(`======================================================\n`);

    for (let qIdx = 0; qIdx < videoQuizzes.length; qIdx++) {
      const q = videoQuizzes[qIdx];
      const celebName = q.celebrity_name;
      const safeName = (celebName || '').replace(/[^a-zA-Z0-9]/g, '_');

      // Adopt already-uploaded Quiz Short if found on channel
      if (!q.youtube_video_id && recentUploads.length > 0 && !isForce) {
        const match = recentUploads.find(item => {
          const title = (item.snippet && item.snippet.title) || '';
          return title.toLowerCase().includes(celebName.toLowerCase()) || (title.includes('QUIZ') && title.toLowerCase().includes(celebName.toLowerCase()));
        });
        if (match && match.id && match.id.videoId) {
          q.youtube_video_id = match.id.videoId;
          q.youtube_url = `https://www.youtube.com/shorts/${match.id.videoId}`;
          console.log(`[🛡️ Adopted] Quiz Short already uploaded to YouTube Channel for ${celebName}: ${match.id.videoId}`);
          fs.writeFileSync(TODAY_POSTS_PATH, JSON.stringify(data, null, 2), 'utf8');
        }
      }

      if (isForce && q.youtube_video_id) {
        console.log(`[🔄] Force replace active: deleting old YouTube Quiz Short for ${celebName} (${q.youtube_video_id})...`);
        await deleteVideo(accessToken, q.youtube_video_id);
        delete q.youtube_video_id;
        delete q.youtube_url;
        fs.writeFileSync(TODAY_POSTS_PATH, JSON.stringify(data, null, 2), 'utf8');
      } else if (q.youtube_video_id) {
        console.log(`[i] YouTube Quiz Short for ${celebName} already uploaded (${q.youtube_video_id}), skipping.`);
        continue;
      }

      let reelPath = q.reel_path ? path.resolve(BASE_DIR, q.reel_path) : '';
      if (!reelPath || !fs.existsSync(reelPath)) {
        console.log(`[!] Video quiz reel file not found at ${q.reel_path}, skipping.`);
        continue;
      }

      // Day-of-week-aware YouTube peak scheduling (slots 1, 3) with human-like minute & second jitter
      const schedTs = getHumanYouTubeScheduleTs(data.date, qIdx * 2 + 1);
      const qIstStr = new Date(schedTs * 1000).toLocaleString('en-IN', { timeZone: 'Asia/Kolkata', hour12: true });

      // Part 2: Quiz Metadata (era/difficulty challenge title + trivia description + 3-5 focused hashtags)
      const quizMeta = q.quiz_metadata || {};
      let rawQuizTitle = (quizMeta.title || '').trim();
      if (!rawQuizTitle) {
        rawQuizTitle = q.type === 'reel_quiz_type1'
          ? `Can You Guess This Hollywood Star in 5 Seconds? #shorts`
          : `99% Fail This Classic Movie Star Quiz #shorts`;
      } else if (!/#shorts/i.test(rawQuizTitle)) {
        rawQuizTitle = `${rawQuizTitle} #shorts`;
      }
      const title = rawQuizTitle.slice(0, 95);

      const quizHashtagsArr = Array.isArray(quizMeta.hashtags)
        ? quizMeta.hashtags.map(h => h.startsWith('#') ? h : `#${h}`)
        : (typeof quizMeta.hashtags === 'string' && quizMeta.hashtags.trim()
          ? quizMeta.hashtags.trim().split(/\s+/)
          : ['#shorts', '#movietrivia', '#celebrityquiz', '#cinematrivia', '#borntoday']);
      const quizHashtagLine = quizHashtagsArr.slice(0, 5).join(' ');

      let rawDescription;
      if (quizMeta.description && quizMeta.description.trim()) {
        rawDescription = `${quizMeta.description.trim()}\n\n${quizHashtagLine}`;
      } else {
        rawDescription =
          `Can you guess which Hollywood star is celebrating their birthday today? Test your cinema knowledge in today's daily trivia challenge!\n\n` +
          `Lock in your answer (A, B, C, or D) before the clock runs out! Did you get it right on the first try?\n` +
          `Follow Born Today Hollywood for daily movie trivia and celebrity birthday quizzes.\n\n` +
          quizHashtagLine;
      }
      const description = formatUnicodeBold(rawDescription);
      const tags = Array.from(new Set([
        ...quizHashtagsArr.map(h => h.replace(/^#/, '').toLowerCase()),
        'movie trivia',
        'celebrity quiz',
        'cinema trivia'
      ])).slice(0, 10);

      console.log(`[🎬] Uploading YouTube Quiz Short for: ${celebName} (${q.type}) (Scheduled: ${qIstStr} IST)...`);
      const uploadRes = await uploadYouTubeShort(accessToken, reelPath, {
        title,
        description,
        tags
      }, schedTs);

      if (uploadRes.success && uploadRes.id) {
        q.youtube_video_id = uploadRes.id;
        q.youtube_url = uploadRes.url;
        if (uploadRes.isScheduled) {
          console.log(`    [✅] SUCCESS! Quiz Short Scheduled on YouTube! ID: ${uploadRes.id}`);
          console.log(`    [🔗] Link: ${uploadRes.url}`);
        } else {
          console.log(`    [✅] SUCCESS! Quiz Short Published live to YouTube! ID: ${uploadRes.id}`);
          console.log(`    [🔗] Link: ${uploadRes.url}`);
        }
        fs.writeFileSync(TODAY_POSTS_PATH, JSON.stringify(data, null, 2), 'utf8');
      } else {
        console.error(`    [!] YouTube Upload Error for ${celebName}:`, uploadRes.error || uploadRes);
      }

      console.log(`    Waiting 5 seconds before next upload...`);
      await new Promise(r => setTimeout(r, 5000));
    }
  }

  console.log('\n[🎬] YouTube Shorts processing complete!');
}

main().catch(err => {
  console.error('[!] Fatal YouTube Script Error:', err);
  try {
    fs.writeFileSync(path.join(BASE_DIR, 'youtube_error.log'), String(err.stack || err.message || err), 'utf8');
  } catch(e) {}
  process.exit(1);
});
