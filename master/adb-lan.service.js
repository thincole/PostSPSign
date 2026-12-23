const { execFile } = require('child_process');
const net = require('net');
const path = require('path');
const fs = require('fs');
const http = require('http');
const https = require('https');
const axios = require('axios');

const noKeepAliveAgent = new http.Agent({ keepAlive: false });
const gatewayKeepAliveAgent = new http.Agent({
  keepAlive: true,
  keepAliveMsecs: 15000,
  maxSockets: 160,
  maxFreeSockets: 48,
  timeout: 300000
});
const httpsGatewayKeepAliveAgent = new https.Agent({
  keepAlive: true,
  keepAliveMsecs: 15000,
  maxSockets: 160,
  maxFreeSockets: 48,
  timeout: 300000
});

const DATA_DIR = process.env.MASTER_DATA_DIR || path.join(__dirname, 'data');
const LAN_DEVICES_PATH = path.join(DATA_DIR, 'lan_devices.json');
const SELECTED_DEVICES_PATH = path.join(DATA_DIR, 'adb_selected_devices.json');

// Strict fleet protection spec: only phones with exact SPsignV2 + Shopee VN 3.64.48 receive jobs
const EXPECTED_SHOPEE_PKG = process.env.EXPECTED_SHOPEE_PKG || 'com.shopee.vn';
const EXPECTED_SHOPEE_VER = process.env.EXPECTED_SHOPEE_VER || '3.64.48';
const EXPECTED_SHOPEE_CODE = process.env.EXPECTED_SHOPEE_CODE || '36448';
const EXPECTED_SPSIGN_PKG = process.env.EXPECTED_SPSIGN_PKG || 'com.example.spsign';
const EXPECTED_SPSIGN_MD5 = (process.env.EXPECTED_SPSIGN_MD5 || '15d0a67bc209c1d0e50f163a4c4a84da').toLowerCase();
const COMPLIANCE_TTL_MS = parseInt(process.env.COMPLIANCE_TTL_MS || '60000', 10) || 60000;

const DEFAULT_TIGER10_PROFILE = {
  serial: 'TIGER10VN0000859',
  model: 'TIGER 10',
  brand: 'OSCAL',
  sdkInt: '33',
  androidId: 'c7498c7b5b527e19',
  packageName: 'com.shopee.vn',
  appVersion: '36448',
  appVersionName: '3.64.48',
  deviceModelInfo: 'Brand/OSCAL Model/TIGER 10 OSVer/33 Manufacturer/OSCAL',
  liveDeviceModel: 'oscal+tiger+10',
  clientInfo: 'device_id=c7498c7b5b527e19;device_model=TIGER 10;os=0;os_version=33;client_version=36448;network=1;platform=1;rn_version=6.97.5;api_source=na;cpu_model=;live_device_model=oscal+tiger+10',
  userAgent: 'okhttp/3.12.4 app_type=1 platform=native_android os_ver=33 appver=36448',
  cronetUserAgent: 'okhttp/3.12.4 app_type=1 platform=native_android os_ver=33 appver=36448 Cronet/102.0.5005.61'
};

class AdbLanService {
  constructor() {
    this.adbPath = process.env.ADB_BIN || 'adb';
    this.adbServerPort = process.env.ADB_SERVER_PORT || '5037';
    this.lanSubnet = process.env.LAN_SUBNET || '192.168.1';
    this.lanAdbPort = parseInt(process.env.LAN_ADB_PORT || '5555', 10) || 5555;
    this.lanSignPort = parseInt(process.env.LAN_SIGN_PORT || '8080', 10) || 8080;

    this._cachedProfile = null;
    this._cachedAt = 0;
    this._pkgVersionCache = {
      'com.shopee.vn': { code: '36448', name: '3.64.48' },
      'com.shopee.ph': { code: '38528', name: '3.85.28' }
    };
    this._pkgVersionBySerial = new Map();
    this._deviceModelMap = new Map();
    this._profileByUrl = new Map();
    this._ipBySerial = new Map();      // serial -> ip
    this._serialByIp = new Map();      // ip -> serial
    this._onlineSerials = new Set();   // serials currently reachable on LAN :8080 or :5555
    this._lastSeenOnlineAt = new Map();
    this._lastLaunchAt = new Map();
    this._lastSessionFileCheckMap = new Map();
    this._provisionedSerials = new Set();
    this._batteryBySerial = new Map();
    this._activeFreshCount = 0;
    this._lastFreshSession = { startedAt: 0, userId: null, clean: false };
    this._lastFreshSessionByUrl = new Map();
    this._rrIndex = 0;
    this._lastSweepAt = 0;
    this._sweepInFlight = null;
    this._devicesStatusInFlight = null;
    this._connectPromises = new Map();
    this._complianceBySerial = new Map(); // serial -> { ok, shopeeOk, spsignOk, shopeeVersion, shopeeCode, spsignPkg, spsignMd5, splits, reason, checkedAt }
    this._complianceInFlight = new Map();
    this._lastLaunchErrBySerial = new Map(); // serial -> { msg, at }

    this.selectedSerials = this._loadSelectedSerials();
    this._loadLanDevices();
  }

  get _inFreshSession() {
    return this._activeFreshCount > 0;
  }

  set _inFreshSession(val) {
    if (val) this._activeFreshCount++;
    else this._activeFreshCount = Math.max(0, this._activeFreshCount - 1);
  }

  _loadSelectedSerials() {
    try {
      if (fs.existsSync(SELECTED_DEVICES_PATH)) {
        const raw = JSON.parse(fs.readFileSync(SELECTED_DEVICES_PATH, 'utf8'));
        if (Array.isArray(raw?.selectedSerials)) return raw.selectedSerials.filter(Boolean);
      }
    } catch (_) {}
    return [];
  }

  _saveSelectedSerials(serials) {
    this.selectedSerials = Array.isArray(serials) ? Array.from(new Set(serials.filter(Boolean))) : [];
    try {
      fs.mkdirSync(path.dirname(SELECTED_DEVICES_PATH), { recursive: true });
      fs.writeFileSync(SELECTED_DEVICES_PATH, JSON.stringify({ selectedSerials: this.selectedSerials }, null, 2), 'utf8');
    } catch (_) {}
    return this.selectedSerials;
  }

  _loadLanDevices() {
    try {
      if (!fs.existsSync(LAN_DEVICES_PATH)) return;
      const raw = JSON.parse(fs.readFileSync(LAN_DEVICES_PATH, 'utf8'));
      const devs = raw && typeof raw === 'object' ? (raw.devices || raw) : {};
      for (const [serial, rec] of Object.entries(devs)) {
        if (!serial || !rec || !rec.ip) continue;
        this._ipBySerial.set(serial, String(rec.ip).trim());
        this._serialByIp.set(String(rec.ip).trim(), serial);
        if (rec.model) this._deviceModelMap.set(serial, String(rec.model));
      }
    } catch (_) {}
  }

  _saveLanDevices() {
    try {
      fs.mkdirSync(path.dirname(LAN_DEVICES_PATH), { recursive: true });
      const devices = {};
      for (const [serial, ip] of this._ipBySerial.entries()) {
        devices[serial] = {
          ip,
          model: this._deviceModelMap.get(serial) || '',
          updatedAt: new Date().toISOString()
        };
      }
      const tmp = `${LAN_DEVICES_PATH}.tmp`;
      fs.writeFileSync(tmp, JSON.stringify({ devices }, null, 2), 'utf8');
      fs.renameSync(tmp, LAN_DEVICES_PATH);
    } catch (_) {}
  }

  _setSerialIp(serial, ip) {
    if (!serial || !ip) return;
    const oldIp = this._ipBySerial.get(serial);
    if (oldIp && oldIp !== ip && this._serialByIp.get(oldIp) === serial) {
      this._serialByIp.delete(oldIp);
    }
    this._ipBySerial.set(serial, ip);
    this._serialByIp.set(ip, serial);
  }

  runAdb(args, timeoutMs = 12000) {
    return new Promise((resolve, reject) => {
      const fullArgs = this.adbServerPort ? ['-P', String(this.adbServerPort), ...args] : args;
      execFile(this.adbPath, fullArgs, { encoding: 'utf8', timeout: timeoutMs }, (err, stdout, stderr) => {
        if (err && !stdout) {
          return reject(new Error((stderr || '').trim() || err.message));
        }
        resolve((stdout || '').trim());
      });
    });
  }

  async ensureAdbConnected(ip) {
    if (!ip) return false;
    const target = `${ip}:${this.lanAdbPort}`;
    if (this._connectPromises.has(target)) return this._connectPromises.get(target);
    const p = (async () => {
      try {
        const out = await this.runAdb(['connect', target], 4000);
        return /connected to|already connected/i.test(out);
      } catch (_) {
        return false;
      } finally {
        this._connectPromises.delete(target);
      }
    })();
    this._connectPromises.set(target, p);
    return p;
  }

  async runShellOnIp(ip, shellCmd, timeoutMs = 12000) {
    const target = `${ip}:${this.lanAdbPort}`;
    try {
      return await this.runAdb(['-s', target, 'shell', shellCmd], timeoutMs);
    } catch (e) {
      const msg = String(e?.message || '');
      if (/not found|offline|closed|broken pipe|reset|timed out|command failed/i.test(msg)) {
        await this.runAdb(['disconnect', target], 2000).catch(() => {});
        const ok = await this.ensureAdbConnected(ip);
        if (ok) {
          return await this.runAdb(['-s', target, 'shell', shellCmd], timeoutMs);
        }
      }
      throw e;
    }
  }

  _probeTcpPort(host, port, timeoutMs = 450) {
    return new Promise((resolve) => {
      const sock = new net.Socket();
      let done = false;
      const finish = (ok) => {
        if (done) return;
        done = true;
        try { sock.destroy(); } catch (_) {}
        resolve(ok);
      };
      sock.setTimeout(timeoutMs);
      sock.once('connect', () => finish(true));
      sock.once('timeout', () => finish(false));
      sock.once('error', () => finish(false));
      try { sock.connect(port, host); } catch (_) { finish(false); }
    });
  }

  async sweepLanForMissingPhones(force = false) {
    const now = Date.now();
    if (!force && now - this._lastSweepAt < 30000) return false;
    if (this._sweepInFlight) return this._sweepInFlight;
    this._lastSweepAt = now;
    this._sweepInFlight = (async () => {
      try {
        const selectedSet = new Set(this.selectedSerials || []);
        const knownIps = new Set(Array.from(this._ipBySerial.values()));
        const candidateIps = [];
        for (let i = 2; i <= 254; i++) {
          const ip = `${this.lanSubnet}.${i}`;
          if (!knownIps.has(ip) || force) candidateIps.push(ip);
        }
        const openIps = [];
        const batchSize = 64;
        for (let i = 0; i < candidateIps.length; i += batchSize) {
          const slice = candidateIps.slice(i, i + batchSize);
          const hits = await Promise.all(
            slice.map(async (ip) => {
              const ok5555 = await this._probeTcpPort(ip, this.lanAdbPort, 400);
              return ok5555 ? ip : null;
            })
          );
          for (const ip of hits) if (ip) openIps.push(ip);
        }
        let updated = false;
        for (const ip of openIps) {
          try {
            const ok = await this.ensureAdbConnected(ip);
            if (!ok) continue;
            const ser = (await this.runShellOnIp(ip, 'getprop ro.serialno', 3000)).trim();
            if (!ser) continue;
            if (selectedSet.size === 0 || selectedSet.has(ser)) {
              const prev = this._ipBySerial.get(ser);
              if (prev !== ip) {
                console.log(`📡 [LAN-ADB] Phát hiện máy ${ser} đổi IP: ${prev || '?'} -> ${ip}`);
                this._setSerialIp(ser, ip);
                updated = true;
              }
              this._onlineSerials.add(ser);
              this._lastSeenOnlineAt.set(ser, Date.now());
            }
          } catch (_) {}
        }
        if (updated) this._saveLanDevices();
        return updated;
      } finally {
        this._sweepInFlight = null;
      }
    })();
    return this._sweepInFlight;
  }

  getNoKeepAliveAgent() {
    return noKeepAliveAgent;
  }

  getAxiosGatewayAgents(targetUrl) {
    const raw = String(targetUrl || '').trim().toLowerCase();
    if (raw.startsWith('https://')) return { httpsAgent: httpsGatewayKeepAliveAgent };
    return { httpAgent: gatewayKeepAliveAgent };
  }

  getDefaultProfile() {
    return this._cachedProfile || DEFAULT_TIGER10_PROFILE;
  }

  _buildProfileFromDebugInfo(dbg, serial) {
    const model = String(dbg?.model || this._deviceModelMap.get(serial) || 'TIGER 10').replace(/_/g, ' ');
    const brand = String(dbg?.brand || (model.startsWith('SM-') ? 'samsung' : 'OSCAL'));
    const sdkInt = String(dbg?.sdk_int || '33');
    const androidId = String(dbg?.android_id || 'c7498c7b5b527e19');
    const packageName = String(dbg?.package || 'com.shopee.vn');
    const pkgVer = this._pkgVersionBySerial.get(`${serial}:${packageName}`) || this._pkgVersionCache[packageName] || { code: '36448', name: '3.64.48' };
    const appVersion = String(pkgVer.code || '36448');
    const liveDeviceModel = `${brand}+${model}`.toLowerCase().replace(/\s+/g, '+');
    return {
      serial,
      model,
      brand,
      sdkInt,
      androidId,
      packageName,
      appVersion,
      appVersionName: pkgVer.name || '3.64.48',
      riskTokenLen: dbg?.risk_token_len || 155,
      deviceModelInfo: `Brand/${brand} Model/${model} OSVer/${sdkInt} Manufacturer/${brand}`,
      liveDeviceModel,
      clientInfo: `device_id=${androidId};device_model=${model};os=0;os_version=${sdkInt};client_version=${appVersion};network=1;platform=1;rn_version=6.97.5;api_source=na;cpu_model=;live_device_model=${liveDeviceModel}`,
      userAgent: `okhttp/3.12.4 app_type=1 platform=native_android os_ver=${sdkInt} appver=${appVersion}`,
      cronetUserAgent: `okhttp/3.12.4 app_type=1 platform=native_android os_ver=${sdkInt} appver=${appVersion} Cronet/102.0.5005.61`
    };
  }

  async _queryDebugInfo(baseUrl, timeoutMs = 2000) {
    const url = `${String(baseUrl || '').replace(/\/+$/, '')}/api/debug_info`;
    const res = await axios.get(url, { timeout: timeoutMs, httpAgent: noKeepAliveAgent });
    if (res.data && res.data.code === 0) return res.data;
    return null;
  }

  getUrlForSerial(serial) {
    const ip = this._ipBySerial.get(serial);
    return ip ? `http://${ip}:${this.lanSignPort}` : null;
  }

  getSerialForUrl(phoneUrl = null) {
    if (!phoneUrl) return null;
    try {
      const parsed = new URL(String(phoneUrl).trim());
      const host = parsed.hostname;
      if (this._serialByIp.has(host)) return this._serialByIp.get(host);
    } catch (_) {}
    return null;
  }

  getGroupForSerial(serial = '', modelHint = '') {
    const s = String(serial || '').trim().toUpperCase();
    const m = String(modelHint || (serial ? this._deviceModelMap.get(serial) : '') || '').toUpperCase();
    if (s.startsWith('TIGER') || m.includes('TIGER') || m.includes('OSCAL')) return 'TIGER';
    if (m.includes('N950') || /^CE(08|09|10)[0-9A-F]{12,}$/.test(s) || s.startsWith('988A9B')) return 'NOTE8';
    const modelNorm = m.replace(/[\s_]+/g, '-');
    const smMatch = modelNorm.match(/SM-[A-Z0-9]+/);
    if (smMatch) return `SAMSUNG_${smMatch[0].replace(/-/g, '_')}`;
    if (s) return `SAMSUNG_${s}`;
    return 'TIGER';
  }

  getDeviceGroupForUrl(phoneUrl = null) {
    const serial = this.getSerialForUrl(phoneUrl) || '';
    const prof = phoneUrl ? this._profileByUrl.get(phoneUrl) : null;
    const modelHint = prof?.model || (serial ? this._deviceModelMap.get(serial) : '') || '';
    if (serial || modelHint) return this.getGroupForSerial(serial, modelHint);
    return 'TIGER';
  }

  getProfileForUrl(phoneUrl = null) {
    if (phoneUrl && this._profileByUrl.has(phoneUrl)) return this._profileByUrl.get(phoneUrl);
    const serial = this.getSerialForUrl(phoneUrl);
    if (serial) {
      for (const [, prof] of this._profileByUrl.entries()) {
        if (prof && prof.serial === serial) return prof;
      }
    }
    return this._cachedProfile || DEFAULT_TIGER10_PROFILE;
  }

  isSerialCompliant(serial) {
    if (!serial) return false;
    const c = this._complianceBySerial.get(serial);
    return Boolean(c && c.ok === true);
  }

  getComplianceForSerial(serial) {
    return this._complianceBySerial.get(serial) || null;
  }

  getComplianceSpec() {
    return {
      shopeePkg: EXPECTED_SHOPEE_PKG,
      shopeeVersion: EXPECTED_SHOPEE_VER,
      shopeeCode: EXPECTED_SHOPEE_CODE,
      spsignPkg: EXPECTED_SPSIGN_PKG,
      spsignMd5: EXPECTED_SPSIGN_MD5
    };
  }

  async checkComplianceForSerial(serial, force = false) {
    if (!serial) return null;
    const ip = this._ipBySerial.get(serial);
    if (!ip) return this._complianceBySerial.get(serial) || null;
    const cached = this._complianceBySerial.get(serial);
    if (!force && cached && (Date.now() - cached.checkedAt) < COMPLIANCE_TTL_MS) {
      return cached;
    }
    if (this._complianceInFlight.has(serial)) {
      return this._complianceInFlight.get(serial);
    }

    const p = (async () => {
      try {
        const cmd =
          `sp_v=$(dumpsys package ${EXPECTED_SHOPEE_PKG} 2>/dev/null | grep -m1 versionName | sed 's/.*versionName=//' | tr -d ' \\r'); ` +
          `sp_c=$(dumpsys package ${EXPECTED_SHOPEE_PKG} 2>/dev/null | grep -m1 versionCode | sed 's/.*versionCode=//' | awk '{print $1}' | tr -d '\\r'); ` +
          `sp_n=$(pm path ${EXPECTED_SHOPEE_PKG} 2>/dev/null | wc -l | tr -d ' \\r'); ` +
          `ss_p=$(pm path ${EXPECTED_SPSIGN_PKG} 2>/dev/null | head -n 1 | sed 's/^package://' | tr -d '\\r'); ` +
          `ss_m=""; [ -n "$ss_p" ] && ss_m=$(md5sum "$ss_p" 2>/dev/null | awk '{print $1}' | tr -d '\\r'); ` +
          `echo "SPV=$sp_v|SPC=$sp_c|SPN=$sp_n|SSP=$ss_p|SSM=$ss_m"`;
        const raw = await this.runShellOnIp(ip, cmd, 6000);
        const line = String(raw || '').split(/\r?\n/).find(l => l.includes('SPV=')) || '';
        if (!line) return cached || null;

        const kv = {};
        for (const part of line.split('|')) {
          const idx = part.indexOf('=');
          if (idx > 0) kv[part.slice(0, idx).trim()] = part.slice(idx + 1).trim();
        }
        const spv = kv.SPV || '';
        const spc = kv.SPC || '';
        const spn = parseInt(kv.SPN || '0', 10) || 0;
        const ssp = kv.SSP || '';
        const ssm = (kv.SSM || '').toLowerCase();

        const shopeeOk = (spv === EXPECTED_SHOPEE_VER) && (!EXPECTED_SHOPEE_CODE || spc === EXPECTED_SHOPEE_CODE) && (spn === 1);
        const spsignOk = Boolean(ssp) && (!EXPECTED_SPSIGN_MD5 || ssm === EXPECTED_SPSIGN_MD5);
        const ok = shopeeOk && spsignOk;

        const errs = [];
        if (!spsignOk) {
          errs.push(!ssp ? 'Thiếu SPsignV2' : `Sai SPsignV2 (${ssm ? ssm.slice(0, 8) : '?'})`);
        }
        if (!shopeeOk) {
          if (!spv) errs.push(`Thiếu Shopee ${EXPECTED_SHOPEE_VER}`);
          else if (spv !== EXPECTED_SHOPEE_VER) errs.push(`Sai Shopee ${spv} (cần ${EXPECTED_SHOPEE_VER})`);
          else if (spn > 1) errs.push(`Shopee ${spv} lỗi split (${spn})`);
          else errs.push(`Sai mã Shopee (${spc})`);
        }

        const verdict = {
          ok,
          shopeeOk,
          spsignOk,
          shopeeVersion: spv,
          shopeeCode: spc,
          splits: spn,
          spsignPkg: ssp ? EXPECTED_SPSIGN_PKG : '',
          spsignMd5: ssm,
          reason: ok ? null : errs.join(' • '),
          checkedAt: Date.now()
        };

        const prev = this._complianceBySerial.get(serial);
        this._complianceBySerial.set(serial, verdict);

        const stateChanged = (!prev && !ok) || (prev && prev.ok !== ok);
        if (stateChanged) {
          if (!ok) {
            console.warn(`⛔ [PhoneSign Guard] CHẶN GIAO JOB ${serial} (${ip}): ${verdict.reason}`);
          } else {
            console.log(`✅ [PhoneSign Guard] ${serial} (${ip}) đạt chuẩn SPsignV2 + Shopee ${EXPECTED_SHOPEE_VER} — mở giao job`);
          }
          try {
            const gw = require('./phone-gateway.service');
            if (gw && typeof gw.rebalanceStickyRouting === 'function') {
              gw.rebalanceStickyRouting(this.getActiveLocalSignUrls(), { force: true });
            }
          } catch (_) {}
        }

        return verdict;
      } catch (_) {
        return cached || null;
      } finally {
        this._complianceInFlight.delete(serial);
      }
    })();

    this._complianceInFlight.set(serial, p);
    return p;
  }

  async refreshCompliance(force = false) {
    const selectedList = Array.isArray(this.selectedSerials) ? this.selectedSerials : [];
    await Promise.all(
      selectedList.map(async (serial) => {
        const ip = this._ipBySerial.get(serial);
        if (!ip) return;
        const tcp5555 = await this._probeTcpPort(ip, this.lanAdbPort, 500);
        if (!tcp5555) return;
        await this.ensureAdbConnected(ip);
        await this.checkComplianceForSerial(serial, force);
      })
    );
  }

  getActiveLocalSignUrls() {
    const selected = Array.isArray(this.selectedSerials) ? this.selectedSerials : [];
    const now = Date.now();
    const urls = [];
    for (const s of selected) {
      const ip = this._ipBySerial.get(s);
      if (!ip) continue;
      if (!this.isSerialCompliant(s)) continue;
      const lastSeen = this._lastSeenOnlineAt.get(s) || 0;
      if (this._onlineSerials.has(s) || (lastSeen > 0 && now - lastSeen < 90000)) {
        urls.push(`http://${ip}:${this.lanSignPort}`);
      }
    }
    return urls;
  }

  getNextLocalSignUrl() {
    const urls = this.getActiveLocalSignUrls();
    if (urls.length === 0) return null;
    const chosen = urls[this._rrIndex % urls.length];
    this._rrIndex = (this._rrIndex + 1) % 1000000;
    return chosen;
  }

  // Single-master process on Samsung Master -> no cross-process file lock needed
  isExternalDeviceLocked() { return false; }
  async acquireCrossProcessLock() { return true; }
  releaseCrossProcessLock() {}

  isSessionFreshForUser(userId = null, maxAgeMs = 8000, phoneUrl = null) {
    const s = (phoneUrl && this._lastFreshSessionByUrl.get(phoneUrl)) || this._lastFreshSession;
    if (!s || !s.clean) return false;
    if (Date.now() - s.startedAt > maxAgeMs) return false;
    if (s.userId && userId && s.userId !== userId) return false;
    return true;
  }

  markSessionUsed(userId = null, stillCleanForCreatePost = false, phoneUrl = null) {
    if (phoneUrl && this._lastFreshSessionByUrl.has(phoneUrl)) {
      const sUrl = this._lastFreshSessionByUrl.get(phoneUrl);
      if (userId) sUrl.userId = userId;
      sUrl.clean = !!stillCleanForCreatePost;
    }
    if (this._lastFreshSession) {
      if (userId) this._lastFreshSession.userId = userId;
      this._lastFreshSession.clean = !!stillCleanForCreatePost;
    }
  }

  // Direct LAN HTTP -> no adb forward needed; just verify ADB TCP connection
  async ensureForwardForUrl(phoneUrl = null) {
    const serial = this.getSerialForUrl(phoneUrl);
    const ip = serial ? this._ipBySerial.get(serial) : null;
    if (!ip) return false;
    return this.ensureAdbConnected(ip);
  }

  async ensurePhoneSignReady(phoneUrl = null) {
    const url = phoneUrl || this.getNextLocalSignUrl();
    if (!url) return { ready: false, profile: this.getDefaultProfile(), error: 'No LAN phones online' };
    const serialCheck = this.getSerialForUrl(url);
    if (serialCheck) {
      const comp = this._complianceBySerial.get(serialCheck);
      if (comp && comp.ok === false) {
        return { ready: false, complianceBlocked: true, profile: this.getProfileForUrl(url), error: `Chặn giao job: ${comp.reason}` };
      }
    }
    try {
      const dbg = await this._queryDebugInfo(url, 2500);
      if (dbg && dbg.sdk_loaded) {
        const serial = this.getSerialForUrl(url);
        if (dbg.package && dbg.package !== EXPECTED_SHOPEE_PKG) {
          return { ready: false, complianceBlocked: true, profile: this.getProfileForUrl(url), error: `Sai gói ${dbg.package} (cần ${EXPECTED_SHOPEE_PKG})` };
        }
        const profile = this._buildProfileFromDebugInfo(dbg, serial);
        this._cachedProfile = profile;
        this._profileByUrl.set(url, profile);
        return { ready: true, profile, debugInfo: dbg };
      }
    } catch (_) {}
    return this.restartShopeeAppForSign(url);
  }

  _buildShopeeLaunchCmd() {
    // Wake screen, dismiss keyguard, clear blocking Google Sign-In (MinuteMaid) / Chrome CustomTab
    // if one hijacked Shopee's task, then cold-start HomeActivity_ with NEW_TASK | CLEAR_TASK.
    return [
      'input keyevent KEYCODE_WAKEUP >/dev/null 2>&1',
      'wm dismiss-keyguard >/dev/null 2>&1',
      'FOC=$(dumpsys window 2>/dev/null | grep -E "mCurrentFocus|mFocusedApp")',
      'case "$FOC" in *minutemaid*|*MinuteMaid*|*google.android.gms*) am force-stop com.google.android.gms >/dev/null 2>&1;; esac',
      'case "$FOC" in *chrome*|*CustomTab*) am force-stop com.android.chrome >/dev/null 2>&1;; esac',
      'am force-stop com.shopee.vn',
      'am start -S -f 0x10008000 -n com.shopee.vn/com.shopee.app.ui.home.HomeActivity_'
    ].join('; ');
  }

  async _launchShopeeOnSerial(serial) {
    const ip = this._ipBySerial.get(serial);
    if (!ip) return false;
    const comp = this._complianceBySerial.get(serial);
    if (comp && comp.ok === false) return false;
    const last = this._lastLaunchAt.get(serial) || 0;
    if (Date.now() - last < 12000) return false;
    try {
      const gw = require('./phone-gateway.service');
      if (gw && typeof gw.isPhoneBusyBySerial === 'function' && gw.isPhoneBusyBySerial(serial)) return false;
    } catch (_) {}
    this._lastLaunchAt.set(serial, Date.now());
    try {
      await this.runShellOnIp(ip, this._buildShopeeLaunchCmd(), 12000);
      this._lastLaunchErrBySerial.delete(serial);
      return true;
    } catch (e) {
      const m = String(e?.message || 'adb error').split(/\r?\n/)[0].slice(0, 90);
      this._lastLaunchErrBySerial.set(serial, { msg: m, at: Date.now() });
      return false;
    }
  }

  async restartShopeeAppForSign(phoneUrl = null, preferredSerial = null, userId = null) {
    this._inFreshSession = true;
    try {
      const serial = preferredSerial || this.getSerialForUrl(phoneUrl);
      const ip = serial ? this._ipBySerial.get(serial) : null;
      const targetUrl = ip ? `http://${ip}:${this.lanSignPort}` : phoneUrl;
      if (!serial || !ip || !targetUrl) {
        return { ready: false, serial, localUrl: targetUrl, profile: this.getDefaultProfile() };
      }

      const comp = await this.checkComplianceForSerial(serial, true);
      if (comp && comp.ok === false) {
        return {
          ready: false,
          complianceBlocked: true,
          error: `Chặn giao job (${serial}): ${comp.reason}`,
          serial,
          localUrl: targetUrl,
          profile: this.getProfileForUrl(targetUrl)
        };
      }

      this._lastLaunchAt.set(serial, Date.now());
      try {
        if (!this._provisionedSerials.has(serial)) {
          this._provisionedSerials.add(serial);
          await this.runShellOnIp(ip, "su -c 'cmd wifi force-low-latency-mode enabled' 2>/dev/null || true", 4000).catch(() => {});
        }
        await this.runShellOnIp(
          ip,
          this._buildShopeeLaunchCmd(),
          12000
        );
        this._lastLaunchErrBySerial.delete(serial);
      } catch (e) {
        const m = String(e?.message || 'adb error').split(/\r?\n/)[0].slice(0, 90);
        this._lastLaunchErrBySerial.set(serial, { msg: m, at: Date.now() });
        console.warn(`⚠️ [LAN-ADB] Lỗi restart Shopee trên ${serial} (${ip}): ${e.message}`);
      }

      const startWait = Date.now();
      while (Date.now() - startWait < 18000) {
        await new Promise(r => setTimeout(r, 150));
        try {
          const dbg = await this._queryDebugInfo(targetUrl, 1200);
          if (dbg && dbg.sdk_loaded && (dbg.risk_token_len || 0) >= 50) {
            const profile = this._buildProfileFromDebugInfo(dbg, serial);
            this._cachedProfile = profile;
            this._cachedAt = Date.now();
            this._profileByUrl.set(targetUrl, profile);
            if (profile.model) this._deviceModelMap.set(serial, profile.model);
            this._onlineSerials.add(serial);
            this._lastSeenOnlineAt.set(serial, Date.now());
            const sessionObj = { startedAt: Date.now(), userId: userId || null, clean: true };
            this._lastFreshSession = sessionObj;
            this._lastFreshSessionByUrl.set(targetUrl, sessionObj);
            return { ready: true, serial, localUrl: targetUrl, profile, debugInfo: dbg };
          }
        } catch (_) {}
      }

      return { ready: false, serial, localUrl: targetUrl, profile: this.getProfileForUrl(targetUrl) };
    } finally {
      this._inFreshSession = false;
    }
  }

  async getDevicesWithStatus() {
    if (this._devicesStatusInFlight) return this._devicesStatusInFlight;
    this._devicesStatusInFlight = this._doGetDevicesWithStatus().finally(() => {
      this._devicesStatusInFlight = null;
    });
    return this._devicesStatusInFlight;
  }

  getAllKnownSerials() {
    const out = [];
    const seen = new Set();
    for (const s of this._ipBySerial.keys()) {
      if (s && !seen.has(s)) { seen.add(s); out.push(s); }
    }
    for (const s of (this.selectedSerials || [])) {
      if (s && !seen.has(s)) { seen.add(s); out.push(s); }
    }
    return out;
  }

  async setSelectedDevices(serials = []) {
    const prevSet = new Set(this.selectedSerials || []);
    const nextList = Array.isArray(serials) ? Array.from(new Set(serials.map(s => String(s || '').trim()).filter(Boolean))) : [];
    const nextSet = new Set(nextList);

    const newlyDisabled = Array.from(prevSet).filter(s => !nextSet.has(s));
    const newlyEnabled = nextList.filter(s => !prevSet.has(s));

    this._saveSelectedSerials(nextList);

    // Immediately drop newly disabled phones from active routing & close Shopee cleanly (leave :5555 open for 1-click re-enable)
    for (const ser of newlyDisabled) {
      this._onlineSerials.delete(ser);
      this._lastSeenOnlineAt.delete(ser);
      const ip = this._ipBySerial.get(ser);
      if (ip) {
        try {
          await this.runShellOnIp(ip, 'am force-stop com.shopee.vn', 5000);
        } catch (_) {}
        await this.runAdb(['disconnect', `${ip}:${this.lanAdbPort}`], 2500).catch(() => {});
        console.log(`⏸️ [LAN-ADB] Đã tạm ngắt máy ${ser} (${ip}) khỏi PhoneSign (đã đóng Shopee, giữ :5555 để kích hoạt lại 1 click)`);
      }
    }

    // Wake up newly enabled phones in background so UI responds fast (compliance-checked first)
    for (const ser of newlyEnabled) {
      const ip = this._ipBySerial.get(ser);
      if (ip) {
        this._onlineSerials.add(ser);
        this._lastSeenOnlineAt.set(ser, Date.now());
        console.log(`▶️ [LAN-ADB] Đang kích hoạt lại máy ${ser} (${ip}) vào PhoneSign...`);
        this.ensureAdbConnected(ip)
          .then(() => this.checkComplianceForSerial(ser, true))
          .then((comp) => {
            if (comp && comp.ok === false) {
              console.warn(`⛔ [PhoneSign Guard] Không mở Shopee trên ${ser} (${ip}): ${comp.reason}`);
              return;
            }
            return this.restartShopeeAppForSign(`http://${ip}:${this.lanSignPort}`, ser);
          })
          .catch(() => {});
      }
    }

    // Rebalance sticky routing immediately onto remaining active phones
    let rebalance = null;
    try {
      const gw = require('./phone-gateway.service');
      if (gw && typeof gw.rebalanceStickyRouting === 'function') {
        rebalance = gw.rebalanceStickyRouting(this.getActiveLocalSignUrls(), { force: true });
      }
    } catch (_) {}

    return {
      selectedSerials: this.selectedSerials,
      newlyEnabled,
      newlyDisabled,
      rebalance
    };
  }

  async setDeviceEnabled(serial, enabled) {
    const ser = String(serial || '').trim();
    if (!ser) throw new Error('Missing serial');
    const cur = new Set(this.selectedSerials || []);
    if (enabled) cur.add(ser);
    else cur.delete(ser);
    return this.setSelectedDevices(Array.from(cur));
  }

  async _doGetDevicesWithStatus() {
    const selectedList = Array.isArray(this.selectedSerials) ? this.selectedSerials : [];
    const selectedSet = new Set(selectedList);
    const allSerials = this.getAllKnownSerials();
    const gw = (() => { try { return require('./phone-gateway.service'); } catch (_) { return null; } })();
    let missingCount = 0;

    const results = await Promise.all(
      allSerials.map(async (serial, idx) => {
        const isSelected = selectedSet.has(serial);
        const ip = this._ipBySerial.get(serial) || null;
        const url = ip ? `http://${ip}:${this.lanSignPort}` : null;
        let model = this._deviceModelMap.get(serial) || (serial.startsWith('TIGER10') ? 'TIGER 10' : 'Unknown');
        const bat = this._batteryBySerial.get(serial) || null;

        // Disabled / paused phone: NEVER connect ADB or launch Shopee; only passive TCP reachability check
        if (!isSelected) {
          this._onlineSerials.delete(serial);
          const reachable = ip ? await this._probeTcpPort(ip, this.lanAdbPort, 350) : false;
          const prevComp = this._complianceBySerial.get(serial) || null;
          return {
            serial,
            ip,
            url,
            model,
            group: this.getGroupForSerial(serial, model),
            status: reachable ? 'paused' : 'offline',
            selected: false,
            localPort: 8080 + idx,
            sdkReady: false,
            androidId: null,
            packageName: 'com.shopee.vn',
            riskTokenLen: 0,
            adbServerPort: `lan:${this.lanAdbPort}`,
            batteryLevel: bat ? bat.level : -1,
            tempC: bat ? bat.tempC : -1,
            complianceOk: prevComp ? prevComp.ok : true,
            complianceChecked: Boolean(prevComp),
            complianceError: prevComp && !prevComp.ok ? prevComp.reason : null,
            shopeeVersion: prevComp ? prevComp.shopeeVersion : '',
            spsignOk: prevComp ? prevComp.spsignOk : null,
            spsignMd5: prevComp ? prevComp.spsignMd5 : '',
            tcp5555Ok: reachable,
            http8080Ok: false,
            lastProbeError: null,
            stallReason: null
          };
        }

        const isBusyNow = Boolean(url && gw && typeof gw.isPhoneBusy === 'function' && gw.isPhoneBusy(url));
        let sdkReady = false;
        let status = 'offline';
        let androidId = null;
        let packageName = 'com.shopee.vn';
        let riskTokenLen = 0;
        let tcp5555Ok = false;
        let http8080Ok = false;
        let httpErrCode = '';
        let httpErrMsg = '';
        let comp = this._complianceBySerial.get(serial) || null;

        if (isBusyNow && url) {
          const prof = this._profileByUrl.get(url) || this._cachedProfile;
          sdkReady = true;
          status = 'device';
          tcp5555Ok = true;
          http8080Ok = true;
          model = prof?.model || model;
          androidId = prof?.androidId || null;
          packageName = prof?.packageName || 'com.shopee.vn';
          riskTokenLen = prof?.riskTokenLen || 155;
          this._onlineSerials.add(serial);
          this._lastSeenOnlineAt.set(serial, Date.now());
          if (!comp || (Date.now() - comp.checkedAt) >= COMPLIANCE_TTL_MS) {
            this.checkComplianceForSerial(serial, false).catch(() => {});
          }
        } else if (ip && url) {
          tcp5555Ok = await this._probeTcpPort(ip, this.lanAdbPort, 600);
          if (tcp5555Ok) {
            status = 'device';
            await this.ensureAdbConnected(ip);
            this._onlineSerials.add(serial);
            this._lastSeenOnlineAt.set(serial, Date.now());
            if (!comp) {
              comp = await this.checkComplianceForSerial(serial, true);
            } else if ((Date.now() - comp.checkedAt) >= COMPLIANCE_TTL_MS) {
              this.checkComplianceForSerial(serial, false).catch(() => {});
            }
          }
          try {
            const dbg = await this._queryDebugInfo(url, 2200);
            if (dbg) {
              http8080Ok = true;
              if (dbg.sdk_loaded) {
                sdkReady = true;
                status = 'device';
                const prof = this._buildProfileFromDebugInfo(dbg, serial);
                model = prof.model;
                androidId = prof.androidId;
                packageName = prof.packageName;
                riskTokenLen = prof.riskTokenLen;
                this._deviceModelMap.set(serial, model);
                this._profileByUrl.set(url, prof);
                this._onlineSerials.add(serial);
                this._lastSeenOnlineAt.set(serial, Date.now());
                if (dbg.package && dbg.package !== EXPECTED_SHOPEE_PKG) {
                  comp = {
                    ...(comp || {}),
                    ok: false,
                    shopeeOk: false,
                    reason: `Sai gói ${dbg.package} (cần ${EXPECTED_SHOPEE_PKG})`,
                    checkedAt: Date.now()
                  };
                  this._complianceBySerial.set(serial, comp);
                }
                if ((!comp || comp.ok !== false) && gw && typeof gw.markPhoneHealthy === 'function') {
                  gw.markPhoneHealthy(url);
                }
              } else {
                httpErrCode = 'SDK_NOT_LOADED';
                httpErrMsg = 'sdk_loaded=false';
              }
            } else {
              httpErrCode = 'BAD_DEBUG_INFO';
              httpErrMsg = 'debug_info trả về rỗng';
            }
          } catch (e) {
            httpErrCode = String(e?.code || '').trim();
            httpErrMsg = String(e?.message || '').split(/\r?\n/)[0].trim();
            if (!httpErrCode && /timeout/i.test(httpErrMsg)) httpErrCode = 'ETIMEDOUT';
            if (!httpErrCode && e?.response?.status) httpErrCode = `HTTP_${e.response.status}`;
          }

          const compBlocked = Boolean(comp && comp.ok === false);
          if (status === 'device' && !sdkReady && !this._inFreshSession && !compBlocked) {
            this._launchShopeeOnSerial(serial).catch(() => {});
          }
          if (status !== 'device') {
            this._onlineSerials.delete(serial);
            missingCount++;
          }
        } else {
          httpErrCode = 'NO_IP';
          missingCount++;
        }

        const complianceChecked = Boolean(comp);
        const complianceOk = comp ? (comp.ok === true) : true;
        const complianceError = (comp && !comp.ok) ? comp.reason : null;

        // Diagnose exact human-readable stall reason for Widget & Manage UI
        let stallReason = null;
        let lastProbeError = null;
        if (complianceOk && (!sdkReady || status !== 'device')) {
          const launchRec = this._lastLaunchErrBySerial.get(serial);
          const launchErr = (launchRec && (Date.now() - launchRec.at) < 90000) ? launchRec.msg : '';
          if (!ip) {
            lastProbeError = 'NO_IP';
            stallReason = 'Chưa có IP LAN (chưa nạp máy)';
          } else if (!tcp5555Ok && !http8080Ok) {
            if (httpErrCode === 'ECONNREFUSED') {
              lastProbeError = 'ADB_AND_APP_DOWN';
              stallReason = 'Mất ADB :5555 và Shopee đã đóng :8080';
            } else {
              lastProbeError = 'LAN_UNREACHABLE';
              stallReason = 'Mất Wi-Fi / ngủ sâu (LAN :5555 & :8080 không phản hồi)';
            }
          } else if (httpErrCode === 'SDK_NOT_LOADED') {
            lastProbeError = 'SDK_NOT_LOADED';
            stallReason = 'Shopee đang mở nhưng chưa nạp SDK ký (sdk_loaded=false)';
          } else if (httpErrCode === 'ECONNREFUSED') {
            lastProbeError = 'ECONNREFUSED';
            stallReason = 'Shopee tắt hoặc SPsignV2 chưa bind :8080 (ECONNREFUSED)';
          } else if (httpErrCode === 'ECONNABORTED' || httpErrCode === 'ETIMEDOUT' || /timeout/i.test(httpErrMsg)) {
            lastProbeError = 'TIMEOUT_8080';
            stallReason = 'App Shopee treo hoặc Wi-Fi lag (:8080 timeout >2.2s)';
          } else if (httpErrCode === 'ECONNRESET') {
            lastProbeError = 'ECONNRESET';
            stallReason = 'Shopee đang khởi động lại / ngắt kết nối (:8080 reset)';
          } else if (httpErrCode) {
            lastProbeError = httpErrCode;
            stallReason = `Lỗi kết nối :8080 (${httpErrCode}${httpErrMsg ? ': ' + httpErrMsg.slice(0, 40) : ''})`;
          } else {
            lastProbeError = 'SDK_NOT_READY';
            stallReason = 'Đang chờ Shopee khởi động & nạp SDK ký';
          }
          if (launchErr && !stallReason.includes('ADB')) {
            stallReason += ` • ADB: ${launchErr}`;
          }
        }

        return {
          serial,
          ip,
          url,
          model,
          group: this.getGroupForSerial(serial, model),
          status,
          selected: true,
          localPort: 8080 + idx,
          sdkReady,
          androidId,
          packageName,
          riskTokenLen,
          adbServerPort: `lan:${this.lanAdbPort}`,
          batteryLevel: bat ? bat.level : -1,
          tempC: bat ? bat.tempC : -1,
          complianceOk,
          complianceChecked,
          complianceError,
          shopeeVersion: comp ? comp.shopeeVersion : '',
          spsignOk: comp ? comp.spsignOk : null,
          spsignMd5: comp ? comp.spsignMd5 : '',
          tcp5555Ok,
          http8080Ok,
          lastProbeError,
          stallReason
        };
      })
    );

    if (missingCount > 0) {
      this.sweepLanForMissingPhones(false).catch(() => {});
    }

    return {
      devices: results,
      selectedSerials: selectedList,
      complianceSpec: this.getComplianceSpec(),
      nonCompliantCount: results.filter(d => d.selected && d.complianceOk === false).length
    };
  }

  async refreshBatteries() {
    const selectedList = Array.isArray(this.selectedSerials) ? this.selectedSerials : [];
    await Promise.all(
      selectedList.map(async (serial) => {
        const ip = this._ipBySerial.get(serial);
        if (!ip || !this._onlineSerials.has(serial)) return;
        try {
          const out = await this.runShellOnIp(
            ip,
            'dumpsys battery; echo RAW_SOC=$(cat /sys/class/power_supply/battery/batt_read_raw_soc 2>/dev/null); echo BAT_ONL=$(cat /sys/class/power_supply/battery/online 2>/dev/null)',
            4000
          );
          const lv = (out.match(/level:\s*(\d+)/) || [])[1];
          const tp = (out.match(/temperature:\s*(-?\d+)/) || [])[1];
          const rawSocM = (out.match(/RAW_SOC=(\d+)/) || [])[1];
          const onlM = (out.match(/BAT_ONL=(\d+)/) || [])[1];
          if (lv) {
            let level = parseInt(lv, 10);
            const rawSoc = rawSocM ? parseInt(rawSocM, 10) : 0;
            if (onlM === '1' && rawSoc >= 100 && rawSoc <= 10500) {
              level = Math.min(100, Math.round(rawSoc / 100));
            }
            const tpNum = tp ? parseInt(tp, 10) : -1;
            this._batteryBySerial.set(serial, {
              level,
              tempC: tpNum > 0 ? Math.round((tpNum / 10) * 10) / 10 : -1,
              updatedAt: Date.now()
            });
          }
        } catch (_) {}
      })
    );
  }
}

module.exports = new AdbLanService();
