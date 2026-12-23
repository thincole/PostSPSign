'use strict';

/**
 * Post Master Live Sync & Remote Command Agent
 * - Pushes all Tool Post SQLite tables (users, threads, video_tasks, logs, proxies, config)
 *   to Samsung SM-G990E Master (LAN http://192.168.1.81:18620, fallback WAN https://post.aptm.io.vn)
 * - Polls & executes remote commands triggered from https://post.aptm.io.vn (Android / iOS PWA)
 */

const os = require('os');
const fs = require('fs');
const path = require('path');
const axios = require('axios');
const db = require('../database/connection').getConnection();

const MASTER_URLS = [
  process.env.POST_MASTER_URL || 'http://192.168.1.81:18620',
  process.env.POST_MASTER_WAN_URL || 'https://post.aptm.io.vn'
].map((u) => String(u || '').trim().replace(/\/$/, '')).filter(Boolean);

const SYNC_KEY = String(process.env.POST_MASTER_SYNC_KEY || process.env.PHONESIGN_SECRET || 'ThinAPTM').trim();
const MACHINE_ID = String(process.env.POST_MACHINE_ID || os.hostname() || 'PC-MAIN').trim();

let activeMasterUrl = MASTER_URLS[0];
let started = false;
let heartbeatBusy = false;
let syncBusy = false;
let fullTaskSweepDone = false;
let lastFullSweepAt = 0;
let watermarks = { max_log_id: 0, max_task_id: 0 };

function getAppVersion() {
  try {
    const vFile = path.resolve(__dirname, '../../VERSION');
    if (fs.existsSync(vFile)) return fs.readFileSync(vFile, 'utf8').trim();
  } catch (_) {}
  return 'V13.3-SPsign';
}

function dbAll(sql, params = []) {
  return new Promise((resolve, reject) => {
    db.all(sql, params, (err, rows) => (err ? reject(err) : resolve(rows || [])));
  });
}

function dbGet(sql, params = []) {
  return new Promise((resolve, reject) => {
    db.get(sql, params, (err, row) => (err ? reject(err) : resolve(row || null)));
  });
}

function dbRun(sql, params = []) {
  return new Promise((resolve, reject) => {
    db.run(sql, params, function onRun(err) {
      if (err) return reject(err);
      resolve({ changes: this.changes, lastID: this.lastID });
    });
  });
}

function getVnTimeStr(offsetMinutes = 0) {
  const d = new Date(Date.now() + 7 * 3600 * 1000 + offsetMinutes * 60 * 1000);
  const pad = (n) => String(n).padStart(2, '0');
  return `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())} ${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}:${pad(d.getUTCSeconds())}`;
}

async function postMaster(endpoint, body, timeoutMs = 20000) {
  const urlsToTry = [activeMasterUrl, ...MASTER_URLS.filter((u) => u !== activeMasterUrl)];
  let lastErr = null;
  for (const base of urlsToTry) {
    try {
      const res = await axios.post(`${base}${endpoint}`, body, {
        timeout: timeoutMs,
        headers: {
          'Content-Type': 'application/json',
          'x-sync-key': SYNC_KEY
        },
        maxBodyLength: Infinity,
        maxContentLength: Infinity
      });
      activeMasterUrl = base;
      return res.data;
    } catch (err) {
      lastErr = err;
    }
  }
  throw lastErr || new Error('Không kết nối được Post Master');
}

async function syncCoreTables() {
  const [users, threads, proxies, cfg] = await Promise.all([
    dbAll('SELECT * FROM users ORDER BY id ASC'),
    dbAll('SELECT * FROM threads ORDER BY id ASC'),
    dbAll('SELECT * FROM proxies ORDER BY id ASC'),
    dbGet('SELECT * FROM config WHERE id = 1')
  ]);

  await postMaster('/api/sync/users', { rows: users, fullSnapshot: true }, 30000);
  await postMaster('/api/sync/threads', { rows: threads, fullSnapshot: true }, 30000);
  await postMaster('/api/sync/proxies', { rows: proxies, fullSnapshot: true }, 20000);
  if (cfg) {
    await postMaster('/api/sync/config', { data: cfg }, 10000);
  }
  return { users: users.length, threads: threads.length, proxies: proxies.length };
}

async function syncLogsIncremental(maxBatches = 5) {
  let pushed = 0;
  for (let b = 0; b < maxBatches; b++) {
    const rows = await dbAll('SELECT * FROM logs WHERE id > ? ORDER BY id ASC LIMIT 1000', [watermarks.max_log_id]);
    if (rows.length === 0) break;
    await postMaster('/api/sync/logs', { rows }, 30000);
    watermarks.max_log_id = Number(rows[rows.length - 1].id);
    pushed += rows.length;
    if (rows.length < 1000) break;
  }
  return pushed;
}

async function syncTasksIncremental(maxNewBatches = 4) {
  let pushed = 0;

  // 1. Push brand-new tasks above Master's watermark
  for (let b = 0; b < maxNewBatches; b++) {
    const rows = await dbAll('SELECT * FROM video_tasks WHERE id > ? ORDER BY id ASC LIMIT 600', [watermarks.max_task_id]);
    if (rows.length === 0) break;
    await postMaster('/api/sync/tasks', { rows }, 30000);
    watermarks.max_task_id = Number(rows[rows.length - 1].id);
    pushed += rows.length;
    if (rows.length < 600) break;
  }

  // 2. Push actively changing tasks (uploading, recently completed in last 30m, failed)
  const recentCutoff = getVnTimeStr(-30);
  const changed = await dbAll(
    `SELECT * FROM video_tasks
     WHERE status IN ('uploading', 'failed')
        OR (status = 'completed' AND completed_at >= ?)
     ORDER BY id DESC
     LIMIT 800`,
    [recentCutoff]
  );
  if (changed.length > 0) {
    await postMaster('/api/sync/tasks', { rows: changed }, 30000);
    pushed += changed.length;
  }
  return pushed;
}

async function runFullBackfill(onProgress = null) {
  const core = await syncCoreTables();
  if (onProgress) onProgress(`core synced: users=${core.users} threads=${core.threads} proxies=${core.proxies}`);

  // Push ALL video_tasks in chunks of 1000
  let lastTaskId = 0;
  let totalTasks = 0;
  while (true) {
    const rows = await dbAll('SELECT * FROM video_tasks WHERE id > ? ORDER BY id ASC LIMIT 1000', [lastTaskId]);
    if (rows.length === 0) break;
    await postMaster('/api/sync/tasks', { rows }, 45000);
    lastTaskId = Number(rows[rows.length - 1].id);
    totalTasks += rows.length;
    if (onProgress && totalTasks % 10000 === 0) onProgress(`video_tasks synced: ${totalTasks}`);
    if (rows.length < 1000) break;
  }
  watermarks.max_task_id = Math.max(watermarks.max_task_id, lastTaskId);

  // Push ALL logs in chunks of 1500
  let lastLogId = 0;
  let totalLogs = 0;
  while (true) {
    const rows = await dbAll('SELECT * FROM logs WHERE id > ? ORDER BY id ASC LIMIT 1500', [lastLogId]);
    if (rows.length === 0) break;
    await postMaster('/api/sync/logs', { rows }, 45000);
    lastLogId = Number(rows[rows.length - 1].id);
    totalLogs += rows.length;
    if (onProgress && totalLogs % 10000 === 0) onProgress(`logs synced: ${totalLogs}`);
    if (rows.length < 1500) break;
  }
  watermarks.max_log_id = Math.max(watermarks.max_log_id, lastLogId);

  fullTaskSweepDone = true;
  lastFullSweepAt = Date.now();
  return { ...core, video_tasks: totalTasks, logs: totalLogs };
}

async function executeRemoteCommand(cmd) {
  const action = String(cmd.action || '').trim();
  const payload = cmd.payload || {};
  const nowSec = Math.floor(Date.now() / 1000);

  try {
    let result = { message: 'OK' };

    if (action === 'start_thread') {
      const tid = parseInt(payload.threadId, 10);
      if (!tid) throw new Error('Thiếu threadId');
      await dbRun("UPDATE threads SET status = 'inprogress', error = NULL, next_run_at = ? WHERE id = ?", [nowSec + 2, tid]);
      result = { message: `Đã bật chạy lại luồng #${tid}` };
    } else if (action === 'pause_thread') {
      const tid = parseInt(payload.threadId, 10);
      if (!tid) throw new Error('Thiếu threadId');
      await dbRun("UPDATE threads SET status = 'paused' WHERE id = ?", [tid]);
      result = { message: `Đã tạm dừng luồng #${tid}` };
    } else if (action === 'start_all_paused') {
      const r = await dbRun(
        `UPDATE threads SET status = 'inprogress', next_run_at = ?
         WHERE status IN ('paused', 'stop')
           AND (error IS NULL OR (LOWER(error) NOT LIKE '%cấm đăng video%' AND LOWER(error) NOT LIKE '%khóa giỏ%' AND LOWER(error) NOT LIKE '%cookie chết%'))`,
        [nowSec + 3]
      );
      result = { changes: r.changes, message: `Đã bật chạy lại ${r.changes} luồng tạm dừng (tự giữ lại luồng cấm video/cookie chết)` };
    } else if (action === 'pause_all') {
      const r = await dbRun("UPDATE threads SET status = 'paused' WHERE status = 'inprogress'");
      result = { changes: r.changes, message: `Đã tạm dừng ${r.changes} luồng đang chạy` };
    } else if (action === 'reset_failed_tasks') {
      const r = await dbRun("UPDATE video_tasks SET status = 'pending', error = NULL WHERE status = 'failed'");
      result = { changes: r.changes, message: `Đã chuyển ${r.changes} video failed về pending` };
    } else if (action === 'toggle_user_active') {
      const uid = parseInt(payload.userId, 10);
      const isActive = payload.is_active ? 1 : 0;
      if (!uid) throw new Error('Thiếu userId');
      await dbRun('UPDATE users SET is_active = ? WHERE id = ?', [isActive, uid]);
      result = { message: `Đã ${isActive ? 'BẬT' : 'TẮT'} kích hoạt user #${uid}` };
    } else if (action === 'update_user_proxy') {
      const uid = parseInt(payload.userId, 10);
      if (!uid) throw new Error('Thiếu userId');
      const proxy = String(payload.proxy || '').trim();
      await dbRun('UPDATE users SET proxy = ? WHERE id = ?', [proxy, uid]);
      // Also mirror proxy fields on user's thread if present
      if (proxy) {
        const parts = proxy.replace(/^https?:\/\//i, '').split(':');
        if (parts.length >= 2) {
          await dbRun(
            'UPDATE threads SET proxy_host = ?, proxy_port = ?, proxy_username = ?, proxy_password = ? WHERE user_id = ?',
            [parts[0], parseInt(parts[1], 10) || null, parts[2] || null, parts[3] || null, uid]
          );
        }
      }
      result = { message: `Đã cập nhật proxy cho user #${uid}` };
    } else if (action === 'update_user_cookie') {
      const uid = parseInt(payload.userId, 10);
      const cookie = String(payload.cookie || '').trim();
      if (!uid || !cookie) throw new Error('Thiếu userId hoặc cookie');
      await dbRun('UPDATE users SET cookie = ? WHERE id = ?', [cookie, uid]);
      await dbRun("UPDATE threads SET error = NULL, status = 'inprogress', next_run_at = ? WHERE user_id = ? AND status IN ('paused', 'stop')", [nowSec + 2, uid]);
      result = { message: `Đã cập nhật cookie mới cho user #${uid}` };
    } else if (action === 'assign_empty_proxies') {
      const needRows = await dbAll("SELECT id FROM users WHERE proxy IS NULL OR TRIM(proxy) = ''");
      if (needRows.length === 0) {
        result = { assigned: 0, message: 'Tất cả tài khoản đã có proxy, không có TK nào cần chèn thêm.' };
      } else {
        const proxyRows = await dbAll('SELECT proxy FROM proxies');
        if (proxyRows.length === 0) throw new Error('Không có proxy live nào trong database');
        for (const r of needRows) {
          const p = proxyRows[Math.floor(Math.random() * proxyRows.length)].proxy;
          await dbRun('UPDATE users SET proxy = ? WHERE id = ?', [p, r.id]);
        }
        result = { assigned: needRows.length, message: `Đã chèn proxy ngẫu nhiên cho ${needRows.length} TK chưa có proxy.` };
      }
    } else if (action === 'recover_dead_cookies') {
      const cookieRecovery = require('./cookie-recovery.service');
      const r = await cookieRecovery.recoverAllDeadCookies({ forceAptmBrowser: false });
      result = { recovered: r.recovered, failed: r.failed, message: r.message || r.error || 'Hoàn tất lấy lại Cookie' };
      if (r.success === false) throw new Error(r.error || 'Lỗi lấy Cookie');
    } else if (action === 'recover_thread_cookie') {
      const tid = parseInt(payload.threadId, 10);
      if (!tid) throw new Error('Thiếu threadId');
      const cookieRecovery = require('./cookie-recovery.service');
      const r = await cookieRecovery.recoverThreadCookie(tid, { forceAptmBrowser: false, autoStart: true });
      if (!r.success) throw new Error(r.error || 'Không lấy lại được cookie');
      result = { message: r.message || `Đã lấy lại cookie (${r.layer || 'Tiger10'}) cho luồng #${tid}` };
    } else if (action === 'check_mcn') {
      const mcnService = require('./mcn.service');
      const country = String(payload.country || 'all').trim().toLowerCase();
      const allUsers = country !== 'all'
        ? await dbAll('SELECT id FROM users WHERE LOWER(country) = ?', [country])
        : await dbAll('SELECT id FROM users');
      const ids = allUsers.map((u) => u.id);
      const st = mcnService.startBatchMcnCheck(ids);
      result = { total: ids.length, message: st.alreadyRunning ? 'Đang có phiên kiểm tra MCN chạy sẵn' : `Đã khởi chạy kiểm tra MCN cho ${ids.length} tài khoản` };
    } else if (action === 'check_inactive_cart') {
      const cartSvc = require('./video-cart-check.service');
      const country = String(payload.country || 'all').trim().toLowerCase();
      const st = await cartSvc.startBatchCheck(country);
      result = { message: st?.message || `Đã khởi chạy Check giỏ TK không Active (${country.toUpperCase()})` };
    } else if (action === 'import_users_txt') {
      const text = String(payload.text || '').trim();
      const country = String(payload.country || 'ph').trim().toLowerCase();
      const lines = text.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
      let added = 0, updated = 0;
      for (const line of lines) {
        const parts = line.split('|');
        if (parts.length < 2) continue;
        const username = parts[0].trim();
        const cookie = parts[1].trim();
        const proxy = parts[2] ? parts.slice(2).join('|').trim() : '';
        if (!username || !cookie) continue;
        const ex = await dbGet('SELECT id FROM users WHERE LOWER(username) = LOWER(?) LIMIT 1', [username]);
        if (ex) {
          await dbRun(
            "UPDATE users SET cookie = ?, country = ?, proxy = CASE WHEN ? != '' THEN ? ELSE proxy END WHERE id = ?",
            [cookie, country, proxy, proxy, ex.id]
          );
          await dbRun('UPDATE threads SET error = NULL WHERE user_id = ?', [ex.id]);
          updated++;
        } else {
          await dbRun('INSERT INTO users (username, cookie, proxy, country, is_active) VALUES (?, ?, ?, ?, 1)', [username, cookie, proxy, country]);
          added++;
        }
      }
      result = { added, updated, message: `PC đã nhập ${added} mới, cập nhật ${updated} tài khoản (${country.toUpperCase()})` };
    } else if (action === 'import_proxies') {
      const lines = String(payload.text || '').split(/\r?\n/).map((s) => s.trim()).filter(Boolean);
      let added = 0;
      for (const px of lines) {
        try {
          const r = await dbRun('INSERT OR IGNORE INTO proxies (proxy) VALUES (?)', [px]);
          if (r.changes > 0) added++;
        } catch (_) {}
      }
      result = { added, message: `PC đã thêm ${added} proxy mới` };
    } else if (action === 'distribute_sheet_pc') {
      const importService = require('./import.service');
      const savedCfg = importService.getImportConfigs();
      const country = String(payload.country || 'ph').trim().toLowerCase();
      const ccCfg = (savedCfg.countries && savedCfg.countries[country]) || {};
      const videoFolder = String(payload.videoFolder || ccCfg.videoFolder || '').trim();
      const driveLink = String(payload.sheetUrl || ccCfg.driveLink || '').trim();
      const sheetName = String(payload.sheetName || ccCfg.sheetName || country.toUpperCase()).trim();
      const delayMin = String(payload.delayMin || savedCfg.general?.delayMin || '140');
      const delayMax = String(payload.delayMax || savedCfg.general?.delayMax || '195');
      const maxVideosPerAccount = String(payload.maxVideosPerAccount ?? ccCfg.maxVideosPerAccount ?? '20');
      const autoStart = payload.autoStart !== false;
      const out = await importService.executeImport({
        videoFolder, driveLink, delayMin, delayMax, country, autoStart, maxVideosPerAccount, sheetName
      });
      result = { imported: out.imported || 0, message: out.message || `PC đã nạp ${out.imported || 0} video (${country.toUpperCase()})` };
    } else if (action === 'force_full_sync') {
      const summary = await runFullBackfill();
      result = { summary, message: `Đồng bộ toàn bộ hoàn tất: ${summary.users} TK, ${summary.threads} luồng, ${summary.video_tasks} video, ${summary.logs} logs` };
    } else {
      throw new Error(`Lệnh chưa được hỗ trợ: ${action}`);
    }

    await postMaster(`/api/sync/commands/${cmd.id}/ack`, { status: 'done', result }, 10000);
    // Immediately mirror core table updates back to Master so phone reflects changes in ~1s
    syncCoreTables().catch(() => {});
  } catch (err) {
    console.error(`[PostMaster-Cmd #${cmd.id} ${action}] Error:`, err.message);
    await postMaster(`/api/sync/commands/${cmd.id}/ack`, {
      status: 'error',
      result: { error: err.message }
    }, 10000).catch(() => {});
  }
}

async function tickHeartbeat() {
  if (heartbeatBusy) return;
  heartbeatBusy = true;
  try {
    const memMb = Math.round(process.memoryUsage().rss / 1048576);
    const uptimeMin = Math.round(process.uptime() / 60);
    let importConfigs = null;
    try { importConfigs = require('./import.service').getImportConfigs(); } catch (_) {}
    const data = await postMaster('/api/sync/heartbeat', {
      machine_id: MACHINE_ID,
      hostname: os.hostname(),
      local_url: `http://127.0.0.1:${process.env.PORT || 6868}`,
      app_version: getAppVersion(),
      metrics: { mem_mb: memMb, uptime_min: uptimeMin, import_configs: importConfigs }
    }, 8000);

    if (data && data.watermarks) {
      if (Number(data.watermarks.max_log_id) > watermarks.max_log_id) {
        watermarks.max_log_id = Number(data.watermarks.max_log_id);
      }
      if (Number(data.watermarks.max_task_id) > watermarks.max_task_id) {
        watermarks.max_task_id = Number(data.watermarks.max_task_id);
      }
    }

    const cmds = Array.isArray(data?.commands) ? data.commands : [];
    for (const cmd of cmds) {
      // Run long actions async so heartbeat stays alive
      executeRemoteCommand(cmd).catch(() => {});
    }
  } catch (_) {
    // Silent retry next tick so offline Master never crashes Tool Post
  } finally {
    heartbeatBusy = false;
  }
}

async function tickSync() {
  if (syncBusy) return;
  syncBusy = true;
  try {
    await syncCoreTables();
    await syncLogsIncremental(5);
    await syncTasksIncremental(4);

    // Periodic safety full-sweep every 60 min (or first time if Master was empty)
    const now = Date.now();
    if (!fullTaskSweepDone && watermarks.max_task_id === 0) {
      await runFullBackfill();
    } else if (now - lastFullSweepAt > 60 * 60 * 1000) {
      lastFullSweepAt = now;
      // Sync any pending/recent tasks across full range gently without locking
      const pendingRows = await dbAll("SELECT * FROM video_tasks WHERE status IN ('pending','uploading','failed') LIMIT 2000");
      if (pendingRows.length > 0) {
        await postMaster('/api/sync/tasks', { rows: pendingRows }, 45000);
      }
    }
  } catch (_) {
    // Silent retry on next interval
  } finally {
    syncBusy = false;
  }
}

function startPostMasterSync() {
  if (started) return;
  started = true;
  console.log(`☁️ [PostMaster-Sync] Bật đồng bộ realtime -> ${MASTER_URLS.join(' | ')} (machine=${MACHINE_ID})`);
  setTimeout(() => {
    tickHeartbeat().then(() => tickSync()).catch(() => {});
  }, 3000);
  setInterval(tickHeartbeat, 5000);
  setInterval(tickSync, 15000);
}

module.exports = {
  startPostMasterSync,
  runFullBackfill,
  syncCoreTables,
  tickHeartbeat,
  tickSync
};
