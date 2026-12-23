'use strict';

/**
 * Shopee Post Hub Master Server (Standalone 24/7) — Samsung SM-G990E Master (:18620)
 * - Runs completely independently of CT2A: Upload Engine + MCN Checker + Cart Checker + Sheet Distributor
 * - PostgreSQL `post_master` + Localhost PhoneSign Master (`127.0.0.1:18080`) + 201GB local video storage
 * - Mobile-First PWA (Android / iOS) & Desktop UI at https://post.aptm.io.vn
 */

const fs = require('fs');
const path = require('path');
const http = require('http');
const { execSync } = require('child_process');
const express = require('express');
const cors = require('cors');
const { Pool } = require('pg');

const { createMasterCronWorker } = require('./engine/cron-worker');
const mcnCart = require('./engine/mcn-cart');
const sheetImporter = require('./engine/sheet-importer');

const PORT = parseInt(process.env.POST_MASTER_PORT || '18620', 10) || 18620;
const ADMIN_KEY = String(process.env.POST_MASTER_ADMIN_KEY || process.env.PHONESIGN_SECRET || 'ThinAPTM').trim();
const SYNC_KEY = String(process.env.POST_MASTER_SYNC_KEY || ADMIN_KEY).trim();
const PHONESIGN_LOCAL = String(process.env.PHONESIGN_LOCAL || 'http://127.0.0.1:18080').replace(/\/$/, '');
const PUBLIC_DIR = path.join(__dirname, 'public');
const MEDIA_ROOT = process.env.POST_MASTER_MEDIA_DIR || path.join(__dirname, 'media');

fs.mkdirSync(MEDIA_ROOT, { recursive: true });
for (const cc of ['ph', 'vn', 'my', 'id', 'th', 'sg']) {
  fs.mkdirSync(path.join(MEDIA_ROOT, cc), { recursive: true });
}

const TERMUX_PG_SOCK_DIR = '/data/data/com.termux/files/usr/tmp';
const DEFAULT_PG_HOST = fs.existsSync(path.join(TERMUX_PG_SOCK_DIR, '.s.PGSQL.5432')) ? TERMUX_PG_SOCK_DIR : '127.0.0.1';
const pool = new Pool({
  host: process.env.PGHOST || DEFAULT_PG_HOST,
  port: parseInt(process.env.PGPORT || '5432', 10) || 5432,
  user: process.env.PGUSER || 'postgres',
  password: process.env.PGPASSWORD || undefined,
  database: process.env.POST_MASTER_PGDB || 'post_master',
  max: 10,
  idleTimeoutMillis: 30000,
});

const DEFAULT_SHEET_URL = 'https://docs.google.com/spreadsheets/d/18OE86tzWPeKp3xlSYscmJFEQC87ZBuBwgTF8HOz8e1w/edit?gid=623566425#gid=623566425';

function getVnNowParts(offsetMinutes = 0) {
  const d = new Date(Date.now() + 7 * 3600 * 1000 + offsetMinutes * 60 * 1000);
  const pad = (n) => String(n).padStart(2, '0');
  const ymd = `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}`;
  const hms = `${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}:${pad(d.getUTCSeconds())}`;
  return { ymd, full: `${ymd} ${hms}` };
}

function extractKey(req) {
  const hdr =
    req.headers['x-admin-key'] ||
    req.headers['x-hub-key'] ||
    req.headers['x-sync-key'] ||
    req.headers['x-api-key'] ||
    '';
  if (hdr) return String(hdr).trim();
  const auth = String(req.headers.authorization || '').trim();
  if (auth.toLowerCase().startsWith('bearer ')) return auth.slice(7).trim();
  if (req.query && req.query.key) return String(req.query.key).trim();
  return '';
}

function requireAdmin(req, res, next) {
  const k = extractKey(req);
  if (!k || (k !== ADMIN_KEY && k !== SYNC_KEY)) {
    return res.status(401).json({ success: false, error: 'Sai hoặc thiếu Admin Key' });
  }
  return next();
}

function requireSync(req, res, next) {
  const k = extractKey(req);
  if (!k || (k !== SYNC_KEY && k !== ADMIN_KEY)) {
    return res.status(401).json({ success: false, error: 'Sai hoặc thiếu Sync Key' });
  }
  return next();
}

function fetchLocalJson(urlStr, timeoutMs = 1500) {
  return new Promise((resolve) => {
    try {
      const req = http.get(urlStr, { timeout: timeoutMs }, (res) => {
        let raw = '';
        res.setEncoding('utf8');
        res.on('data', (chunk) => { raw += chunk; });
        res.on('end', () => {
          try { resolve(JSON.parse(raw)); } catch (_) { resolve(null); }
        });
      });
      req.on('timeout', () => { try { req.destroy(); } catch (_) {} resolve(null); });
      req.on('error', () => resolve(null));
    } catch (_) {
      resolve(null);
    }
  });
}

function getStorageSummary() {
  const byCountry = {};
  let totalFiles = 0;
  let totalBytes = 0;
  try {
    const entries = fs.readdirSync(MEDIA_ROOT, { withFileTypes: true });
    for (const ent of entries) {
      if (ent.isDirectory()) {
        const cc = ent.name.toLowerCase();
        const dir = path.join(MEDIA_ROOT, ent.name);
        let cnt = 0, bytes = 0;
        for (const f of fs.readdirSync(dir)) {
          if (!/\.(mp4|mov|avi|mkv|webm|flv|m4v)$/i.test(f)) continue;
          try {
            const st = fs.statSync(path.join(dir, f));
            if (st.isFile()) { cnt++; bytes += st.size; }
          } catch (_) {}
        }
        byCountry[cc] = { count: cnt, mb: Number((bytes / 1048576).toFixed(1)) };
        totalFiles += cnt;
        totalBytes += bytes;
      }
    }
  } catch (_) {}

  let freeGb = null;
  try {
    const out = execSync(`df -k "${MEDIA_ROOT}" 2>/dev/null | tail -n 1`, { encoding: 'utf8', timeout: 1500 }).trim();
    const parts = out.split(/\s+/);
    if (parts.length >= 4 && Number.isFinite(Number(parts[3]))) {
      freeGb = Number((Number(parts[3]) / 1048576).toFixed(1));
    }
  } catch (_) {}

  return { total_files: totalFiles, total_mb: Number((totalBytes / 1048576).toFixed(1)), free_gb: freeGb, by_country: byCountry };
}

async function initSchema() {
  const schemaPath = path.join(__dirname, 'schema.sql');
  if (fs.existsSync(schemaPath)) {
    const sql = fs.readFileSync(schemaPath, 'utf8');
    await pool.query(sql);
  }
}

async function bumpSequence(client, table) {
  await client.query(
    `SELECT setval('${table}_id_seq', GREATEST(COALESCE((SELECT MAX(id) FROM ${table}), 0), 1))`
  ).catch(() => {});
}

async function batchUpsert(client, table, cols, conflictCol, rows, updateCols = null, chunkSize = 200) {
  if (!Array.isArray(rows) || rows.length === 0) return 0;
  let total = 0;
  const updCols = updateCols || cols.filter((c) => c !== conflictCol);
  const setClause = updCols.length > 0
    ? `${updCols.map((c) => `${c} = EXCLUDED.${c}`).join(', ')}, synced_at = NOW()`
    : null;

  for (let i = 0; i < rows.length; i += chunkSize) {
    const chunk = rows.slice(i, i + chunkSize);
    const params = [];
    const valueTuples = [];
    let pIdx = 1;
    for (const row of chunk) {
      const ph = [];
      for (const col of cols) {
        ph.push(`$${pIdx++}`);
        params.push(row[col] === undefined ? null : row[col]);
      }
      valueTuples.push(`(${ph.join(',')})`);
    }
    const sql = setClause
      ? `INSERT INTO ${table} (${cols.join(',')}) VALUES ${valueTuples.join(',')} ON CONFLICT (${conflictCol}) DO UPDATE SET ${setClause}`
      : `INSERT INTO ${table} (${cols.join(',')}) VALUES ${valueTuples.join(',')} ON CONFLICT (${conflictCol}) DO NOTHING`;
    await client.query(sql, params);
    total += chunk.length;
  }
  return total;
}

async function queuePcMirror(action, payload = {}, onlyIfOnline = true) {
  try {
    const mRes = await pool.query("SELECT machine_id FROM machines WHERE EXTRACT(EPOCH FROM (NOW() - last_seen_at)) <= 90 ORDER BY last_seen_at DESC LIMIT 1");
    const pcOnline = mRes.rows.length > 0;
    if (onlyIfOnline && !pcOnline) return { pcOnline: false, commandId: null };
    const ins = await pool.query(
      `INSERT INTO remote_commands (machine_id, action, payload, status) VALUES ('ALL', $1, $2::jsonb, 'queued') RETURNING id`,
      [action, JSON.stringify(payload || {})]
    );
    return { pcOnline, commandId: ins.rows[0]?.id || null };
  } catch (_) {
    return { pcOnline: false, commandId: null };
  }
}

const masterCron = createMasterCronWorker(pool, MEDIA_ROOT);

const app = express();
app.use(cors());

// Streaming raw binary video upload (placed BEFORE express.json so large .mp4 never buffers in RAM!)
app.post('/api/media/upload', requireAdmin, (req, res) => {
  const country = String(req.query.country || req.headers['x-country'] || 'ph').trim().toLowerCase().replace(/[^a-z0-9_-]/g, '') || 'ph';
  const rawName = String(req.query.filename || req.headers['x-filename'] || `video_${Date.now()}.mp4`).trim();
  const safeName = path.basename(decodeURIComponent(rawName).replace(/\\/g, '/')).replace(/[<>:"/\\|?*\x00-\x1f]/g, '_');
  if (!safeName) return res.status(400).json({ success: false, error: 'Tên file không hợp lệ' });

  const destDir = path.join(MEDIA_ROOT, country);
  fs.mkdirSync(destDir, { recursive: true });
  const destPath = path.join(destDir, safeName);
  const tmpPath = `${destPath}.part_${Date.now()}`;

  const ws = fs.createWriteStream(tmpPath);
  let bytes = 0;
  req.on('data', (chunk) => { bytes += chunk.length; });
  req.pipe(ws);

  ws.on('finish', () => {
    try {
      if (bytes === 0) {
        try { fs.unlinkSync(tmpPath); } catch (_) {}
        return res.status(400).json({ success: false, error: 'File rỗng (0 bytes)' });
      }
      fs.renameSync(tmpPath, destPath);
      res.json({ success: true, country, filename: safeName, path: destPath, size: bytes });
    } catch (e) {
      res.status(500).json({ success: false, error: e.message });
    }
  });
  ws.on('error', (err) => {
    try { fs.unlinkSync(tmpPath); } catch (_) {}
    res.status(500).json({ success: false, error: err.message });
  });
});

app.use(express.json({ limit: '50mb' }));
app.use(express.static(PUBLIC_DIR, { maxAge: 0 }));

// Public health check
app.get('/health', async (_req, res) => {
  try {
    const r = await pool.query('SELECT COUNT(*)::int AS users FROM users');
    res.json({
      ok: true,
      service: 'post-master',
      mode: 'standalone-24x7',
      port: PORT,
      users: r.rows[0]?.users || 0,
      engine: masterCron.getStatus(),
      now: new Date().toISOString()
    });
  } catch (err) {
    res.status(500).json({ ok: false, error: err.message });
  }
});

// ==================== STANDALONE MASTER ENGINE & MEDIA APIs ====================

app.get('/api/engine/status', requireAdmin, (_req, res) => {
  res.json({
    success: true,
    engine: masterCron.getStatus(),
    storage: getStorageSummary(),
    mcn_job: mcnCart.getMcnJobStatus(),
    cart_job: mcnCart.getCartJobStatus()
  });
});

app.post('/api/engine/toggle', requireAdmin, async (req, res) => {
  try {
    const st = await masterCron.setEnabled(Boolean(req.body?.enabled));
    res.json({ success: true, engine: st, message: st.enabled ? 'Đã BẬT Engine Upload 24/7 trên Master' : 'Đã TẮT Engine Upload trên Master' });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

app.get('/api/media/list', requireAdmin, (req, res) => {
  const country = String(req.query.country || 'ph').trim().toLowerCase();
  const storage = getStorageSummary();
  const dir = path.join(MEDIA_ROOT, country);
  let files = [];
  if (fs.existsSync(dir)) {
    try {
      files = fs.readdirSync(dir)
        .filter((f) => /\.(mp4|mov|avi|mkv|webm|flv|m4v)$/i.test(f))
        .map((f) => {
          const st = fs.statSync(path.join(dir, f));
          return { filename: f, size: st.size, mtime: st.mtimeMs };
        })
        .sort((a, b) => b.mtime - a.mtime)
        .slice(0, 200);
    } catch (_) {}
  }
  res.json({ success: true, country, storage, files, default_sheet_url: DEFAULT_SHEET_URL });
});

app.delete('/api/media/:country/:filename', requireAdmin, (req, res) => {
  const cc = String(req.params.country || '').replace(/[^a-z0-9_-]/gi, '').toLowerCase();
  const fn = path.basename(String(req.params.filename || ''));
  const target = path.join(MEDIA_ROOT, cc, fn);
  if (!target.startsWith(MEDIA_ROOT) || !fs.existsSync(target)) {
    return res.status(404).json({ success: false, error: 'Không tìm thấy file' });
  }
  try {
    fs.unlinkSync(target);
    res.json({ success: true, message: `Đã xóa ${fn}` });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

app.post('/api/media/distribute', requireAdmin, async (req, res) => {
  try {
    const b = req.body || {};
    const out = await sheetImporter.importFromGoogleSheet(pool, MEDIA_ROOT, {
      sheetUrl: b.sheetUrl || DEFAULT_SHEET_URL,
      sheetName: b.sheetName || String(b.country || 'ph').toUpperCase(),
      country: b.country || 'ph',
      maxVideosPerAccount: b.maxVideosPerAccount ?? 20,
      delayMin: b.delayMin ?? 140,
      delayMax: b.delayMax ?? 195,
      autoStart: b.autoStart !== false
    });
    res.json(out);
  } catch (err) {
    res.status(400).json({ success: false, error: err.message });
  }
});

// ==================== DIRECT THREAD ACTIONS ON MASTER ====================

app.post('/api/threads/:id/start', requireAdmin, async (req, res) => {
  const id = parseInt(req.params.id, 10);
  try {
    await pool.query("UPDATE threads SET status='inprogress', error=NULL, next_run_at=$1, synced_at=NOW() WHERE id=$2", [Math.floor(Date.now() / 1000) + 2, id]);
    const mir = await queuePcMirror('start_thread', { threadId: id });
    res.json({ success: true, pcSynced: Boolean(mir.commandId), message: `Đã bật chạy luồng #${id}${mir.commandId ? ' (đã gửi đồng bộ về PC)' : ''}` });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

app.post('/api/threads/:id/pause', requireAdmin, async (req, res) => {
  const id = parseInt(req.params.id, 10);
  try {
    await pool.query("UPDATE threads SET status='paused', synced_at=NOW() WHERE id=$1", [id]);
    const mir = await queuePcMirror('pause_thread', { threadId: id });
    res.json({ success: true, pcSynced: Boolean(mir.commandId), message: `Đã tạm dừng luồng #${id}${mir.commandId ? ' (đã gửi đồng bộ về PC)' : ''}` });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

app.post('/api/threads/start-all', requireAdmin, async (_req, res) => {
  try {
    const r = await pool.query(
      `UPDATE threads SET status='inprogress', next_run_at=$1, synced_at=NOW()
       WHERE status IN ('paused','stop')
         AND (error IS NULL OR (LOWER(error) NOT LIKE '%cấm đăng video%' AND LOWER(error) NOT LIKE '%khóa giỏ%' AND LOWER(error) NOT LIKE '%cookie chết%'))`,
      [Math.floor(Date.now() / 1000) + 3]
    );
    const mir = await queuePcMirror('start_all_paused', {});
    res.json({ success: true, changes: r.rowCount, pcSynced: Boolean(mir.commandId), message: `Đã bật chạy lại ${r.rowCount} luồng${mir.commandId ? ' (đã đồng bộ về PC)' : ''}` });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

app.post('/api/threads/pause-all', requireAdmin, async (_req, res) => {
  try {
    const r = await pool.query("UPDATE threads SET status='paused', synced_at=NOW() WHERE status='inprogress'");
    const mir = await queuePcMirror('pause_all', {});
    res.json({ success: true, changes: r.rowCount, pcSynced: Boolean(mir.commandId), message: `Đã tạm dừng ${r.rowCount} luồng${mir.commandId ? ' (đã đồng bộ về PC)' : ''}` });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

app.post('/api/tasks/reset-failed', requireAdmin, async (_req, res) => {
  try {
    const r = await pool.query("UPDATE video_tasks SET status='pending', error=NULL, synced_at=NOW() WHERE status='failed'");
    const mir = await queuePcMirror('reset_failed_tasks', {});
    res.json({ success: true, changes: r.rowCount, pcSynced: Boolean(mir.commandId), message: `Đã chuyển ${r.rowCount} video failed về pending${mir.commandId ? ' (đã đồng bộ về PC)' : ''}` });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

// ==================== DIRECT USER, PROXY, MCN & CART ACTIONS ON MASTER ====================

app.put('/api/users/:id', requireAdmin, async (req, res) => {
  const id = parseInt(req.params.id, 10);
  const b = req.body || {};
  if (!Number.isInteger(id) || id <= 0) return res.status(400).json({ success: false, error: 'ID không hợp lệ' });
  try {
    const sets = [];
    const params = [];
    let p = 1;
    if (b.is_active !== undefined) { sets.push(`is_active = $${p++}`); params.push(b.is_active ? 1 : 0); }
    if (b.proxy !== undefined) { sets.push(`proxy = $${p++}`); params.push(String(b.proxy || '').trim()); }
    if (b.cookie !== undefined && String(b.cookie).trim()) { sets.push(`cookie = $${p++}`); params.push(String(b.cookie).trim()); }
    if (b.country !== undefined) { sets.push(`country = $${p++}`); params.push(String(b.country || 'vn').trim().toLowerCase()); }
    if (sets.length === 0) return res.json({ success: true, message: 'Không có thay đổi' });
    sets.push('synced_at = NOW()');
    params.push(id);
    await pool.query(`UPDATE users SET ${sets.join(', ')} WHERE id = $${p}`, params);

    if (b.proxy !== undefined && String(b.proxy).trim()) {
      const pts = String(b.proxy).trim().replace(/^https?:\/\//i, '').split(':');
      if (pts.length >= 2) {
        await pool.query(
          'UPDATE threads SET proxy_host=$1, proxy_port=$2, proxy_username=$3, proxy_password=$4, synced_at=NOW() WHERE user_id=$5',
          [pts[0], parseInt(pts[1], 10) || null, pts[2] || null, pts.length >= 4 ? pts.slice(3).join(':') : null, id]
        );
      }
    }
    if (b.cookie !== undefined && String(b.cookie).trim()) {
      await pool.query(
        "UPDATE threads SET error=NULL, status='inprogress', next_run_at=$1, synced_at=NOW() WHERE user_id=$2 AND status IN ('paused','stop')",
        [Math.floor(Date.now() / 1000) + 2, id]
      );
    }
    if (b.is_active !== undefined) await queuePcMirror('toggle_user_active', { userId: id, is_active: b.is_active ? 1 : 0 });
    if (b.proxy !== undefined) await queuePcMirror('update_user_proxy', { userId: id, proxy: String(b.proxy || '').trim() });
    if (b.cookie !== undefined && String(b.cookie).trim()) await queuePcMirror('update_user_cookie', { userId: id, cookie: String(b.cookie).trim() });
    res.json({ success: true, message: `Đã cập nhật tài khoản #${id}` });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

app.post('/api/users/import-txt', requireAdmin, async (req, res) => {
  const text = String(req.body?.text || '').trim();
  const country = String(req.body?.country || 'ph').trim().toLowerCase();
  if (!text) return res.status(400).json({ success: false, error: 'Nội dung trống' });

  const lines = text.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  let added = 0, updated = 0;
  const nowVn = getVnNowParts(0).full;
  try {
    for (const line of lines) {
      const parts = line.split('|');
      if (parts.length < 2) continue;
      const username = parts[0].trim();
      const cookie = parts[1].trim();
      const proxy = parts[2] ? parts.slice(2).join('|').trim() : '';
      if (!username || !cookie) continue;

      const ex = await pool.query('SELECT id FROM users WHERE LOWER(username) = LOWER($1) LIMIT 1', [username]);
      if (ex.rows.length > 0) {
        await pool.query(
          `UPDATE users SET cookie=$1, country=$2, proxy=CASE WHEN $3 != '' THEN $3 ELSE proxy END, synced_at=NOW() WHERE id=$4`,
          [cookie, country, proxy, ex.rows[0].id]
        );
        await pool.query("UPDATE threads SET error=NULL, synced_at=NOW() WHERE user_id=$1", [ex.rows[0].id]);
        updated++;
      } else {
        await pool.query(
          `INSERT INTO users (username, cookie, proxy, country, is_active, created_at, synced_at) VALUES ($1,$2,$3,$4,1,$5,NOW())`,
          [username, cookie, proxy, country, nowVn]
        );
        added++;
      }
    }
    await queuePcMirror('import_users_txt', { text, country });
    res.json({ success: true, added, updated, message: `Đã nhập ${added} mới, cập nhật ${updated} tài khoản (${country.toUpperCase()})` });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

app.post('/api/users/assign-empty-proxies', requireAdmin, async (_req, res) => {
  try {
    const need = await pool.query("SELECT id FROM users WHERE proxy IS NULL OR TRIM(proxy) = ''");
    const totalRes = await pool.query('SELECT COUNT(*)::int AS total FROM users');
    const skipped = (totalRes.rows[0]?.total || 0) - need.rows.length;
    if (need.rows.length === 0) {
      return res.json({ success: true, assigned: 0, skipped, message: `Tất cả ${skipped} tài khoản đã có proxy, không cần chèn thêm.` });
    }
    const pRes = await pool.query('SELECT proxy FROM proxies');
    if (pRes.rows.length === 0) return res.status(400).json({ success: false, error: 'Kho proxy trên Master đang trống' });
    const proxies = pRes.rows.map((r) => r.proxy);
    for (const r of need.rows) {
      const p = proxies[Math.floor(Math.random() * proxies.length)];
      await pool.query('UPDATE users SET proxy=$1, synced_at=NOW() WHERE id=$2', [p, r.id]);
    }
    await queuePcMirror('assign_empty_proxies', {});
    res.json({ success: true, assigned: need.rows.length, skipped, message: `Đã chèn proxy cho ${need.rows.length} TK trống (bỏ qua ${skipped} TK đã có proxy).` });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

app.post('/api/users/:id/fetch-shopee-username', requireAdmin, async (req, res) => {
  const id = parseInt(req.params.id, 10);
  try {
    const uRes = await pool.query('SELECT * FROM users WHERE id = $1', [id]);
    if (!uRes.rows[0]) return res.status(404).json({ success: false, error: 'Không tìm thấy user' });
    const out = await mcnCart.fetchShopeeUsername(pool, uRes.rows[0]);
    res.json(out);
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

app.post('/api/proxies/import', requireAdmin, async (req, res) => {
  const lines = String(req.body?.text || '').split(/\r?\n/).map((s) => s.trim()).filter(Boolean);
  if (lines.length === 0) return res.status(400).json({ success: false, error: 'Danh sách proxy trống' });
  const nowVn = getVnNowParts(0).full;
  let added = 0;
  try {
    for (const px of lines) {
      const ex = await pool.query('SELECT id FROM proxies WHERE proxy = $1 LIMIT 1', [px]);
      if (ex.rows.length === 0) {
        await pool.query('INSERT INTO proxies (proxy, created_at, synced_at) VALUES ($1,$2,NOW())', [px, nowVn]);
        added++;
      }
    }
    await queuePcMirror('import_proxies', { text: lines.join('\n') });
    res.json({ success: true, added, message: `Đã thêm ${added} proxy mới` });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

app.post('/api/mcn/check-batch', requireAdmin, async (req, res) => {
  try {
    const out = await mcnCart.startBatchMcnCheck(pool, {
      country: req.body?.country || 'all',
      userIds: Array.isArray(req.body?.userIds) ? req.body.userIds : []
    });
    res.json({
      success: true,
      job: out,
      message: out.alreadyRunning ? `Đang kiểm tra MCN (${out.done}/${out.total})` : `Đã bắt đầu kiểm tra MCN trực tiếp trên Master cho ${out.total} tài khoản!`
    });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

app.get('/api/mcn/status', requireAdmin, (_req, res) => {
  res.json({ success: true, job: mcnCart.getMcnJobStatus() });
});

app.post('/api/cart/check-inactive', requireAdmin, async (req, res) => {
  try {
    const out = await mcnCart.startBatchInactiveCartCheck(pool, req.body?.country || 'all', Boolean(req.body?.autoActivate));
    res.json({
      success: true,
      job: out,
      message: out.alreadyRunning ? `Đang check giỏ (${out.done}/${out.total})` : `Đã bắt đầu check giỏ trên Master cho ${out.total} TK không active!`
    });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

app.get('/api/cart/status', requireAdmin, (_req, res) => {
  res.json({ success: true, job: mcnCart.getCartJobStatus() });
});

app.put('/api/config', requireAdmin, async (req, res) => {
  const patch = (req.body && typeof req.body === 'object') ? req.body : {};
  try {
    await pool.query(
      `INSERT INTO config (id, data, synced_at) VALUES (1, $1::jsonb, NOW())
       ON CONFLICT (id) DO UPDATE SET data = COALESCE(config.data, '{}'::jsonb) || $1::jsonb, synced_at = NOW()`,
      [JSON.stringify(patch)]
    );
    await masterCron.reloadConfig();
    res.json({ success: true, message: 'Đã lưu cấu hình trên Master', engine: masterCron.getStatus() });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

// ==================== SYNC API (Optional PC Mirror <-> Master) ====================

app.post('/api/sync/heartbeat', requireSync, async (req, res) => {
  const b = req.body || {};
  const machineId = String(b.machine_id || 'PC-MAIN').trim().slice(0, 80);
  const hostname = String(b.hostname || machineId).trim().slice(0, 120);
  const localUrl = String(b.local_url || '').trim().slice(0, 120);
  const appVersion = String(b.app_version || '').trim().slice(0, 60);
  const metrics = (b.metrics && typeof b.metrics === 'object') ? b.metrics : {};

  try {
    await pool.query(
      `INSERT INTO machines (machine_id, hostname, local_url, app_version, status, metrics, last_seen_at)
       VALUES ($1, $2, $3, $4, 'online', $5::jsonb, NOW())
       ON CONFLICT (machine_id) DO UPDATE SET
         hostname = EXCLUDED.hostname, local_url = EXCLUDED.local_url,
         app_version = EXCLUDED.app_version, status = 'online',
         metrics = EXCLUDED.metrics, last_seen_at = NOW()`,
      [machineId, hostname, localUrl, appVersion, JSON.stringify(metrics)]
    );

    const cmdRes = await pool.query(
      `UPDATE remote_commands
       SET status = 'running', started_at = NOW()
       WHERE id IN (
         SELECT id FROM remote_commands
         WHERE status = 'queued' AND (machine_id = 'ALL' OR machine_id = $1)
         ORDER BY id ASC LIMIT 10
       )
       RETURNING id, machine_id, action, payload, created_at`,
      [machineId]
    );

    const maxIdsRes = await pool.query(
      `SELECT COALESCE((SELECT MAX(id) FROM logs), 0)::int AS max_log_id,
              COALESCE((SELECT MAX(id) FROM video_tasks), 0)::int AS max_task_id`
    );

    res.json({ success: true, commands: cmdRes.rows, watermarks: maxIdsRes.rows[0] || { max_log_id: 0, max_task_id: 0 } });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

app.post('/api/sync/users', requireSync, async (req, res) => {
  const rows = Array.isArray(req.body?.rows) ? req.body.rows : [];
  const fullSnapshot = Boolean(req.body?.fullSnapshot);
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const cols = ['id', 'username', 'cookie', 'proxy', 'country', 'is_active', 'mcn_end_at', 'mcn_checked_at', 'mcn_name', 'mcn_status', 'mcn_days_left', 'shopee_username', 'created_at'];
    const clean = rows.map((r) => ({
      id: Number(r.id), username: String(r.username || ''), cookie: String(r.cookie || ''),
      proxy: String(r.proxy || ''), country: String(r.country || 'vn').toLowerCase(),
      is_active: r.is_active == null ? 1 : Number(r.is_active),
      mcn_end_at: r.mcn_end_at ? Number(r.mcn_end_at) : null,
      mcn_checked_at: r.mcn_checked_at ? Number(r.mcn_checked_at) : null,
      mcn_name: String(r.mcn_name || ''), mcn_status: String(r.mcn_status || ''),
      mcn_days_left: r.mcn_days_left != null ? Number(r.mcn_days_left) : null,
      shopee_username: String(r.shopee_username || ''), created_at: String(r.created_at || '')
    })).filter((r) => Number.isInteger(r.id) && r.id > 0);
    const upserted = await batchUpsert(client, 'users', cols, 'id', clean, [
      'username', 'cookie', 'proxy', 'country', 'is_active', 'created_at'
    ], 200);
    // Preserve newer MCN / shopee_username checked on Master if PC has older/empty values
    for (const r of clean) {
      await client.query(
        `UPDATE users SET
           mcn_end_at = CASE WHEN COALESCE($1::bigint, 0) >= COALESCE(mcn_checked_at, 0) THEN $2::bigint ELSE mcn_end_at END,
           mcn_days_left = CASE WHEN COALESCE($1::bigint, 0) >= COALESCE(mcn_checked_at, 0) THEN $3::int ELSE mcn_days_left END,
           mcn_name = CASE WHEN COALESCE($1::bigint, 0) >= COALESCE(mcn_checked_at, 0) THEN $4::text ELSE mcn_name END,
           mcn_status = CASE WHEN COALESCE($1::bigint, 0) >= COALESCE(mcn_checked_at, 0) THEN $5::text ELSE mcn_status END,
           mcn_checked_at = GREATEST(COALESCE($1::bigint, 0), COALESCE(mcn_checked_at, 0)),
           shopee_username = CASE WHEN $6::text != '' THEN $6::text ELSE shopee_username END
         WHERE id = $7`,
        [r.mcn_checked_at, r.mcn_end_at, r.mcn_days_left, r.mcn_name, r.mcn_status, r.shopee_username, r.id]
      );
    }
    if (fullSnapshot && clean.length > 0) {
      await client.query('DELETE FROM users WHERE NOT (id = ANY($1::int[]))', [clean.map((r) => r.id)]);
    }
    await bumpSequence(client, 'users');
    await client.query('COMMIT');
    res.json({ success: true, upserted });
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    res.status(500).json({ success: false, error: err.message });
  } finally { client.release(); }
});

app.post('/api/sync/threads', requireSync, async (req, res) => {
  const rows = Array.isArray(req.body?.rows) ? req.body.rows : [];
  const fullSnapshot = Boolean(req.body?.fullSnapshot);
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const cols = ['id', 'user_id', 'videos_uploaded', 'count_video_upload', 'error', 'status', 'delaytime', 'delaytime_count', 'delay_min', 'delay_max', 'next_run_at', 'proxy_host', 'proxy_port', 'proxy_username', 'proxy_password', 'caption', 'upload_mode', 'auto_fill_products', 'country', 'is_duet', 'created_at'];
    const clean = rows.map((r) => ({
      id: Number(r.id), user_id: Number(r.user_id || 0), videos_uploaded: Number(r.videos_uploaded || 0),
      count_video_upload: Number(r.count_video_upload || 0), error: r.error ? String(r.error) : null,
      status: String(r.status || 'inprogress'), delaytime: Number(r.delaytime || 1), delaytime_count: Number(r.delaytime_count || 0),
      delay_min: Number(r.delay_min || 60), delay_max: Number(r.delay_max || 180), next_run_at: Number(r.next_run_at || 0),
      proxy_host: r.proxy_host ? String(r.proxy_host) : null, proxy_port: r.proxy_port ? Number(r.proxy_port) : null,
      proxy_username: r.proxy_username ? String(r.proxy_username) : null, proxy_password: r.proxy_password ? String(r.proxy_password) : null,
      caption: r.caption ? String(r.caption) : null, upload_mode: String(r.upload_mode || 'normal'),
      auto_fill_products: Number(r.auto_fill_products || 0), country: String(r.country || 'vn').toLowerCase(),
      is_duet: Number(r.is_duet || 0), created_at: String(r.created_at || '')
    })).filter((r) => Number.isInteger(r.id) && r.id > 0);
    const upserted = await batchUpsert(client, 'threads', cols, 'id', clean, null, 150);
    if (fullSnapshot && clean.length > 0) {
      await client.query('DELETE FROM threads WHERE NOT (id = ANY($1::int[]))', [clean.map((r) => r.id)]);
    }
    await bumpSequence(client, 'threads');
    await client.query('COMMIT');
    res.json({ success: true, upserted });
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    res.status(500).json({ success: false, error: err.message });
  } finally { client.release(); }
});

app.post('/api/sync/tasks', requireSync, async (req, res) => {
  const rows = Array.isArray(req.body?.rows) ? req.body.rows : [];
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const cols = ['id', 'user_id', 'username', 'video_path', 'video_filename', 'caption', 'products', 'status', 'error', 'post_id', 'video_link', 'excel_row', 'created_at', 'completed_at', 'video_deleted'];
    const clean = rows.map((r) => ({
      id: Number(r.id), user_id: Number(r.user_id || 0), username: String(r.username || ''),
      video_path: String(r.video_path || ''), video_filename: String(r.video_filename || ''),
      caption: String(r.caption || ''), products: String(r.products || '[]'),
      status: String(r.status || 'pending'), error: r.error ? String(r.error) : null,
      post_id: r.post_id ? String(r.post_id) : null, video_link: r.video_link ? String(r.video_link) : null,
      excel_row: r.excel_row ? Number(r.excel_row) : null, created_at: String(r.created_at || ''),
      completed_at: r.completed_at ? String(r.completed_at) : null, video_deleted: Number(r.video_deleted || 0)
    })).filter((r) => Number.isInteger(r.id) && r.id > 0);
    const upserted = await batchUpsert(client, 'video_tasks', cols, 'id', clean, null, 250);
    await bumpSequence(client, 'video_tasks');
    await client.query('COMMIT');
    res.json({ success: true, upserted });
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    res.status(500).json({ success: false, error: err.message });
  } finally { client.release(); }
});

app.post('/api/sync/logs', requireSync, async (req, res) => {
  const rows = Array.isArray(req.body?.rows) ? req.body.rows : [];
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const cols = ['id', 'username', 'status', 'error', 'post_id', 'failed_function', 'extra_info', 'created_at'];
    const clean = rows.map((r) => ({
      id: Number(r.id), username: String(r.username || ''), status: String(r.status || ''),
      error: r.error ? String(r.error) : null, post_id: r.post_id ? String(r.post_id) : null,
      failed_function: r.failed_function ? String(r.failed_function) : null,
      extra_info: r.extra_info ? String(r.extra_info) : null, created_at: String(r.created_at || '')
    })).filter((r) => Number.isInteger(r.id) && r.id > 0);
    const inserted = await batchUpsert(client, 'logs', cols, 'id', clean, [], 400);
    await bumpSequence(client, 'logs');
    await client.query('COMMIT');
    res.json({ success: true, inserted });
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    res.status(500).json({ success: false, error: err.message });
  } finally { client.release(); }
});

app.post('/api/sync/proxies', requireSync, async (req, res) => {
  const rows = Array.isArray(req.body?.rows) ? req.body.rows : [];
  const fullSnapshot = Boolean(req.body?.fullSnapshot);
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const clean = rows.map((r) => ({
      id: Number(r.id), proxy: String(r.proxy || ''),
      ping: r.ping != null ? Number(r.ping) : null, created_at: String(r.created_at || '')
    })).filter((r) => Number.isInteger(r.id) && r.id > 0 && r.proxy);
    const upserted = await batchUpsert(client, 'proxies', ['id', 'proxy', 'ping', 'created_at'], 'id', clean, null, 250);
    if (fullSnapshot && clean.length > 0) {
      await client.query('DELETE FROM proxies WHERE NOT (id = ANY($1::int[]))', [clean.map((r) => r.id)]);
    }
    await bumpSequence(client, 'proxies');
    await client.query('COMMIT');
    res.json({ success: true, upserted });
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    res.status(500).json({ success: false, error: err.message });
  } finally { client.release(); }
});

app.post('/api/sync/config', requireSync, async (req, res) => {
  const data = (req.body && typeof req.body.data === 'object') ? req.body.data : {};
  try {
    await pool.query(
      `INSERT INTO config (id, data, synced_at) VALUES (1, $1::jsonb, NOW())
       ON CONFLICT (id) DO UPDATE SET data = COALESCE(config.data, '{}'::jsonb) || EXCLUDED.data, synced_at = NOW()`,
      [JSON.stringify(data)]
    );
    res.json({ success: true });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

app.post('/api/sync/commands/:id/ack', requireSync, async (req, res) => {
  const id = parseInt(req.params.id, 10);
  if (!Number.isInteger(id) || id <= 0) return res.status(400).json({ success: false, error: 'ID không hợp lệ' });
  const status = req.body?.status === 'error' ? 'error' : 'done';
  const result = req.body?.result !== undefined ? req.body.result : { message: req.body?.message || '' };
  try {
    await pool.query('UPDATE remote_commands SET status=$1, result=$2::jsonb, finished_at=NOW() WHERE id=$3', [status, JSON.stringify(result), id]);
    res.json({ success: true });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

// ==================== READ & QUERY APIs (post.aptm.io.vn) ====================

app.get('/api/overview', requireAdmin, async (_req, res) => {
  try {
    const vnNow = getVnNowParts(0);
    const vn10m = getVnNowParts(-10);
    const vn60m = getVnNowParts(-60);
    const exp7dEpoch = Math.floor(Date.now() / 1000) + 7 * 86400;

    const [
      userAgg, countryAgg, threadAgg, errAgg, taskAgg, speedAgg,
      proxyCnt, logCnt, machinesRes, cmdsRes, phonesignStats
    ] = await Promise.all([
      pool.query(
        `SELECT COUNT(*)::int AS total,
                COUNT(*) FILTER (WHERE is_active = 1)::int AS active,
                COUNT(*) FILTER (WHERE is_active = 0)::int AS inactive,
                COUNT(*) FILTER (WHERE mcn_end_at IS NOT NULL AND mcn_end_at > 0)::int AS mcn_active,
                COUNT(*) FILTER (WHERE mcn_end_at IS NOT NULL AND mcn_end_at > 0 AND mcn_end_at < $1)::int AS mcn_expiring,
                COUNT(*) FILTER (WHERE mcn_end_at IS NULL OR mcn_end_at <= 0)::int AS mcn_none,
                COUNT(*) FILTER (WHERE proxy IS NULL OR TRIM(proxy) = '')::int AS no_proxy
         FROM users`, [exp7dEpoch]
      ),
      pool.query(
        `SELECT LOWER(COALESCE(country, 'vn')) AS country,
                COUNT(*)::int AS users,
                COUNT(*) FILTER (WHERE is_active = 1)::int AS active_users,
                COUNT(*) FILTER (WHERE mcn_end_at IS NULL OR mcn_end_at <= 0)::int AS mcn_none
         FROM users GROUP BY 1 ORDER BY users DESC`
      ),
      pool.query(
        `SELECT COUNT(*)::int AS total,
                COUNT(*) FILTER (WHERE status = 'inprogress')::int AS inprogress,
                COUNT(*) FILTER (WHERE status = 'paused' OR status = 'stop')::int AS paused,
                COUNT(*) FILTER (WHERE status = 'done')::int AS done,
                COUNT(*) FILTER (WHERE error IS NOT NULL AND TRIM(error) != '')::int AS with_error
         FROM threads`
      ),
      pool.query(
        `SELECT COUNT(*) FILTER (WHERE LOWER(COALESCE(error,'')) LIKE '%cookie chết%' OR LOWER(COALESCE(error,'')) LIKE '%8300050%')::int AS cookie_dead,
                COUNT(*) FILTER (WHERE LOWER(COALESCE(error,'')) LIKE '%cấm đăng video%' OR LOWER(COALESCE(error,'')) LIKE '%khóa giỏ%' OR LOWER(COALESCE(error,'')) LIKE '%98000074%')::int AS video_banned,
                COUNT(*) FILTER (WHERE LOWER(COALESCE(error,'')) LIKE '%captcha%' OR LOWER(COALESCE(error,'')) LIKE '%418%')::int AS captcha_418
         FROM threads WHERE error IS NOT NULL AND TRIM(error) != ''`
      ),
      pool.query(
        `SELECT COUNT(*)::int AS total,
                COUNT(*) FILTER (WHERE status = 'completed')::int AS completed,
                COUNT(*) FILTER (WHERE status = 'pending')::int AS pending,
                COUNT(*) FILTER (WHERE status = 'uploading')::int AS uploading,
                COUNT(*) FILTER (WHERE status = 'failed')::int AS failed
         FROM video_tasks`
      ),
      pool.query(
        `SELECT COUNT(*) FILTER (WHERE status = 'completed' AND completed_at >= $1)::int AS today_completed,
                COUNT(*) FILTER (WHERE status = 'completed' AND completed_at >= $2)::int AS last_60m_completed,
                COUNT(*) FILTER (WHERE status = 'completed' AND completed_at >= $3)::int AS last_10m_completed
         FROM video_tasks`, [`${vnNow.ymd} 00:00:00`, vn60m.full, vn10m.full]
      ),
      pool.query('SELECT COUNT(*)::int AS total FROM proxies'),
      pool.query('SELECT COUNT(*)::int AS total FROM logs'),
      pool.query('SELECT machine_id, hostname, local_url, app_version, status, metrics, last_seen_at, EXTRACT(EPOCH FROM (NOW() - last_seen_at))::int AS age_sec FROM machines ORDER BY last_seen_at DESC'),
      pool.query('SELECT id, machine_id, action, payload, status, result, created_at, started_at, finished_at FROM remote_commands ORDER BY id DESC LIMIT 15'),
      fetchLocalJson(`${PHONESIGN_LOCAL}/routing_stats`, 1500)
    ]);

    const sp = speedAgg.rows[0] || {};
    const machines = machinesRes.rows.map((m) => ({ ...m, online: Number(m.age_sec) <= 45 }));
    const phonesign = phonesignStats ? {
      online: true,
      active_phones: Array.isArray(phonesignStats.activeUrls) ? phonesignStats.activeUrls.length : 0,
      busy_phones: Array.isArray(phonesignStats.busyUrls) ? phonesignStats.busyUrls.length : 0,
      wait_queue: Number(phonesignStats.waitQueueLength || 0),
      sticky_users: Number(phonesignStats.stickyUsersTotal || 0),
      active_418: Number(phonesignStats.active418UsersCount || 0)
    } : { online: false };

    res.json({
      success: true,
      server_time_vn: vnNow.full,
      engine: masterCron.getStatus(),
      storage: getStorageSummary(),
      mcn_job: mcnCart.getMcnJobStatus(),
      cart_job: mcnCart.getCartJobStatus(),
      users: userAgg.rows[0],
      countries: countryAgg.rows,
      threads: { ...threadAgg.rows[0], ...(errAgg.rows[0] || {}) },
      tasks: {
        ...taskAgg.rows[0],
        today_completed: sp.today_completed || 0,
        last_60m_completed: sp.last_60m_completed || 0,
        last_10m_completed: sp.last_10m_completed || 0,
        speed_10m_per_min: Number(((sp.last_10m_completed || 0) / 10).toFixed(1)),
        speed_60m_per_min: Number(((sp.last_60m_completed || 0) / 60).toFixed(1))
      },
      proxies_total: proxyCnt.rows[0]?.total || 0,
      logs_total: logCnt.rows[0]?.total || 0,
      machines,
      phonesign,
      recent_commands: cmdsRes.rows
    });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

app.get('/api/threads', requireAdmin, async (req, res) => {
  try {
    const status = String(req.query.status || 'all').trim().toLowerCase();
    const country = String(req.query.country || 'all').trim().toLowerCase();
    const errType = String(req.query.errType || 'all').trim().toLowerCase();
    const q = String(req.query.q || '').trim().toLowerCase();
    const limit = Math.min(200, Math.max(10, parseInt(req.query.limit || '60', 10) || 60));
    const offset = Math.max(0, parseInt(req.query.offset || '0', 10) || 0);

    const where = [], params = [];
    let p = 1;
    if (status === 'paused') where.push(`(t.status = 'paused' OR t.status = 'stop')`);
    else if (status !== 'all') { where.push(`t.status = $${p++}`); params.push(status); }
    if (country !== 'all') { where.push(`LOWER(COALESCE(t.country, u.country, 'vn')) = $${p++}`); params.push(country); }
    if (errType === 'cookie_dead') where.push(`(LOWER(COALESCE(t.error,'')) LIKE '%cookie chết%' OR LOWER(COALESCE(t.error,'')) LIKE '%8300050%')`);
    else if (errType === 'banned') where.push(`(LOWER(COALESCE(t.error,'')) LIKE '%cấm đăng video%' OR LOWER(COALESCE(t.error,'')) LIKE '%khóa giỏ%' OR LOWER(COALESCE(t.error,'')) LIKE '%98000074%')`);
    else if (errType === 'captcha') where.push(`(LOWER(COALESCE(t.error,'')) LIKE '%captcha%' OR LOWER(COALESCE(t.error,'')) LIKE '%418%')`);
    else if (errType === 'any') where.push(`(t.error IS NOT NULL AND TRIM(t.error) != '')`);
    if (q) {
      where.push(`(LOWER(COALESCE(u.username,'')) LIKE $${p} OR LOWER(COALESCE(u.shopee_username,'')) LIKE $${p} OR LOWER(COALESCE(t.error,'')) LIKE $${p} OR LOWER(COALESCE(t.proxy_host,'')) LIKE $${p})`);
      params.push(`%${q}%`); p++;
    }

    const whereSql = where.length > 0 ? `WHERE ${where.join(' AND ')}` : '';
    const countRes = await pool.query(`SELECT COUNT(*)::int AS total FROM threads t LEFT JOIN users u ON u.id = t.user_id ${whereSql}`, params);
    const rowsRes = await pool.query(
      `SELECT t.*, COALESCE(u.username, '') AS username, COALESCE(u.shopee_username, '') AS shopee_username,
              COALESCE(u.is_active, 1) AS user_active,
              COALESCE(vt.pending_cnt, 0)::int AS pending_cnt,
              COALESCE(vt.completed_cnt, 0)::int AS completed_cnt,
              COALESCE(vt.uploading_cnt, 0)::int AS uploading_cnt,
              COALESCE(vt.failed_cnt, 0)::int AS failed_cnt
       FROM threads t
       LEFT JOIN users u ON u.id = t.user_id
       LEFT JOIN (
         SELECT user_id,
                COUNT(*) FILTER (WHERE status = 'pending') AS pending_cnt,
                COUNT(*) FILTER (WHERE status = 'completed') AS completed_cnt,
                COUNT(*) FILTER (WHERE status = 'uploading') AS uploading_cnt,
                COUNT(*) FILTER (WHERE status = 'failed') AS failed_cnt
         FROM video_tasks GROUP BY user_id
       ) vt ON vt.user_id = t.user_id
       ${whereSql}
       ORDER BY CASE WHEN t.error IS NOT NULL AND TRIM(t.error) != '' THEN 0 ELSE 1 END,
                CASE t.status WHEN 'inprogress' THEN 0 WHEN 'paused' THEN 1 ELSE 2 END, t.id DESC
       LIMIT $${p} OFFSET $${p + 1}`,
      [...params, limit, offset]
    );
    res.json({ success: true, total: countRes.rows[0]?.total || 0, limit, offset, items: rowsRes.rows });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

app.get('/api/users', requireAdmin, async (req, res) => {
  try {
    const country = String(req.query.country || 'all').trim().toLowerCase();
    const active = String(req.query.active || 'all').trim().toLowerCase();
    const mcn = String(req.query.mcn || 'all').trim().toLowerCase();
    const proxyFilter = String(req.query.proxy || 'all').trim().toLowerCase();
    const q = String(req.query.q || '').trim().toLowerCase();
    const limit = Math.min(200, Math.max(10, parseInt(req.query.limit || '60', 10) || 60));
    const offset = Math.max(0, parseInt(req.query.offset || '0', 10) || 0);
    const exp7d = Math.floor(Date.now() / 1000) + 7 * 86400;

    const where = [], params = [];
    let p = 1;
    if (country !== 'all') { where.push(`LOWER(COALESCE(u.country, 'vn')) = $${p++}`); params.push(country); }
    if (active === 'active') where.push(`u.is_active = 1`);
    else if (active === 'inactive') where.push(`u.is_active = 0`);
    if (mcn === 'none') where.push(`(u.mcn_end_at IS NULL OR u.mcn_end_at <= 0)`);
    else if (mcn === 'active') where.push(`(u.mcn_end_at IS NOT NULL AND u.mcn_end_at > 0)`);
    else if (mcn === 'expiring') { where.push(`(u.mcn_end_at IS NOT NULL AND u.mcn_end_at > 0 AND u.mcn_end_at < $${p++})`); params.push(exp7d); }
    if (proxyFilter === 'empty') where.push(`(u.proxy IS NULL OR TRIM(u.proxy) = '')`);
    else if (proxyFilter === 'has') where.push(`(u.proxy IS NOT NULL AND TRIM(u.proxy) != '')`);
    if (q) {
      where.push(`(LOWER(COALESCE(u.username,'')) LIKE $${p} OR LOWER(COALESCE(u.shopee_username,'')) LIKE $${p} OR LOWER(COALESCE(u.proxy,'')) LIKE $${p} OR LOWER(COALESCE(u.mcn_name,'')) LIKE $${p})`);
      params.push(`%${q}%`); p++;
    }

    const whereSql = where.length > 0 ? `WHERE ${where.join(' AND ')}` : '';
    const countRes = await pool.query(`SELECT COUNT(*)::int AS total FROM users u ${whereSql}`, params);
    const rowsRes = await pool.query(
      `SELECT u.*, t.id AS thread_id, t.status AS thread_status, t.error AS thread_error
       FROM users u
       LEFT JOIN LATERAL (SELECT id, status, error FROM threads WHERE user_id = u.id ORDER BY id DESC LIMIT 1) t ON true
       ${whereSql}
       ORDER BY u.id DESC LIMIT $${p} OFFSET $${p + 1}`,
      [...params, limit, offset]
    );
    res.json({ success: true, total: countRes.rows[0]?.total || 0, limit, offset, items: rowsRes.rows });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

app.get('/api/users/export', requireAdmin, async (req, res) => {
  try {
    const mode = String(req.query.mode || 'username').trim().toLowerCase();
    const country = String(req.query.country || 'all').trim().toLowerCase();
    const active = String(req.query.active || 'all').trim().toLowerCase();
    const mcn = String(req.query.mcn || 'all').trim().toLowerCase();

    const where = [], params = [];
    let p = 1;
    if (country !== 'all') { where.push(`LOWER(COALESCE(country,'vn')) = $${p++}`); params.push(country); }
    if (active === 'active') where.push(`is_active = 1`);
    if (mcn === 'none') where.push(`(mcn_end_at IS NULL OR mcn_end_at <= 0)`);
    else if (mcn === 'active') where.push(`(mcn_end_at IS NOT NULL AND mcn_end_at > 0)`);

    const whereSql = where.length > 0 ? `WHERE ${where.join(' AND ')}` : '';
    const rowsRes = await pool.query(`SELECT username, shopee_username, cookie FROM users ${whereSql} ORDER BY id DESC`, params);

    const lines = [];
    for (const r of rowsRes.rows) {
      if (mode === 'name_cookie') { if (r.username && r.cookie) lines.push(`${r.username}|${r.cookie}`); }
      else if (mode === 'shopee_user') { if (r.shopee_username) lines.push(r.shopee_username); }
      else { if (r.username) lines.push(r.username); }
    }
    res.json({ success: true, count: lines.length, text: lines.join('\n') });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

app.get('/api/tasks', requireAdmin, async (req, res) => {
  try {
    const status = String(req.query.status || 'all').trim().toLowerCase();
    const q = String(req.query.q || '').trim().toLowerCase();
    const limit = Math.min(200, Math.max(10, parseInt(req.query.limit || '60', 10) || 60));
    const offset = Math.max(0, parseInt(req.query.offset || '0', 10) || 0);
    const where = [], params = [];
    let p = 1;
    if (status !== 'all') { where.push(`status = $${p++}`); params.push(status); }
    if (q) {
      where.push(`(LOWER(COALESCE(username,'')) LIKE $${p} OR LOWER(COALESCE(video_filename,'')) LIKE $${p} OR LOWER(COALESCE(error,'')) LIKE $${p} OR LOWER(COALESCE(post_id,'')) LIKE $${p})`);
      params.push(`%${q}%`); p++;
    }
    const whereSql = where.length > 0 ? `WHERE ${where.join(' AND ')}` : '';
    const countRes = await pool.query(`SELECT COUNT(*)::int AS total FROM video_tasks ${whereSql}`, params);
    const orderBy = status === 'completed' ? 'completed_at DESC NULLS LAST, id DESC' : 'id DESC';
    const rowsRes = await pool.query(
      `SELECT id, user_id, username, video_filename, status, error, post_id, video_link, created_at, completed_at
       FROM video_tasks ${whereSql} ORDER BY ${orderBy} LIMIT $${p} OFFSET $${p + 1}`,
      [...params, limit, offset]
    );
    res.json({ success: true, total: countRes.rows[0]?.total || 0, limit, offset, items: rowsRes.rows });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

app.get('/api/logs', requireAdmin, async (req, res) => {
  try {
    const status = String(req.query.status || 'all').trim().toLowerCase();
    const q = String(req.query.q || '').trim().toLowerCase();
    const limit = Math.min(200, Math.max(10, parseInt(req.query.limit || '80', 10) || 80));
    const offset = Math.max(0, parseInt(req.query.offset || '0', 10) || 0);
    const where = [], params = [];
    let p = 1;
    if (status !== 'all') { where.push(`LOWER(status) = $${p++}`); params.push(status); }
    if (q) {
      where.push(`(LOWER(COALESCE(username,'')) LIKE $${p} OR LOWER(COALESCE(error,'')) LIKE $${p} OR LOWER(COALESCE(failed_function,'')) LIKE $${p} OR LOWER(COALESCE(post_id,'')) LIKE $${p})`);
      params.push(`%${q}%`); p++;
    }
    const whereSql = where.length > 0 ? `WHERE ${where.join(' AND ')}` : '';
    const countRes = await pool.query(`SELECT COUNT(*)::int AS total FROM logs ${whereSql}`, params);
    const rowsRes = await pool.query(
      `SELECT id, username, status, error, post_id, failed_function, extra_info, created_at
       FROM logs ${whereSql} ORDER BY id DESC LIMIT $${p} OFFSET $${p + 1}`,
      [...params, limit, offset]
    );
    res.json({ success: true, total: countRes.rows[0]?.total || 0, limit, offset, items: rowsRes.rows });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

app.get('/api/proxies', requireAdmin, async (_req, res) => {
  try {
    const r = await pool.query('SELECT id, proxy, ping, created_at FROM proxies ORDER BY id DESC LIMIT 500');
    res.json({ success: true, total: r.rows.length, items: r.rows });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

app.get('/api/config', requireAdmin, async (_req, res) => {
  try {
    const r = await pool.query('SELECT data, synced_at FROM config WHERE id = 1');
    res.json({ success: true, config: r.rows[0]?.data || {}, synced_at: r.rows[0]?.synced_at || null });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

app.get('/api/commands', requireAdmin, async (_req, res) => {
  try {
    const r = await pool.query('SELECT * FROM remote_commands ORDER BY id DESC LIMIT 40');
    res.json({ success: true, items: r.rows });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

app.post('/api/commands', requireAdmin, async (req, res) => {
  const allowedActions = new Set([
    'start_thread', 'pause_thread', 'start_all_paused', 'pause_all',
    'reset_failed_tasks', 'recover_dead_cookies', 'recover_thread_cookie',
    'assign_empty_proxies', 'check_mcn', 'check_inactive_cart', 'toggle_user_active',
    'update_user_proxy', 'update_user_cookie', 'import_users_txt', 'import_proxies',
    'distribute_sheet_pc', 'force_full_sync'
  ]);
  const action = String(req.body?.action || '').trim();
  const machineId = String(req.body?.machine_id || 'ALL').trim() || 'ALL';
  const payload = (req.body?.payload && typeof req.body.payload === 'object') ? req.body.payload : {};
  if (!allowedActions.has(action)) return res.status(400).json({ success: false, error: `Lệnh không hợp lệ: ${action}` });

  try {
    const ins = await pool.query(
      `INSERT INTO remote_commands (machine_id, action, payload, status) VALUES ($1,$2,$3::jsonb,'queued') RETURNING *`,
      [machineId, action, JSON.stringify(payload)]
    );
    res.json({ success: true, command: ins.rows[0], message: `Đã gửi lệnh "${action}" (#${ins.rows[0].id}) tới PC (APTMBrowser).` });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

app.get('*', (_req, res) => {
  res.sendFile(path.join(PUBLIC_DIR, 'index.html'));
});

initSchema()
  .then(async () => {
    await masterCron.start();
    app.listen(PORT, '0.0.0.0', () => {
      console.log(`✅ [post-master] Standalone Shopee Post Hub listening on :${PORT} (DB: post_master, media: ${MEDIA_ROOT})`);
    });
  })
  .catch((err) => {
    console.error('❌ [post-master] Boot failed:', err);
    process.exit(1);
  });
