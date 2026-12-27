const path = require("path");
const fs = require("fs");
const axios = require("axios");
const VideoTask = require("../models/video.model");
const User = require("../models/user.model");
const Thread = require("../models/thread.model");
const { parseExcel, validateRows, parseProductLinks, extractShopeeIds } = require("../utils/excel-parser");

const CONFIG_PATH = path.join(__dirname, "../database/country_import_config.json");
const DEFAULT_DB_LOOKUP_URL = process.env.DB_LOOKUP_URL || "https://db.aptm.io.vn/api/products/lookup";
const DEFAULT_DB_LOOKUP_API_KEY = process.env.DB_LOOKUP_API_KEY || "shopee_secret_2026";
const VIDEO_EXT_RE = /\.(mp4|mov|avi|mkv|webm|flv|m4v)$/i;
const IGNORED_SUBDIR_NAMES = new Set([
  "temp",
  "tmp",
  "trash",
  "recycle",
  "$recycle.bin",
  "system volume information"
]);

function isIgnoredSubdir(name) {
  const clean = String(name || "").trim();
  if (!clean || clean.startsWith(".")) return true;
  return IGNORED_SUBDIR_NAMES.has(clean.toLowerCase());
}

function getSubdirSortKey(name) {
  const s = String(name || "").trim();
  let m = s.match(/^(\d{1,2})[-_./](\d{1,2})[-_./](\d{4})$/);
  if (m) {
    return `0:${m[3]}${m[2].padStart(2, "0")}${m[1].padStart(2, "0")}`;
  }
  m = s.match(/^(\d{4})[-_./](\d{1,2})[-_./](\d{1,2})$/);
  if (m) {
    return `0:${m[1]}${m[2].padStart(2, "0")}${m[3].padStart(2, "0")}`;
  }
  return `1:${s.toLowerCase()}`;
}

function compareSubdirNames(a, b) {
  const ka = getSubdirSortKey(a);
  const kb = getSubdirSortKey(b);
  if (ka !== kb) return ka < kb ? -1 : 1;
  return String(a).localeCompare(String(b), undefined, { numeric: true, sensitivity: "base" });
}

function scanVideoFolderTree(rootDir, maxDepth = 4) {
  let total = 0;
  let videoCount = 0;
  let subfolderCount = 0;
  const sampleVideos = [];
  const queue = [{ dir: rootDir, rel: "", depth: 0 }];

  while (queue.length > 0) {
    const { dir, rel, depth } = queue.shift();
    let entries;
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch (err) {
      if (depth === 0) throw err;
      continue;
    }
    const childDirs = [];
    for (const ent of entries) {
      if (ent.isDirectory()) {
        if (depth < maxDepth && !isIgnoredSubdir(ent.name)) {
          childDirs.push(ent.name);
        }
      } else if (ent.isFile()) {
        total++;
        if (VIDEO_EXT_RE.test(ent.name)) {
          videoCount++;
          if (sampleVideos.length < 50) {
            sampleVideos.push(rel ? `${rel}/${ent.name}` : ent.name);
          }
        }
      }
    }
    childDirs.sort(compareSubdirNames);
    subfolderCount += childDirs.length;
    for (let i = childDirs.length - 1; i >= 0; i--) {
      const name = childDirs[i];
      queue.unshift({
        dir: path.join(dir, name),
        rel: rel ? `${rel}/${name}` : name,
        depth: depth + 1
      });
    }
  }

  return { total, videoCount, subfolderCount, videos: sampleVideos };
}
const MARKET_DOMAINS = {
  PH: "shopee.ph",
  VN: "shopee.vn",
  MY: "shopee.com.my",
  TH: "shopee.co.th",
  ID: "shopee.co.id",
  SG: "shopee.sg",
  TW: "shopee.tw",
  BR: "shopee.com.br",
  MX: "shopee.com.mx",
  CO: "shopee.com.co",
  CL: "shopee.cl"
};
const DEFAULT_HASHTAGS = {
  vn: "Gía siêu rẻ #LuotVuiMuaLien #shopeevideo #ShopeeCreator #hangmoive",
  ph: "#ShopeeFinds #ShopeeBudol #BudolFinds #ShopeeHaul #TikTokMadeMeBuyIt #AddToCartPH #CheckoutNa #SulitFinds #BestFindsPH #ShopeeSale #ShopeeDeals #ShopeeAffiliate #ShopeeVideo #OnlineShoppingPH",
  my: "#ShopeeAffiliate #LagiMurah #ShopeeVoucher #ShopeeDeals #ShopeeSale #ShopeePromo #Murah #Viral #Trending",
  id: "",
  th: "#ShopeeVideo #ShopeeTH #รีวิวช้อปปี้ #ของดีบอกต่อ #ป้ายยา #ShopeeAffiliate #ถูกและดี"
};

async function downloadExcelFromDrive(url) {
  if (!url || typeof url !== "string") {
    throw new Error("Link Google Drive không hợp lệ hoặc để trống");
  }
  let downloadUrl = "";
  const spreadsheetMatch = url.match(/docs\.google\.com\/spreadsheets\/d\/([a-zA-Z0-9_-]+)/);
  if (spreadsheetMatch) {
    downloadUrl = "https://docs.google.com/spreadsheets/d/" + spreadsheetMatch[1] + "/export?format=xlsx";
  }
  if (!downloadUrl) {
    const fileMatch = url.match(/drive\.google\.com\/file\/d\/([a-zA-Z0-9_-]+)/);
    if (fileMatch) {
      downloadUrl = "https://drive.google.com/uc?export=download&id=" + fileMatch[1];
    }
  }
  if (!downloadUrl) {
    const ucMatch = url.match(/drive\.google\.com\/uc\?.*id=([a-zA-Z0-9_-]+)/);
    if (ucMatch) {
      downloadUrl = "https://drive.google.com/uc?export=download&id=" + ucMatch[1];
    }
  }
  if (!downloadUrl) {
    throw new Error("Link Google Drive không hợp lệ");
  }

  const uploadsDir = path.join(process.cwd(), "uploads");
  if (!fs.existsSync(uploadsDir)) {
    fs.mkdirSync(uploadsDir, { recursive: true });
  }

  // Extract unique file/sheet ID for caching
  const sheetIdMatch = url.match(/([a-zA-Z0-9_-]{25,})/);
  const cacheKey = sheetIdMatch ? sheetIdMatch[1] : null;
  if (cacheKey) {
    const cachePath = path.join(uploadsDir, `drive_cache_${cacheKey}.xlsx`);
    if (fs.existsSync(cachePath)) {
      try {
        const stats = fs.statSync(cachePath);
        const ageMs = Date.now() - stats.mtimeMs;
        // If downloaded within 3 minutes (180,000ms), reuse cache instantly!
        if (ageMs < 180000 && stats.size > 1000) {
          console.log(`⚡ [Google Sheet Cache] Dùng bản đệm cache (${Math.round(ageMs/1000)}s cũ):`, cachePath);
          return cachePath;
        }
      } catch(e) {}
    }
  }

  let response = null;
  let lastErr = null;
  for (let attempt = 1; attempt <= 3; attempt++) {
    try {
      response = await axios({
        method: "GET",
        url: downloadUrl,
        responseType: "arraybuffer",
        timeout: 30000,
        maxRedirects: 5,
        proxy: false,
        headers: {
          "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36"
        }
      });
      if (response && response.data) break;
    } catch (err) {
      lastErr = err;
      if (attempt < 3) {
        await new Promise(r => setTimeout(r, 1500));
      }
    }
  }

  if (!response || !response.data) {
    throw new Error(lastErr ? lastErr.message : "Không thể tải file từ Google Drive");
  }

  const destPath = cacheKey 
    ? path.join(uploadsDir, `drive_cache_${cacheKey}.xlsx`)
    : path.join(uploadsDir, "drive_excel_" + Date.now() + ".xlsx");
  fs.writeFileSync(destPath, Buffer.from(response.data));

  return destPath;
}

function normalizeAccountList(rawList) {
  let arr = [];
  if (Array.isArray(rawList)) {
    arr = rawList;
  } else if (typeof rawList === "string") {
    arr = rawList.split(/[\r\n,;|\t ]+/);
  }
  const out = [];
  const seen = new Set();
  for (const item of arr) {
    const clean = String(item || "").trim();
    if (!clean) continue;
    const key = clean.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(clean);
  }
  return out;
}

function extractItemIdFromFilename(filename) {
  const stem = path.parse(String(filename || "")).name;
  if (/^\d{6,}$/.test(stem)) {
    const num = Number(stem);
    return Number.isSafeInteger(num) ? num : null;
  }
  const matches = stem.match(/\d{6,18}/g);
  if (!matches || matches.length === 0) return null;
  matches.sort((a, b) => b.length - a.length);
  const num = Number(matches[0]);
  return Number.isSafeInteger(num) ? num : null;
}

function extractDedupedLinksFromItem(item, market, minLinksNum) {
  const rawSix = String(item?.six_links || "").trim();
  const candidates = [];
  if (rawSix) {
    const formatted = rawSix.replace(/https:\/\//g, "|https://");
    const parts = formatted.split(/[\r\n|]+/);
    for (const part of parts) {
      const u = part.trim();
      if (u && u.startsWith("http")) candidates.push(u);
    }
  }
  // If minLinks == 1 and six_links is empty, allow falling back to product_url
  if (candidates.length === 0 && minLinksNum <= 1) {
    let fallbackUrl = String(item?.product_url || "").trim();
    if (!fallbackUrl && item?.shop_id && item?.item_id) {
      const domain = MARKET_DOMAINS[String(market || "").toUpperCase()] || "shopee.ph";
      fallbackUrl = `https://${domain}/product/${item.shop_id}/${item.item_id}`;
    }
    if (fallbackUrl && fallbackUrl.startsWith("http")) {
      candidates.push(fallbackUrl);
    }
  }

  const deduped = [];
  const seenKeys = new Set();
  for (const url of candidates) {
    const ids = extractShopeeIds(url);
    if (!ids) continue;
    const dedupKey = `${ids.shop_id}:${ids.item_id}`;
    if (seenKeys.has(dedupKey)) continue;
    seenKeys.add(dedupKey);
    deduped.push({ ...ids, link: url });
    if (deduped.length >= 6) break;
  }
  return deduped;
}

let _dailyLimitCache = { mtimeMs: -1, byUsername: new Map(), byCountry: new Map() };

function getDailyLimitCache() {
  try {
    if (!fs.existsSync(CONFIG_PATH)) {
      return { byUsername: new Map(), byCountry: new Map() };
    }
    const stat = fs.statSync(CONFIG_PATH);
    if (stat.mtimeMs === _dailyLimitCache.mtimeMs) {
      return _dailyLimitCache;
    }
    const cfg = JSON.parse(fs.readFileSync(CONFIG_PATH, "utf8")) || {};
    const byUsername = new Map();
    const byCountry = new Map();
    const countries = cfg.countries || {};
    for (const [rowKey, rowCfg] of Object.entries(countries)) {
      const limit = Math.max(0, parseInt(rowCfg?.dailyLimit, 10) || 0);
      if (limit <= 0) continue;
      if (rowCfg?.accountMode === "list" && Array.isArray(rowCfg.accountList) && rowCfg.accountList.length > 0) {
        for (const rawName of rowCfg.accountList) {
          const k = String(rawName || "").trim().toLowerCase();
          if (!k) continue;
          const prev = byUsername.get(k);
          byUsername.set(k, prev ? Math.min(prev, limit) : limit);
        }
      } else {
        let effCountry = rowKey.startsWith("custom")
          ? String(rowCfg?.customCode || "").trim().toLowerCase()
          : rowKey.trim().toLowerCase();
        if (effCountry === "phss") effCountry = "ph";
        if (effCountry) {
          const prev = byCountry.get(effCountry);
          byCountry.set(effCountry, prev ? Math.min(prev, limit) : limit);
        }
      }
    }
    _dailyLimitCache = { mtimeMs: stat.mtimeMs, byUsername, byCountry };
    return _dailyLimitCache;
  } catch (_) {
    return { byUsername: new Map(), byCountry: new Map() };
  }
}

function getDailyLimitForUser(username, country) {
  const cache = getDailyLimitCache();
  const uKey = String(username || "").trim().toLowerCase();
  if (uKey && cache.byUsername.has(uKey)) {
    return cache.byUsername.get(uKey);
  }
  let cKey = String(country || "").trim().toLowerCase();
  if (cKey === "phss") cKey = "ph";
  if (cKey && cache.byCountry.has(cKey)) {
    return cache.byCountry.get(cKey);
  }
  return 0;
}

const UTC8_MARKETS = new Set(["ph", "phss", "my", "sg", "tw", "hk"]);

function fmtLocalSql(d) {
  const pad = (n) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
}

// PH/MY (UTC+8) sang ngày mới lúc 23:00 giờ VN; VN/TH/ID (UTC+7) sang ngày mới lúc 00:00 giờ VN
function getMarketDayStartStr(country, now = new Date()) {
  const c = String(country || "vn").trim().toLowerCase();
  if (UTC8_MARKETS.has(c)) {
    const start = new Date(now.getFullYear(), now.getMonth(), now.getDate(), 23, 0, 0, 0);
    if (now.getHours() < 23) {
      start.setDate(start.getDate() - 1);
    }
    return fmtLocalSql(start);
  }
  const start = new Date(now.getFullYear(), now.getMonth(), now.getDate(), 0, 0, 0, 0);
  return fmtLocalSql(start);
}

function getNextMarketResetInfo(country, now = new Date()) {
  const c = String(country || "vn").trim().toLowerCase();
  if (UTC8_MARKETS.has(c)) {
    const next = new Date(now.getFullYear(), now.getMonth(), now.getDate(), 23, 5, 0, 0);
    if (now.getTime() >= next.getTime()) {
      next.setDate(next.getDate() + 1);
    }
    const isToday = next.getDate() === now.getDate() && next.getMonth() === now.getMonth();
    return {
      unlockSec: Math.floor(next.getTime() / 1000),
      label: isToday ? "23:05 hôm nay" : "23:05 ngày mai"
    };
  }
  const next = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1, 0, 5, 0, 0);
  return {
    unlockSec: Math.floor(next.getTime() / 1000),
    label: "00:05 ngày mai"
  };
}

function invalidateDailyLimitCache() {
  _dailyLimitCache.mtimeMs = -1;
}

function saveImportConfig(config) {
  try {
    const dir = path.dirname(CONFIG_PATH);
    if (!fs.existsSync(dir)) {
      fs.mkdirSync(dir, { recursive: true });
    }
    // Merge defensively so omitting accountList / hashtag / minLinks never wipes saved data
    let existing = {};
    if (fs.existsSync(CONFIG_PATH)) {
      try { existing = JSON.parse(fs.readFileSync(CONFIG_PATH, "utf8")) || {}; } catch (e) {}
    }
    const merged = {
      ...existing,
      ...config,
      general: {
        ...(existing.general || {}),
        ...(config?.general || {})
      },
      countries: { ...(existing.countries || {}) }
    };
    if (config?.countries && typeof config.countries === "object") {
      for (const [rowKey, rowVal] of Object.entries(config.countries)) {
        const prevRow = existing.countries?.[rowKey] || {};
        const nextRow = { ...prevRow, ...(rowVal || {}) };
        if (rowVal && Object.prototype.hasOwnProperty.call(rowVal, "accountList")) {
          nextRow.accountList = normalizeAccountList(rowVal.accountList);
        }
        merged.countries[rowKey] = nextRow;
      }
    }
    fs.writeFileSync(CONFIG_PATH, JSON.stringify(merged, null, 2), "utf8");
    invalidateDailyLimitCache();
    return merged;
  } catch (err) {
    console.error("Lỗi khi lưu cấu hình import:", err);
    throw err;
  }
}

function getImportConfigs() {
  if (fs.existsSync(CONFIG_PATH)) {
    try {
      const cfg = JSON.parse(fs.readFileSync(CONFIG_PATH, "utf8"));
      cfg.general = {
        importMode: "smart_db",
        delayMin: "186",
        delayMax: "245",
        autoStart: true,
        deleteOnSuccess: true,
        ...(cfg.general || {})
      };
      return cfg;
    } catch (e) {}
  }
  // Return default values if config doesn't exist yet
  return {
    countries: {
      vn: { videoFolder: "", driveLink: "", sheetName: "VN", maxVideosPerAccount: "80", isAigc: true, hashtag: DEFAULT_HASHTAGS.vn, minLinks: "2", dailyLimit: "0", accountMode: "auto", accountList: [] },
      ph: { videoFolder: "", driveLink: "", sheetName: "PH", maxVideosPerAccount: "50", isAigc: true, hashtag: DEFAULT_HASHTAGS.ph, minLinks: "2", dailyLimit: "0", accountMode: "auto", accountList: [] },
      id: { videoFolder: "", driveLink: "", sheetName: "ID", maxVideosPerAccount: "50", isAigc: true, hashtag: DEFAULT_HASHTAGS.id, minLinks: "2", dailyLimit: "0", accountMode: "auto", accountList: [] },
      th: { videoFolder: "", driveLink: "", sheetName: "TH", maxVideosPerAccount: "50", isAigc: true, hashtag: DEFAULT_HASHTAGS.th, minLinks: "2", dailyLimit: "0", accountMode: "auto", accountList: [] }
    },
    general: {
      importMode: "smart_db",
      delayMin: "186",
      delayMax: "245",
      autoStart: true,
      deleteOnSuccess: true
    }
  };
}

function isProtectedPausedThread(thread) {
  if (!thread || thread.status !== "paused") return false;
  const err = String(thread.error || "");
  return err.includes("Cookie chết") || err.includes("Cấm đăng") || err.includes("khóa giỏ");
}

async function persistTasksAndThreads({ validTasks, targetCountry, delayMin, delayMax, autoStart, allUsers }) {
  let importedCount = 0;
  if (validTasks.length > 0) {
    importedCount = await VideoTask.importTasks(validTasks);
  }

  const threadResults = [];
  if (importedCount > 0) {
    const userTaskCounts = new Map();
    for (const task of validTasks) {
      userTaskCounts.set(task.user_id, (userTaskCounts.get(task.user_id) || 0) + 1);
    }

    const existingThreads = await Thread.getAll();
    const existingUserIds = new Set(existingThreads.map(t => t.user_id));

    const delayMinVal = Math.max(10, parseInt(delayMin, 10) || 60);
    const delayMaxVal = Math.max(delayMinVal, parseInt(delayMax, 10) || 180);

    const dbConn = require("../database/connection").getConnection();
    const dbProxies = await new Promise((resolve) => {
      dbConn.all("SELECT proxy FROM proxies", [], (err, rows) => {
        const list = (rows ? rows.map(r => r.proxy).filter(Boolean) : [])
          .filter(p => {
            const h = p.split(":")[0].trim();
            return h && (h.includes(".") || h === "localhost");
          });
        resolve(list);
      });
    });
    let proxyIndex = 0;
    let autoStartIndex = 0;
    const nowSec = Math.floor(Date.now() / 1000);

    await new Promise((resolve, reject) => {
      dbConn.serialize(() => {
        dbConn.run("BEGIN TRANSACTION", (err) => {
          if (err) return reject(err);
        });

        for (const [userId, taskCount] of userTaskCounts) {
          if (existingUserIds.has(userId)) {
            const thread = existingThreads.find(t => t.user_id === userId);
            if (thread) {
              dbConn.run(
                "UPDATE threads SET count_video_upload = count_video_upload + ?, country = ? WHERE id = ?",
                [taskCount, targetCountry, thread.id]
              );
              if (!thread.proxy_host && dbProxies.length > 0) {
                const assignedProxy = dbProxies[proxyIndex % dbProxies.length];
                proxyIndex++;
                const parts = assignedProxy.split(":");
                if (parts.length >= 2) {
                  const pHost = parts[0].trim();
                  const pPort = parseInt(parts[1].trim(), 10);
                  const pUser = parts.length === 4 ? parts[2].trim() : null;
                  const pPass = parts.length === 4 ? parts[3].trim() : null;
                  dbConn.run(
                    "UPDATE threads SET proxy_host = ?, proxy_port = ?, proxy_username = ?, proxy_password = ? WHERE id = ?",
                    [pHost, pPort, pUser, pPass, thread.id]
                  );
                }
              }
              if (autoStart && !isProtectedPausedThread(thread)) {
                const staggeredRunAt = nowSec + Math.floor(autoStartIndex++ * 0.2);
                dbConn.run(
                  "UPDATE threads SET status = 'inprogress', next_run_at = ? WHERE id = ?",
                  [staggeredRunAt, thread.id]
                );
              }
            }
            threadResults.push({ userId, taskCount, status: "exists" });
          } else {
            let proxyHost = null, proxyPort = null, proxyUser = null, proxyPass = null;
            let selectedProxy = null;

            if (dbProxies.length > 0) {
              selectedProxy = dbProxies[proxyIndex % dbProxies.length];
              proxyIndex++;
            } else {
              const user = (allUsers || []).find(u => u.id === userId);
              if (user && user.proxy) selectedProxy = user.proxy;
            }

            if (selectedProxy) {
              const parts = selectedProxy.split(":");
              if (parts.length >= 2) {
                proxyHost = parts[0].trim();
                proxyPort = parseInt(parts[1].trim(), 10);
                if (parts.length === 4) {
                  proxyUser = parts[2].trim();
                  proxyPass = parts[3].trim();
                }
              }
            }

            const initialStatus = autoStart ? "inprogress" : "paused";
            const initialNextRunAt = autoStart ? (nowSec + Math.floor(autoStartIndex++ * 0.2)) : 0;
            dbConn.run(
              `INSERT INTO threads (user_id, delay_min, delay_max, proxy_host, proxy_port, proxy_username, proxy_password, status, count_video_upload, caption, upload_mode, auto_fill_products, country, next_run_at)
               VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'normal', 0, ?, ?)`,
              [userId, delayMinVal, delayMaxVal, proxyHost, proxyPort, proxyUser, proxyPass, initialStatus, taskCount, taskCount + " video tự động DB", targetCountry, initialNextRunAt]
            );
            threadResults.push({ userId, taskCount, status: "created" });
          }
        }

        dbConn.run("COMMIT", (commitErr) => {
          if (commitErr) {
            dbConn.run("ROLLBACK");
            return reject(commitErr);
          }
          resolve();
        });
      });
    });
  }

  return { importedCount, threadResults };
}

async function resolveTargetAccounts({ country, accountMode = "auto", accountList = [] }) {
  let targetCountry = (country || "vn").trim().toLowerCase();
  if (targetCountry === "phss") targetCountry = "ph";

  const allUsers = await User.getAll();
  const activeUsers = allUsers.filter(
    u => u.is_active !== 0 && u.is_active !== "0" && u.cookie && String(u.cookie).trim() !== ""
  );
  const allByLower = new Map(allUsers.map(u => [String(u.username || "").trim().toLowerCase(), u]));
  const activeByLower = new Map(activeUsers.map(u => [String(u.username || "").trim().toLowerCase(), u]));

  const normalizedList = normalizeAccountList(accountList);
  const mode = accountMode === "list" ? "list" : "auto";

  if (mode === "list") {
    const activeTarget = [];
    const inactiveList = [];
    const missingList = [];
    for (const rawName of normalizedList) {
      const key = rawName.toLowerCase();
      const activeUser = activeByLower.get(key);
      if (activeUser) {
        activeTarget.push(activeUser);
      } else if (allByLower.has(key)) {
        inactiveList.push(allByLower.get(key).username);
      } else {
        missingList.push(rawName);
      }
    }
    return { targetCountry, mode, allUsers, activeUsers, targetAccounts: activeTarget, inactiveList, missingList };
  }

  const countryActive = activeUsers.filter(
    u => String(u.country || "").trim().toLowerCase() === targetCountry
  );
  return { targetCountry, mode: "auto", allUsers, activeUsers, targetAccounts: countryActive, inactiveList: [], missingList: [] };
}

let _importLockChain = Promise.resolve();
function withImportLock(fn) {
  const run = _importLockChain.then(fn, fn);
  _importLockChain = run.then(() => undefined, () => undefined);
  return run;
}

async function executeSmartImport(params) {
  return withImportLock(() => _executeSmartImportUnlocked(params));
}

async function _executeSmartImportUnlocked({
  videoFolder,
  delayMin,
  delayMax,
  country,
  autoStart = true,
  maxVideosPerAccount = 0,
  minLinks = 2,
  dailyLimit = undefined,
  hashtag = "",
  accountMode = "auto",
  accountList = [],
  rowKey = null
}) {
  if (!videoFolder) throw new Error("Chưa nhập đường dẫn folder video");
  if (!fs.existsSync(videoFolder)) {
    return {
      success: false,
      message: `Folder video không tồn tại: ${videoFolder}`,
      imported: 0
    };
  }

  const savedCfg = getImportConfigs();
  const rowCfg = rowKey && savedCfg.countries?.[rowKey] ? savedCfg.countries[rowKey] : null;
  const effectiveAccountMode = accountMode || rowCfg?.accountMode || "auto";
  const effectiveAccountList = (Array.isArray(accountList) && accountList.length > 0) || accountMode === "list"
    ? accountList
    : (rowCfg?.accountList || []);
  const effectiveHashtag = (hashtag !== undefined && hashtag !== null)
    ? String(hashtag).trim()
    : String(rowCfg?.hashtag || DEFAULT_HASHTAGS[(country || "").toLowerCase()] || "").trim();

  const minLinksNum = Math.min(6, Math.max(1, parseInt(minLinks, 10) || parseInt(rowCfg?.minLinks, 10) || 2));
  const limit = Math.max(0, parseInt(maxVideosPerAccount, 10) || 0);
  const dailyLimitNum = Math.max(
    0,
    dailyLimit !== undefined && dailyLimit !== null && dailyLimit !== ""
      ? (parseInt(dailyLimit, 10) || 0)
      : (parseInt(rowCfg?.dailyLimit, 10) || 0)
  );

  const { targetCountry, mode: resolvedMode, allUsers, targetAccounts, inactiveList, missingList } =
    await resolveTargetAccounts({
      country,
      accountMode: effectiveAccountMode,
      accountList: effectiveAccountList
    });
  const market = targetCountry.toUpperCase();

  if (targetAccounts.length === 0) {
    let reason = resolvedMode === "list"
      ? `Danh sách cố định không có tài khoản nào đang kích hoạt + có Cookie (Tắt/thiếu Cookie: ${inactiveList.length}, Không tồn tại: ${missingList.length}).`
      : `Không có tài khoản ${market} nào đang kích hoạt + có Cookie trong hệ thống.`;
    return {
      success: false,
      message: reason,
      imported: 0,
      summary: { targetAccounts: 0, inactiveAccounts: inactiveList.length, missingAccounts: missingList.length }
    };
  }

  const dbConnDedup = require("../database/connection").getConnection();

  // 0a. Skip accounts whose thread is paused due to dead cookie / ban so new videos aren't trapped on them
  const existingThreadsAll = await Thread.getAll();
  const protectedPausedUserIds = new Set(
    existingThreadsAll.filter(isProtectedPausedThread).map(t => t.user_id)
  );
  let pausedBlockedAccounts = 0;
  const healthyTargetAccounts = targetAccounts.filter(u => {
    if (protectedPausedUserIds.has(u.id)) {
      pausedBlockedAccounts++;
      return false;
    }
    return true;
  });
  if (healthyTargetAccounts.length === 0) {
    return {
      success: false,
      message: `Tất cả ${targetAccounts.length} acc đều đang tạm dừng do Cookie chết / Cấm đăng video.`,
      imported: 0,
      summary: {
        targetAccounts: 0,
        pausedBlockedAccounts
      }
    };
  }

  // 0b. Check per-account daily limit quota (completed today + pending/uploading) before scanning DB
  const quotaMap = new Map();
  const usedTodayMap = new Map();
  let cappedAccounts = 0;
  if (dailyLimitNum > 0) {
    const userIds = healthyTargetAccounts.map(u => u.id);
    const placeholders = userIds.map(() => "?").join(",");
    const dayStartStr = getMarketDayStartStr(targetCountry);
    const todayRows = await new Promise((resolve) => {
      dbConnDedup.all(
        `SELECT user_id,
                SUM(CASE WHEN status = 'completed' AND completed_at >= ? THEN 1 ELSE 0 END) AS done_today,
                SUM(CASE WHEN status IN ('pending', 'uploading') THEN 1 ELSE 0 END) AS pend
         FROM video_tasks
         WHERE user_id IN (${placeholders})
         GROUP BY user_id`,
        [dayStartStr, ...userIds],
        (err, rows) => resolve(rows || [])
      );
    });
    const statMap = new Map(todayRows.map(r => [r.user_id, { done: r.done_today || 0, pend: r.pend || 0 }]));
    for (const u of healthyTargetAccounts) {
      const st = statMap.get(u.id) || { done: 0, pend: 0 };
      const usedToday = st.done + st.pend;
      usedTodayMap.set(u.id, usedToday);
      const remaining = Math.max(0, dailyLimitNum - usedToday);
      const q = limit > 0 ? Math.min(limit, remaining) : remaining;
      quotaMap.set(u.id, q);
      if (q === 0) cappedAccounts++;
    }
  } else {
    for (const u of healthyTargetAccounts) {
      usedTodayMap.set(u.id, 0);
      quotaMap.set(u.id, limit > 0 ? limit : Number.MAX_SAFE_INTEGER);
    }
  }

  const eligibleAccounts = healthyTargetAccounts.filter(u => (quotaMap.get(u.id) || 0) > 0);
  if (eligibleAccounts.length === 0) {
    return {
      success: false,
      message: `Tất cả ${healthyTargetAccounts.length} acc sẵn sàng đã đạt khóa ${dailyLimitNum} video/ngày (tính cả đã đăng hôm nay + đang chờ).` + (pausedBlockedAccounts > 0 ? ` (Bỏ qua ${pausedBlockedAccounts} acc đang tạm dừng Cookie chết/cấm đăng)` : ""),
      imported: 0,
      summary: {
        targetAccounts: healthyTargetAccounts.length,
        cappedAccounts,
        pausedBlockedAccounts,
        dailyLimit: dailyLimitNum
      }
    };
  }

  // 1. Pre-load existing pending / uploading / completed tasks BEFORE scanning folders & querying DB
  const existingTasks = await new Promise((resolve) => {
    dbConnDedup.all(
      "SELECT LOWER(video_filename) as fn, LOWER(video_path) as vp FROM video_tasks WHERE status IN ('pending', 'uploading', 'completed')",
      [],
      (err, taskRows) => resolve(taskRows || [])
    );
  });
  const existingPathSet = new Set();
  const existingFnSet = new Set();
  for (const et of existingTasks) {
    if (et.vp) existingPathSet.add(et.vp);
    if (et.fn) existingFnSet.add(et.fn);
  }

  // 2 & 3. Lazy folder-by-folder scan (including subfolders, skipping temp, oldest date first)
  //        + chunked lookup via db.aptm.io.vn API, stopping immediately once targetTotal is filled
  const lookupUrl = savedCfg.general?.dbLookupUrl || DEFAULT_DB_LOOKUP_URL;
  const apiKey = savedCfg.general?.dbLookupApiKey || DEFAULT_DB_LOOKUP_API_KEY;
  const hasFiniteTotal = eligibleAccounts.every(u => quotaMap.get(u.id) < Number.MAX_SAFE_INTEGER);
  const targetTotal = hasFiniteTotal
    ? eligibleAccounts.reduce((s, u) => s + (quotaMap.get(u.id) || 0), 0)
    : Number.MAX_SAFE_INTEGER;
  const CHUNK_SIZE = 5000;
  const MAX_SUBDIR_DEPTH = 4;

  let totalFilesInFolder = 0;
  let foldersScanned = 0;
  let skippedNoItemId = 0;
  let skippedDuplicate = 0;
  let skippedDupItemInFolder = 0;
  let scannedIds = 0;
  let notFoundInDb = 0;
  let belowMinLinks = 0;
  let earlyStopped = false;
  const seenItemIdsInFolder = new Set();
  const selectedVideos = [];
  const pendingChunk = [];

  const flushPendingChunk = async () => {
    while (pendingChunk.length > 0 && selectedVideos.length < targetTotal) {
      const chunk = pendingChunk.splice(0, CHUNK_SIZE);
      const chunkIds = chunk.map(c => c.itemId);
      scannedIds += chunk.length;

      let items = [];
      let lastErr = null;
      for (let attempt = 1; attempt <= 2; attempt++) {
        try {
          const res = await axios.post(
            lookupUrl,
            { item_ids: chunkIds, market },
            {
              headers: {
                "Content-Type": "application/json",
                "x-api-key": apiKey
              },
              timeout: 60000,
              proxy: false
            }
          );
          if (!res.data || !res.data.success) {
            throw new Error(res.data?.error || "DB API trả về lỗi");
          }
          items = res.data.items || [];
          lastErr = null;
          break;
        } catch (err) {
          lastErr = err;
          if (attempt < 2) await new Promise(r => setTimeout(r, 1200));
        }
      }
      if (lastErr) {
        throw new Error(`Không tra cứu được DB sản phẩm (${lookupUrl}): ${lastErr.message}`);
      }

      const dbMap = new Map();
      for (const it of items) {
        const idNum = Number(it.item_id);
        if (Number.isSafeInteger(idNum)) {
          dbMap.set(idNum, it);
        }
      }

      for (const cand of chunk) {
        const it = dbMap.get(cand.itemId);
        if (!it) {
          notFoundInDb++;
          continue;
        }
        const links = extractDedupedLinksFromItem(it, market, minLinksNum);
        if (links.length < minLinksNum) {
          belowMinLinks++;
          continue;
        }
        selectedVideos.push({
          ...cand,
          links
        });
        if (selectedVideos.length >= targetTotal) {
          earlyStopped = true;
          break;
        }
      }
    }
  };

  const folderQueue = [{ dir: videoFolder, depth: 0 }];
  while (folderQueue.length > 0 && selectedVideos.length < targetTotal) {
    const { dir: curDir, depth } = folderQueue.shift();
    let entries;
    try {
      entries = fs.readdirSync(curDir, { withFileTypes: true });
    } catch (err) {
      if (depth === 0) {
        return { success: false, message: `Không đọc được folder video: ${err.message}`, imported: 0 };
      }
      continue;
    }
    foldersScanned++;

    const childDirs = [];
    const curVideoFiles = [];
    for (const ent of entries) {
      if (ent.isDirectory()) {
        if (depth < MAX_SUBDIR_DEPTH && !isIgnoredSubdir(ent.name)) {
          childDirs.push(ent.name);
        }
      } else if (ent.isFile() && VIDEO_EXT_RE.test(ent.name)) {
        curVideoFiles.push(ent.name);
      }
    }

    childDirs.sort(compareSubdirNames);
    for (let i = childDirs.length - 1; i >= 0; i--) {
      folderQueue.unshift({ dir: path.join(curDir, childDirs[i]), depth: depth + 1 });
    }

    for (const filename of curVideoFiles) {
      totalFilesInFolder++;
      const fullPath = path.join(curDir, filename);
      if (existingPathSet.has(fullPath.toLowerCase()) || existingFnSet.has(filename.toLowerCase())) {
        skippedDuplicate++;
        continue;
      }
      const itemId = extractItemIdFromFilename(filename);
      if (!itemId) {
        skippedNoItemId++;
        continue;
      }
      if (seenItemIdsInFolder.has(itemId)) {
        skippedDupItemInFolder++;
        continue;
      }
      seenItemIdsInFolder.add(itemId);
      pendingChunk.push({ filename, fullPath, itemId });

      if (pendingChunk.length >= CHUNK_SIZE) {
        await flushPendingChunk();
        if (selectedVideos.length >= targetTotal) {
          earlyStopped = true;
          break;
        }
      }
    }
  }

  if (pendingChunk.length > 0 && selectedVideos.length < targetTotal) {
    await flushPendingChunk();
  }
  if (folderQueue.length > 0 && selectedVideos.length >= targetTotal) {
    earlyStopped = true;
  }

  if (totalFilesInFolder === 0) {
    return { success: false, message: `Không tìm thấy file video nào trong ${videoFolder}`, imported: 0 };
  }

  if (scannedIds === 0) {
    return {
      success: false,
      message: `Không còn video mới để nạp. Tổng ${totalFilesInFolder} video trong folder (đã pending/post: ${skippedDuplicate}, không có ItemID: ${skippedNoItemId}).`,
      imported: 0,
      summary: {
        totalFilesInFolder,
        foldersScanned,
        skippedDuplicate,
        skippedNoItemId,
        skippedDupItemInFolder,
        targetAccounts: targetAccounts.length
      }
    };
  }

  if (selectedVideos.length === 0) {
    return {
      success: false,
      message: `Không có video nào đạt >= ${minLinksNum} link [${market}]. Quét ${scannedIds.toLocaleString()} ID mới (không có DB: ${notFoundInDb.toLocaleString()}, dưới ${minLinksNum} link: ${belowMinLinks.toLocaleString()}, đã pending/post: ${skippedDuplicate.toLocaleString()}).`,
      imported: 0,
      summary: {
        totalFilesInFolder,
        foldersScanned,
        skippedDuplicate,
        skippedNoItemId,
        scannedIds,
        notFoundInDb,
        belowMinLinks,
        minLinks: minLinksNum,
        targetAccounts: targetAccounts.length,
        inactiveAccounts: inactiveList.length,
        missingAccounts: missingList.length
      }
    };
  }

  // 4. Water-filling balanced distribution: always prioritize accounts with the fewest videos today
  //    so incremental top-up waves keep every account within ±1 video until hitting daily quota
  const validTasks = [];
  const assignedCount = new Map();
  for (let i = 0; i < selectedVideos.length; i++) {
    let pickedUser = null;
    let bestLoad = Infinity;
    for (let j = 0; j < eligibleAccounts.length; j++) {
      const candidateUser = eligibleAccounts[j];
      const cur = assignedCount.get(candidateUser.id) || 0;
      const cap = quotaMap.get(candidateUser.id) || 0;
      if (cur >= cap) continue;
      const load = (usedTodayMap.get(candidateUser.id) || 0) + cur;
      if (load < bestLoad) {
        bestLoad = load;
        pickedUser = candidateUser;
      }
    }
    if (!pickedUser) break;
    assignedCount.set(pickedUser.id, (assignedCount.get(pickedUser.id) || 0) + 1);
    const v = selectedVideos[i];
    validTasks.push({
      index: i + 1,
      account: pickedUser.username,
      user_id: pickedUser.id,
      username: pickedUser.username,
      video_path: v.fullPath,
      video_filename: v.filename,
      product_links: v.links,
      caption: effectiveHashtag
    });
  }

  const { importedCount, threadResults } = await persistTasksAndThreads({
    validTasks,
    targetCountry,
    delayMin,
    delayMax,
    autoStart,
    allUsers
  });

  const usedAccCount = assignedCount.size;
  const countsArr = [...assignedCount.values()];
  const minPerAcc = countsArr.length ? Math.min(...countsArr) : 0;
  const maxPerAcc = countsArr.length ? Math.max(...countsArr) : 0;
  const perAccLabel = minPerAcc === maxPerAcc ? `${minPerAcc}` : `${minPerAcc}-${maxPerAcc}`;

  return {
    success: true,
    mode: "smart_db",
    imported: importedCount,
    withProducts: importedCount,
    withoutProducts: 0,
    threadsCreated: threadResults.filter(r => r.status === "created").length,
    threadsExisted: threadResults.filter(r => r.status === "exists").length,
    autoStarted: autoStart,
    summary: {
      totalFilesInFolder,
      foldersScanned,
      skippedDuplicate,
      skippedNoItemId,
      skippedDupItemInFolder,
      scannedIds,
      notFoundInDb,
      belowMinLinks,
      minLinks: minLinksNum,
      dailyLimit: dailyLimitNum,
      cappedAccounts,
      pausedBlockedAccounts,
      earlyStopped,
      targetAccounts: usedAccCount,
      inactiveAccounts: inactiveList.length,
      missingAccounts: missingList.length,
      perAccountLabel: perAccLabel,
      accountMode: resolvedMode
    },
    message: `Đã nạp ${importedCount.toLocaleString()} video cho ${usedAccCount} acc (${perAccLabel} vid/acc, ≥${minLinksNum} link` + (dailyLimitNum > 0 ? `, khóa ${dailyLimitNum}/ngày` : "") + `) | Bỏ qua: ${skippedDuplicate.toLocaleString()} trùng/đã post, ${notFoundInDb.toLocaleString()} ngoài DB, ${belowMinLinks.toLocaleString()} dưới ${minLinksNum} link` + (cappedAccounts > 0 ? `, ${cappedAccounts} acc đã đủ khóa ngày` : "") + (pausedBlockedAccounts > 0 ? `, ${pausedBlockedAccounts} acc tạm dừng Cookie/cấm đăng` : "") + (inactiveList.length > 0 ? `, ${inactiveList.length} acc tắt/mất cookie` : "")
  };
}

async function executeImport(params) {
  return withImportLock(() => _executeImportUnlocked(params));
}

async function _executeImportUnlocked({ videoFolder, driveLink, delayMin, delayMax, country, autoStart, maxVideosPerAccount, excelPath = null, sheetName = null }) {
  if (!videoFolder) throw new Error("Chưa nhập đường dẫn folder video");

  let targetCountry = (country || 'vn').trim().toLowerCase();
  if (targetCountry === 'phss') targetCountry = 'ph';

  let localExcelPath = excelPath;
  if (!localExcelPath && driveLink) {
    localExcelPath = await downloadExcelFromDrive(driveLink);
  }

  if (!localExcelPath) {
    throw new Error("Chưa chọn file Excel hoặc nhập link Drive");
  }

  try {
    const { rows, colMap, error } = parseExcel(localExcelPath, sheetName);
    if (error) {
      throw new Error(error);
    }
    if (rows.length === 0) {
      throw new Error("Excel không có dữ liệu hợp lệ");
    }

    let allUsers = await User.getAll();
    let activeUsers = allUsers.filter(
      u => u.is_active !== 0 && u.is_active !== '0' && u.cookie && String(u.cookie).trim() !== ''
    );

    const validated = validateRows(rows, videoFolder, activeUsers);

    // Chống nạp trùng: Loại bỏ các video đã có sẵn trong hàng đợi (pending / uploading) hoặc đã post xong (completed)
    if (validated.valid.length > 0) {
      const dbConnDedup = require("../database/connection").getConnection();
      const existingTasks = await new Promise((resolve) => {
        dbConnDedup.all(
          "SELECT user_id, LOWER(video_filename) as fn, LOWER(video_path) as vp FROM video_tasks WHERE status IN ('pending', 'uploading', 'completed')",
          [],
          (err, taskRows) => resolve(taskRows || [])
        );
      });
      const existingTaskSet = new Set();
      for (const et of existingTasks) {
        if (et.fn) existingTaskSet.add(`fn:${et.fn}`);
        if (et.vp) existingTaskSet.add(`path:${et.vp}`);
      }
      validated.valid = validated.valid.filter(task => {
        const keyFn = `fn:${String(task.video_filename || '').toLowerCase()}`;
        const keyPath = `path:${String(task.video_path || '').toLowerCase()}`;
        if (existingTaskSet.has(keyFn) || existingTaskSet.has(keyPath)) {
          return false;
        }
        existingTaskSet.add(keyFn);
        existingTaskSet.add(keyPath);
        return true;
      });
    }

    // Apply per-account video limit
    const limit = parseInt(maxVideosPerAccount) || 0;
    if (limit > 0 && validated.valid.length > 0) {
      const userCounts = new Map();
      const filteredValid = [];
      for (const task of validated.valid) {
        const uId = task.user_id;
        const currentCount = userCounts.get(uId) || 0;
        if (currentCount < limit) {
          filteredValid.push(task);
          userCounts.set(uId, currentCount + 1);
        }
      }
      validated.valid = filteredValid;
    }

    const { importedCount, threadResults } = await persistTasksAndThreads({
      validTasks: validated.valid,
      targetCountry,
      delayMin,
      delayMax,
      autoStart,
      allUsers
    });

    try {
      fs.unlinkSync(localExcelPath);
    } catch (e) {}

    const withProducts = validated.valid.filter(t => t.product_links.length > 0).length;
    const withoutProducts = validated.valid.filter(t => t.product_links.length === 0).length;

    if (importedCount === 0) {
      let errMsg = "Không nạp được video/task nào.";
      if (validated.summary?.errors?.video_not_found > 0) {
        errMsg += ` ${validated.summary.errors.video_not_found} video không tìm thấy trong folder.`;
      }
      if (validated.summary?.errors?.account_not_found > 0) {
        errMsg += ` ${validated.summary.errors.account_not_found} account không có trong hệ thống.`;
      }
      if (validated.invalid && validated.invalid.length > 0 && validated.invalid[0].error) {
        errMsg += ` Ví dụ lỗi: ${validated.invalid[0].error}`;
      }
      return {
        success: false,
        message: errMsg,
        imported: 0,
        summary: validated.summary,
        invalid: validated.invalid.map(inv => ({
          row: inv.index,
          account: inv.account,
          video: inv.video_file,
          error: inv.error
        }))
      };
    }

    return {
      success: true,
      imported: importedCount,
      withProducts,
      withoutProducts,
      colMap,
      threadsCreated: threadResults.filter(r => r.status === "created").length,
      threadsExisted: threadResults.filter(r => r.status === "exists").length,
      autoStarted: autoStart,
      summary: validated.summary,
      invalid: validated.invalid.map(inv => ({
        row: inv.index,
        account: inv.account,
        video: inv.video_file,
        error: inv.error
      }))
    };

  } catch (err) {
    try {
      fs.unlinkSync(localExcelPath);
    } catch (e) {}
    throw err;
  }
}

module.exports = {
  executeImport,
  executeSmartImport,
  resolveTargetAccounts,
  normalizeAccountList,
  getDailyLimitForUser,
  getMarketDayStartStr,
  getNextMarketResetInfo,
  invalidateDailyLimitCache,
  getImportConfigs,
  saveImportConfig,
  scanVideoFolderTree,
  downloadExcelFromDrive
};
