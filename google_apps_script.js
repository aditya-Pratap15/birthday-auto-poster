/**
 * 🌟 BORN TODAY HOLLYWOOD - PERMANENT GOOGLE DRIVE BRIDGE
 * ---------------------------------------------------------------------
 * Automatically serves the daily celebrity JSON payload AND finds/attaches
 * the 1:1 character asset images from the 'Celebrity Birthdays' Google Drive folder.
 *
 * Folder ID: 1MNnB2l0VAtat57L3ZEcx7ZtZnQUgvjUm
 *
 * How to Deploy (One-time, Takes 30 seconds):
 * 1. Open your Google Apps Script project at:
 *    https://script.google.com/
 * 2. Paste this entire code into `Code.gs`, replacing all previous contents.
 * 3. Click "Deploy" (top right) -> "Manage deployments" -> Click Edit (pencil icon).
 * 4. Under Version, select "New version".
 * 5. Under "Execute as", select: "Me" (your Google account).
 * 6. Under "Who has access", select: "Anyone" (crucial for GitHub Actions).
 * 7. Click "Deploy"!
 */

var TARGET_FOLDER_ID = "1MNnB2l0VAtat57L3ZEcx7ZtZnQUgvjUm";
var GITHUB_OWNER = "aditya-Pratap15";
var GITHUB_REPO = "birthday-auto-poster";
var GITHUB_PAT = "PASTE_YOUR_GITHUB_PAT_HERE";

function triggerGitHubDailyPoster() {
  var pat = GITHUB_PAT;
  if (!pat || pat === "PASTE_YOUR_GITHUB_PAT_HERE") {
    pat = PropertiesService.getScriptProperties().getProperty("GITHUB_PAT");
  }
  if (!pat) {
    Logger.log("Error: No GitHub Personal Access Token configured.");
    return { success: false, error: "No GitHub Personal Access Token configured." };
  }

  var url = "https://api.github.com/repos/" + GITHUB_OWNER + "/" + GITHUB_REPO + "/dispatches";
  var options = {
    method: "post",
    headers: {
      "Authorization": "Bearer " + pat,
      "Accept": "application/vnd.github.v3+json",
      "User-Agent": "Google-Apps-Script"
    },
    contentType: "application/json",
    payload: JSON.stringify({
      event_type: "new_celebrity_data"
    }),
    muteHttpExceptions: true
  };

  try {
    var res = UrlFetchApp.fetch(url, options);
    var code = res.getResponseCode();
    Logger.log("GitHub Webhook Response: " + code + " " + res.getContentText());
    return {
      success: code >= 200 && code < 300,
      statusCode: code,
      body: res.getContentText()
    };
  } catch (err) {
    Logger.log("GitHub Dispatch Error: " + err.toString());
    return { success: false, error: err.toString() };
  }
}

function doGet(e) {
  try {
    // ---------------------------------------------------------
    // 0. Manual / Webhook Trigger for GitHub Actions
    // ---------------------------------------------------------
    if (e && e.parameter && e.parameter.action === 'trigger_github') {
      var triggerRes = triggerGitHubDailyPoster();
      return ContentService.createTextOutput(JSON.stringify(triggerRes)).setMimeType(ContentService.MimeType.JSON);
    }

    var folder = DriveApp.getFolderById(TARGET_FOLDER_ID);

    // ---------------------------------------------------------
    // 0B. List Reusable B-Roll Clips from 'Nature_BRoll_Bank' Subfolder
    // ---------------------------------------------------------
    if (e && e.parameter && e.parameter.action === 'list_broll') {
      var brollFolder = getOrCreateBrollFolder(folder);
      var bFiles = brollFolder.getFiles();
      var clipList = [];
      while (bFiles.hasNext()) {
        var bf = bFiles.next();
        if (bf.getName().toLowerCase().endsWith('.mp4')) {
          clipList.push({
            id: bf.getId(),
            name: bf.getName(),
            size: bf.getSize(),
            downloadUrl: "https://drive.google.com/uc?export=download&id=" + bf.getId()
          });
        }
      }
      return ContentService.createTextOutput(JSON.stringify({
        success: true,
        folderId: brollFolder.getId(),
        files: clipList
      })).setMimeType(ContentService.MimeType.JSON);
    }

    // ---------------------------------------------------------
    // 0C. Fetch Long-Form Story JSON by Date (or newest)
    // ---------------------------------------------------------
    if (e && e.parameter && e.parameter.action === 'get_longform_story') {
      var targetDate = e.parameter.date || Utilities.formatDate(new Date(), "Asia/Kolkata", "yyyy-MM-dd");
      var exactName = "celebrity_longform_story_" + targetDate + ".json";
      var lfIter = folder.getFilesByName(exactName);
      var lfFile = lfIter.hasNext() ? lfIter.next() : null;
      if (!lfFile) {
        var allFiles = folder.getFiles();
        var newestTime = 0;
        while (allFiles.hasNext()) {
          var cand = allFiles.next();
          if (/^celebrity_longform_story_.*\.json$/i.test(cand.getName())) {
            var t = cand.getLastUpdated().getTime();
            if (t > newestTime) { newestTime = t; lfFile = cand; }
          }
        }
      }
      if (!lfFile) {
        return ContentService.createTextOutput(JSON.stringify({
          success: false,
          error: "No celebrity_longform_story JSON found for " + targetDate
        })).setMimeType(ContentService.MimeType.JSON);
      }
      return ContentService.createTextOutput(JSON.stringify({
        success: true,
        id: lfFile.getId(),
        name: lfFile.getName(),
        base64: Utilities.base64Encode(lfFile.getBlob().getBytes())
      })).setMimeType(ContentService.MimeType.JSON);
    }

    // ---------------------------------------------------------
    // 1. Direct File ID Download (Base64)
    // ---------------------------------------------------------
    if (e && e.parameter && e.parameter.fileId) {
      var file = DriveApp.getFileById(e.parameter.fileId);
      return ContentService.createTextOutput(JSON.stringify({
        success: true,
        id: file.getId(),
        name: file.getName(),
        mimeType: file.getMimeType(),
        base64: Utilities.base64Encode(file.getBlob().getBytes())
      })).setMimeType(ContentService.MimeType.JSON);
    }

    // ---------------------------------------------------------
    // 2. Fetch Asset by Celebrity Name & Optional Date
    // ---------------------------------------------------------
    if (e && e.parameter && e.parameter.action === 'get_asset' && e.parameter.name) {
      var searchName = e.parameter.name.toLowerCase().replace(/[^a-z0-9]/g, '');
      var searchDate = e.parameter.date || '';
      var filesIter = folder.getFiles();
      var matchedFile = null;

      while (filesIter.hasNext()) {
        var f = filesIter.next();
        var fName = f.getName().toLowerCase();
        if (fName.match(/\.(png|jpg|jpeg|webp)$/i)) {
          var cleanFName = fName.replace(/[^a-z0-9]/g, '');
          if (cleanFName.indexOf(searchName) !== -1) {
            if (!searchDate || fName.indexOf(searchDate) !== -1) {
              matchedFile = f;
              break;
            }
          }
        }
      }

      if (matchedFile) {
        return ContentService.createTextOutput(JSON.stringify({
          success: true,
          found: true,
          id: matchedFile.getId(),
          name: matchedFile.getName(),
          base64: Utilities.base64Encode(matchedFile.getBlob().getBytes()),
          downloadUrl: "https://drive.google.com/uc?export=download&id=" + matchedFile.getId()
        })).setMimeType(ContentService.MimeType.JSON);
      } else {
        return ContentService.createTextOutput(JSON.stringify({
          success: true,
          found: false,
          error: "No matching asset image found for " + e.parameter.name
        })).setMimeType(ContentService.MimeType.JSON);
      }
    }

    // ---------------------------------------------------------
    // 3. Default: Locate Today's JSON and Auto-Enrich with Character Assets
    // ---------------------------------------------------------
    var requestedDate = (e && e.parameter && e.parameter.date) ? e.parameter.date : null;
    var jsonFile = null;

    if (requestedDate) {
      var exactFiles = folder.getFilesByName("celebrity_birthdays_" + requestedDate + ".json");
      if (exactFiles.hasNext()) {
        jsonFile = exactFiles.next();
      } else {
        // Strict guard: Never fall back to older dates when a specific date is requested!
        return ContentService.createTextOutput(JSON.stringify({
          success: false,
          not_found: true,
          error: "No celebrity_birthdays JSON payload found for date " + requestedDate + " in Google Drive folder."
        })).setMimeType(ContentService.MimeType.JSON);
      }
    }

    // Fallback: search newest JSON file in folder
    if (!jsonFile) {
      var allJson = [];
      var fIter = folder.getFiles();
      while (fIter.hasNext()) {
        var cf = fIter.next();
        if (cf.getName().indexOf(".json") !== -1 && cf.getName().indexOf("celebrity_birthdays") !== -1) {
          allJson.push(cf);
        }
      }
      allJson.sort(function (a, b) {
        return new Date(b.getLastUpdated()) - new Date(a.getLastUpdated());
      });
      if (allJson.length > 0) jsonFile = allJson[0];
    }

    if (!jsonFile) {
      return ContentService.createTextOutput(JSON.stringify({
        success: false,
        error: "No celebrity_birthdays JSON payload found in Google Drive folder."
      })).setMimeType(ContentService.MimeType.JSON);
    }

    var jsonContent = JSON.parse(jsonFile.getBlob().getDataAsString());
    var payloadDate = jsonContent.date || requestedDate || "";
    var celebs = jsonContent.celebrities || jsonContent.posts || [];

    // Pre-index all image files in the Drive folder for quick lookup
    var imageFiles = [];
    var imgIter = folder.getFiles();
    while (imgIter.hasNext()) {
      var img = imgIter.next();
      var imgName = img.getName().toLowerCase();
      if (imgName.match(/\.(png|jpg|jpeg|webp)$/i)) {
        imageFiles.push({
          file: img,
          name: img.getName(),
          nameClean: imgName.replace(/[^a-z0-9]/g, ''),
          updated: img.getLastUpdated()
        });
      }
    }

    // Match and embed character asset for the top 3 celebrities
    for (var i = 0; i < Math.min(celebs.length, 3); i++) {
      var celeb = celebs[i];
      var cName = (celeb.celebrity_name || celeb.name || '').toLowerCase().replace(/[^a-z0-9]/g, '');
      var charName = '';
      if (celeb.iconic_character && celeb.iconic_character.character_name) {
        charName = celeb.iconic_character.character_name.toLowerCase().replace(/[^a-z0-9]/g, '');
      }

      var bestMatch = null;
      for (var j = 0; j < imageFiles.length; j++) {
        var candidate = imageFiles[j];
        // Check if filename contains celebrity name or character name
        var hasCeleb = cName && candidate.nameClean.indexOf(cName) !== -1;
        var hasChar = charName && candidate.nameClean.indexOf(charName) !== -1;
        var hasDate = payloadDate && candidate.name.indexOf(payloadDate) !== -1;

        if ((hasCeleb || hasChar) && hasDate) {
          bestMatch = candidate.file;
          break;
        } else if (hasCeleb || hasChar) {
          if (!bestMatch) bestMatch = candidate.file;
        }
      }

      if (bestMatch) {
        if (!celeb.thematic_asset) celeb.thematic_asset = {};
        celeb.thematic_asset.drive_file_id = bestMatch.getId();
        celeb.thematic_asset.drive_file_name = bestMatch.getName();
        celeb.thematic_asset.download_url = "https://drive.google.com/uc?export=download&id=" + bestMatch.getId();
        // Embed Base64 directly so GitHub Action never fails download
        celeb.thematic_asset.asset_b64 = Utilities.base64Encode(bestMatch.getBlob().getBytes());
      }
    }

    return ContentService.createTextOutput(JSON.stringify(jsonContent)).setMimeType(ContentService.MimeType.JSON);

  } catch (err) {
    return ContentService.createTextOutput(JSON.stringify({
      success: false,
      error: err.toString()
    })).setMimeType(ContentService.MimeType.JSON);
  }
}

function getOrCreateBrollFolder(parentFolder) {
  parentFolder = parentFolder || DriveApp.getFolderById(TARGET_FOLDER_ID);
  var subIter = parentFolder.getFoldersByName("Nature_BRoll_Bank");
  if (subIter.hasNext()) return subIter.next();
  return parentFolder.createFolder("Nature_BRoll_Bank");
}

function doPost(e) {
  try {
    var body = JSON.parse(e.postData.contents || "{}");
    if (body.action === "upload_broll" && body.fileName && body.base64) {
      var parentFolder = DriveApp.getFolderById(TARGET_FOLDER_ID);
      var brollFolder = getOrCreateBrollFolder(parentFolder);

      // Avoid duplicate upload if file already exists
      var existing = brollFolder.getFilesByName(body.fileName);
      if (existing.hasNext()) {
        var ef = existing.next();
        return ContentService.createTextOutput(JSON.stringify({
          success: true,
          alreadyExists: true,
          id: ef.getId(),
          downloadUrl: "https://drive.google.com/uc?export=download&id=" + ef.getId()
        })).setMimeType(ContentService.MimeType.JSON);
      }

      var bytes = Utilities.base64Decode(body.base64);
      var blob = Utilities.newBlob(bytes, "video/mp4", body.fileName);
      var created = brollFolder.createFile(blob);
      created.setSharing(DriveApp.Access.ANYONE_WITH_LINK, DriveApp.Permission.VIEW);

      return ContentService.createTextOutput(JSON.stringify({
        success: true,
        id: created.getId(),
        name: created.getName(),
        downloadUrl: "https://drive.google.com/uc?export=download&id=" + created.getId()
      })).setMimeType(ContentService.MimeType.JSON);
    }
    return ContentService.createTextOutput(JSON.stringify({ success: false, error: "Unsupported action" })).setMimeType(ContentService.MimeType.JSON);
  } catch (err) {
    return ContentService.createTextOutput(JSON.stringify({ success: false, error: err.toString() })).setMimeType(ContentService.MimeType.JSON);
  }
}

