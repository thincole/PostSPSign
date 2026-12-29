const express = require('express');
const router = express.Router();
const multer = require('multer');
const fs = require('fs').promises;
const User = require('../models/user.model');
const Thread = require('../models/thread.model');
const upload = multer({ dest: 'uploads/' });

// POST /import-txt
router.post('/import-txt', upload.single('userFile'), async (req, res) => {
  if (!req.file) {
    return res.status(400).json({ success: false, message: 'Không có tệp được tải lên' });
  }

  try {
    const rawData = await fs.readFile(req.file.path, 'utf-8');
    const lines = rawData.trim().split('\n');

    const parsedData = [];
    const defaultCountry = req.body.country ? req.body.country.trim().toLowerCase() : 'vn';
    const seenUsers = new Set();

    for (const line of lines) {
      const parts = line.trim().split('|');
      if (parts.length < 2) continue;
      const username = parts[0].trim();
      const cookie = parts[1].trim();
      const proxy = parts[2] ? parts[2].trim() : '';
      const country = parts[3] ? parts[3].trim().toLowerCase() : defaultCountry;

      if (!username || !cookie) continue;
      if (!seenUsers.has(username)) {
        seenUsers.add(username);
        parsedData.push({ username, cookie, proxy, country });
      }
    }

    const results = {
      total: parsedData.length,
      successful: 0,
      skipped: 0
    };

    for (const item of parsedData) {
      try {
        const existing = await User.findByUsername(item.username);
        if (existing) {
          await Promise.all([
            User.update(existing.id, item.username, item.cookie),
            User.updateProxy(existing.id, item.proxy),
            User.updateCountry(existing.id, item.country),
            Thread.clearError(existing.id)
          ]);
          results.skipped++;
        } else {
          await User.create(item.username, item.cookie, item.proxy, item.country);
          results.successful++;
        }
      } catch (err) {
        console.error('Error importing user ' + item.username + ':', err);
      }
    }

    await fs.unlink(req.file.path);
    res.json({
      success: true,
      message: 'Nhập người dùng thành công',
      results
    });
  } catch (err) {
    console.error('Import error:', err);
    res.status(500).json({
      success: false,
      message: 'Error importing users',
      error: err.message
    });
  }
});

// POST /
router.post('', async (req, res) => {
  try {
    const { username, cookie, proxy, country } = req.body;
    const existing = await User.findByUsername(username);
    if (existing) {
      return res.status(409).json({ success: false, message: 'Tên người dùng đã tồn tại' });
    }
    await User.create(username, cookie, proxy, country || 'vn');
    res.status(201).json({ success: true, message: 'Tạo người dùng thành công' });
  } catch (err) {
    res.status(500).json({ success: false, message: err.message });
  }
});

// PUT /:id
router.put('/:id', async (req, res) => {
  try {
    const { id } = req.params;
    const { username, cookie, proxy, country } = req.body;

    if (proxy !== undefined && !cookie && !username && country === undefined) {
      await User.updateProxy(id, proxy);
      return res.json({ success: true, message: 'Cập nhật proxy thành công' });
    }

    if (country !== undefined && !cookie && !username && proxy === undefined) {
      await User.updateCountry(id, country);
      return res.json({ success: true, message: 'Cập nhật quốc gia thành công' });
    }

    if (cookie && !username && proxy === undefined && country === undefined) {
      await Promise.all([
        User.updateCookie(id, cookie),
        Thread.clearError(id)
      ]);
      return res.json({ success: true, message: 'Cập nhật cookie thành công' });
    }

    if (username && !cookie && proxy === undefined && country === undefined) {
      const existing = await User.findByUsername(username);
      if (existing && existing.id !== Number(id)) {
        return res.status(409).json({ success: false, message: 'Tên người dùng đã tồn tại' });
      }
      await User.updateUsername(id, username);
      return res.json({ success: true, message: 'Cập nhật username thành công' });
    }

    const existing = await User.findByUsername(username);
    if (existing && existing.id !== Number(id)) {
      return res.status(409).json({ success: false, message: 'Tên người dùng đã tồn tại' });
    }

    await User.update(id, username, cookie);
    if (proxy !== undefined) await User.updateProxy(id, proxy);
    if (country !== undefined) await User.updateCountry(id, country);
    res.json({ success: true, message: 'Cập nhật thành công' });
  } catch (err) {
    res.status(500).json({ success: false, message: err.message });
  }
});

// PUT /:id/country
router.put('/:id/country', async (req, res) => {
  try {
    const { id } = req.params;
    const { country } = req.body;
    await User.updateCountry(id, country || 'vn');
    res.json({ success: true, country: country || 'vn' });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// PUT /:id/active
router.put('/:id/active', async (req, res) => {
  try {
    const { id } = req.params;
    const { is_active } = req.body;
    const activeVal = is_active ? 1 : 0;
    await User.updateIsActive(id, activeVal);
    res.json({
      success: true,
      is_active: activeVal,
      message: activeVal ? 'Đã kích hoạt tài khoản' : 'Đã tắt kích hoạt tài khoản'
    });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

// GET /export-json
router.get('/export-json', async (req, res) => {
  try {
    const users = await User.getAll();
    const cleanUsers = users.map(u => ({
      username: u.username,
      cookie: u.cookie,
      proxy: u.proxy || '',
      country: u.country || 'vn'
    }));
    res.setHeader('Content-Type', 'application/json');
    res.setHeader('Content-Disposition', 'attachment; filename="users_' + Date.now() + '.json"');
    res.send(JSON.stringify(cleanUsers, null, 2));
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// POST /import-json
router.post('/import-json', upload.single('userJsonFile'), async (req, res) => {
  if (!req.file) {
    return res.status(400).json({ success: false, message: 'Không có tệp được tải lên' });
  }

  try {
    const rawData = await fs.readFile(req.file.path, 'utf-8');
    const items = JSON.parse(rawData);
    if (!Array.isArray(items)) {
      throw new Error('File JSON phải là mảng [{"username", "cookie"}]');
    }

    let added = 0;
    let updated = 0;
    const defaultCountry = req.body.country ? req.body.country.trim().toLowerCase() : 'vn';

    for (const item of items) {
      if (!item.username || !item.cookie) continue;
      const existing = await User.findByUsername(item.username);
      if (existing) {
        await Promise.all([
          User.update(existing.id, item.username, item.cookie),
          User.updateProxy(existing.id, item.proxy || ''),
          User.updateCountry(existing.id, item.country || defaultCountry),
          Thread.clearError(existing.id)
        ]);
        updated++;
      } else {
        await User.create(item.username, item.cookie, item.proxy || '', item.country || defaultCountry);
        added++;
      }
    }

    await fs.unlink(req.file.path);
    res.json({
      success: true,
      message: 'Nhập thành công ' + added + ' tài khoản mới, cập nhật ' + updated + ' tài khoản.'
    });
  } catch (err) {
    res.status(500).json({ success: false, message: err.message });
  }
});

// POST /delete-batch
router.post('/delete-batch', async (req, res) => {
  try {
    const { userIds } = req.body;
    if (!userIds || !Array.isArray(userIds) || userIds.length === 0) {
      return res.status(400).json({ success: false, message: 'Không có người dùng nào được chọn' });
    }
    await User.deleteBatch(userIds);
    res.json({ success: true, message: `Đã xóa thành công ${userIds.length} người dùng` });
  } catch (err) {
    res.status(500).json({ success: false, message: err.message });
  }
});

// DELETE /delete-all
router.delete('/delete-all', async (req, res) => {
  try {
    await User.deleteAll();
    res.json({ success: true, message: 'Đã xóa tất cả người dùng thành công' });
  } catch (err) {
    res.status(500).json({ success: false, message: err.message });
  }
});

// DELETE /:id
router.delete('/:id', async (req, res) => {
  try {
    const { id } = req.params;
    await User.delete(id);
    res.json({ success: true, message: 'User deleted successfully' });
  } catch (err) {
    res.status(500).json({ success: false, message: err.message });
  }
});

// POST /assign-random-proxy
// Chỉ chèn proxy cho các tài khoản chưa có proxy; tài khoản đã có proxy thì giữ nguyên bỏ qua.
router.post('/assign-random-proxy', async (req, res) => {
  const rawIds = Array.isArray(req.body?.userIds) ? req.body.userIds : [];
  const cleanIds = [...new Set(rawIds.map(id => parseInt(id, 10)).filter(id => Number.isInteger(id) && id > 0))];
  const db = require('../database/connection').getConnection();

  try {
    let targetRows = [];
    if (cleanIds.length > 0) {
      const CHUNK = 400;
      for (let i = 0; i < cleanIds.length; i += CHUNK) {
        const batch = cleanIds.slice(i, i + CHUNK);
        const placeholders = batch.map(() => '?').join(',');
        const part = await new Promise((resolve, reject) => {
          db.all(`SELECT id, proxy FROM users WHERE id IN (${placeholders})`, batch, (err, rows) => {
            if (err) return reject(err);
            resolve(rows || []);
          });
        });
        targetRows.push(...part);
      }
    } else {
      targetRows = await new Promise((resolve, reject) => {
        db.all('SELECT id, proxy FROM users', [], (err, rows) => {
          if (err) return reject(err);
          resolve(rows || []);
        });
      });
    }

    if (targetRows.length === 0) {
      return res.status(400).json({ success: false, error: 'Không có người dùng nào hợp lệ để chèn proxy' });
    }

    const needProxyIds = targetRows
      .filter(r => !(r.proxy && String(r.proxy).trim()))
      .map(r => r.id);
    const skippedCount = targetRows.length - needProxyIds.length;

    if (needProxyIds.length === 0) {
      return res.json({
        success: true,
        assigned: 0,
        skipped: skippedCount,
        message: `Tất cả ${skippedCount} tài khoản đã có proxy, không có tài khoản nào cần chèn thêm.`
      });
    }

    const proxyRows = await new Promise((resolve, reject) => {
      db.all('SELECT proxy FROM proxies', [], (err, rows) => {
        if (err) return reject(err);
        resolve(rows || []);
      });
    });

    if (!proxyRows || proxyRows.length === 0) {
      return res.status(400).json({ success: false, error: 'Không có proxy live nào trong database. Vui lòng check proxy trước.' });
    }

    const aliveProxies = proxyRows.map(r => r.proxy);
    const promises = needProxyIds.map(userId => {
      const randomProxy = aliveProxies[Math.floor(Math.random() * aliveProxies.length)];
      return User.updateProxy(userId, randomProxy);
    });
    await Promise.all(promises);

    const skipSuffix = skippedCount > 0 ? ` (bỏ qua ${skippedCount} tài khoản đã có proxy)` : '';
    res.json({
      success: true,
      assigned: needProxyIds.length,
      skipped: skippedCount,
      message: `Đã chèn proxy cho ${needProxyIds.length} tài khoản chưa có proxy${skipSuffix}.`
    });
  } catch (e) {
    console.error(e);
    res.status(500).json({ success: false, error: 'Lỗi khi cập nhật proxy: ' + e.message });
  }
});

// POST /login-shopee
router.post('/login-shopee', async (req, res) => {
  const puppeteer = require('puppeteer-core');
  const fs = require('fs');
  const path = require('path');

  function getChromePath() {
    const paths = [
      'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
      'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',
      path.join(process.env.LOCALAPPDATA || '', 'Google\\Chrome\\Application\\chrome.exe'),
      path.join(process.env.PROGRAMFILES || '', 'Google\\Chrome\\Application\\chrome.exe'),
      path.join(process.env['PROGRAMFILES(X86)'] || '', 'Google\\Chrome\\Application\\chrome.exe')
    ];
    for (const p of paths) {
      if (fs.existsSync(p)) return p;
    }
    return null;
  }

  const { userId } = req.body;
  if (!userId) {
    return res.status(400).json({ success: false, error: 'Thiếu userId' });
  }

  const db = require('../database/connection').getConnection();
  db.get('SELECT * FROM users WHERE id = ?', [userId], async (err, user) => {
    if (err || !user) {
      return res.status(404).json({ success: false, error: 'Không tìm thấy người dùng' });
    }

    const chromePath = getChromePath();
    if (!chromePath) {
      return res.status(400).json({ success: false, error: 'Không tìm thấy Google Chrome trên máy tính của bạn.' });
    }

    let browser;
    let closedExplicitly = false;
    let cookieFound = false;

    const { getCountry } = require('../utils/country');
    const countryInfo = getCountry(user.country || 'vn');
    const targetBaseDomain = `shopee.${countryInfo.tld}`;

    try {
      const args = [
        '--start-maximized',
        '--disable-blink-features=AutomationControlled'
      ];

      if (user.proxy) {
        const parts = user.proxy.split(':');
        if (parts.length >= 2) {
          args.push(`--proxy-server=http://${parts[0]}:${parts[1]}`);
        }
      }

      browser = await puppeteer.launch({
        executablePath: chromePath,
        headless: false,
        defaultViewport: null,
        args,
        ignoreDefaultArgs: ['--enable-automation']
      });

      const page = (await browser.pages())[0] || await browser.newPage();

      if (user.proxy) {
        const parts = user.proxy.split(':');
        if (parts.length >= 4) {
          await page.authenticate({
            username: parts[2],
            password: parts[3]
          });
        }
      }

      browser.on('disconnected', () => {
        closedExplicitly = true;
      });

      await page.goto(`https://${targetBaseDomain}/buyer/login?next=https%3A%2F%2F${targetBaseDomain}%2F`, {
        waitUntil: 'networkidle2',
        timeout: 60000
      });

      const pollInterval = setInterval(async () => {
        if (closedExplicitly || cookieFound) {
          clearInterval(pollInterval);
          return;
        }

        try {
          const cookies = await page.cookies(`https://${targetBaseDomain}`, `https://banhang.${targetBaseDomain}`);
          const spcEcCookie = cookies.find(c => c.name === 'SPC_EC');

          if (spcEcCookie) {
            cookieFound = true;
            clearInterval(pollInterval);

            const cookieStr = cookies.map(c => `${c.name}=${c.value}`).join('; ');

            db.run('UPDATE users SET cookie = ? WHERE id = ?', [cookieStr, userId], async (updateErr) => {
              if (updateErr) {
                console.error('Lỗi cập nhật cookie:', updateErr);
                try { res.status(500).json({ success: false, error: 'Lỗi cập nhật cookie vào DB' }); } catch (e) { }
              } else {
                const ThreadModel = require('../models/thread.model');
                try {
                  await ThreadModel.clearError(userId);
                } catch (e) { }

                try {
                  res.json({
                    success: true,
                    message: 'Đăng nhập thành công! Đã tự động cập nhật cookie mới.',
                    cookie: cookieStr
                  });
                } catch (e) { }
              }

              setTimeout(async () => {
                try { await browser.close(); } catch (e) { }
              }, 1000);
            });
          }
        } catch (pollErr) {
          console.error('Lỗi khi quét cookie:', pollErr);
        }
      }, 2000);

      setTimeout(async () => {
        if (!cookieFound && !closedExplicitly) {
          clearInterval(pollInterval);
          closedExplicitly = true;
          try { res.status(408).json({ success: false, error: 'Quá thời gian chờ đăng nhập (5 phút).' }); } catch (e) { }
          try { await browser.close(); } catch (e) { }
        }
      }, 300000);

    } catch (launchErr) {
      console.error('Lỗi khởi động Chrome:', launchErr);
      if (!res.headersSent) {
        res.status(500).json({ success: false, error: 'Không thể mở trình duyệt Chrome: ' + launchErr.message });
      }
      try { if (browser) await browser.close(); } catch (e) { }
    }
  });
});

// GET /mcn-status (Trạng thái job kiểm tra MCN hàng loạt)
router.get('/mcn-status', (req, res) => {
  try {
    const mcnService = require('../services/mcn.service');
    const since = parseInt(req.query.since || '0', 10) || 0;
    res.json({ success: true, ...mcnService.getBatchStatus(since) });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

// POST /check-mcn (Kiểm tra ngày hết hạn MCN hàng loạt — hỗ trợ autoSolveCaptcha SPCap)
router.post('/check-mcn', async (req, res) => {
  try {
    const mcnService = require('../services/mcn.service');
    const userIds = Array.isArray(req.body?.userIds) ? req.body.userIds : [];
    const autoSolveCaptcha = Boolean(req.body?.autoSolveCaptcha);
    const status = await mcnService.startBatchMcnCheck(userIds, { autoSolveCaptcha });
    res.json({ success: true, ...status });
  } catch (err) {
    console.error('Check MCN batch error:', err);
    res.status(500).json({ success: false, error: err.message });
  }
});

// GET /captcha-status (Trạng thái Local CaptchaServer SPCap)
router.get('/captcha-status', async (req, res) => {
  try {
    const shopeeCaptchaService = require('../services/shopee-captcha.service');
    const st = await shopeeCaptchaService.getCaptchaServerStatus();
    res.json({ success: true, ...st });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

// POST /:id/check-mcn (Kiểm tra ngày hết hạn MCN cho 1 tài khoản)
router.post('/:id/check-mcn', async (req, res) => {
  try {
    const mcnService = require('../services/mcn.service');
    const autoSolveCaptcha = Boolean(req.body?.autoSolveCaptcha);
    const data = await mcnService.checkUserMcnById(req.params.id, { autoSolveCaptcha });
    res.json({ success: true, data });
  } catch (err) {
    console.error('Check single user MCN error:', err);
    res.status(500).json({ success: false, error: err.message });
  }
});

// POST /:id/solve-mcn-captcha (Tự kéo Captcha SPCap lấy AC_CERT_D mới & kiểm tra lại MCN cho 1 tài khoản)
router.post('/:id/solve-mcn-captcha', async (req, res) => {
  try {
    const mcnService = require('../services/mcn.service');
    const data = await mcnService.solveMcnCaptchaForUser(req.params.id);
    res.json({ success: true, data });
  } catch (err) {
    console.error('Solve MCN captcha error:', err);
    res.status(500).json({ success: false, error: err.message });
  }
});

// POST /:id/fetch-shopee-username (Lấy username Shopee & Affiliate ID từ API & lưu DB)
router.post('/:id/fetch-shopee-username', async (req, res) => {
  try {
    const mcnService = require('../services/mcn.service');
    const data = await mcnService.fetchShopeeUsernameById(req.params.id);
    res.json({ success: true, data });
  } catch (err) {
    console.error('Fetch Shopee username error:', err);
    res.status(err.statusCode || 500).json({ success: false, error: err.message });
  }
});

// POST /:id/fetch-affiliate-id (Lấy Affiliate ID Shopee từ API & lưu DB)
router.post('/:id/fetch-affiliate-id', async (req, res) => {
  try {
    const mcnService = require('../services/mcn.service');
    const data = await mcnService.fetchAffiliateIdById(req.params.id);
    res.json({ success: true, data });
  } catch (err) {
    console.error('Fetch Affiliate ID error:', err);
    res.status(err.statusCode || 500).json({ success: false, error: err.message });
  }
});

// POST /batch-fetch-shopee-username (Lấy hàng loạt User Shopee & Affiliate ID còn thiếu theo quốc gia)
router.post('/batch-fetch-shopee-username', async (req, res) => {
  try {
    const mcnService = require('../services/mcn.service');
    const country = req.body?.country || 'all';
    const userIds = Array.isArray(req.body?.userIds) ? req.body.userIds : [];
    const onlyMissing = req.body?.onlyMissing !== false;
    const missingField = req.body?.missingField || 'any';
    const status = await mcnService.startBatchFetchShopeeUsernames({ country, userIds, onlyMissing, missingField });
    res.json({ success: true, ...status });
  } catch (err) {
    console.error('Batch fetch Shopee username error:', err);
    res.status(500).json({ success: false, error: err.message });
  }
});

// GET /batch-fetch-shopee-username/status (Tiến độ lấy hàng loạt User Shopee)
router.get('/batch-fetch-shopee-username/status', (req, res) => {
  try {
    const mcnService = require('../services/mcn.service');
    const since = parseInt(req.query.since || '0', 10) || 0;
    res.json({ success: true, ...mcnService.getShopeeUserFetchStatus(since) });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

// POST /batch-fetch-shopee-username/stop (Dừng lấy hàng loạt User Shopee)
router.post('/batch-fetch-shopee-username/stop', (req, res) => {
  try {
    const mcnService = require('../services/mcn.service');
    res.json({ success: true, ...mcnService.stopBatchFetchShopeeUsernames() });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

// POST /batch-check-commission (Kiểm tra hoa hồng 30 ngày gần đây hàng loạt)
router.post('/batch-check-commission', async (req, res) => {
  try {
    const mcnService = require('../services/mcn.service');
    const country = req.body?.country || 'all';
    const userIds = Array.isArray(req.body?.userIds) ? req.body.userIds : [];
    const onlyUnchecked = Boolean(req.body?.onlyUnchecked);
    const status = await mcnService.startBatchCheckCommission({ country, userIds, onlyUnchecked });
    res.json({ success: true, ...status });
  } catch (err) {
    console.error('Batch check commission error:', err);
    res.status(500).json({ success: false, error: err.message });
  }
});

// GET /batch-check-commission/status
router.get('/batch-check-commission/status', (req, res) => {
  try {
    const mcnService = require('../services/mcn.service');
    const since = parseInt(req.query.since || '0', 10) || 0;
    res.json({ success: true, ...mcnService.getCommissionBatchStatus(since) });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

// POST /batch-check-commission/stop
router.post('/batch-check-commission/stop', (req, res) => {
  try {
    const mcnService = require('../services/mcn.service');
    res.json({ success: true, ...mcnService.stopBatchCheckCommission() });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

// GET /video-cart-status (Tiến độ kiểm tra giỏ hàng / video gắn link các TK không Active)
router.get('/video-cart-status', (req, res) => {
  try {
    const cartService = require('../services/video-cart-check.service');
    const since = parseInt(req.query.since || '0', 10) || 0;
    res.json({ success: true, ...cartService.getBatchStatus(since) });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

// POST /check-inactive-cart (Kiểm tra trạng thái chức năng video gắn link cho các TK đang không kích hoạt)
router.post('/check-inactive-cart', async (req, res) => {
  try {
    const cartService = require('../services/video-cart-check.service');
    const country = req.body?.country || 'all';
    const userIds = Array.isArray(req.body?.userIds) ? req.body.userIds : [];
    const status = await cartService.startInactiveCartCheck({ country, userIds });
    res.json({ success: true, ...status });
  } catch (err) {
    console.error('Check inactive cart error:', err);
    res.status(500).json({ success: false, error: err.message });
  }
});

// POST /activate-batch (Kích hoạt lại hàng loạt các tài khoản đã được Shopee mở lại giỏ)
router.post('/activate-batch', async (req, res) => {
  try {
    const cartService = require('../services/video-cart-check.service');
    const userIds = Array.isArray(req.body?.userIds) ? req.body.userIds : [];
    const result = await cartService.activateUsersBatch(userIds);
    res.json({ success: true, ...result });
  } catch (err) {
    console.error('Activate batch users error:', err);
    res.status(500).json({ success: false, error: err.message });
  }
});

// POST /:id/recover-cookie (Lớp 1 + Lớp 3M Tiger10 Mobile APTMBrowser / Interactive cho từng tài khoản trong Quản Lý Người Dùng)
router.post('/:id/recover-cookie', async (req, res) => {
  req.setTimeout(0);
  res.setTimeout(0);
  try {
    const cookieRecoveryService = require('../services/cookie-recovery.service');
    const result = await cookieRecoveryService.recoverUserCookie(req.params.id, {
      forceAptmBrowser: Boolean(req.body?.forceAptmBrowser || req.body?.forceGemLogin),
      interactive: Boolean(req.body?.interactive),
      autoStart: req.body?.autoStart !== false
    });
    res.json(result);
  } catch (err) {
    console.error('Recover user cookie error:', err);
    res.status(500).json({ success: false, error: err.message });
  }
});

// POST /recover-cookies (Lớp 1 + Lớp 3M Tiger10 Mobile APTMBrowser hàng loạt trong Quản Lý Người Dùng)
router.post('/recover-cookies', async (req, res) => {
  req.setTimeout(0);
  res.setTimeout(0);
  try {
    const cookieRecoveryService = require('../services/cookie-recovery.service');
    const result = await cookieRecoveryService.recoverBatchUsersCookies({
      userIds: req.body?.userIds || [],
      forceAptmBrowser: Boolean(req.body?.forceAptmBrowser || req.body?.forceGemLogin)
    });
    res.json(result);
  } catch (err) {
    console.error('Recover batch users cookies error:', err);
    res.status(500).json({ success: false, error: err.message });
  }
});

// GET /rename-nicknames/countries
router.get('/rename-nicknames/countries', async (req, res) => {
  try {
    const nicknameRenameService = require('../services/nickname-rename.service');
    const countries = await nicknameRenameService.getCountryCounts();
    res.json({ success: true, countries });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

// POST /rename-nicknames/start
router.post('/rename-nicknames/start', async (req, res) => {
  try {
    const nicknameRenameService = require('../services/nickname-rename.service');
    const result = await nicknameRenameService.startBatchRename({
      countries: req.body?.countries || [],
      onlyActive: req.body?.onlyActive !== false,
      userIds: req.body?.userIds || [],
      changeNickname: req.body?.changeNickname !== false,
      changeUsername: Boolean(req.body?.changeUsername),
      changeAvatar: Boolean(req.body?.changeAvatar)
    });
    res.json(result);
  } catch (err) {
    res.status(500).json({ success: false, message: err.message });
  }
});

// GET /rename-nicknames/status
router.get('/rename-nicknames/status', (req, res) => {
  try {
    const nicknameRenameService = require('../services/nickname-rename.service');
    const st = nicknameRenameService.getRenameStatus();
    res.json({ ...st, okCount: st.success, success: true });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

// POST /rename-nicknames/stop
router.post('/rename-nicknames/stop', (req, res) => {
  try {
    const nicknameRenameService = require('../services/nickname-rename.service');
    res.json(nicknameRenameService.stopBatchRename());
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

module.exports = router;