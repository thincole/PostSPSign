const cron = require('node-cron');
const db = require('../database/connection').getConnection();
const VideoTask = require('../models/video.model');
const { processLocalVideoUpload } = require('../services/handle-upload.service');
const Log = require('../models/log.model');
const Thread = require('../models/thread.model');
const Config = require('../models/config.model');
const adbService = require('../services/adb.service');
const cookieRecoveryService = require('../services/cookie-recovery.service');
const videoCartCheckService = require('../services/video-cart-check.service');
const importService = require('../services/import.service');

function getTodayCompletedCount(userId, country) {
  const dayStartStr = importService.getMarketDayStartStr(country);
  return new Promise((resolve) => {
    db.get(
      "SELECT COUNT(*) AS cnt FROM video_tasks WHERE user_id = ? AND status = 'completed' AND completed_at >= ?",
      [userId, dayStartStr],
      (err, row) => resolve(!err && row ? (row.cnt || 0) : 0)
    );
  });
}

// Helper tự động đổi sang Proxy sống mới khi phát hiện Proxy cũ chết hẳn
async function rotateThreadProxy(threadId, reason = '', excludeHost = '') {
  return new Promise((resolve) => {
    const sql = excludeHost
      ? "SELECT proxy FROM proxies WHERE proxy NOT LIKE ? ORDER BY RANDOM() LIMIT 5"
      : "SELECT proxy FROM proxies ORDER BY RANDOM() LIMIT 5";
    const params = excludeHost ? [`${excludeHost}:%`] : [];
    db.all(sql, params, (err, rows) => {
      if (err || !rows || rows.length === 0) return resolve(null);
      const chosen = rows[0].proxy;
      const parts = chosen.split(':');
      if (parts.length >= 2) {
        const host = parts[0].trim();
        const port = parseInt(parts[1].trim(), 10);
        const user = parts.length === 4 ? parts[2].trim() : null;
        const pass = parts.length === 4 ? parts[3].trim() : null;
        db.run(
          "UPDATE threads SET proxy_host = ?, proxy_port = ?, proxy_username = ?, proxy_password = ? WHERE id = ?",
          [host, port, user, pass, threadId],
          (uErr) => {
            if (!uErr) {
              console.log(`🔄 [Auto-Proxy] Luồng #${threadId} đã tự đổi sang proxy mới: ${host}:${port} (Lý do: ${reason})`);
            }
            resolve(chosen);
          }
        );
      } else {
        resolve(null);
      }
    });
  });
}

function parseProxyHelper(thread) {
  const parseScheme = (p) => {
    if (!p) return { scheme: 'http', rest: '' };
    for (const prefix of ['socks5h://', 'socks5://', 'socks4://', 'http://', 'https://']) {
      if (String(p).toLowerCase().startsWith(prefix)) {
        return { scheme: prefix.replace('://', ''), rest: String(p).slice(prefix.length) };
      }
    }
    return { scheme: 'http', rest: String(p) };
  };

  if (thread.proxy_host && thread.proxy_port) {
    const { scheme, rest } = parseScheme(thread.proxy_host);
    const pObj = { host: rest, port: thread.proxy_port, scheme };
    if (thread.proxy_username && thread.proxy_password) {
      pObj.auth = { username: thread.proxy_username, password: thread.proxy_password };
    }
    return pObj;
  }
  if (thread.user_proxy) {
    const { scheme, rest } = parseScheme(thread.user_proxy);
    const parts = rest.split(':');
    if (parts.length >= 2) {
      const pObj = { host: parts[0], port: parseInt(parts[1]), scheme };
      if (parts.length === 4) {
        pObj.auth = { username: parts[2], password: parts[3] };
      }
      return pObj;
    }
  }
  return null;
}

const initJobs = () => {
  // Khôi phục mọi task kẹt trạng thái 'uploading' sau khi server restart về 'pending' để không bao giờ rớt video
  db.run("UPDATE video_tasks SET status = 'pending' WHERE status = 'uploading'", [], (resetErr) => {
    if (!resetErr) {
      console.log('♻️ [cron] Đã reset các video_tasks đang uploading cũ về pending sau khi khởi động');
    }
  });

  // Bộ theo dõi các luồng đang thực thi song song
  const activeThreadIds = new Set();
  const consecutiveFailures = new Map(); // Theo dõi số lần lỗi liên tiếp của từng luồng
  const captcha418Streak = new Map();    // Theo dõi chuỗi dính Captcha 418 liên tiếp để tự đổi proxy + nghỉ nguội trước khi tạm dừng
  let maxConcurrent = 60; // Điều tiết theo số máy ký để tránh dồn hàng trăm request vào hàng đợi Gateway gây timeout
  let lastBatchLaunchAt = 0;
  const BATCH_SIZE = 15;          // Mỗi lô gồm 15 luồng
  const BATCH_INTERVAL_MS = 3000; // Mỗi lô cách nhau 3 giây để rải đều tải mạng & hàng đợi ký

  // Cập nhật giới hạn số luồng upload động theo chế độ ký & số điện thoại online
  const updateDynamicConcurrency = async () => {
    try {
      const settings = await Config.getCreditSettings().catch(() => null);
      if (settings && settings.sign_mode === 'phone') {
        const activePhones = Math.max(
          1,
          adbService.getActiveLocalSignUrls().length || adbService.getSelectedCount()
        );
        // Mỗi máy ký phục vụ mượt 6 luồng đang ở Pha 1 (upload CDN) + chờ Pha 2 (ký số) -> 9 máy = 54, 10 máy = 60
        maxConcurrent = Math.min(80, Math.max(30, activePhones * 6));
        return;
      }
      db.get("SELECT COUNT(*) as count FROM threads WHERE status = 'inprogress'", [], (err, row) => {
        const inProgressCount = (!err && row && row.count) ? row.count : 0;
        maxConcurrent = Math.min(500, Math.max(200, inProgressCount));
      });
    } catch (_) {}
  };

  updateDynamicConcurrency();
  setInterval(updateDynamicConcurrency, 30000); // Tự động đồng bộ mỗi 30s khi bạn thêm/bớt Proxy

  // Tự động kiểm tra và giữ kết nối ADB Port Forward + đánh thức Shopee App cho chế độ Phone Sign
  if (process.env.DISABLE_PHONE_GATEWAY !== '1') {
    const { startGatewayListeners } = require('../services/phone-gateway.service');
    startGatewayListeners(8080);
  }

  const keepPhoneSignAlive = async () => {
    try {
      const settings = await Config.getCreditSettings();
      if (settings && settings.sign_mode === 'phone') {
        await adbService.getDevicesWithStatus();
      }
    } catch (_) {}
  };
  keepPhoneSignAlive();
  setInterval(keepPhoneSignAlive, 8000);

  // Lặp kiểm tra và kích hoạt upload mỗi 1 giây, giãn cách xuất phát 200ms/luồng
  setInterval(async () => {
    try {
      const nowSec = Math.floor(Date.now() / 1000);
      const availableSlots = maxConcurrent - activeThreadIds.size;
      if (availableSlots <= 0) return;

      // Lấy danh sách các luồng đang chạy theo thứ tự next_run_at tăng dần
      const threads = await new Promise((resolve, reject) => {
        db.all(
          `SELECT threads.*, users.cookie, users.username, users.proxy AS user_proxy
           FROM threads
           INNER JOIN users ON threads.user_id = users.id
           WHERE threads.status = 'inprogress'
           ORDER BY COALESCE(threads.next_run_at, 0) ASC, threads.id ASC`,
          [],
          (err, rows) => err ? reject(err) : resolve(rows || [])
        );
      });

      // Lọc các luồng đã đến giờ chạy và chưa có trong hàng đợi đang upload
      const runnableThreads = threads.filter(
        t => (t.next_run_at || 0) <= nowSec && !activeThreadIds.has(t.id)
      );
      if (runnableThreads.length === 0) return;

      // Chia theo từng lô (Batch): mỗi lô tối đa 25 luồng, các lô lớn cách nhau 3 giây để rải đều tải
      const nowMs = Date.now();
      if (runnableThreads.length >= 10 && (nowMs - lastBatchLaunchAt) < BATCH_INTERVAL_MS) {
        return;
      }
      lastBatchLaunchAt = nowMs;

      const maxLaunchPerTick = Math.min(availableSlots, BATCH_SIZE);
      const toRun = runnableThreads.slice(0, maxLaunchPerTick);

      toRun.forEach((t, idx) => {
        activeThreadIds.add(t.id);

        // Chạy bất đồng bộ từng luồng trong lô, cách nhau 100ms mỗi luồng
        (async () => {
          try {
            if (idx > 0) {
              await new Promise(r => setTimeout(r, idx * 100));
            }
            // Kiểm tra giới hạn số lượng video của luồng
            if (t.count_video_upload > 0 && t.videos_uploaded >= t.count_video_upload) {
              await new Promise((res, rej) =>
                db.run("UPDATE threads SET status = 'done' WHERE id = ?", [t.id], err => err ? rej(err) : res())
              );
              return;
            }

            // Kiểm tra khóa giới hạn video/ngày theo cấu hình từng nhóm tài khoản (giữ nguyên task chờ đến 00:05 ngày mai)
            const dailyLimit = importService.getDailyLimitForUser(t.username, t.country);
            let todayCompletedBefore = 0;
            if (dailyLimit > 0) {
              todayCompletedBefore = await getTodayCompletedCount(t.user_id, t.country);
              if (todayCompletedBefore >= dailyLimit) {
                const resetInfo = importService.getNextMarketResetInfo(t.country);
                const lockMsg = `Đã đạt khóa ${todayCompletedBefore}/${dailyLimit} video hôm nay — nghỉ đến ${resetInfo.label}`;
                await new Promise((res, rej) =>
                  db.run(
                    "UPDATE threads SET error = ?, next_run_at = ? WHERE id = ?",
                    [lockMsg, resetInfo.unlockSec, t.id],
                    err => err ? rej(err) : res()
                  )
                );
                return;
              }
            }

            // Kiểm tra lại trạng thái luồng trong DB
            const threadCheck = await new Promise((res, rej) =>
              db.get("SELECT status FROM threads WHERE id = ?", [t.id], (err, row) => err ? rej(err) : res(row))
            );
            if (!threadCheck || threadCheck.status !== 'inprogress') return;

            // Lấy task pending tiếp theo của tài khoản
            const task = await VideoTask.getNextPendingForUser(t.user_id);
            if (!task) {
              await new Promise((res, rej) =>
                db.run("UPDATE threads SET status = 'done' WHERE id = ?", [t.id], err => err ? rej(err) : res())
              );
              return;
            }

            // Nếu file video không còn trên ổ cứng (do đã được đăng & tự xóa ở đợt trước), tự động bỏ qua task trùng này
            const fs = require('fs');
            if (!task.video_path || !fs.existsSync(task.video_path)) {
              await new Promise((res) =>
                db.run("DELETE FROM video_tasks WHERE id = ?", [task.id], () => res())
              );
              await new Promise((res) =>
                db.run(
                  "UPDATE threads SET count_video_upload = MAX(videos_uploaded, count_video_upload - 1), next_run_at = ? WHERE id = ?",
                  [Math.floor(Date.now() / 1000) + 1, t.id],
                  () => res()
                )
              );
              return;
            }

            // Đánh dấu task đang upload
            await VideoTask.updateStatus(task.id, 'uploading');

            // Phân tích proxy (Cố định theo đúng cấu hình của luồng/tài khoản)
            const proxyObj = parseProxyHelper(t);

            try {
              // Xử lý upload video trực tiếp kèm AbortController + hard-timeout 8 phút (480s) để hủy sạch socket khi quá giờ, không để lại zombie trong Gateway
              let hardTimer = null;
              const taskAbort = new AbortController();
              const result = await Promise.race([
                processLocalVideoUpload(task.video_path, {
                  cookie: t.cookie,
                  proxy: proxyObj,
                  caption: task.caption,
                  products: task.products,
                  country: t.country || 'vn',
                  signal: taskAbort.signal
                }),
                new Promise((_, rej) => {
                  hardTimer = setTimeout(() => {
                    try { taskAbort.abort(); } catch (_) {}
                    rej(new Error('Upload task hard Timeout (480s) — đã hủy & tự nhả luồng để thử lại'));
                  }, 480000);
                })
              ]).finally(() => {
                if (hardTimer) clearTimeout(hardTimer);
              });

              // Reset bộ đếm lỗi của luồng khi post thành công
              consecutiveFailures.delete(t.id);
              captcha418Streak.delete(t.id);

              // Xóa lỗi cũ của luồng
              await new Promise((res, rej) =>
                db.run("UPDATE threads SET error = NULL WHERE id = ?", [t.id], err => err ? rej(err) : res())
              );

              // Cập nhật kết quả thành công
              const minDelay = t.delay_min || 60;
              const maxDelay = t.delay_max || 180;
              const randomDelay = Math.floor(Math.random() * (maxDelay - minDelay + 1)) + minDelay;
              const hitDailyLockNow = dailyLimit > 0 && (todayCompletedBefore + 1) >= dailyLimit;
              const resetInfoAfter = hitDailyLockNow ? importService.getNextMarketResetInfo(t.country) : null;
              const nextRunTime = hitDailyLockNow ? resetInfoAfter.unlockSec : (Math.floor(Date.now() / 1000) + randomDelay);
              const lockMsgAfter = hitDailyLockNow
                ? `Đã đạt khóa ${todayCompletedBefore + 1}/${dailyLimit} video hôm nay — nghỉ đến ${resetInfoAfter.label}`
                : null;

              await Promise.all([
                VideoTask.updateStatus(task.id, 'completed', {
                  post_id: result.postId,
                  video_link: result.videoLink
                }),
                Log.create({
                  username: t.username,
                  status: 'success',
                  post_id: result.postId,
                  extra_info: JSON.stringify({ video: task.video_filename, link: result.videoLink })
                }),
                new Promise((res, rej) => {
                  db.run(
                    "UPDATE threads SET videos_uploaded = videos_uploaded + 1, next_run_at = ?, error = ? WHERE id = ?",
                    [nextRunTime, lockMsgAfter, t.id],
                    (err) => {
                      if (err) return rej(err);
                      if (t.count_video_upload > 0 && (t.videos_uploaded + 1) >= t.count_video_upload) {
                        db.run("UPDATE threads SET status = 'done' WHERE id = ?", [t.id], (err2) => {
                          if (err2) return rej(err2);
                          res();
                        });
                      } else {
                        res();
                      }
                    }
                  );
                })
              ]);
            } catch (uploadErr) {
              let errMsg = uploadErr?.error || uploadErr?.message || 'Unknown error';
              if (typeof errMsg === 'string') {
                if (errMsg.includes('<!DOCTYPE') || errMsg.includes('<html')) {
                  errMsg = 'Credit API server không phản hồi — kiểm tra kết nối';
                }
                errMsg = errMsg.substring(0, 200);
              }

              // Auto-Cookie đã tắt mặc định để không tự bật profile APTMBrowser (bật lại bằng env ENABLE_AUTO_COOKIE=1)
              const AUTO_COOKIE_ENABLED = process.env.ENABLE_AUTO_COOKIE === '1';
              if (AUTO_COOKIE_ENABLED && cookieRecoveryService.isCookieDeadError(errMsg)) {
                console.log(`🔑 [Auto-Cookie] Phát hiện luồng #${t.id} (${t.username}) lỗi Cookie (${errMsg}) -> Đang tự động khôi phục...`);
                const recoveryRes = await cookieRecoveryService.recoverThreadCookie(t.id, {
                  forceAptmBrowser: false,
                  autoStart: true
                });
                if (recoveryRes && recoveryRes.success) {
                  consecutiveFailures.delete(t.id);
                  const retrySoon = Math.floor(Date.now() / 1000) + 4;
                  await Promise.all([
                    VideoTask.updateStatus(task.id, 'pending', { error: null }),
                    Log.create({
                      username: t.username,
                      status: 'error',
                      error: `[Tự Khôi Phục Cookie - ${recoveryRes.method}] Đã làm mới Cookie & tự thử lại (${errMsg})`,
                      failed_function: uploadErr?.failedFunction || 'uploadShopeeVideo'
                    }),
                    new Promise((res, rej) =>
                      db.run("UPDATE threads SET error = NULL, status = 'inprogress', next_run_at = ? WHERE id = ?", [retrySoon, t.id], err => err ? rej(err) : res())
                    )
                  ]);
                  return;
                }
              }

              const isTokenServerErr =
                uploadErr?.failedFunction === 'getToken' ||
                errMsg.includes('getToken failed') ||
                errMsg.includes('Empty token response') ||
                errMsg.includes('Sigkey HTTP');
              // Không đếm lỗi server cấp token (sigkey) vào chuỗi lỗi proxy
              const fails = isTokenServerErr
                ? (consecutiveFailures.get(t.id) || 0)
                : (consecutiveFailures.get(t.id) || 0) + 1;
              if (!isTokenServerErr) {
                consecutiveFailures.set(t.id, fails);
              }

              // TỰ ĐỘNG ĐỔI PROXY KHI PHÁT HIỆN PROXY ĐÃ CHẾT THỰC SỰ:
              // 1. Lỗi 407 (Proxy hết hạn gói / sai pass)
              // 2. Lỗi ECONNREFUSED (Server proxy sập kết nối)
              // 3. Hoặc luồng này bị lỗi proxy liên tiếp >= 3 lần (không đổi proxy nếu là lỗi Cookie hoặc Captcha 418)
              const isCookieErr = cookieRecoveryService.isCookieDeadError(errMsg);
              const isCaptchaErr = String(errMsg).includes('418');
              const isDailyLimitErr = String(errMsg).includes('400002') || String(errMsg).toLowerCase().includes('daily upload limit');
              if (isDailyLimitErr) {
                errMsg = 'Đã đạt giới hạn đăng trong ngày (Daily Limit 400002) — Đã tự động giữ nguyên video chờ cho ngày tiếp theo';
                consecutiveFailures.delete(t.id);
                await Promise.all([
                  VideoTask.updateStatus(task.id, 'pending', { error: null }),
                  Log.create({
                    username: t.username,
                    status: 'error',
                    error: errMsg,
                    failed_function: uploadErr?.failedFunction || 'createPost'
                  }),
                  new Promise((res, rej) =>
                    db.run("UPDATE threads SET error = ?, status = 'stop' WHERE id = ?", [errMsg, t.id], err => err ? rej(err) : res())
                  )
                ]);
                return;
              }
              if (isCaptchaErr) {
                const streak = (captcha418Streak.get(t.id) || 0) + 1;
                consecutiveFailures.delete(t.id);
                if (streak <= 2) {
                  captcha418Streak.set(t.id, streak);
                  const newPx = await rotateThreadProxy(t.id, `Captcha 418 (lần ${streak}/2)`, t.proxy_host || '');
                  const cooldownSec = (streak === 1 ? 90 : 140) + Math.floor(Math.random() * 45);
                  const retryAt = Math.floor(Date.now() / 1000) + cooldownSec;
                  errMsg = `Tạm né Captcha 418 (lần ${streak}/2)${newPx ? ' — đã đổi proxy' : ''}, tự thử lại sau ~${cooldownSec}s`;
                  await Promise.all([
                    VideoTask.updateStatus(task.id, 'pending', { error: null }),
                    Log.create({
                      username: t.username,
                      status: 'error',
                      error: errMsg,
                      failed_function: uploadErr?.failedFunction || 'createPost'
                    }),
                    new Promise((res, rej) =>
                      db.run("UPDATE threads SET error = ?, status = 'inprogress', next_run_at = ? WHERE id = ?", [errMsg, retryAt, t.id], err => err ? rej(err) : res())
                    )
                  ]);
                  return;
                }
                captcha418Streak.delete(t.id);
                const diag418 = await videoCartCheckService.diagnoseThreadError(t, 'Captcha 418');
                errMsg = diag418.message;
                const tasks418 = [
                  VideoTask.updateStatus(task.id, 'pending', { error: null }),
                  Log.create({
                    username: t.username,
                    status: 'error',
                    error: errMsg,
                    failed_function: uploadErr?.failedFunction || 'createPost'
                  }),
                  new Promise((res, rej) =>
                    db.run("UPDATE threads SET error = ?, status = 'paused' WHERE id = ?", [errMsg, t.id], err => err ? rej(err) : res())
                  )
                ];
                if (diag418.shouldDeactivate && t.user_id) {
                  tasks418.push(
                    new Promise((res, rej) =>
                      db.run("UPDATE users SET is_active = 0 WHERE id = ?", [t.user_id], err => {
                        if (!err) {
                          console.log(`⛔ [Auto-Deactivate] Đã tự tắt kích hoạt tài khoản ${t.username} (#${t.user_id}) — ${diag418.category}`);
                        }
                        return err ? rej(err) : res();
                      })
                    )
                  );
                }
                await Promise.all(tasks418);
                return;
              }
              const isIllegalUserState =
                String(errMsg).includes('98000074') ||
                String(errMsg).includes('ErrorIllegalUserState');
              const isPermOrBannedErr =
                String(errMsg).includes('8300050') ||
                String(errMsg).includes('ERROR_PERMS') ||
                isIllegalUserState;
              if (isPermOrBannedErr) {
                const triggerCode = isIllegalUserState ? '98000074' : '8300050';
                const diagPerm = await videoCartCheckService.diagnoseThreadError(t, triggerCode);
                errMsg = diagPerm.message;
                consecutiveFailures.delete(t.id);
                const permTasks = [
                  VideoTask.updateStatus(task.id, 'pending', { error: null }),
                  Log.create({
                    username: t.username,
                    status: 'error',
                    error: errMsg,
                    failed_function: uploadErr?.failedFunction || 'createPost'
                  }),
                  new Promise((res, rej) =>
                    db.run("UPDATE threads SET error = ?, status = 'paused' WHERE id = ?", [errMsg, t.id], err => err ? rej(err) : res())
                  )
                ];
                if (diagPerm.shouldDeactivate && t.user_id) {
                  permTasks.push(
                    new Promise((res, rej) =>
                      db.run("UPDATE users SET is_active = 0 WHERE id = ?", [t.user_id], err => {
                        if (!err) {
                          console.log(`⛔ [Auto-Deactivate] Đã tự tắt kích hoạt tài khoản ${t.username} (#${t.user_id}) do ${triggerCode} (${diagPerm.category})`);
                        }
                        return err ? rej(err) : res();
                      })
                    )
                  );
                }
                await Promise.all(permTasks);
                return;
              }
              if (isCookieErr) {
                const cookiePauseMsg = `Cookie chết (${errMsg}) — Lấy lại Cookie mới rồi chạy lại`;
                consecutiveFailures.delete(t.id);
                await Promise.all([
                  VideoTask.updateStatus(task.id, 'pending', { error: null }),
                  Log.create({
                    username: t.username,
                    status: 'error',
                    error: cookiePauseMsg,
                    failed_function: uploadErr?.failedFunction || 'uploadShopeeVideo'
                  }),
                  new Promise((res, rej) =>
                    db.run("UPDATE threads SET error = ?, status = 'paused' WHERE id = ?", [cookiePauseMsg, t.id], err => err ? rej(err) : res())
                  )
                ]);
                return;
              }
              const errMsgLower = errMsg.toLowerCase();
              const isPhoneInAppProxyHint =
                errMsg.includes('407') ||
                errMsgLower.includes('proxy') ||
                errMsgLower.includes('failed to connect') ||
                errMsgLower.includes('unable to resolve host') ||
                errMsgLower.includes('sockettimeoutexception') ||
                errMsgLower.includes('connection reset') ||
                errMsgLower.includes('connect: 503');
              const isPhoneGatewayErr =
                errMsg.includes('PhoneSign Gateway') ||
                errMsg.includes('ENOSPC') ||
                errMsgLower.includes('no space left on device') ||
                (errMsg.includes('Phone Sign In-App') && !isPhoneInAppProxyHint) ||
                errMsg.includes('hàng đợi') ||
                errMsg.includes('300000ms') ||
                errMsg.includes('265000ms') ||
                errMsg.includes('hard Timeout') ||
                errMsg.includes('HTTP 530') ||
                errMsg.includes('error-1033') ||
                errMsgLower.includes('cloudflare') ||
                errMsgLower.includes('argo tunnel') ||
                errMsgLower.includes('unable to reach the origin') ||
                errMsgLower.includes('context canceled') ||
                errMsg.includes('HTTP 520') ||
                errMsg.includes('HTTP 521') ||
                errMsg.includes('HTTP 522') ||
                errMsg.includes('HTTP 523') ||
                errMsg.includes('HTTP 524') ||
                errMsg.includes('HTTP 525') ||
                errMsg.includes('HTTP 526') ||
                errMsg.includes('HTTP 504') ||
                (uploadErr?.failedFunction === 'createPost' && (errMsg.includes('HTTP 503') || errMsg.includes('HTTP 502')));
              const isProxyAuth407 = !isPhoneGatewayErr && errMsg.includes('407');
              const isProxyDnsDead =
                !isPhoneGatewayErr &&
                !errMsgLower.includes('sign.aptm.io.vn') &&
                (errMsg.includes('ENOTFOUND') || errMsg.includes('EAI_AGAIN'));
              const isHardProxyDead =
                !isPhoneGatewayErr &&
                (errMsg.includes('407') ||
                  isProxyDnsDead ||
                  errMsgLower.includes('không kết nối được sau 3 lần thử') ||
                  errMsgLower.includes('connect: 503') ||
                  errMsg.includes('ECONNREFUSED') ||
                  errMsg.includes('ECONNRESET') ||
                  errMsgLower.includes('connection reset') ||
                  errMsgLower.includes('failed to connect') ||
                  errMsgLower.includes('unable to resolve host') ||
                  errMsgLower.includes('sockettimeoutexception') ||
                  errMsg.includes('ETIMEDOUT'));
              let autoChanged = false;

              if (isProxyDnsDead && t.proxy_host && t.proxy_port && errMsg.includes(`${t.proxy_host}:${t.proxy_port}`)) {
                db.run("DELETE FROM proxies WHERE proxy LIKE ?", [`${t.proxy_host}:${t.proxy_port}%`], () => {
                  console.log(`🗑️ [Auto-Proxy] Đã xóa proxy chết DNS khỏi kho: ${t.proxy_host}:${t.proxy_port}`);
                });
              }

              if (!isCookieErr && !isCaptchaErr && !isTokenServerErr && !isPhoneGatewayErr && (isProxyAuth407 || isProxyDnsDead || (isHardProxyDead && fails >= 2))) {
                await rotateThreadProxy(t.id, `${errMsg} (lần ${fails})`, t.proxy_host || '');
                consecutiveFailures.delete(t.id);
                autoChanged = true;
              } else if (!isCookieErr && !isCaptchaErr && !isTokenServerErr && !isPhoneGatewayErr && fails >= 3) {
                await rotateThreadProxy(t.id, `Lỗi liên tiếp ${fails} lần: ${errMsg}`, t.proxy_host || '');
                consecutiveFailures.delete(t.id);
                autoChanged = true;
              }

              const isTransientRetryableTask =
                isTokenServerErr ||
                isPhoneGatewayErr ||
                isHardProxyDead ||
                errMsg.includes('PREUPLOAD không trả về vid') ||
                errMsg.includes('socket hang up') ||
                errMsg.includes('HTTP 502') ||
                errMsg.includes('HTTP 503') ||
                errMsg.includes('Empty token response') ||
                errMsg.includes('300014') ||
                errMsg.includes('98001004') ||
                errMsg.includes('Timeout') ||
                errMsg.includes('timeout');

              const delayAfterError = isPhoneGatewayErr
                ? (25 + Math.floor(Math.random() * 30))
                : (autoChanged ? 8 : 20);
              const nextRetryTime = Math.floor(Date.now() / 1000) + delayAfterError;

              await Promise.all([
                isTransientRetryableTask
                  ? VideoTask.updateStatus(task.id, 'pending', { error: null })
                  : VideoTask.updateStatus(task.id, 'failed', { error: errMsg }),
                Log.create({
                  username: t.username,
                  status: 'error',
                  error: autoChanged ? `[Tự Đổi Proxy Do Chết] ${errMsg}` : errMsg,
                  failed_function: uploadErr?.failedFunction || 'uploadShopeeVideo'
                }),
                new Promise((res, rej) =>
                  db.run("UPDATE threads SET error = ?, next_run_at = ? WHERE id = ?", [errMsg, nextRetryTime, t.id], err => err ? rej(err) : res())
                )
              ]);
            }
          } catch (thErr) {
            console.error(`[cron] Luồng #${t.id} gặp lỗi:`, thErr);
          } finally {
            activeThreadIds.delete(t.id);
          }
        })();
      });
    } catch (jobErr) {
      console.error('[cron] Job error:', jobErr);
    }
  }, 1000);

  // Tự động đánh thức các luồng đã nghỉ giới hạn ngày + tự nạp video mới theo cấu hình Smart DB tại giờ hẹn (running_time_again)
  let lastScheduledRunKey = '';
  let scheduledRunning = false;
  cron.schedule('* * * * *', async () => {
    try {
      const resetTime = String((await Config.getRunningTimeAgain()) || '').trim();
      if (!resetTime || !/^\d{2}:\d{2}$/.test(resetTime)) return;
      const nowDt = new Date();
      const pad = (n) => String(n).padStart(2, '0');
      const currentTime = `${pad(nowDt.getHours())}:${pad(nowDt.getMinutes())}`;
      const runKey = `${nowDt.getFullYear()}-${pad(nowDt.getMonth() + 1)}-${pad(nowDt.getDate())} ${currentTime}`;
      if (currentTime !== resetTime || lastScheduledRunKey === runKey || scheduledRunning) return;

      lastScheduledRunKey = runKey;
      scheduledRunning = true;
      try {
        const resumed = await Thread.resetAllToInprogressThreads();
        console.log(`⏰ [cron ${resetTime}] Đã mở lại ${resumed || 0} luồng nghỉ giới hạn ngày (giữ nguyên nick chết cookie / bị tắt).`);

        const cfg = importService.getImportConfigs();
        if (cfg?.general?.importMode !== 'sheet') {
          const delayMin = cfg?.general?.delayMin || '140';
          const delayMax = cfg?.general?.delayMax || '195';
          for (const [rowKey, rowCfg] of Object.entries(cfg?.countries || {})) {
            const videoFolder = String(rowCfg?.videoFolder || '').trim();
            const country = rowKey.startsWith('custom')
              ? String(rowCfg?.customCode || '').trim().toLowerCase()
              : rowKey.trim().toLowerCase();
            if (!videoFolder || !country) continue;
            try {
              const out = await importService.executeSmartImport({
                rowKey,
                videoFolder,
                delayMin,
                delayMax,
                country,
                autoStart: true,
                maxVideosPerAccount: rowCfg?.maxVideosPerAccount || '0',
                minLinks: rowCfg?.minLinks || '2',
                dailyLimit: rowCfg?.dailyLimit !== undefined ? rowCfg.dailyLimit : '0',
                hashtag: rowCfg?.hashtag !== undefined ? String(rowCfg.hashtag) : undefined,
                accountMode: rowCfg?.accountMode || 'auto',
                accountList: Array.isArray(rowCfg?.accountList) ? rowCfg.accountList : []
              });
              console.log(`⏰ [cron ${resetTime}] [${rowKey}/${country.toUpperCase()}] ${out?.message || (out?.success ? 'OK' : 'Skipped')}`);
            } catch (rowErr) {
              console.error(`⏰ [cron ${resetTime}] Lỗi auto-import [${rowKey}/${country}]:`, rowErr.message);
            }
          }
        }
      } finally {
        scheduledRunning = false;
      }
    } catch (e) {
      scheduledRunning = false;
      console.error('[cron] Error in daily scheduled run:', e);
    }
  });

  // Tự động quét bù Smart DB mỗi 15 phút cho các nhóm chưa đủ định mức ngày (ví dụ MY có video mới đẻ ra -> tự nạp bù tới đủ 28/acc, giữ nguyên minLinks)
  let topupRunning = false;
  cron.schedule('*/15 * * * *', async () => {
    if (scheduledRunning || topupRunning) return;
    try {
      const resetTime = String((await Config.getRunningTimeAgain()) || '').trim();
      const nowDt = new Date();
      const pad = (n) => String(n).padStart(2, '0');
      const currentTime = `${pad(nowDt.getHours())}:${pad(nowDt.getMinutes())}`;
      // Chỉ quét bù trong ngày (00:15 -> 22:45), tránh chạy sớm vào khung 23:00-00:09 trước giờ hẹn chính 00:05
      if (nowDt.getHours() === 23 || (nowDt.getHours() === 0 && nowDt.getMinutes() < 10)) return;
      if (resetTime && currentTime === resetTime) return;

      const cfg = importService.getImportConfigs();
      if (cfg?.general?.importMode === 'sheet') return;

      topupRunning = true;
      try {
        const delayMin = cfg?.general?.delayMin || '140';
        const delayMax = cfg?.general?.delayMax || '195';
        for (const [rowKey, rowCfg] of Object.entries(cfg?.countries || {})) {
          const videoFolder = String(rowCfg?.videoFolder || '').trim();
          const country = rowKey.startsWith('custom')
            ? String(rowCfg?.customCode || '').trim().toLowerCase()
            : rowKey.trim().toLowerCase();
          if (!videoFolder || !country) continue;

          const maxPerAcc = Math.max(0, parseInt(rowCfg?.maxVideosPerAccount, 10) || 0);
          const dailyLim = Math.max(0, parseInt(rowCfg?.dailyLimit, 10) || 0);
          const effectiveTarget = (maxPerAcc > 0 && dailyLim > 0)
            ? Math.min(maxPerAcc, dailyLim)
            : dailyLim;
          if (effectiveTarget <= 0) continue;

          try {
            const out = await importService.executeSmartImport({
              rowKey,
              videoFolder,
              delayMin,
              delayMax,
              country,
              autoStart: true,
              maxVideosPerAccount: String(effectiveTarget),
              minLinks: rowCfg?.minLinks || '2',
              dailyLimit: String(effectiveTarget),
              hashtag: rowCfg?.hashtag !== undefined ? String(rowCfg.hashtag) : undefined,
              accountMode: rowCfg?.accountMode || 'auto',
              accountList: Array.isArray(rowCfg?.accountList) ? rowCfg.accountList : []
            });
            if (out?.imported > 0) {
              console.log(`🔄 [Auto-Topup 15p] [${rowKey}/${country.toUpperCase()}] ${out.message}`);
            }
          } catch (rowErr) {
            console.error(`🔄 [Auto-Topup 15p] Lỗi [${rowKey}/${country}]:`, rowErr.message);
          }
        }
      } finally {
        topupRunning = false;
      }
    } catch (e) {
      topupRunning = false;
      console.error('[cron] Error in 15-min auto-topup:', e);
    }
  });
};

module.exports = { initJobs };