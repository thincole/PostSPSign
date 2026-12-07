'use strict';

const Module = require('module');
const path = require('path');
const fs = require('fs');
const http = require('http');
const express = require('express');

// Redirect require('./adb.service') inside phone-gateway.service.js to our LAN-native AdbLanService
const adbLanService = require('./adb-lan.service');
const origResolve = Module._resolveFilename;
Module._resolveFilename = function (request, parent, isMain, options) {
  if (request === './adb.service' && parent && parent.filename && parent.filename.includes('phone-gateway.service')) {
    return require.resolve('./adb-lan.service');
  }
  if (request === './vod-token.service' && parent && parent.filename && parent.filename.includes('phone-gateway.service')) {
    return require.resolve('./vod-token-shim.js');
  }
  return origResolve.call(this, request, parent, isMain, options);
};

const phoneGateway = require('./phone-gateway.service');

const PORT = parseInt(process.env.GATEWAY_LOCAL_PORT || '18080', 10) || 18080;
const ADMIN_SECRET = String(process.env.PHONESIGN_SECRET || 'ThinAPTM').trim();
const MANAGE_UI_PATH = path.join(__dirname, 'manage-ui.html');

process.on('uncaughtException', (err) => {
  console.error('[MasterGateway] uncaughtException:', err && err.stack ? err.stack : err);
});
process.on('unhandledRejection', (err) => {
  console.error('[MasterGateway] unhandledRejection:', err && err.stack ? err.stack : err);
});

function isPrivateLanRequest(req) {
  if (req.headers['cf-connecting-ip']) return false;
  const ip = String(req.socket?.remoteAddress || req.ip || '').replace(/^::ffff:/, '');
  return ip === '127.0.0.1' || ip === '::1' || ip.startsWith('192.168.') || ip.startsWith('10.') || /^172\.(1[6-9]|2\d|3[01])\./.test(ip);
}

function requireAdminAuth(req, res, next) {
  if (isPrivateLanRequest(req)) return next();
  const provided = String(req.headers['x-secret-key'] || req.headers['x-api-key'] || req.body?.secret || req.query?.secret || '').trim();
  if (ADMIN_SECRET && provided === ADMIN_SECRET) return next();
  return res.status(401).json({ success: false, error: 'Unauthorized — nhập Secret Key (ThinAPTM) khi thao tác từ mạng ngoài' });
}

const app = express();
app.set('trust proxy', true);
app.use(express.json({ limit: '10mb' }));
app.use(express.urlencoded({ extended: true, limit: '10mb' }));

// Fleet management web dashboard (LAN: http://192.168.1.81:18080/manage | WAN: https://sign.aptm.io.vn/manage)
app.get(['/manage', '/dashboard'], (req, res) => {
  try {
    res.setHeader('Content-Type', 'text/html; charset=utf-8');
    res.setHeader('Cache-Control', 'no-store');
    return res.send(fs.readFileSync(MANAGE_UI_PATH, 'utf8'));
  } catch (e) {
    return res.status(500).send('Missing manage-ui.html: ' + e.message);
  }
});

// Remote management endpoints (for Fleet Manager UI, PhoneSignWidget, SPsign Settings)
app.get('/api/config/adb/devices', async (req, res) => {
  try {
    const data = await adbLanService.getDevicesWithStatus();
    return res.json({ success: true, ...data });
  } catch (e) {
    return res.status(500).json({ success: false, error: e.message });
  }
});

app.post('/api/config/adb/toggle', requireAdminAuth, async (req, res) => {
  try {
    const serial = String(req.body?.serial || '').trim();
    if (!serial) return res.status(400).json({ success: false, error: 'Missing serial' });
    const enabled = Boolean(req.body?.enabled);
    const result = await adbLanService.setDeviceEnabled(serial, enabled);
    return res.json({ success: true, serial, enabled, ...result });
  } catch (e) {
    return res.status(500).json({ success: false, error: e.message });
  }
});

app.post('/api/config/adb/select', requireAdminAuth, async (req, res) => {
  try {
    const serials = Array.isArray(req.body?.selectedSerials) ? req.body.selectedSerials : [];
    const result = await adbLanService.setSelectedDevices(serials);
    return res.json({ success: true, ...result });
  } catch (e) {
    return res.status(500).json({ success: false, error: e.message });
  }
});

app.post('/api/config/adb/restart', requireAdminAuth, async (req, res) => {
  try {
    const serial = String(req.body?.serial || '').trim();
    if (!serial) return res.status(400).json({ success: false, error: 'Missing serial' });
    const url = adbLanService.getUrlForSerial(serial);
    const result = await adbLanService.restartShopeeAppForSign(url, serial);
    return res.json({ success: !!result?.ready, ...result });
  } catch (e) {
    return res.status(500).json({ success: false, error: e.message });
  }
});

app.post('/api/config/adb/sweep', requireAdminAuth, async (req, res) => {
  try {
    const updated = await adbLanService.sweepLanForMissingPhones(true);
    await adbLanService.refreshCompliance(true);
    const data = await adbLanService.getDevicesWithStatus();
    return res.json({ success: true, updated, ...data });
  } catch (e) {
    return res.status(500).json({ success: false, error: e.message });
  }
});

app.post('/api/config/adb/recheck', requireAdminAuth, async (req, res) => {
  try {
    const serial = String(req.body?.serial || '').trim();
    if (serial) {
      await adbLanService.checkComplianceForSerial(serial, true);
    } else {
      await adbLanService.refreshCompliance(true);
    }
    const data = await adbLanService.getDevicesWithStatus();
    return res.json({ success: true, ...data });
  } catch (e) {
    return res.status(500).json({ success: false, error: e.message });
  }
});

const gwRouter = phoneGateway.createGatewayRouter();
app.use('/api', gwRouter);
app.use('/', gwRouter);

const srv = http.createServer(app);
srv.timeout = 600000;
srv.keepAliveTimeout = 65000;
srv.requestTimeout = 600000;
srv.headersTimeout = 605000;

srv.listen(PORT, '0.0.0.0', async () => {
  console.log(`🚀 [PhoneSign Master] LAN Gateway listening on http://0.0.0.0:${PORT} (Manage UI: /manage)`);
  try {
    await adbLanService.refreshCompliance(true);
    const st = await adbLanService.getDevicesWithStatus();
    await adbLanService.refreshBatteries().catch(() => {});
    const okCnt = (st.devices || []).filter(d => d.selected && d.sdkReady && d.complianceOk !== false).length;
    const badCnt = (st.devices || []).filter(d => d.selected && d.complianceOk === false).length;
    const selCnt = (st.selectedSerials || []).length;
    console.log(`📱 [PhoneSign Master] Initial scan: ${okCnt}/${selCnt} enabled phones ready, ${badCnt} blocked by Guard (${(st.devices || []).length} total)`);
  } catch (e) {
    console.warn('[MasterGateway] Initial scan error:', e.message);
  }
});

setInterval(() => {
  adbLanService.getDevicesWithStatus().catch(() => {});
}, 10000);

setInterval(() => {
  adbLanService.refreshBatteries().catch(() => {});
}, 30000);

setInterval(() => {
  adbLanService.refreshCompliance(false).catch(() => {});
}, 60000);
