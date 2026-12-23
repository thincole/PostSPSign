'use strict';

/**
 * Autonomous 24/7 Shopee Video Upload Scheduler on Samsung SM-G990E Master
 * - Runs completely independently of PC CT2A!
 * - Resolves video files stored on Master (/post-master/media/{country}/... or direct path)
 * - Safely ignores tasks whose .mp4 files only exist on Windows PC (F:\...) so PC & Master never conflict
 * - Full parity with PC cron.js: dynamic concurrency, 400002 daily limit, Captcha 418 2x rotate + cooldown,
 *   8300050/98000074 3-endpoint diagnosis + auto-deactivate, dead proxy auto-rotate, auto-delete on success,
 *   and daily reset_time schedule (07:00 VN).
 */

const fs = require('fs');
const path = require('path');
const http = require('http');
const { processLocalVideoUpload, parseProxy } = require('./shopee-upload');
const { diagnoseThreadError } = require('./mcn-cart');

const PHONESIGN_LOCAL = String(process.env.PHONESIGN_LOCAL || 'http://127.0.0.1:18080').replace(/\/$/, '');

function getVnNow() {
  const d = new Date(Date.now() + 7 * 3600 * 1000);
  const pad = (n) => String(n).padStart(2, '0');
  return {
    ymd: `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}`,
    hm: `${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}`,
    full: `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())} ${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}:${pad(d.getUTCSeconds())}`
  };
}

function isCookieDeadMsg(msg) {
  const s = String(msg || '').toLowerCase();
  if (
    s.includes('cấm đăng video') ||
    s.includes('khóa giỏ') ||
    s.includes('giỏ vẫn ok') ||
    s.includes('http 500') ||
    s.includes('http 502') ||
    s.includes('http 503') ||
    s.includes('http 504') ||
    s.includes('http 520') ||
    s.includes('http 521') ||
    s.includes('http 522') ||
    s.includes('http 523') ||
    s.includes('http 524') ||
    s.includes('http 525') ||
    s.includes('http 526') ||
    s.includes('http 530') ||
    s.includes('error-1033') ||
    s.includes('cloudflare') ||
    s.includes('argo tunnel') ||
    s.includes('phonesign') ||
    s.includes('hàng đợi') ||
    s.includes('context canceled')
  ) {
    return false;
  }
  return /cookie chết|cookie expired|user token invalid|10038|failed to authenticate|http 401|mất đăng nhập|403 — cookie/.test(s);
}

function resolveMasterVideoPath(task, country, mediaRoot) {
  if (task.video_path && task.video_path.startsWith('/') && fs.existsSync(task.video_path)) {
    return task.video_path;
  }
  const fn = task.video_filename || path.basename(String(task.video_path || '').replace(/\\/g, '/'));
  if (!fn) return null;
  const c1 = path.join(mediaRoot, String(country || 'ph').toLowerCase(), fn);
  if (fs.existsSync(c1)) return c1;
  const c2 = path.join(mediaRoot, fn);
  if (fs.existsSync(c2)) return c2;
  return null;
}

function fetchPhoneSignCount() {
  return new Promise((resolve) => {
    try {
      const req = http.get(`${PHONESIGN_LOCAL}/routing_stats`, { timeout: 2000 }, (res) => {
        let raw = '';
        res.on('data', (c) => { raw += c; });
        res.on('end', () => {
          try {
            const j = JSON.parse(raw);
            resolve(Array.isArray(j.activeUrls) ? j.activeUrls.length : 8);
          } catch (_) { resolve(8); }
        });
      });
      req.on('error', () => resolve(8));
      req.on('timeout', () => { try { req.destroy(); } catch (_) {} resolve(8); });
    } catch (_) { resolve(8); }
  });
}

function createMasterCronWorker(pool, mediaRoot) {
  const activeThreadIds = new Set();
  const consecutiveFailures = new Map();
  const captcha418Streak = new Map();

  let engineEnabled = false; // Mặc định TẮT để CT2A/ATPM chạy upload 40k/ngày (tránh chai UFS Master; bật khi cắm SSD rời)
  let deleteOnSuccess = true;
  let isAigc = true;
  let resetTimeHm = '07:00';
  let maxConcurrent = 36;
  let lastBatchLaunchAt = 0;
  let lastDailyResetDate = '';
  let stats = { launched: 0, succeeded: 0, failed: 0, skippedNoLocalFile: 0, startedAt: Date.now() };

  const BATCH_SIZE = 10;
  const BATCH_INTERVAL_MS = 3000;

  async function loadRuntimeConfig() {
    try {
      const r = await pool.query('SELECT data FROM config WHERE id = 1');
      const cfg = r.rows[0]?.data || {};
      if (cfg.master_engine_enabled !== undefined) engineEnabled = Boolean(cfg.master_engine_enabled);
      if (cfg.delete_video_on_success !== undefined) deleteOnSuccess = Boolean(Number(cfg.delete_video_on_success));
      if (cfg.is_aigc !== undefined) isAigc = Boolean(Number(cfg.is_aigc));
      if (cfg.running_time_again) resetTimeHm = String(cfg.running_time_again).trim();
    } catch (_) {}
    const phones = await fetchPhoneSignCount();
    maxConcurrent = Math.min(48, Math.max(12, phones * 3));
  }

  async function rotateThreadProxy(threadId, excludeHost = '') {
    try {
      const q = excludeHost
        ? await pool.query('SELECT proxy FROM proxies WHERE proxy NOT LIKE $1 ORDER BY RANDOM() LIMIT 1', [`${excludeHost}:%`])
        : await pool.query('SELECT proxy FROM proxies ORDER BY RANDOM() LIMIT 1');
      const chosen = q.rows[0]?.proxy;
      if (!chosen) return null;
      const parts = chosen.replace(/^https?:\/\//i, '').split(':');
      if (parts.length < 2) return null;
      const host = parts[0].trim();
      const port = parseInt(parts[1].trim(), 10);
      const user = parts.length >= 4 ? parts[2].trim() : null;
      const pass = parts.length >= 4 ? parts.slice(3).join(':').trim() : null;
      await pool.query(
        'UPDATE threads SET proxy_host=$1, proxy_port=$2, proxy_username=$3, proxy_password=$4, synced_at=NOW() WHERE id=$5',
        [host, port, user, pass, threadId]
      );
      return chosen;
    } catch (_) {
      return null;
    }
  }

  function buildThreadProxy(t) {
    if (t.proxy_host && t.proxy_port) {
      return parseProxy(
        t.proxy_username && t.proxy_password
          ? `${t.proxy_host}:${t.proxy_port}:${t.proxy_username}:${t.proxy_password}`
          : `${t.proxy_host}:${t.proxy_port}`
      );
    }
    if (t.user_proxy) return parseProxy(t.user_proxy);
    return null;
  }

  async function writeLog(username, status, error, postId, failedFn, extraInfo) {
    const nowVn = getVnNow().full;
    await pool.query(
      `INSERT INTO logs (username, status, error, post_id, failed_function, extra_info, created_at, synced_at)
       VALUES ($1,$2,$3,$4,$5,$6,$7,NOW())`,
      [username || '', status, error || null, postId || null, failedFn || null, extraInfo || null, nowVn]
    ).catch(() => {});
  }

  async function runSingleThread(t) {
    try {
      if (t.count_video_upload > 0 && t.videos_uploaded >= t.count_video_upload) {
        await pool.query("UPDATE threads SET status='done', synced_at=NOW() WHERE id=$1", [t.id]);
        return;
      }

      const thCheck = await pool.query('SELECT status FROM threads WHERE id = $1', [t.id]);
      if (!thCheck.rows[0] || thCheck.rows[0].status !== 'inprogress') return;

      const taskRes = await pool.query(
        "SELECT * FROM video_tasks WHERE user_id = $1 AND status = 'pending' ORDER BY id ASC LIMIT 1",
        [t.user_id]
      );
      const task = taskRes.rows[0];
      if (!task) {
        await pool.query("UPDATE threads SET status='done', synced_at=NOW() WHERE id=$1", [t.id]);
        return;
      }

      const localFile = resolveMasterVideoPath(task, t.country || t.user_country || 'ph', mediaRoot);
      if (!localFile) {
        // File lives only on PC (e.g. F:\...) — do NOT delete or corrupt, back off 60s quietly
        stats.skippedNoLocalFile++;
        await pool.query('UPDATE threads SET next_run_at = $1 WHERE id = $2', [Math.floor(Date.now() / 1000) + 60, t.id]);
        return;
      }

      await pool.query("UPDATE video_tasks SET status='uploading', synced_at=NOW() WHERE id=$1", [task.id]);
      stats.launched++;

      const proxyObj = buildThreadProxy(t);
      const taskAbort = new AbortController();
      let hardTimer = null;

      try {
        const result = await Promise.race([
          processLocalVideoUpload(localFile, {
            cookie: t.cookie,
            proxy: proxyObj,
            caption: task.caption || t.caption || '',
            products: task.products,
            country: t.country || t.user_country || 'ph',
            isAigc,
            signal: taskAbort.signal
          }),
          new Promise((_, rej) => {
            hardTimer = setTimeout(() => {
              try { taskAbort.abort(); } catch (_) {}
              rej(new Error('Upload task hard Timeout (480s)'));
            }, 480000);
          })
        ]).finally(() => { if (hardTimer) clearTimeout(hardTimer); });

        consecutiveFailures.delete(t.id);
        captcha418Streak.delete(t.id);
        stats.succeeded++;

        const minDelay = Number(t.delay_min || 140);
        const maxDelay = Math.max(minDelay, Number(t.delay_max || 195));
        const randomDelay = Math.floor(Math.random() * (maxDelay - minDelay + 1)) + minDelay;
        const nextRunAt = Math.floor(Date.now() / 1000) + randomDelay;
        const nowVn = getVnNow().full;

        let deletedFlag = 0;
        if (deleteOnSuccess && localFile.startsWith(mediaRoot)) {
          try { fs.unlinkSync(localFile); deletedFlag = 1; } catch (_) {}
        }

        await Promise.all([
          pool.query(
            `UPDATE video_tasks SET status='completed', error=NULL, post_id=$1, video_link=$2, completed_at=$3, video_deleted=$4, synced_at=NOW() WHERE id=$5`,
            [result.postId, result.videoLink, nowVn, deletedFlag, task.id]
          ),
          writeLog(t.username, 'success', null, result.postId, null, JSON.stringify({ video: task.video_filename, link: result.videoLink, runner: 'master' })),
          pool.query(
            `UPDATE threads
             SET videos_uploaded = videos_uploaded + 1,
                 error = NULL,
                 next_run_at = $1,
                 status = CASE WHEN count_video_upload > 0 AND (videos_uploaded + 1) >= count_video_upload THEN 'done' ELSE status END,
                 synced_at = NOW()
             WHERE id = $2`,
            [nextRunAt, t.id]
          )
        ]);
      } catch (uploadErr) {
        stats.failed++;
        let errMsg = String(uploadErr?.error || uploadErr?.message || 'Unknown error').slice(0, 220);
        const failedFn = uploadErr?.failedFunction || 'createPost';

        if (errMsg.includes('400002') || errMsg.toLowerCase().includes('daily upload limit')) {
          const msg = 'Đã đạt giới hạn đăng trong ngày (Daily Limit 400002) — tự chạy lại ngày mai';
          consecutiveFailures.delete(t.id);
          await Promise.all([
            pool.query("UPDATE video_tasks SET status='pending', error=NULL, synced_at=NOW() WHERE id=$1", [task.id]),
            writeLog(t.username, 'error', msg, null, failedFn, 'runner:master'),
            pool.query("UPDATE threads SET error=$1, status='stop', synced_at=NOW() WHERE id=$2", [msg, t.id])
          ]);
          return;
        }

        if (errMsg.includes('418')) {
          const streak = (captcha418Streak.get(t.id) || 0) + 1;
          consecutiveFailures.delete(t.id);
          if (streak <= 2) {
            captcha418Streak.set(t.id, streak);
            const newPx = await rotateThreadProxy(t.id, t.proxy_host || '');
            const cool = (streak === 1 ? 90 : 140) + Math.floor(Math.random() * 45);
            const msg = `Tạm né Captcha 418 (lần ${streak}/2)${newPx ? ' — đã đổi proxy' : ''}, thử lại sau ~${cool}s`;
            await Promise.all([
              pool.query("UPDATE video_tasks SET status='pending', error=NULL, synced_at=NOW() WHERE id=$1", [task.id]),
              writeLog(t.username, 'error', msg, null, failedFn, 'runner:master'),
              pool.query("UPDATE threads SET error=$1, status='inprogress', next_run_at=$2, synced_at=NOW() WHERE id=$3", [msg, Math.floor(Date.now() / 1000) + cool, t.id])
            ]);
            return;
          }
          captcha418Streak.delete(t.id);
          const diag = await diagnoseThreadError(pool, t, 'Captcha 418');
          await Promise.all([
            pool.query("UPDATE video_tasks SET status='pending', error=NULL, synced_at=NOW() WHERE id=$1", [task.id]),
            writeLog(t.username, 'error', diag.message, null, failedFn, 'runner:master'),
            pool.query("UPDATE threads SET error=$1, status='paused', synced_at=NOW() WHERE id=$2", [diag.message, t.id]),
            diag.shouldDeactivate ? pool.query('UPDATE users SET is_active=0, synced_at=NOW() WHERE id=$1', [t.user_id]) : Promise.resolve()
          ]);
          return;
        }

        const isIllegal = errMsg.includes('98000074') || errMsg.includes('ErrorIllegalUserState');
        if (errMsg.includes('8300050') || errMsg.includes('ERROR_PERMS') || isIllegal) {
          const trig = isIllegal ? '98000074' : '8300050';
          const diag = await diagnoseThreadError(pool, t, trig);
          consecutiveFailures.delete(t.id);
          await Promise.all([
            pool.query("UPDATE video_tasks SET status='pending', error=NULL, synced_at=NOW() WHERE id=$1", [task.id]),
            writeLog(t.username, 'error', diag.message, null, failedFn, 'runner:master'),
            pool.query("UPDATE threads SET error=$1, status='paused', synced_at=NOW() WHERE id=$2", [diag.message, t.id]),
            diag.shouldDeactivate ? pool.query('UPDATE users SET is_active=0, synced_at=NOW() WHERE id=$1', [t.user_id]) : Promise.resolve()
          ]);
          return;
        }

        if (isCookieDeadMsg(errMsg)) {
          const msg = `Cookie chết (${errMsg}) — Lấy lại Cookie mới rồi chạy lại`;
          consecutiveFailures.delete(t.id);
          await Promise.all([
            pool.query("UPDATE video_tasks SET status='pending', error=NULL, synced_at=NOW() WHERE id=$1", [task.id]),
            writeLog(t.username, 'error', msg, null, failedFn, 'runner:master'),
            pool.query("UPDATE threads SET error=$1, status='paused', synced_at=NOW() WHERE id=$2", [msg, t.id])
          ]);
          return;
        }

        const fails = (consecutiveFailures.get(t.id) || 0) + 1;
        consecutiveFailures.set(t.id, fails);
        const isGwErr = /hàng đợi|PhoneSign|hard Timeout|HTTP 530|error-1033|cloudflare|argo tunnel|context canceled|HTTP 52[0-6]|HTTP 504|HTTP 503|HTTP 502/i.test(errMsg);
        const isDeadPx = !isGwErr && /407|ECONNREFUSED|ECONNRESET|ETIMEDOUT/.test(errMsg);
        let rotated = false;
        if (!isGwErr && (errMsg.includes('407') || (isDeadPx && fails >= 2) || fails >= 3)) {
          await rotateThreadProxy(t.id, t.proxy_host || '');
          consecutiveFailures.delete(t.id);
          rotated = true;
        }
        const retryable = isGwErr || isDeadPx || /PREUPLOAD không trả về vid|socket hang up|HTTP 502|HTTP 503|300014|98001004|Timeout|timeout/.test(errMsg);
        const waitSec = isGwErr ? (25 + Math.floor(Math.random() * 25)) : (rotated ? 8 : 20);

        await Promise.all([
          retryable
            ? pool.query("UPDATE video_tasks SET status='pending', error=NULL, synced_at=NOW() WHERE id=$1", [task.id])
            : pool.query("UPDATE video_tasks SET status='failed', error=$1, synced_at=NOW() WHERE id=$2", [errMsg, task.id]),
          writeLog(t.username, 'error', rotated ? `[Auto-Proxy] ${errMsg}` : errMsg, null, failedFn, 'runner:master'),
          pool.query('UPDATE threads SET error=$1, next_run_at=$2, synced_at=NOW() WHERE id=$3', [errMsg, Math.floor(Date.now() / 1000) + waitSec, t.id])
        ]);
      }
    } catch (e) {
      console.error(`[Master-Cron] Thread #${t.id} err:`, e.message);
    } finally {
      activeThreadIds.delete(t.id);
    }
  }

  async function start() {
    // Recover any interrupted Master uploads back to pending
    await pool.query("UPDATE video_tasks SET status='pending' WHERE status='uploading' AND video_path LIKE '/%'").catch(() => {});
    await loadRuntimeConfig();
    setInterval(loadRuntimeConfig, 30000);

    // 1-second scheduling loop
    setInterval(async () => {
      if (!engineEnabled) return;
      try {
        const nowSec = Math.floor(Date.now() / 1000);
        const slots = maxConcurrent - activeThreadIds.size;
        if (slots <= 0) return;

        const r = await pool.query(
          `SELECT t.*, u.cookie, u.username, u.proxy AS user_proxy, u.country AS user_country
           FROM threads t
           INNER JOIN users u ON u.id = t.user_id
           WHERE t.status = 'inprogress' AND COALESCE(t.next_run_at, 0) <= $1
           ORDER BY COALESCE(t.next_run_at, 0) ASC, t.id ASC
           LIMIT 40`,
          [nowSec]
        );
        const runnable = r.rows.filter((t) => !activeThreadIds.has(t.id));
        if (runnable.length === 0) return;

        const nowMs = Date.now();
        if (runnable.length >= 6 && nowMs - lastBatchLaunchAt < BATCH_INTERVAL_MS) return;
        lastBatchLaunchAt = nowMs;

        const batch = runnable.slice(0, Math.min(slots, BATCH_SIZE));
        batch.forEach((t, idx) => {
          activeThreadIds.add(t.id);
          setTimeout(() => runSingleThread(t), idx * 120);
        });
      } catch (e) {
        console.error('[Master-Cron] loop err:', e.message);
      }
    }, 1000);

    // Daily auto-reset of 'stop' (Daily Limit) threads at configured VN time (e.g. 07:00)
    setInterval(async () => {
      try {
        const vn = getVnNow();
        if (vn.hm === resetTimeHm && lastDailyResetDate !== vn.ymd) {
          lastDailyResetDate = vn.ymd;
          const r = await pool.query(
            "UPDATE threads SET status='inprogress', error=NULL, next_run_at=$1, synced_at=NOW() WHERE status='stop'",
            [Math.floor(Date.now() / 1000) + 5]
          );
          if (r.rowCount > 0) console.log(`🌅 [Master-Cron] Đã tự bật lại ${r.rowCount} luồng Daily Limit lúc ${resetTimeHm} VN`);
        }
      } catch (_) {}
    }, 30000);

    console.log(`🚀 [Master-Cron] Upload Engine 24/7 sẵn sàng (enabled=${engineEnabled}, maxConcurrent=${maxConcurrent}, media=${mediaRoot})`);
  }

  function getStatus() {
    return {
      enabled: engineEnabled,
      active_uploads: activeThreadIds.size,
      max_concurrent: maxConcurrent,
      delete_on_success: deleteOnSuccess,
      is_aigc: isAigc,
      reset_time: resetTimeHm,
      ...stats
    };
  }

  async function setEnabled(val) {
    engineEnabled = Boolean(val);
    await pool.query(
      `INSERT INTO config (id, data, synced_at) VALUES (1, jsonb_build_object('master_engine_enabled', $1::boolean), NOW())
       ON CONFLICT (id) DO UPDATE SET data = COALESCE(config.data, '{}'::jsonb) || jsonb_build_object('master_engine_enabled', $1::boolean), synced_at = NOW()`,
      [engineEnabled]
    );
    return getStatus();
  }

  return { start, getStatus, setEnabled, reloadConfig: loadRuntimeConfig };
}

module.exports = { createMasterCronWorker };
