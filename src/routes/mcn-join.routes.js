const express = require('express');
const router = express.Router();
const mcnJoinService = require('../services/mcn-join.service');
const shopeeCaptchaService = require('../services/shopee-captcha.service');

// Hỗ trợ gửi payload text/plain (lên tới 10MB) để dán hàng trăm/nghìn cookie không bị chạm giới hạn 100KB của express.json mặc định
router.use(express.text({ type: 'text/plain', limit: '10mb' }));

function getPayload(req) {
  if (typeof req.body === 'string' && req.body.trim()) {
    try {
      return JSON.parse(req.body);
    } catch (_) {
      return { cookiesText: req.body };
    }
  }
  return req.body || {};
}

router.post('/check', async (req, res) => {
  try {
    const body = getPayload(req);
    const country = body.country || 'vn';
    const cookiesText = body.cookiesText || body.cookies || '';
    const seedCookie = body.seedCookie || '';
    const autoSolveCaptcha = Boolean(body.autoSolveCaptcha);
    const status = await mcnJoinService.startCheckBatch({ country, cookiesText, seedCookie, autoSolveCaptcha });
    res.json({ success: true, ...status });
  } catch (err) {
    res.status(400).json({ success: false, error: err.message || 'Lỗi kiểm tra lời mời MCN' });
  }
});

router.post('/accept', async (req, res) => {
  try {
    const body = getPayload(req);
    const country = body.country || 'vn';
    const cookiesText = body.cookiesText || body.cookies || '';
    const seedCookie = body.seedCookie || '';
    const targets = Array.isArray(body.targets) ? body.targets : null;
    const autoSolveCaptcha = Boolean(body.autoSolveCaptcha);
    const status = await mcnJoinService.startAcceptBatch({ country, cookiesText, targets, seedCookie, autoSolveCaptcha });
    res.json({ success: true, ...status });
  } catch (err) {
    res.status(400).json({ success: false, error: err.message || 'Lỗi tham gia MCN hàng loạt' });
  }
});

router.post('/accept-one', async (req, res) => {
  try {
    const body = getPayload(req);
    const result = await mcnJoinService.acceptOneBySession({
      idx: body.idx,
      country: body.country || 'vn',
      cookie: body.cookie || '',
      seedCookie: body.seedCookie || '',
      requestId: body.requestId,
      mcnId: body.mcnId,
      requestType: body.requestType || 'InvitationRequest',
      autoSolveCaptcha: Boolean(body.autoSolveCaptcha)
    });
    res.json({ success: !!result.success, ...result });
  } catch (err) {
    res.status(400).json({ success: false, message: err.message || 'Lỗi chấp nhận lời mời MCN' });
  }
});

router.post('/solve-seed-captcha', async (req, res) => {
  try {
    const body = getPayload(req);
    const result = await mcnJoinService.solveSeedCookieCaptcha({
      country: body.country || 'ph',
      seedCookie: body.seedCookie || ''
    });
    res.json({ success: !!result.success, ...result });
  } catch (err) {
    res.status(400).json({ success: false, message: err.message || 'Lỗi kéo Captcha cho cookie mồi' });
  }
});

router.get('/captcha-status', async (req, res) => {
  try {
    const st = await shopeeCaptchaService.getCaptchaServerStatus();
    res.json({ success: true, ...st });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message || 'Lỗi kiểm tra CaptchaServer' });
  }
});

router.post('/solve-captcha-one', async (req, res) => {
  try {
    const body = getPayload(req);
    const result = await mcnJoinService.solveCaptchaOneBySession({
      idx: body.idx,
      country: body.country || 'vn',
      cookie: body.cookie || ''
    });
    res.json({ success: !!result.success, ...result });
  } catch (err) {
    res.status(400).json({ success: false, message: err.message || 'Lỗi giải Captcha tự động' });
  }
});

router.post('/solve-captcha-batch', async (req, res) => {
  try {
    const body = getPayload(req);
    const country = body.country || 'vn';
    const idxs = Array.isArray(body.idxs) ? body.idxs : [];
    const status = await mcnJoinService.startSolveCaptchaBatch({ country, idxs });
    res.json({ success: true, ...status });
  } catch (err) {
    res.status(400).json({ success: false, error: err.message || 'Lỗi giải Captcha hàng loạt' });
  }
});

router.get('/status', (req, res) => {
  try {
    const since = parseInt(req.query.since || '0', 10) || 0;
    res.json({ success: true, ...mcnJoinService.getBatchStatus(since) });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message || 'Lỗi lấy trạng thái' });
  }
});

router.post('/stop', (req, res) => {
  try {
    res.json(mcnJoinService.stopBatch());
  } catch (err) {
    res.status(500).json({ success: false, error: err.message || 'Lỗi dừng tiến trình' });
  }
});

module.exports = router;
