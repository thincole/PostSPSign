const express = require('express');
const router = express.Router();
const cartTabService = require('../services/cart-tab-check.service');

router.post('/start', async (req, res) => {
  try {
    const country = req.body?.country || 'vn';
    const inputs = req.body?.inputs ?? [];
    const useToolUsers = Boolean(req.body?.useToolUsers);
    const activeFilter = req.body?.activeFilter || 'all';
    const status = await cartTabService.startCheck({ country, inputs, useToolUsers, activeFilter });
    res.json({ success: true, ...status });
  } catch (err) {
    console.error('Cart-check start error:', err);
    res.status(500).json({ success: false, error: err.message });
  }
});

router.get('/status', (req, res) => {
  try {
    const since = parseInt(req.query.since || '0', 10) || 0;
    res.json({ success: true, ...cartTabService.getStatus(since) });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

router.post('/stop', (req, res) => {
  try {
    res.json({ success: true, ...cartTabService.stopCheck() });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

module.exports = router;
