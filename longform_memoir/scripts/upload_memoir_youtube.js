#!/usr/bin/env node
/**
 * Standalone YouTube Long-Form Memoir Uploader (6th Daily Quota Slot)
 * - Streams 35-45 min 1080p MP4 via YouTube Data API v3 Resumable Upload
 * - Includes first-person biographical tribute disclaimer
 * - Completely separate from the 5-post Shorts automation
 */

const fs = require('fs');
const path = require('path');
const https = require('https');

const MEMOIR_DIR = path.resolve(__dirname, '..');
const OUTPUT_DIR = path.join(MEMOIR_DIR, 'output');
const PRIMARY_HASHTAGS = '#familydrama #revengestories #revenge #familyrevenge #familystory #familystories #betrayalstory #revengestory #storytime #emotionalstory #emotionalstories #karmastories #karmastory #AITA #redditfamilydrama #truestory #audiostory #BlackWomenOver50 #StoriesForTVViewers #plottwist #twistending #suspensestory #satisfyingending #familybetrayal #familysecrets #goldenchild #favoritism #toxicparents #motherinlawstories #marriagedrama #divorcestory #husbandbetrayal #husbandwifestory #justicestory #sisters #militaryfamily #protectchildren #surrogacy #chef #reckoning #dadfamilyrevenge #PaybackStoryRoom #PayBackStoryRoom #PaybackStory #CrimsonReckoningTales #calmdramastories #revengeepisodes #RevengeApple #RevengeBrokenTrust #ButtonwoodRevenge #RevengeLily #RevengeRed #RevengeDahlia';

const MUSIC_CREDITS = `🎵 Music Credits:
• "The Epic Hero" by Keys of Moon
  https://www.youtube.com/@KeysofMoonMusic
  Licensed under Creative Commons: By Attribution 3.0 (CC BY 3.0)

• "Embrace" by Sappheiros
  https://www.youtube.com/@Sappheiros
  Licensed under Creative Commons: By Attribution 3.0 (CC BY 3.0)

• "The Travelling Symphony" by Savfk
  https://www.youtube.com/@SavfkMusic
  Licensed under Creative Commons: By Attribution 4.0 (CC BY 4.0)

• "Quiet Echoes" by Brioso`;

/**
 * Compute USA Peak Evening Hours schedule timestamp (ISO-8601)
 * Targets ~6:30 PM - 8:30 PM EST (3:30 PM - 5:30 PM PST) with human-like minute/second jitter
 * (never landing on exact :00 or :30, and always >= now + 15 min).
 */
function getMemoirPeakScheduleIso(dateStr) {
  const nowSec = Math.floor(Date.now() / 1000);
  const baseDate = (dateStr && /^\d{4}-\d{2}-\d{2}$/.test(dateStr))
    ? dateStr
    : new Date().toISOString().slice(0, 10);

  // 18:45 EST = 23:45 UTC (prime USA evening peak for 65+ memoir viewers)
  let targetDate = new Date(`${baseDate}T23:45:00Z`);
  let jitterMin = Math.floor(Math.random() * 35) - 15; // -15..+19 min around 6:45 PM EST
  targetDate = new Date(targetDate.getTime() + jitterMin * 60 * 1000);
  const m = targetDate.getUTCMinutes();
  if (m === 0 || m === 30) {
    targetDate.setUTCMinutes(m + (Math.random() < 0.5 ? 4 : -3));
  }
  targetDate.setUTCSeconds(7 + Math.floor(Math.random() * 48));

  // If the target slot already passed (e.g. re-running yesterday's date), roll forward to the next upcoming USA evening peak
  while (Math.floor(targetDate.getTime() / 1000) < nowSec + 900) {
    targetDate = new Date(targetDate.getTime() + 24 * 3600 * 1000);
  }

  return targetDate.toISOString();
}

async function getAccessToken(clientId, clientSecret, refreshToken) {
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
      res.on('data', c => data += c);
      res.on('end', () => {
        try {
          const parsed = JSON.parse(data);
          if (parsed.access_token) resolve(parsed.access_token);
          else reject(new Error(`Token refresh failed: ${data}`));
        } catch (e) { reject(e); }
      });
    });
    req.on('error', reject);
    req.write(postData);
    req.end();
  });
}

async function uploadLongFormVideo(accessToken, videoPath, metadata, publishAtIso = null) {
  const fileSize = fs.statSync(videoPath).size;
  const statusObj = {
    privacyStatus: publishAtIso ? 'private' : 'public',
    selfDeclaredMadeForKids: false
  };
  if (publishAtIso) statusObj.publishAt = publishAtIso;

  const resourceBody = JSON.stringify({
    snippet: {
      title: metadata.title.slice(0, 100),
      description: metadata.description,
      tags: metadata.tags || ['classic hollywood', 'biography', 'documentary'],
      categoryId: '24'
    },
    status: statusObj
  });

  const uploadUrl = await new Promise((resolve, reject) => {
    const req = https.request({
      hostname: 'www.googleapis.com',
      port: 443,
      path: '/upload/youtube/v3/videos?uploadType=resumable&part=snippet,status',
      method: 'POST',
      headers: {
        'Authorization': `Bearer ${accessToken}`,
        'Content-Type': 'application/json; charset=UTF-8',
        'Content-Length': Buffer.byteLength(resourceBody),
        'X-Upload-Content-Length': String(fileSize),
        'X-Upload-Content-Type': 'video/mp4'
      }
    }, res => {
      let body = '';
      res.on('data', c => body += c);
      res.on('end', () => {
        if (res.statusCode === 200 && res.headers.location) resolve(res.headers.location);
        else reject(new Error(`Upload init failed (${res.statusCode}): ${body}`));
      });
    });
    req.on('error', reject);
    req.write(resourceBody);
    req.end();
  });

  return new Promise((resolve, reject) => {
    const parsedUrl = new URL(uploadUrl);
    const stream = fs.createReadStream(videoPath);
    const req = https.request({
      hostname: parsedUrl.hostname,
      port: 443,
      path: parsedUrl.pathname + parsedUrl.search,
      method: 'PUT',
      headers: {
        'Content-Length': String(fileSize),
        'Content-Type': 'video/mp4'
      }
    }, res => {
      let data = '';
      res.on('data', c => data += c);
      res.on('end', () => {
        try {
          const parsed = JSON.parse(data);
          if (parsed.id) resolve({ id: parsed.id, url: `https://www.youtube.com/watch?v=${parsed.id}` });
          else reject(new Error(`Upload failed: ${data}`));
        } catch (e) { reject(new Error(`Invalid response: ${data}`)); }
      });
    });
    req.on('error', reject);
    stream.pipe(req);
  });
}

async function uploadThumbnail(accessToken, videoId, thumbPath) {
  const buf = fs.readFileSync(thumbPath);
  const ext = path.extname(thumbPath).toLowerCase();
  const mime = ext === '.png' ? 'image/png' : 'image/jpeg';

  return new Promise((resolve, reject) => {
    const req = https.request({
      hostname: 'www.googleapis.com',
      port: 443,
      path: `/upload/youtube/v3/thumbnails/set?videoId=${encodeURIComponent(videoId)}&uploadType=media`,
      method: 'POST',
      headers: {
        'Authorization': `Bearer ${accessToken}`,
        'Content-Type': mime,
        'Content-Length': String(buf.length)
      }
    }, res => {
      let data = '';
      res.on('data', c => data += c);
      res.on('end', () => {
        if (res.statusCode >= 200 && res.statusCode < 300) resolve(true);
        else reject(new Error(`Thumbnail upload failed (${res.statusCode}): ${data}`));
      });
    });
    req.on('error', reject);
    req.write(buf);
    req.end();
  });
}

async function main() {
  const storyPath = process.argv[2] ? path.resolve(process.argv[2]) : path.join(MEMOIR_DIR, 'story_template.json');
  const story = JSON.parse(fs.readFileSync(storyPath, 'utf8'));
  const safeName = (story.celebrity_name || 'Hollywood_Legend').replace(/[^a-zA-Z0-9]/g, '_');
  const thumbSafeName = (story.celebrity_name || 'Hollywood_Legend').replace(/[^a-zA-Z0-9]+/g, '_').replace(/^_+|_+$/g, '');
  const videoPath = process.argv[3] ? path.resolve(process.argv[3]) : path.join(OUTPUT_DIR, `${safeName}_Memoir_1080p.mp4`);

  if (!fs.existsSync(videoPath)) {
    throw new Error(`Video not found: ${videoPath}`);
  }

  const clientId = (process.env.YOUTUBE_CLIENT_ID || '').trim();
  const clientSecret = (process.env.YOUTUBE_CLIENT_SECRET || '').trim();
  const refreshToken = (process.env.YOUTUBE_REFRESH_TOKEN || '').trim();
  if (!clientId || !clientSecret || !refreshToken) {
    throw new Error('Missing YOUTUBE_CLIENT_ID, YOUTUBE_CLIENT_SECRET, or YOUTUBE_REFRESH_TOKEN');
  }

  const token = await getAccessToken(clientId, clientSecret, refreshToken);
  const disclaimer = story.disclaimer || `A dramatized first-person biographical tribute inspired by the life and career of ${story.celebrity_name}.`;
  const baseDesc = `${disclaimer}\n\n${story.description || ''}`.trim();
  const description = `${baseDesc}\n\n${MUSIC_CREDITS}\n\n${PRIMARY_HASHTAGS}`.trim();
  const publishAtIso = getMemoirPeakScheduleIso(story.publish_date || story.date);

  console.log(`📤 Uploading Long-Form Memoir (${(fs.statSync(videoPath).size / (1024 * 1024)).toFixed(1)} MB)...`);
  console.log(`🗓️ Scheduled for USA Peak Hours: ${publishAtIso}`);
  const res = await uploadLongFormVideo(token, videoPath, {
    title: story.title,
    description,
    tags: story.tags
  }, publishAtIso);
  console.log(`✅ Uploaded: ${res.url}`);

  // Auto-attach Primary Option C thumbnail if present in output/
  const explicitThumb = process.argv[4] ? path.resolve(process.argv[4]) : null;
  let primaryThumb = explicitThumb && fs.existsSync(explicitThumb) ? explicitThumb : null;
  if (!primaryThumb && fs.existsSync(OUTPUT_DIR)) {
    const match = fs.readdirSync(OUTPUT_DIR)
      .filter(f => (f.startsWith(safeName) || f.startsWith(thumbSafeName)) && f.includes('Option_C_Primary') && /\.(jpg|jpeg|png)$/i.test(f))
      .sort()
      .pop();
    if (match) primaryThumb = path.join(OUTPUT_DIR, match);
  }
  if (primaryThumb) {
    await uploadThumbnail(token, res.id, primaryThumb);
    console.log(`🖼️ Attached Primary Thumbnail (Option C): ${path.basename(primaryThumb)}`);
  } else {
    console.log(`ℹ️ No Option_C_Primary thumbnail found in ${OUTPUT_DIR}; skipped thumbnail upload.`);
  }
}

main().catch(err => {
  console.error('❌ Upload Error:', err.message);
  process.exit(1);
});
