# Long-Form Memoir Studio (35–45 Min, 65+ USA Format)

Completely standalone 16:9 long-form video pipeline, isolated from the 5-post Shorts/Facebook/Instagram automation.

## Features
- **First-Person Storyteller Voice:** Calm `0.94×` Kokoro narration (`am_michael` for male, `af_bella` for female).
- **0.85× Slow-Motion Nature B-Roll + Google Drive Reuse Bank:** Fetches bright, natural HD landscape clips from **Pixabay** (and optional **Pexels**), slows them by **15%** (`setpts=1.17647*PTS`), archives normalized clips into a shared **Google Drive** folder (`Nature_BRoll_Bank`, capped at 100 clips), and randomly mixes reused Drive clips with fresh clips on every run across any repo.
- **65+ TV-Friendly Subtitles:** `80px` regular-weight crisp white text inside a rounded dark translucent box.
- **Top-Edge Live Waveform & Fire Glitter:** `85px` speech-gated white waveform bars + subtle low-opacity fire-ember glitter.
- **Right-Side Actor Card:** `rembg` cutout with white border + drop shadow + Parrot-Green (`#4ADE80`) rounded name box.

## Google Drive Reusable B-Roll Setup (For Cross-Repo Sharing)
1. **Create Folder in Google Drive:** Create a folder named `Nature_BRoll_Bank`, open it, and copy the Folder ID from the URL (`https://drive.google.com/drive/folders/<FOLDER_ID>`).
2. **Enable Google Drive API:** In Google Cloud Console (same project you use for YouTube), click **APIs & Services → Library → Google Drive API → Enable**.
3. **Add `drive.file` (or `drive`) OAuth Scope & Get Refresh Token:** Use OAuth Playground (with your `GDRIVE_CLIENT_ID` & `GDRIVE_CLIENT_SECRET`) to authorize `https://www.googleapis.com/auth/drive` and get `GDRIVE_REFRESH_TOKEN`.
4. **Add Secrets (GitHub Actions & Local `.env`):**
   - `PIXABAY_API_KEY`
   - `GDRIVE_BROLL_FOLDER_ID`
   - `GDRIVE_CLIENT_ID`
   - `GDRIVE_CLIENT_SECRET`
   - `GDRIVE_REFRESH_TOKEN`

## Quick Local Test
```bash
node scripts/build_memoir_video.js story_template.json
```
