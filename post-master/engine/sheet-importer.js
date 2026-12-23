'use strict';

/**
 * Pure-Node Google Sheet CSV Scanner & Video-to-Thread Distributor on Samsung Master
 * - Fetches Google Sheets directly via /gviz/tq?tqx=out:csv&sheet=<tab> (no xlsx dependency!)
 * - Matches video filenames against Master's media directory (/post-master/media/{country}/)
 * - Deduplicates against existing pending/uploading/completed tasks, creates/updates threads, starts posting
 */

const fs = require('fs');
const path = require('path');
const axios = require('axios');

function removeDiacritics(str) {
  return String(str || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/đ/g, 'd').replace(/Đ/g, 'D');
}

function normalizeHeader(str) {
  return removeDiacritics(String(str || '').toLowerCase()).replace(/[^a-z0-9\s&]/g, '').replace(/\s+/g, ' ').trim();
}

function parseCsv(text) {
  const rows = [];
  let row = [];
  let field = '';
  let inQuotes = false;
  const s = String(text || '').replace(/^\uFEFF/, '');
  for (let i = 0; i < s.length; i++) {
    const ch = s[i];
    if (inQuotes) {
      if (ch === '"') {
        if (s[i + 1] === '"') { field += '"'; i++; }
        else inQuotes = false;
      } else {
        field += ch;
      }
    } else if (ch === '"') {
      inQuotes = true;
    } else if (ch === ',') {
      row.push(field);
      field = '';
    } else if (ch === '\r') {
      continue;
    } else if (ch === '\n') {
      row.push(field);
      rows.push(row);
      row = [];
      field = '';
    } else {
      field += ch;
    }
  }
  if (field.length > 0 || row.length > 0) {
    row.push(field);
    rows.push(row);
  }
  return rows;
}

function extractShopeeIds(url) {
  const patterns = [
    /shopee\.(?:co\.id|co\.th|com\.my|com\.br|vn|sg|ph|[a-z.]+)\/[^/]+-i\.(\d+)\.(\d+)/,
    /shopee\.(?:co\.id|co\.th|com\.my|com\.br|vn|sg|ph|[a-z.]+)\/(?:sp|shop|product)\/(\d+)\/(\d+)/,
    /shopee\.(?:co\.id|co\.th|com\.my|com\.br|vn|sg|ph|[a-z.]+)\/i\/(\d+)\/(\d+)/,
    /\/(\d{6,})\/(\d{6,})/
  ];
  for (const re of patterns) {
    const m = String(url || '').match(re);
    if (m) return { shop_id: parseInt(m[1], 10), item_id: parseInt(m[2], 10) };
  }
  return null;
}

function parseProductLinks(linkStr) {
  if (!linkStr || !String(linkStr).trim()) return [];
  const formatted = String(linkStr).replace(/https:\/\//g, '|https://');
  const rawUrls = formatted.split(/[|\n]/).map((u) => u.trim()).filter((u) => u.startsWith('http'));
  const out = [];
  for (const url of rawUrls) {
    const ids = extractShopeeIds(url);
    if (ids) out.push({ ...ids, link: url });
  }
  return out.slice(0, 6);
}

const COL_KEYWORDS = {
  account: ['account', 'accounts', 'nick_koc', 'tai khoan'],
  video_file: ['file video', 'ten file video', 'video file', 'link_video'],
  product_link: ['link san pham', 'link sp', 'product_link', 'san pham'],
  caption: ['noi dung', 'caption', 'hashtag', 'nd_video']
};

function scanMediaFiles(mediaRoot, country) {
  const map = new Map(); // lowercase filename -> { absPath, filename }
  const dirs = [
    path.join(mediaRoot, String(country || 'ph').toLowerCase()),
    mediaRoot
  ];
  for (const dir of dirs) {
    if (!fs.existsSync(dir)) continue;
    let entries = [];
    try { entries = fs.readdirSync(dir); } catch (_) { continue; }
    for (const f of entries) {
      if (!/\.(mp4|mov|avi|mkv|webm|flv|m4v)$/i.test(f)) continue;
      const full = path.join(dir, f);
      try {
        const st = fs.statSync(full);
        if (st.isFile() && st.size > 0 && !map.has(f.toLowerCase())) {
          map.set(f.toLowerCase(), { absPath: full, filename: f, size: st.size });
        }
      } catch (_) {}
    }
  }
  return map;
}

async function importFromGoogleSheet(pool, mediaRoot, opts = {}) {
  const sheetUrl = String(opts.sheetUrl || '').trim();
  const sheetName = String(opts.sheetName || '').trim();
  const country = String(opts.country || 'ph').trim().toLowerCase();
  const maxPerAccount = Math.max(0, parseInt(opts.maxVideosPerAccount || '0', 10) || 0);
  const delayMin = Math.max(10, parseInt(opts.delayMin || '140', 10) || 140);
  const delayMax = Math.max(delayMin, parseInt(opts.delayMax || '195', 10) || 195);
  const autoStart = opts.autoStart !== false;

  const m = sheetUrl.match(/docs\.google\.com\/spreadsheets\/d\/([a-zA-Z0-9_-]+)/);
  if (!m) throw new Error('Link Google Sheet không hợp lệ');
  const sheetId = m[1];
  const csvUrl = sheetName
    ? `https://docs.google.com/spreadsheets/d/${sheetId}/gviz/tq?tqx=out:csv&sheet=${encodeURIComponent(sheetName)}`
    : `https://docs.google.com/spreadsheets/d/${sheetId}/gviz/tq?tqx=out:csv`;

  const res = await axios.get(csvUrl, { timeout: 30000, proxy: false, responseType: 'text' });
  const grid = parseCsv(res.data);
  if (grid.length < 2) throw new Error('Google Sheet trống hoặc không đọc được tab');

  const headers = grid[0];
  const colIdx = {};
  for (const [k, kws] of Object.entries(COL_KEYWORDS)) {
    for (let i = 0; i < headers.length; i++) {
      const nh = normalizeHeader(headers[i]);
      if (kws.some((kw) => nh === kw || nh.includes(kw))) {
        colIdx[k] = i;
        break;
      }
    }
  }
  if (colIdx.account === undefined) throw new Error('Không tìm thấy cột Tên Account trong Sheet');
  if (colIdx.video_file === undefined) throw new Error('Không tìm thấy cột File Video trong Sheet');

  const filesMap = scanMediaFiles(mediaRoot, country);
  if (filesMap.size === 0) {
    throw new Error(`Chưa có file video .mp4 nào trong kho Master (${path.join(mediaRoot, country)})`);
  }

  const usersRes = await pool.query(
    `SELECT * FROM users WHERE is_active = 1 AND cookie IS NOT NULL AND TRIM(cookie) != '' AND LOWER(COALESCE(country,'vn')) = $1`,
    [country]
  );
  const userMap = new Map(usersRes.rows.map((u) => [String(u.username || '').trim().toLowerCase(), u]));

  const existingRes = await pool.query(
    `SELECT user_id, LOWER(video_filename) AS fn FROM video_tasks WHERE status IN ('pending','uploading','completed')`
  );
  const existingSet = new Set(existingRes.rows.map((r) => `${r.user_id}:${r.fn}`));

  const valid = [];
  const perUserCount = new Map();
  let skippedNoUser = 0;
  let skippedNoFile = 0;
  let skippedDup = 0;

  for (let i = 1; i < grid.length; i++) {
    const r = grid[i];
    const acc = String(r[colIdx.account] || '').trim();
    const rawFile = String(r[colIdx.video_file] || '').trim();
    if (!acc || !rawFile) continue;

    const u = userMap.get(acc.toLowerCase());
    if (!u) { skippedNoUser++; continue; }

    const baseFn = path.basename(rawFile.replace(/\\/g, '/'));
    const fInfo = filesMap.get(baseFn.toLowerCase()) || filesMap.get(`${baseFn}.mp4`.toLowerCase());
    if (!fInfo) { skippedNoFile++; continue; }

    const dedupKey = `${u.id}:${fInfo.filename.toLowerCase()}`;
    if (existingSet.has(dedupKey)) { skippedDup++; continue; }

    const curCnt = perUserCount.get(u.id) || 0;
    if (maxPerAccount > 0 && curCnt >= maxPerAccount) continue;

    existingSet.add(dedupKey);
    perUserCount.set(u.id, curCnt + 1);

    const products = colIdx.product_link !== undefined ? parseProductLinks(r[colIdx.product_link]) : [];
    const caption = colIdx.caption !== undefined ? String(r[colIdx.caption] || '').trim() : '';

    valid.push({
      user_id: u.id,
      username: u.username,
      video_path: fInfo.absPath,
      video_filename: fInfo.filename,
      caption,
      products: JSON.stringify(products),
      excel_row: i + 1,
      user: u
    });
  }

  if (valid.length === 0) {
    return {
      success: true,
      imported: 0,
      threads_updated: 0,
      media_available: filesMap.size,
      skippedNoUser,
      skippedNoFile,
      skippedDup,
      message: `Không có video mới nào để nạp (kho Master có ${filesMap.size} file; trùng=${skippedDup}, thiếu file=${skippedNoFile}, không khớp TK=${skippedNoUser}).`
    };
  }

  const client = await pool.connect();
  let threadsUpdated = 0;
  try {
    await client.query('BEGIN');
    const nowVn = new Date(Date.now() + 7 * 3600 * 1000).toISOString().replace('T', ' ').slice(0, 19);
    for (const t of valid) {
      await client.query(
        `INSERT INTO video_tasks (user_id, username, video_path, video_filename, caption, products, status, excel_row, created_at, synced_at)
         VALUES ($1,$2,$3,$4,$5,$6,'pending',$7,$8,NOW())`,
        [t.user_id, t.username, t.video_path, t.video_filename, t.caption, t.products, t.excel_row, nowVn]
      );
    }

    const proxiesRes = await client.query('SELECT proxy FROM proxies ORDER BY id ASC');
    const proxyPool = proxiesRes.rows.map((x) => x.proxy).filter(Boolean);
    let pIdx = 0;
    let startIdx = 0;
    const nowSec = Math.floor(Date.now() / 1000);

    for (const [uid, addCount] of perUserCount.entries()) {
      const exTh = await client.query('SELECT id, count_video_upload, videos_uploaded FROM threads WHERE user_id = $1 ORDER BY id DESC LIMIT 1', [uid]);
      const nextRun = autoStart ? (nowSec + 3 + (startIdx++ * 2)) : 0;
      if (exTh.rows.length > 0) {
        const th = exTh.rows[0];
        const newTotal = Math.max(Number(th.count_video_upload || 0), Number(th.videos_uploaded || 0)) + addCount;
        await client.query(
          `UPDATE threads
           SET count_video_upload = $1, delay_min = $2, delay_max = $3,
               status = CASE WHEN $4 THEN 'inprogress' ELSE status END,
               error = CASE WHEN $4 THEN NULL ELSE error END,
               next_run_at = CASE WHEN $4 THEN $5 ELSE next_run_at END,
               synced_at = NOW()
           WHERE id = $6`,
          [newTotal, delayMin, delayMax, autoStart, nextRun, th.id]
        );
      } else {
        const u = valid.find((v) => v.user_id === uid).user;
        const pStr = (u.proxy && u.proxy.trim()) || (proxyPool.length > 0 ? proxyPool[pIdx++ % proxyPool.length] : '');
        let ph = null, pp = null, pu = null, pw = null;
        if (pStr) {
          const pts = pStr.replace(/^https?:\/\//i, '').split(':');
          if (pts.length >= 2) {
            ph = pts[0]; pp = parseInt(pts[1], 10) || null;
            if (pts.length >= 4) { pu = pts[2]; pw = pts.slice(3).join(':'); }
          }
        }
        await client.query(
          `INSERT INTO threads (user_id, videos_uploaded, count_video_upload, status, delay_min, delay_max, next_run_at, proxy_host, proxy_port, proxy_username, proxy_password, country, created_at, synced_at)
           VALUES ($1, 0, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, NOW())`,
          [uid, addCount, autoStart ? 'inprogress' : 'paused', delayMin, delayMax, nextRun, ph, pp, pu, pw, country, nowVn]
        );
      }
      threadsUpdated++;
    }
    await client.query('COMMIT');
  } catch (e) {
    await client.query('ROLLBACK').catch(() => {});
    throw e;
  } finally {
    client.release();
  }

  return {
    success: true,
    imported: valid.length,
    threads_updated: threadsUpdated,
    media_available: filesMap.size,
    skippedNoUser,
    skippedNoFile,
    skippedDup,
    message: `Đã nạp ${valid.length} video vào ${threadsUpdated} luồng (${country.toUpperCase()}) trên Master!`
  };
}

module.exports = {
  scanMediaFiles,
  importFromGoogleSheet,
  extractShopeeIds,
  parseProductLinks
};
