'use strict';

/**
 * Shopee Slider Captcha Solver Service (Port chuẩn từ SPCap / RegSP V1.0.30)
 *
 * Kiến trúc tích hợp đầy đủ 3 lớp theo SPCap.md:
 *   1. Local Captcha Solver Server (`captcha_server`, cổng 8785..8789):
 *      - Clean-BG Diff (98 nền sạch, độ phủ 99.86%, ~18–28ms/ảnh)
 *      - CV 360° Rotate + Auto-Scale + Horizontal 2-img/1-img
 *      - Tự động phát hiện hoặc khởi chạy ngầm `python captcha_server/run_server.py`.
 *   2. Nhận diện DOM 3 biến thể (`canvas`, `puzzle`, `crawl`) + Heuristic hình học,
 *      lấy ảnh gốc giữ kênh alpha (`canvas.toDataURL` -> `img data-uri` -> `fetch` -> CDP screenshot).
 *   3. Động học chuẩn + Live Adaptive 2D Secant Servo qua CDP `Input.dispatchMouseEvent`:
 *      - Bất biến xoay CSS `rotate(θ)` theo tâm hình học `cx = (pr.left + pr.width/2) - br.left`
 *      - Pha 1 Cruise bảo thủ (52–60% quãng ước lượng, quỹ đạo người thật)
 *      - Pha 2 Adaptive 2D Secant Polish (tối đa 7 nhịp, rà khít |err_x| <= 0.9px, chống lố)
 *   4. Tự động kích hoạt Captcha ẩn Shopee (mở shopee.<tld> + bấm 1 sản phẩm khi gặp 90309999),
 *      kéo qua slider để lấy chứng chỉ `AC_CERT_D` tươi qua CDP (hỗ trợ cả APTMBrowser lẫn Chrome/Edge cục bộ).
 */

const fs = require('fs');
const path = require('path');
const { spawn } = require('child_process');
const { pathToFileURL } = require('url');
const axios = require('axios');
const cookieRecoveryService = require('./cookie-recovery.service');
const shopeeMcnGql = require('./shopee-mcn-gql.service');

const CAPTCHA_PORT_CANDIDATES = [8785, 8786, 8787, 8788, 8789];
const DEFAULT_SOLVE_ATTEMPTS = Math.max(1, parseInt(process.env.SHOPEE_SOLVE_ATTEMPTS || '6', 10) || 6);
const MAX_CONCURRENT_BROWSERS = Math.max(1, parseInt(process.env.MCN_CAPTCHA_CONCURRENCY || '1', 10) || 1);

const COUNTRY_TLD_MAP = {
  vn: 'vn',
  ph: 'ph',
  my: 'com.my',
  th: 'co.th',
  id: 'co.id',
  sg: 'sg',
  br: 'com.br',
  tw: 'tw',
  mx: 'com.mx',
  ar: 'com.ar'
};

let _activeCaptchaOrigin = '';
let _serverStartPromise = null;
let _lastHealthAt = 0;
let _lastHealthData = null;
let _puppeteerCache = null;

// Semaphore giới hạn số trình duyệt giải Captcha mở đồng thời để không ngốn RAM
let _activeBrowsers = 0;
const _browserWaitQueue = [];

function withBrowserSlot(fn) {
  return new Promise((resolve, reject) => {
    const run = async () => {
      _activeBrowsers++;
      try {
        resolve(await fn());
      } catch (e) {
        reject(e);
      } finally {
        _activeBrowsers = Math.max(0, _activeBrowsers - 1);
        const next = _browserWaitQueue.shift();
        if (next) next();
      }
    };
    if (_activeBrowsers < MAX_CONCURRENT_BROWSERS) {
      run();
    } else {
      _browserWaitQueue.push(run);
    }
  });
}

function sleep(ms) {
  return new Promise((r) => setTimeout(r, Math.max(0, ms)));
}

function randUniform(min, max) {
  return min + Math.random() * (max - min);
}

async function getPuppeteer() {
  if (_puppeteerCache) return _puppeteerCache;
  const candidates = [
    path.resolve(__dirname, '../../node_modules/puppeteer-core/lib/puppeteer/puppeteer-core.js'),
    path.resolve(__dirname, '../../../../node_modules/puppeteer-core/lib/puppeteer/puppeteer-core.js'),
    path.resolve(process.cwd(), 'node_modules/puppeteer-core/lib/puppeteer/puppeteer-core.js')
  ];
  for (const p of candidates) {
    if (fs.existsSync(p)) {
      const mod = await import(pathToFileURL(p).href);
      _puppeteerCache = mod.default || mod;
      return _puppeteerCache;
    }
  }
  const mod = await import('puppeteer-core');
  _puppeteerCache = mod.default || mod;
  return _puppeteerCache;
}

function findChromeExecutable() {
  const envPath = String(process.env.CHROME_PATH || process.env.PUPPETEER_EXECUTABLE_PATH || '').trim();
  if (envPath && fs.existsSync(envPath)) return envPath;
  const candidates = [
    // Ưu tiên nhân ShardX đã vá anti-detect của APTMBrowser (vượt /verify/traffic/error tốt hơn Chrome gốc trên TH/PH)
    'D:\\APTMBrowser-1.0.3\\data\\runtime\\ShardX-Windows\\chrome.exe',
    'Y:\\1 -APTMBrowser\\data\\runtime\\ShardX-Windows\\chrome.exe',
    'E:\\1 -APTMBrowser\\data\\runtime\\ShardX-Windows\\chrome.exe',
    'C:\\APTMBrowser\\data\\runtime\\ShardX-Windows\\chrome.exe',
    'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
    'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',
    path.join(process.env.LOCALAPPDATA || '', 'Google\\Chrome\\Application\\chrome.exe'),
    'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
    'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe'
  ];
  for (const c of candidates) {
    if (c && fs.existsSync(c)) return c;
  }
  return '';
}

function readSharedSpcapEndpoint() {
  let url = String(process.env.SPCAP_SERVER_URL || process.env.CAPTCHAPRO_SERVER_URL || process.env.CAPTCHA_SERVER_URL || '').trim();
  let apiKey = String(process.env.SPCAP_API_KEY || process.env.CAPTCHAPRO_API_KEY || '').trim();
  if (!url || !apiKey) {
    const epCandidates = [
      path.resolve(__dirname, '../../../SPCap-Server/client_endpoint.json'),
      path.resolve(__dirname, '../../../../../SPCap-Server/client_endpoint.json'),
      'Y:\\SPCap-Server\\client_endpoint.json',
      'E:\\SPCap-Server\\client_endpoint.json',
      'C:\\SPCap-Server\\client_endpoint.json'
    ];
    for (const p of epCandidates) {
      try {
        if (!fs.existsSync(p)) continue;
        const raw = JSON.parse(fs.readFileSync(p, 'utf8'));
        if (!url && raw && raw.url) url = String(raw.url).trim();
        if (!apiKey && raw && raw.api_key) apiKey = String(raw.api_key).trim();
        if (url) break;
      } catch (_) {}
    }
  }
  return { url, apiKey };
}

function findCaptchaServerDir() {
  const candidates = [
    process.env.SPCAP_SERVER_DIR || '',
    process.env.CAPTCHA_SERVER_DIR || '',
    path.resolve(__dirname, '../../../SPCap-Server'),
    'Y:\\SPCap-Server',
    'E:\\SPCap-Server',
    path.resolve(__dirname, '../../captcha_server'),
    path.resolve(__dirname, '../../../../captcha_server'),
    path.resolve(process.cwd(), 'captcha_server'),
    'Y:\\0-regSP\\captcha_server',
    'E:\\0-regSP\\captcha_server',
    'C:\\Users\\1\\Desktop\\0-regSP\\captcha_server'
  ];
  for (const dir of candidates) {
    if (dir && fs.existsSync(path.join(dir, 'run_server.py'))) {
      return dir;
    }
  }
  return '';
}

function findPythonCommand() {
  const envPy = String(process.env.CAPTCHA_PYTHON || process.env.PYTHON_PATH || '').trim();
  if (envPy && fs.existsSync(envPy)) return envPy;
  const localApp = process.env.LOCALAPPDATA || '';
  const candidates = [
    path.join(localApp, 'Programs\\Python\\Python312\\python.exe'),
    path.join(localApp, 'Programs\\Python\\Python311\\python.exe'),
    path.join(localApp, 'Programs\\Python\\Python310\\python.exe'),
    'C:\\Python312\\python.exe',
    'C:\\Python311\\python.exe'
  ];
  for (const c of candidates) {
    if (c && fs.existsSync(c)) return c;
  }
  return 'python';
}

function normalizeConfiguredOrigin(rawOverride = '') {
  const shared = readSharedSpcapEndpoint();
  const raw = String(rawOverride || shared.url || 'http://127.0.0.1:8785').trim().replace(/\/solve\/?$/i, '').replace(/\/+$/, '');
  try {
    const u = new URL(raw.includes('://') ? raw : `http://${raw}`);
    return u.port ? `${u.protocol}//${u.hostname}:${u.port}` : `${u.protocol}//${u.hostname}`;
  } catch (_) {
    return 'http://127.0.0.1:8785';
  }
}

function buildSpcapHeaders(apiKeyOverride = '') {
  const key = String(apiKeyOverride || readSharedSpcapEndpoint().apiKey || '').trim();
  const headers = { 'X-Client-App': 'video-uploader' };
  if (key) headers['X-API-Key'] = key;
  return headers;
}

async function pingCaptchaServer(origin, timeoutMs = 2200, apiKeyOverride = '') {
  try {
    const res = await axios.get(`${origin}/health`, {
      headers: buildSpcapHeaders(apiKeyOverride),
      timeout: timeoutMs,
      proxy: false,
      validateStatus: () => true
    });
    if (res.status === 200 && res.data && typeof res.data === 'object') {
      const eng = String(res.data.engine || '');
      if (eng.startsWith('shopee-slider') || res.data.status === 'ok' || res.data.ok === true) {
        return res.data;
      }
    }
  } catch (_) {}
  return null;
}

async function getCaptchaServerStatus() {
  const shared = readSharedSpcapEndpoint();
  if (_activeCaptchaOrigin) {
    const h = await pingCaptchaServer(_activeCaptchaOrigin, 2200, shared.apiKey);
    if (h) {
      _lastHealthAt = Date.now();
      _lastHealthData = h;
      return { running: true, origin: _activeCaptchaOrigin, health: h, serverDir: findCaptchaServerDir() };
    }
  }
  const cfgOrigin = normalizeConfiguredOrigin(shared.url);
  const checkedOrigins = [cfgOrigin];
  for (const p of CAPTCHA_PORT_CANDIDATES) {
    const o = `http://127.0.0.1:${p}`;
    if (!checkedOrigins.includes(o)) checkedOrigins.push(o);
  }
  for (const origin of checkedOrigins) {
    const isRemote = !/^https?:\/\/(127\.0\.0\.1|localhost)(:\d+)?$/i.test(origin);
    const h = await pingCaptchaServer(origin, isRemote ? 2800 : 1200, shared.apiKey);
    if (h) {
      _activeCaptchaOrigin = origin;
      _lastHealthAt = Date.now();
      _lastHealthData = h;
      return { running: true, origin, health: h, serverDir: findCaptchaServerDir() };
    }
  }
  return {
    running: false,
    origin: cfgOrigin,
    health: null,
    serverDir: findCaptchaServerDir(),
    chromePath: findChromeExecutable()
  };
}

async function ensureCaptchaServerRunning(timeoutMs = 15000) {
  if (_activeCaptchaOrigin && Date.now() - _lastHealthAt < 20000 && _lastHealthData) {
    return { ok: true, origin: _activeCaptchaOrigin, health: _lastHealthData };
  }

  const st = await getCaptchaServerStatus();
  if (st.running) {
    return { ok: true, origin: st.origin, health: st.health };
  }

  if (process.env.CAPTCHAPRO_AUTO_START === '0') {
    return { ok: false, error: 'Captcha Server chưa chạy (CAPTCHAPRO_AUTO_START=0)' };
  }

  if (_serverStartPromise) {
    return _serverStartPromise;
  }

  _serverStartPromise = (async () => {
    try {
      const serverDir = findCaptchaServerDir();
      if (!serverDir) {
        return { ok: false, error: 'Không tìm thấy thư mục captcha_server/run_server.py' };
      }
      const pyBin = findPythonCommand();
      const targetPort = String(CAPTCHA_PORT_CANDIDATES[0]);
      const targetOrigin = `http://127.0.0.1:${targetPort}`;
      console.log(`🚀 [SPCap] Đang khởi động Local CaptchaServer tại ${targetOrigin} (${serverDir})...`);

      const child = spawn(pyBin, ['run_server.py'], {
        cwd: serverDir,
        detached: true,
        windowsHide: true,
        stdio: 'ignore',
        env: {
          ...process.env,
          HOST: '127.0.0.1',
          PORT: targetPort,
          WORKERS: '1',
          PYTHONIOENCODING: 'utf-8'
        }
      });
      child.unref();

      const deadline = Date.now() + timeoutMs;
      while (Date.now() < deadline) {
        await sleep(450);
        const h = await pingCaptchaServer(targetOrigin, 1200);
        if (h) {
          _activeCaptchaOrigin = targetOrigin;
          _lastHealthAt = Date.now();
          _lastHealthData = h;
          console.log(
            `✅ [SPCap] CaptchaServer sẵn sàng tại ${targetOrigin} (engine=${h.engine || 'shopee-slider'}, clean_bg=${h.clean_bg_count ?? '?'})`
          );
          return { ok: true, origin: targetOrigin, health: h };
        }
      }
      return { ok: false, error: `Khởi động CaptchaServer tại ${targetOrigin} quá hạn (${timeoutMs}ms). Kiểm tra Python + fastapi/uvicorn/opencv-python/numpy.` };
    } catch (err) {
      return { ok: false, error: `Lỗi khởi động CaptchaServer: ${err.message}` };
    } finally {
      _serverStartPromise = null;
    }
  })();

  return _serverStartPromise;
}

async function callCaptchaSolver(maskB64, bgB64, geom = null) {
  const srv = await ensureCaptchaServerRunning();
  if (!srv.ok) {
    throw new Error(srv.error || 'CaptchaServer không khả dụng');
  }

  const payload = {
    taskType: 'slider_2d',
    type_captcha: 'auto',
    bgBase64: bgB64,
    pieceBase64: maskB64,
    return_track: false,
    return_debug_image: false
  };
  const bgRect = geom?.bg;
  const pieceRect = geom?.piece;
  if (bgRect && bgRect.w > 10 && bgRect.h > 10) {
    payload.bgDisplayWidth = Number(bgRect.w);
    payload.bgDisplayHeight = Number(bgRect.h);
  }
  if (pieceRect && pieceRect.w > 5 && pieceRect.h > 5) {
    payload.pieceDisplayWidth = Number(pieceRect.w);
    payload.pieceDisplayHeight = Number(pieceRect.h);
  }

  const res = await axios.post(`${srv.origin}/solve`, payload, {
    headers: buildSpcapHeaders(),
    timeout: 22000,
    proxy: false,
    validateStatus: () => true
  });
  const data = res.data;
  if (!data || !data.ok) {
    throw new Error(`CaptchaServer lỗi: ${data?.error || data?.detail || `HTTP ${res.status}`}`);
  }
  const xLeft = data.piece_left_x ?? data.point?.x;
  if (xLeft === undefined || xLeft === null) {
    throw new Error('CaptchaServer không trả về piece_left_x');
  }
  return {
    x_left: Number(xLeft),
    x: data.x,
    y: data.y,
    center_x: data.center_x !== undefined && data.center_x !== null ? Number(data.center_x) : null,
    center_y: data.center_y !== undefined && data.center_y !== null ? Number(data.center_y) : null,
    angle: Number(data.angle || 0),
    scale: Number(data.scale || 1),
    confidence: Number(data.confidence ?? data.score ?? 0),
    mode: String(data.mode || 'auto'),
    object_name: String(data.object_name || ''),
    scores: data.scores || {},
    candidates: Array.isArray(data.candidates) ? data.candidates : [],
    elapsed_ms: Number(data.elapsed_ms || 0)
  };
}

function parsePngSize(b64) {
  try {
    const clean = String(b64 || '').slice(0, 256);
    const buf = Buffer.from(clean, 'base64');
    if (buf.length >= 24 && buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47) {
      return { w: buf.readUInt32BE(16), h: buf.readUInt32BE(20) };
    }
  } catch (_) {}
  return { w: 0, h: 0 };
}

// ============================================================================
// Động học quỹ đạo người thật & Live Adaptive 2D Secant Servo (port 1-1 SPCap)
// ============================================================================

function easeOutCubic(t) {
  return 1.0 - Math.pow(1.0 - t, 3);
}

function easeInOutCubic(t) {
  if (t < 0.5) return 4.0 * t * t * t;
  return 1.0 - Math.pow(-2.0 * t + 2.0, 3) / 2.0;
}

function buildHumanTrack(dx, dy = 0, allowOvershoot = true) {
  const dist = Math.abs(dx);
  if (dist < 2.0) {
    return [[dx, dy, randUniform(35, 75)]];
  }
  const sign = dx >= 0 ? 1.0 : -1.0;
  const overshoot =
    allowOvershoot && dist > 45.0 && Math.random() < 0.68
      ? randUniform(1.5, Math.min(4.8, Math.max(1.8, dist * 0.035)))
      : 0.0;
  const peakDist = dist + overshoot;

  const mainSteps = Math.max(22, Math.min(58, Math.floor(dist / randUniform(3.4, 4.9))));
  const totalMainMs = randUniform(360, 660) + dist * randUniform(1.1, 1.9);

  const yAmp = randUniform(0.9, 2.5) * (Math.random() < 0.5 ? -1.0 : 1.0);
  const yFreq = randUniform(0.65, 1.35);
  const yDrift = randUniform(-1.6, 1.6);

  const track = [];
  let prevX = 0.0;

  for (let i = 1; i <= mainSteps; i++) {
    const u = i / mainSteps;
    const prog = 0.52 * easeOutCubic(u) + 0.48 * easeInOutCubic(u);
    const jitterX = (1.0 - Math.abs(2.0 * u - 1.0)) * randUniform(-0.35, 0.35);
    let curX = sign * (peakDist * prog) + (i < mainSteps ? jitterX : 0.0);
    if (sign > 0) curX = Math.max(prevX, Math.min(peakDist, curX));
    else curX = Math.min(prevX, Math.max(-peakDist, curX));

    const envelope = Math.sin(u * Math.PI);
    const curY =
      dy * prog +
      Math.sin(u * Math.PI * yFreq) * yAmp * envelope +
      u * yDrift * (1.0 - 0.5 * u) +
      randUniform(-0.35, 0.35) * envelope;

    const speedFactor = 1.35 - 0.72 * Math.sin(u * Math.PI);
    const dtMs = Math.max(7, Math.min(38, (totalMainMs / mainSteps) * speedFactor * randUniform(0.78, 1.22)));
    track.push([Number(curX.toFixed(2)), Number(curY.toFixed(2)), dtMs]);
    prevX = curX;
  }

  if (overshoot > 0.2) {
    track.push([Number(prevX.toFixed(2)), track[track.length - 1][1], randUniform(45, 95)]);
    const backSteps = Math.max(3, Math.min(7, Math.round(overshoot) + 2));
    const startBackX = prevX;
    const startBackY = track[track.length - 1][1];
    for (let j = 1; j <= backSteps; j++) {
      const u = j / backSteps;
      const easedBack = easeOutCubic(u);
      const bx = startBackX + (dx - startBackX) * easedBack;
      const by = startBackY + (dy - startBackY) * easedBack + (j < backSteps ? randUniform(-0.2, 0.2) : 0.0);
      track.push([Number(bx.toFixed(2)), Number(by.toFixed(2)), randUniform(14, 28)]);
    }
  }

  if (!track.length || Math.abs(track[track.length - 1][0] - dx) > 0.02) {
    track.push([Number(dx.toFixed(2)), Number(dy.toFixed(2)), randUniform(18, 36)]);
  }
  return track;
}

async function dispatchMouse(cdp, type, x, y, button = 'none', buttons = 0, useTouch = false) {
  const rx = Number(Number(x).toFixed(2));
  const ry = Number(Number(y).toFixed(2));
  const sendWithTimeout = (method, params) =>
    Promise.race([
      cdp.send(method, params),
      new Promise((_, rej) => setTimeout(() => rej(new Error(`CDP ${method} timeout`)), 4000))
    ]);

  if (useTouch) {
    if (type === 'mouseMoved' && buttons === 0) {
      return; // Mobile touch không có hover trước khi chạm
    }
    if (type === 'mousePressed') {
      await sendWithTimeout('Input.dispatchTouchEvent', {
        type: 'touchStart',
        touchPoints: [{ x: rx, y: ry, radiusX: 7, radiusY: 7, force: 1, id: 1 }]
      });
      return;
    }
    if (type === 'mouseMoved') {
      await sendWithTimeout('Input.dispatchTouchEvent', {
        type: 'touchMove',
        touchPoints: [{ x: rx, y: ry, radiusX: 7, radiusY: 7, force: 1, id: 1 }]
      });
      return;
    }
    if (type === 'mouseReleased') {
      await sendWithTimeout('Input.dispatchTouchEvent', {
        type: 'touchEnd',
        touchPoints: []
      });
      return;
    }
  }

  const params = {
    type,
    x: rx,
    y: ry,
    button,
    buttons
  };
  if (type === 'mousePressed' || type === 'mouseReleased') {
    params.clickCount = 1;
  }
  await sendWithTimeout('Input.dispatchMouseEvent', params);
}

async function glideHumanSegment(cdp, x0, y0, fromDx, fromDy, toDx, toDy, useTouch = false) {
  const delta = toDx - fromDx;
  const dist = Math.abs(delta);
  const steps = Math.max(3, Math.min(16, Math.round(dist / 2.6) + 2));
  for (let i = 1; i <= steps; i++) {
    const u = i / steps;
    const prog = easeOutCubic(u);
    const curDx = fromDx + delta * prog;
    const jitterY = i < steps ? randUniform(-0.35, 0.35) * (1.0 - u) : 0.0;
    const curDy = fromDy + (toDy - fromDy) * prog + jitterY;
    await dispatchMouse(cdp, 'mouseMoved', x0 + curDx, y0 + curDy, 'none', 1, useTouch);
    await sleep(randUniform(10, 22));
  }
  return { dx: toDx, dy: toDy };
}

async function humanDragOpenLoop(cdp, x0, y0, dx, dy = 0, useTouch = false) {
  if (!useTouch) {
    const approachX = x0 + randUniform(-22, -7);
    const approachY = y0 + randUniform(-10, 10);
    await dispatchMouse(cdp, 'mouseMoved', approachX, approachY, 'none', 0, false);
    await sleep(randUniform(25, 55));
    await dispatchMouse(cdp, 'mouseMoved', (approachX + x0) * 0.5, (approachY + y0) * 0.5, 'none', 0, false);
    await sleep(randUniform(20, 45));
    await dispatchMouse(cdp, 'mouseMoved', x0, y0, 'none', 0, false);
    await sleep(randUniform(45, 110));
  }

  await dispatchMouse(cdp, 'mousePressed', x0, y0, 'left', 1, useTouch);
  await sleep(randUniform(65, 145));

  const nudge = dx >= 0 ? 1.6 : -1.6;
  await dispatchMouse(cdp, 'mouseMoved', x0 + nudge, y0 + randUniform(-0.5, 0.5), 'none', 1, useTouch);
  await sleep(randUniform(22, 48));

  let lastY = y0;
  for (const [ox, oy, dtMs] of buildHumanTrack(dx, dy, true)) {
    lastY = y0 + oy;
    await dispatchMouse(cdp, 'mouseMoved', x0 + ox, lastY, 'none', 1, useTouch);
    await sleep(dtMs);
  }
  await sleep(randUniform(90, 210));
  await dispatchMouse(cdp, 'mouseReleased', x0 + dx, lastY, 'left', 0, useTouch);
}

// ============================================================================
// DOM Inspect & Live State Evaluation (trong Page context)
// ============================================================================

async function isCaptchaPresentOnPage(page) {
  return await page
    .evaluate(() => {
      const isVis = (el) => {
        if (!el) return false;
        const st = getComputedStyle(el);
        if (st.display === 'none' || st.visibility === 'hidden' || parseFloat(st.opacity || '1') < 0.05) return false;
        const r = el.getBoundingClientRect();
        return r.width > 12 && r.height > 12;
      };
      // Chỉ báo có slider khi mảnh ghép thật sự đã render (không bắt nhầm khung vỏ #NEW_CAPTCHA rỗng đang loading)
      const pieceSels = [
        'canvas[draggable="true"]',
        'div[style*="translateX"] canvas',
        'aside[aria-modal="true"] img[draggable="true"]',
        '#puzzleImgComponent',
        '#puzzleContainer img[draggable="true"]'
      ];
      let hasPiece = false;
      for (const s of pieceSels) {
        for (const el of document.querySelectorAll(s)) {
          if (isVis(el)) {
            hasPiece = true;
            break;
          }
        }
        if (hasPiece) break;
      }
      if (!hasPiece) return false;

      // Đảm bảo nền (bg) cũng đã hiện diện
      const bgSels = [
        'canvas[draggable="false"]',
        'canvas[width][height]:not([draggable="true"])',
        'aside[aria-modal="true"] img[draggable="false"]',
        '#puzzleContainer img:not([draggable="true"])',
        '#NEW_CAPTCHA .DfwepB'
      ];
      for (const s of bgSels) {
        for (const el of document.querySelectorAll(s)) {
          if (isVis(el)) return true;
        }
      }
      return false;
    })
    .catch(() => false);
}

async function isWhiteCaptchaOnPage(page) {
  return await page
    .evaluate(() => {
      const u = String(location.href || '').toLowerCase();
      const b = String(document.body?.innerText || '').toLowerCase();
      if (u.includes('/verify/traffic/error')) return true;
      if (
        (b.includes('page unavailable') || b.includes('trang không khả dụng')) &&
        (b.includes('something went wrong') || b.includes('back to home page') || b.includes('đã xảy ra lỗi'))
      ) {
        return true;
      }
      if (
        b.includes("verification can't be completed") ||
        b.includes('không thể hoàn tất xác minh') ||
        (u.includes('/verify/captcha') && b.includes('please try again later'))
      ) {
        return true;
      }
      return false;
    })
    .catch(() => false);
}

async function dismissShopeeLanguagePopup(page) {
  await page
    .evaluate(() => {
      // Đóng popup chọn ngôn ngữ trên shopee.co.th ("เลือกภาษาของคุณ ... ตกลง") hoặc popup che slider
      const btns = Array.from(document.querySelectorAll('button, div[role="button"]'));
      for (const b of btns) {
        const txt = String(b.innerText || b.textContent || '').trim().toLowerCase();
        if (txt === 'ตกลง' || txt === 'ok' || txt === 'english' || txt === 'confirm') {
          const r = b.getBoundingClientRect();
          if (r.width > 20 && r.height > 15) {
            const modal = b.closest('.shopee-popup, [role="dialog"], [class*="language"], [class*="modal"]');
            if (modal || txt === 'ตกลง' || txt === 'english') {
              b.click();
              return true;
            }
          }
        }
      }
      return false;
    })
    .catch(() => false);
}

async function inspectAndAcquireCaptcha(page, cdp) {
  await dismissShopeeLanguagePopup(page);
  await sleep(150);
  // Tìm đúng 3 biến thể Shopee (canvas / puzzle / crawl) + lưu tham chiếu vào window.__spcapEls
  const info = await page.evaluate(async () => {
    const isVis = (el) => {
      if (!el) return false;
      const st = getComputedStyle(el);
      if (st.display === 'none' || st.visibility === 'hidden' || parseFloat(st.opacity || '1') < 0.05) return false;
      const r = el.getBoundingClientRect();
      return r.width > 12 && r.height > 12;
    };
    const firstVis = (sels, root = document) => {
      for (const s of sels) {
        const nodes = (root || document).querySelectorAll(s);
        for (const el of nodes) {
          if (isVis(el)) return el;
        }
      }
      return null;
    };
    const rectOf = (el) => {
      if (!el) return null;
      const r = el.getBoundingClientRect();
      return { x: r.left, y: r.top, w: r.width, h: r.height };
    };
    const isValidHandle = (br, hr) => {
      if (!br || !hr || hr.w < 16 || hr.h < 16 || hr.w > 130 || hr.h > 130) return false;
      if (hr.y < br.y + br.h - 18 || hr.y > br.y + br.h + 160) return false;
      if (hr.x < br.x - 40 || hr.x > br.x + br.w + 20) return false;
      return true;
    };
    const findHandleByGeom = (br) => {
      if (!br) return null;
      const bottom = br.y + br.h;
      let best = null;
      for (const el of document.querySelectorAll('div, span, button, i, a, em')) {
        const r = el.getBoundingClientRect();
        if (r.width < 18 || r.width > 120 || r.height < 18 || r.height > 120) continue;
        if (r.top < bottom - 12 || r.top > bottom + 170) continue;
        if (r.left < br.x - 70 || r.left > br.x + 150) continue;
        const st = getComputedStyle(el);
        if (st.display === 'none' || st.visibility === 'hidden') continue;
        const cur = String(st.cursor || '').toLowerCase();
        const cls = typeof el.className === 'string' ? el.className.toLowerCase() : '';
        let score = 0;
        if (cur.includes('grab') || cur.includes('move')) score += 4;
        else if (cur.includes('pointer')) score += 2;
        if (/slider|handle|thumb|drag/.test(cls)) score += 4;
        else if (/btn|button/.test(cls)) score += 2;
        if (el.tagName.toLowerCase() === 'button') score += 1;
        const cx = r.left + r.width / 2;
        if (cx < br.x + br.w * 0.35) score += 1.5;
        if (!best || score > best.score) {
          best = { score, el, rect: { x: r.left, y: r.top, w: r.width, h: r.height } };
        }
      }
      return best && best.score >= 2.0 ? best : null;
    };

    let kind = '';
    let bg = null;
    let piece = null;
    let handle = null;

    // 1) Biến thể CANVAS (phổ biến nhất hiện nay)
    const cPiece = firstVis(['canvas[draggable="true"]', 'div[style*="translateX"] canvas']);
    const cBg = firstVis(['canvas[draggable="false"]', 'canvas[width][height]:not([draggable="true"])']);
    if (cBg && cPiece) {
      kind = 'canvas';
      bg = cBg;
      piece = cPiece;
      let root = bg;
      for (let i = 0; i < 7 && root && root.parentElement; i++) {
        root = root.parentElement;
        const hasBg = !!root.querySelector('canvas[draggable="false"], canvas[width][height]:not([draggable="true"])');
        const hasH = !!root.querySelector('div[style*="translateX"][style*="40px"], div[style*="width: 40px"][style*="height: 40px"]');
        if (hasBg && hasH) break;
      }
      handle =
        firstVis(['div[style*="translateX"][style*="40px"]', 'div[style*="width: 40px"]', 'div[style*="height: 40px"]'], root) ||
        firstVis(['div[style*="translateX"][style*="40px"]', 'div[style*="width: 40px"]']);
    }

    // 2) Biến thể PUZZLE modal
    if (!bg || !piece) {
      const modal = firstVis(['aside[aria-modal="true"]']);
      if (modal) {
        const pBg = firstVis(['img[draggable="false"]', 'img:not([draggable="true"])'], modal);
        const pPiece = firstVis(['img[draggable="true"]'], modal);
        if (pBg && pPiece) {
          kind = 'puzzle';
          bg = pBg;
          piece = pPiece;
          handle = firstVis(['div[style*="40px"][style*="translateX"]', 'div[style*="width: 40px"]', "[class*='slider'] [class*='button']"], modal);
        }
      }
    }

    // 3) Biến thể CRAWL (#NEW_CAPTCHA / #captchaMask)
    if (!bg || !piece) {
      const crawlScope = firstVis(['#NEW_CAPTCHA', '#captchaMask']);
      if (crawlScope) {
        const crBg = firstVis(['.DfwepB', '#puzzleContainer img', '#puzzleContainer', '#captchaMask img'], crawlScope);
        const crPiece = firstVis(['#puzzleImgComponent', '#puzzleContainer img[draggable="true"]'], crawlScope);
        if (crBg && crPiece) {
          kind = 'crawl';
          bg = crBg;
          piece = crPiece;
          handle = firstVis(["#sliderContainer > div > div", "#sliderContainer div[style*='translateX']", '#sliderContainer div'], crawlScope);
        }
      }
    }

    if (!bg || !piece) return null;

    try {
      bg.scrollIntoView({ block: 'center', inline: 'center' });
    } catch (_) {}
    await new Promise((r) => setTimeout(r, 180));

    let bgRect = rectOf(bg);
    for (let k = 0; k < 5; k++) {
      await new Promise((r) => setTimeout(r, 80));
      const fresh = rectOf(bg);
      if (Math.abs(fresh.x - bgRect.x) < 0.5 && Math.abs(fresh.y - bgRect.y) < 0.5) {
        bgRect = fresh;
        break;
      }
      bgRect = fresh;
    }
    const pieceRect = rectOf(piece);
    let handleRect = handle ? rectOf(handle) : null;
    if (!isValidHandle(bgRect, handleRect)) {
      const geomH = findHandleByGeom(bgRect);
      if (geomH) {
        handle = geomH.el;
        handleRect = geomH.rect;
      } else {
        handle = null;
        handleRect = null;
      }
    }

    window.__spcapEls = { bg, piece, handle };

    const extractBase64 = async (el) => {
      if (!el) return '';
      const tag = el.tagName.toLowerCase();
      if (tag === 'canvas') {
        try {
          const uri = el.toDataURL('image/png');
          const idx = uri.indexOf(';base64,');
          if (idx > 0) return uri.slice(idx + 8);
        } catch (_) {}
        return '';
      }
      const src = String(el.currentSrc || el.src || '').trim();
      if (!src) return '';
      if (src.startsWith('data:image/')) {
        const idx = src.indexOf(';base64,');
        return idx > 0 ? src.slice(idx + 8) : '';
      }
      try {
        const resp = await fetch(src, { credentials: 'include' });
        if (!resp.ok) return '';
        const blob = await resp.blob();
        const uri = await new Promise((res) => {
          const fr = new FileReader();
          fr.onload = () => res(String(fr.result || ''));
          fr.onerror = () => res('');
          fr.readAsDataURL(blob);
        });
        const idx = uri.indexOf(';base64,');
        return idx > 0 ? uri.slice(idx + 8) : '';
      } catch (_) {
        return '';
      }
    };

    const parseTx = (el) => {
      let cur = el;
      for (let i = 0; i < 4 && cur; i++, cur = cur.parentElement) {
        const st = (cur.style && cur.style.transform) || '';
        const m = /translateX\(\s*([-\d.]+)px\)/.exec(st);
        if (m) return parseFloat(m[1]);
      }
      return null;
    };
    const parseRot = (el) => {
      let cur = el;
      for (let i = 0; i < 3 && cur; i++, cur = cur.parentElement) {
        const st = (cur.style && cur.style.transform) || '';
        const m = /rotate\(\s*([-\d.]+)deg\)/.exec(st);
        if (m) return parseFloat(m[1]);
      }
      return 0.0;
    };

    let trackLayoutW = 0;
    if (handle && handle.parentElement) {
      let p = handle.parentElement;
      for (let i = 0; i < 3 && p; i++, p = p.parentElement) {
        const w = p.offsetWidth || p.clientWidth || 0;
        if (w >= 160) {
          trackLayoutW = w;
          break;
        }
      }
    }

    let maskB64 = await extractBase64(piece);
    let bgB64 = await extractBase64(bg);
    for (let waitPaint = 0; waitPaint < 4 && (bgB64.length < 1500 || maskB64.length < 300); waitPaint++) {
      await new Promise((r) => setTimeout(r, 300));
      maskB64 = await extractBase64(piece);
      bgB64 = await extractBase64(bg);
    }
    const zoom = parseFloat(document.documentElement.style.zoom) || 1.0;

    return {
      kind,
      maskB64,
      bgB64,
      geom: { bg: bgRect, piece: pieceRect, handle: handleRect },
      kin: {
        bg_layout_w: bg.offsetWidth || bg.clientWidth || bg.width || 0,
        piece_layout_w: piece.offsetWidth || piece.clientWidth || piece.width || 0,
        piece_tx: parseTx(piece),
        piece_rot: parseRot(piece),
        handle_layout_w: handle ? handle.offsetWidth || handle.clientWidth || 0 : 0,
        handle_tx: handle ? parseTx(handle) : null,
        track_layout_w: trackLayoutW
      },
      zoom,
      viewport: { w: window.innerWidth, h: window.innerHeight }
    };
  });

  if (!info) return null;

  // Fallback CDP screenshot nếu <img> bị CORS chặn fetch
  const captureClip = async (rect) => {
    if (!rect || rect.w < 20 || rect.h < 20) return '';
    const x = Math.max(0, Math.round(rect.x));
    const y = Math.max(0, Math.round(rect.y));
    const w = Math.min(Math.round(rect.w), info.viewport.w - x);
    const h = Math.min(Math.round(rect.h), info.viewport.h - y);
    if (w < 20 || h < 20) return '';
    try {
      const r = await cdp.send('Page.captureScreenshot', {
        format: 'png',
        fromSurface: true,
        captureBeyondViewport: false,
        clip: { x, y, width: w, height: h, scale: 1 }
      });
      return r?.data || '';
    } catch (_) {
      return '';
    }
  };

  if (!info.maskB64) {
    await page.evaluate(() => { if (window.__spcapEls?.bg) window.__spcapEls.bg.style.visibility = 'hidden'; });
    await sleep(90);
    info.maskB64 = await captureClip(info.geom.piece);
    await page.evaluate(() => { if (window.__spcapEls?.bg) window.__spcapEls.bg.style.visibility = ''; });
  }
  if (!info.bgB64) {
    await page.evaluate(() => { if (window.__spcapEls?.piece) window.__spcapEls.piece.style.visibility = 'hidden'; });
    await sleep(90);
    info.bgB64 = await captureClip(info.geom.bg);
    await page.evaluate(() => { if (window.__spcapEls?.piece) window.__spcapEls.piece.style.visibility = ''; });
  }

  return info;
}

async function readLiveSliderState(page) {
  return await page
    .evaluate(() => {
      const els = window.__spcapEls || {};
      let bg = els.bg;
      let piece = els.piece;
      const handle = els.handle;

      if (!piece || !piece.isConnected) {
        piece =
          document.querySelector('canvas[draggable="true"]') ||
          document.querySelector('img[draggable="true"]') ||
          document.querySelector('div[style*="translateX"] canvas');
      }
      if (!bg || !bg.isConnected) {
        if (piece && piece.parentElement) {
          let root = piece.parentElement;
          for (let i = 0; i < 4 && root; i++, root = root.parentElement) {
            for (const c of root.querySelectorAll('canvas')) {
              if (c !== piece && (c.offsetWidth || c.width || 0) >= 150) {
                bg = c;
                break;
              }
            }
            if (bg) break;
          }
        }
      }
      if (!bg || !piece) return null;
      const br = bg.getBoundingClientRect();
      const pr = piece.getBoundingClientRect();
      if (!br || !pr || br.width < 80 || pr.width < 12) return null;

      const parseTx = (el) => {
        let cur = el;
        for (let i = 0; i < 4 && cur; i++, cur = cur.parentElement) {
          const st = (cur.style && cur.style.transform) || '';
          const m = /translateX\(\s*([-\d.]+)px\)/.exec(st);
          if (m) return parseFloat(m[1]);
        }
        return null;
      };
      const parseRot = (el) => {
        let cur = el;
        for (let i = 0; i < 3 && cur; i++, cur = cur.parentElement) {
          const st = (cur.style && cur.style.transform) || '';
          const m = /rotate\(\s*([-\d.]+)deg\)/.exec(st);
          if (m) return parseFloat(m[1]);
        }
        return 0.0;
      };

      let trackW = 0;
      let handleW = 40;
      if (handle) {
        const hr = handle.getBoundingClientRect();
        if (hr && hr.width >= 16 && hr.width <= 120) handleW = hr.width;
        let p = handle.parentElement;
        for (let i = 0; i < 3 && p; i++, p = p.parentElement) {
          const pw = p.getBoundingClientRect().width || 0;
          if (pw >= 160) {
            trackW = pw;
            break;
          }
        }
      }

      return {
        bg_w: br.width,
        bg_h: br.height,
        cx: pr.left + pr.width * 0.5 - br.left,
        cy: pr.top + pr.height * 0.5 - br.top,
        tx: parseTx(piece),
        rot: parseRot(piece),
        hx: handle ? parseTx(handle) : null,
        track_w: trackW || br.width,
        handle_w: handleW
      };
    })
    .catch(() => null);
}

function computeDragRatio(geom, kin) {
  const bgW = Number(kin?.bg_layout_w || geom?.bg?.w || 0);
  const pieceW = Number(kin?.piece_layout_w || geom?.piece?.w || 0);
  const thumbW = Number(kin?.handle_layout_w || geom?.handle?.w || 40);
  let trackW = Number(kin?.track_layout_w || bgW);
  if (trackW < bgW * 0.75) trackW = bgW;
  const pieceTravel = bgW - pieceW;
  const thumbTravel = trackW - thumbW;
  if (pieceTravel <= 5 || thumbTravel <= 5) return 1.0;
  const k = pieceTravel / thumbTravel;
  return k >= 0.2 && k <= 5.0 ? k : 1.0;
}

async function humanDragLiveServo(
  page,
  cdp,
  x0,
  y0,
  initialDragPx,
  targetCxFrac,
  targetCyFrac,
  kGeom = 1.0,
  useTouch = false,
  altTargets = []
) {
  if (!targetCxFrac || targetCxFrac <= 0) {
    await humanDragOpenLoop(cdp, x0, y0, initialDragPx, 0, useTouch);
    return { dragPx: initialDragPx, state: null };
  }

  const tProbe = Date.now();
  const st0 = await readLiveSliderState(page);
  const probeMs = Date.now() - tProbe;
  if (!st0 || probeMs > 2500 || Number(st0.bg_w || 0) < 80) {
    await humanDragOpenLoop(cdp, x0, y0, initialDragPx, 0, useTouch);
    return { dragPx: initialDragPx, state: st0 };
  }

  const cx0 = Number(st0.cx || 22.0);
  const cy0 = Number(st0.cy || 0.0);
  const tx0 = st0.tx;
  const bgW0 = Number(st0.bg_w || 280.0);
  const bgH0 = Number(st0.bg_h || 150.0);
  const trackW0 = Number(st0.track_w || bgW0);
  const handleW0 = Number(st0.handle_w || 40.0);
  const maxThumbDx = Math.max(180.0, trackW0 - handleW0 + 8.0);

  // 1. Tiếp cận tay kéo tự nhiên từ ngoài vào tâm nút kéo
  if (!useTouch) {
    const approachX = x0 + randUniform(-22, -7);
    const approachY = y0 + randUniform(-10, 10);
    await dispatchMouse(cdp, 'mouseMoved', approachX, approachY, 'none', 0, false);
    await sleep(randUniform(25, 52));
    await dispatchMouse(cdp, 'mouseMoved', (approachX + x0) * 0.5, (approachY + y0) * 0.5, 'none', 0, false);
    await sleep(randUniform(20, 42));
    await dispatchMouse(cdp, 'mouseMoved', x0, y0, 'none', 0, false);
    await sleep(randUniform(45, 100));
  }

  await dispatchMouse(cdp, 'mousePressed', x0, y0, 'left', 1, useTouch);
  await sleep(randUniform(60, 130));

  const nudge = initialDragPx >= 0 ? 1.6 : -1.6;
  await dispatchMouse(cdp, 'mouseMoved', x0 + nudge, y0 + randUniform(-0.4, 0.4), 'none', 1, useTouch);
  await sleep(randUniform(20, 42));

  // 2. Pha 1 (Cruise bảo thủ 52-60%)
  const cruiseRatio = Math.abs(initialDragPx) >= 35.0 ? randUniform(0.52, 0.60) : 0.78;
  let stage1Dx = Math.max(10.0, Math.min(maxThumbDx * 0.85, Math.abs(initialDragPx) * cruiseRatio));
  if (initialDragPx < 0) stage1Dx = -stage1Dx;

  let curMx = stage1Dx;
  let curMy = 0.0;
  for (const [ox, oy, dtMs] of buildHumanTrack(stage1Dx, 0.0, false)) {
    curMx = ox;
    curMy = oy;
    await dispatchMouse(cdp, 'mouseMoved', x0 + curMx, y0 + curMy, 'none', 1, useTouch);
    await sleep(dtMs);
  }

  await sleep(32);
  let stCur = await readLiveSliderState(page);
  if (!stCur) {
    const moved = await glideHumanSegment(cdp, x0, y0, curMx, curMy, initialDragPx, 0.0, useTouch);
    curMx = moved.dx;
    curMy = moved.dy;
    await sleep(randUniform(90, 180));
    await dispatchMouse(cdp, 'mouseReleased', x0 + curMx, y0 + curMy, 'left', 0, useTouch);
    return { dragPx: curMx, state: null };
  }

  let curCx = Number(stCur.cx ?? cx0);
  let curCy = Number(stCur.cy ?? cy0);

  // Kiểm tra sớm tay kéo có thực sự bám chuột/ngón tay không
  if (
    Math.hypot(curCx - cx0, curCy - cy0) < 1.2 &&
    (stCur.hx === null || stCur.hx === undefined || Math.abs(Number(stCur.hx || 0) - Number(st0.hx || 0)) < 1.2)
  ) {
    await dispatchMouse(cdp, 'mouseReleased', x0 + curMx, y0 + curMy, 'left', 0, useTouch);
    return { dragPx: curMx, state: { ...stCur, start_cx: cx0, start_cy: cy0, moved_dist: 0 } };
  }

  const baseCx = tx0 !== null && tx0 !== undefined && Number(tx0) > 18.0 && curCx < cx0 ? 22.0 : cx0;
  let prevMx = 0.0;
  let prevCx = baseCx;

  let liveBgW = Number(stCur.bg_w || bgW0);
  let liveBgH = Number(stCur.bg_h || bgH0);

  const polishToTarget = async (tCxFrac, tCyFrac, maxSteps = 7) => {
    let targetCx = Number(tCxFrac) * liveBgW;
    let targetCy = tCyFrac && tCyFrac > 0 ? Number(tCyFrac) * liveBgH : null;
    let bestMx = curMx;
    let bestErrX = Math.abs(targetCx - curCx);
    let stepsDone = 0;

    for (let stepIdx = 0; stepIdx < maxSteps; stepIdx++) {
      const errX = targetCx - curCx;
      if (Math.abs(errX) <= 0.9) break;

      const dMx = curMx - prevMx;
      const dCx = curCx - prevCx;
      let localGain;
      if (Math.abs(dMx) >= 1.5 && Math.abs(dCx) >= 0.35) {
        const rawSlope = dCx / dMx;
        localGain = rawSlope > 0 ? Math.max(0.20, Math.min(3.80, rawSlope)) : -Math.max(0.35, Math.min(3.00, Math.abs(rawSlope)));
      } else {
        const avgGain = curMx > 5.0 && curCx > baseCx + 2.0 ? (curCx - baseCx) / Math.max(4.0, curMx) : kGeom || 1.05;
        localGain = Math.max(0.25, Math.min(3.50, avgGain));
      }

      const damping = stepIdx === 0 && Math.abs(errX) > 16.0 ? 0.90 : 1.0;
      const deltaMx = Math.max(-95.0, Math.min(110.0, (errX / localGain) * damping));
      const nextMx = Math.max(1.0, Math.min(maxThumbDx, curMx + deltaMx));
      if (Math.abs(nextMx - curMx) < 0.30) break;

      const nextMy = curMy * 0.45 + randUniform(-0.35, 0.35);
      prevMx = curMx;
      prevCx = curCx;
      const moved = await glideHumanSegment(cdp, x0, y0, curMx, curMy, nextMx, nextMy, useTouch);
      curMx = moved.dx;
      curMy = moved.dy;
      stepsDone++;
      await sleep(30);

      const freshSt = await readLiveSliderState(page);
      if (!freshSt) break;
      stCur = freshSt;
      curCx = Number(stCur.cx ?? curCx);
      curCy = Number(stCur.cy ?? curCy);
      liveBgW = Number(stCur.bg_w || liveBgW);
      liveBgH = Number(stCur.bg_h || liveBgH);
      targetCx = Number(tCxFrac) * liveBgW;
      if (tCyFrac && tCyFrac > 0) targetCy = Number(tCyFrac) * liveBgH;

      const exNow = Math.abs(targetCx - curCx);
      if (exNow < bestErrX) {
        bestErrX = exNow;
        bestMx = curMx;
      }
    }

    if (Math.abs(targetCx - curCx) > bestErrX + 1.5 && Math.abs(bestMx - curMx) >= 0.6) {
      const back = await glideHumanSegment(cdp, x0, y0, curMx, curMy, bestMx, curMy * 0.4, useTouch);
      curMx = back.dx;
      curMy = back.dy;
      await sleep(28);
      const freshSt = await readLiveSliderState(page);
      if (freshSt) {
        stCur = freshSt;
        curCx = Number(stCur.cx ?? curCx);
        curCy = Number(stCur.cy ?? curCy);
      }
    }
    return { targetCx, targetCy, stepsDone, errY: targetCy !== null ? Math.abs(curCy - targetCy) : 0 };
  };

  // 3. Pha 2: Rà tới ứng viên #1; nếu quỹ đạo 2D lệch hẳn trục Y (|err_y| > 15px -> lỗ giả decoy!),
  //    khi CHƯA nhả tay tự lướt sang kiểm tra ứng viên #2/#3 có khớp cả (cx, cy) không!
  let activeRes = await polishToTarget(targetCxFrac, targetCyFrac, 7);
  let totalSteps = activeRes.stepsDone;
  let bestSnapshot = { mx: curMx, targetCx: activeRes.targetCx, targetCy: activeRes.targetCy, err2d: Math.hypot(curCx - activeRes.targetCx, activeRes.errY) };

  if (activeRes.targetCy !== null && activeRes.errY > 15.0 && Array.isArray(altTargets) && altTargets.length > 0) {
    let matchedAlt = false;
    for (const alt of altTargets.slice(0, 3)) {
      if (!alt || !alt.cxFrac || Math.abs(alt.cxFrac * liveBgW - activeRes.targetCx) < 12) continue;
      const altRes = await polishToTarget(alt.cxFrac, alt.cyFrac, 5);
      totalSteps += altRes.stepsDone;
      const err2d = Math.hypot(curCx - altRes.targetCx, altRes.errY);
      if (err2d < bestSnapshot.err2d) {
        bestSnapshot = { mx: curMx, targetCx: altRes.targetCx, targetCy: altRes.targetCy, err2d };
        activeRes = altRes;
      }
      if (altRes.errY <= 12.0 && Math.abs(curCx - altRes.targetCx) <= 2.5) {
        console.log(`🎯 [SPCap 2D-DecoyFilter] Đổi sang ứng viên khớp quỹ đạo Y (err_y=${altRes.errY.toFixed(1)}px)`);
        matchedAlt = true;
        break;
      }
    }
    // Nếu chưa khớp quỹ đạo Y (quỹ đạo ngược hoặc vòng cung 2D) -> quét 5 điểm dọc thanh trượt tìm điểm gần mục tiêu nhất
    if (!matchedAlt && bestSnapshot.err2d > 24.0) {
      const allTargets = [{ cxFrac: targetCxFrac, cyFrac: targetCyFrac }, ...altTargets.slice(0, 3)].filter((t) => t && t.cxFrac > 0);
      for (const frac of [0.15, 0.35, 0.55, 0.75, 0.92]) {
        const probeMx = Math.max(2.0, Math.min(maxThumbDx, maxThumbDx * frac));
        const moved = await glideHumanSegment(cdp, x0, y0, curMx, curMy, probeMx, curMy * 0.4, useTouch);
        curMx = moved.dx;
        curMy = moved.dy;
        await sleep(28);
        const fst = await readLiveSliderState(page);
        if (!fst) break;
        stCur = fst;
        curCx = Number(stCur.cx ?? curCx);
        curCy = Number(stCur.cy ?? curCy);
        liveBgW = Number(stCur.bg_w || liveBgW);
        liveBgH = Number(stCur.bg_h || liveBgH);
        for (const t of allTargets) {
          const tx = Number(t.cxFrac) * liveBgW;
          const ty = t.cyFrac ? Number(t.cyFrac) * liveBgH : curCy;
          const d2 = Math.hypot(curCx - tx, curCy - ty);
          if (d2 < bestSnapshot.err2d) {
            bestSnapshot = { mx: curMx, targetCx: tx, targetCy: ty, err2d: d2 };
          }
        }
      }
    }
    if (Math.abs(curMx - bestSnapshot.mx) >= 1.5) {
      const backBest = await glideHumanSegment(cdp, x0, y0, curMx, curMy, bestSnapshot.mx, curMy * 0.4, useTouch);
      curMx = backBest.dx;
      curMy = backBest.dy;
      await sleep(28);
      const freshSt = await readLiveSliderState(page);
      if (freshSt) {
        stCur = freshSt;
        curCx = Number(stCur.cx ?? curCx);
        curCy = Number(stCur.cy ?? curCy);
      }
    }
  }

  const movedDist = Math.hypot(curCx - cx0, curCy - cy0);
  const effGain = (curCx - baseCx) / Math.max(1.0, curMx);
  const cyNote = activeRes.targetCy !== null ? `, cy=${curCy.toFixed(1)}/${activeRes.targetCy.toFixed(1)}` : '';
  console.log(
    `🎯 [SPCap Servo${useTouch ? '/Touch' : ''}] cx=${curCx.toFixed(1)}/${activeRes.targetCx.toFixed(1)}px (lệch ${(curCx - activeRes.targetCx).toFixed(1)}px${cyNote}, rot=${Number(stCur.rot || 0).toFixed(0)}°, kéo=${curMx.toFixed(1)}px, gain=${effGain.toFixed(3)}, nhịp=${totalSteps})`
  );

  // 4. Giữ ổn định 95–190ms rồi nhả
  await sleep(randUniform(95, 190));
  await dispatchMouse(cdp, 'mouseReleased', x0 + curMx, y0 + curMy, 'left', 0, useTouch);

  return {
    dragPx: curMx,
    state: { ...stCur, start_cx: cx0, start_cy: cy0, moved_dist: movedDist }
  };
}

/**
 * Giải 1 captcha slider đang hiển thị trên trang Puppeteer/CDP (tối đa `maxAttempts` lượt).
 */
async function solveSliderCaptchaOnPage(page, cdp, { maxAttempts = DEFAULT_SOLVE_ATTEMPTS, prevAcCertD = '', useTouch = false } = {}) {
  let lastReason = 'Không tìm thấy khung Captcha slider';

  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    let info = await inspectAndAcquireCaptcha(page, cdp);
    if (!info || !info.maskB64 || !info.bgB64) {
      // Chờ thêm tối đa 3 nhịp nếu canvas vẫn đang vẽ
      for (let w = 0; w < 3 && (!info || !info.maskB64 || !info.bgB64); w++) {
        await sleep(600);
        info = await inspectAndAcquireCaptcha(page, cdp);
      }
    }
    if (!info || !info.maskB64 || !info.bgB64) {
      const stillThere = await isCaptchaPresentOnPage(page);
      if (!stillThere && attempt > 1) {
        return { solved: true, attempts: attempt - 1, detail: 'Captcha đã biến mất sau cú kéo trước' };
      }
      if (attempt === 1) return { solved: false, reason: lastReason };
      await sleep(700);
      continue;
    }

    let solverRes;
    try {
      solverRes = await callCaptchaSolver(info.maskB64, info.bgB64, info.geom);
    } catch (err) {
      lastReason = err.message;
      console.warn(`⚠️ [SPCap lượt ${attempt}/${maxAttempts}] ${lastReason}`);
      if (attempt < maxAttempts) {
        await sleep(800);
        continue;
      }
      return { solved: false, reason: lastReason };
    }

    const { w: pngW, h: pngH } = parsePngSize(info.bgB64);
    const bgRect = info.geom.bg;
    const pieceRect = info.geom.piece;
    const scale = pngW > 0 && bgRect.w > 0 ? pngW / bgRect.w : 1.0;

    const pieceLayoutW = Number(info.kin?.piece_layout_w || pieceRect.w || 44.0);
    const pieceTx = info.kin?.piece_tx;
    const handleTx = info.kin?.handle_tx;

    let targetTxCss;
    let targetCxFrac;
    const targetCyFrac =
      solverRes.center_y && solverRes.center_y > 0 && pngH > 0
        ? Math.max(0.05, Math.min(0.95, solverRes.center_y / pngH))
        : null;

    if (solverRes.center_x && solverRes.center_x > 0) {
      targetTxCss = solverRes.center_x / scale - pieceLayoutW / 2.0;
      targetCxFrac =
        pngW > 0 ? solverRes.center_x / pngW : (targetTxCss + pieceLayoutW / 2.0) / Math.max(1.0, bgRect.w);
    } else {
      const bboxExpandHalf = Math.max(0.0, (pieceRect.w - pieceLayoutW) / 2.0);
      targetTxCss = solverRes.x_left / scale + bboxExpandHalf;
      targetCxFrac = (targetTxCss + pieceLayoutW / 2.0) / Math.max(1.0, bgRect.w);
    }

    targetTxCss = Math.max(0.0, Math.min(bgRect.w - pieceLayoutW, targetTxCss));
    targetCxFrac = Math.max(0.05, Math.min(0.96, targetCxFrac));

    const startPieceTx =
      pieceTx !== null && pieceTx !== undefined
        ? Number(pieceTx)
        : Math.max(0.0, pieceRect.x - bgRect.x + Math.max(0.0, (pieceRect.w - pieceLayoutW) / 2.0));
    const startHandleTx = handleTx !== null && handleTx !== undefined ? Number(handleTx) : 0.0;
    const kRatio = computeDragRatio(info.geom, info.kin);

    let dxCss;
    let dragPx;
    if (startPieceTx > 18.0 && startHandleTx < 6.0) {
      dxCss = targetTxCss;
      dragPx = targetTxCss / (kRatio > 0 ? kRatio : 1.0) - startHandleTx;
    } else {
      dxCss = targetTxCss - startPieceTx;
      dragPx = dxCss / (kRatio > 0 ? kRatio : 1.0);
    }

    const zoom = Number(info.zoom || 1.0);
    if (Math.abs(zoom - 1.0) > 0.001) {
      dxCss = dxCss / zoom;
      dragPx = dragPx / zoom;
    }

    console.log(
      `🧩 [SPCap lượt ${attempt}/${maxAttempts}] mode=${solverRes.mode} cx=${solverRes.center_x} ang=${solverRes.angle.toFixed(0)}° conf=${solverRes.confidence.toFixed(2)} (${solverRes.elapsed_ms.toFixed(0)}ms) -> drag=${dragPx.toFixed(1)}px`
    );

    // Nếu solver ước lượng drag quá nhỏ (< 14px -> dễ là điểm biên nhiễu, kéo không kích hoạt verify_v2 làm lặp vô ích cùng 1 ảnh)
    // -> đẩy thử sang ứng viên #2 hoặc bấm nút làm mới ảnh captcha (hoặc kéo tối thiểu 38px để Shopee nạp ảnh mới)
    if (Math.abs(dragPx) < 14.0) {
      const altGood = Array.isArray(solverRes.candidates)
        ? solverRes.candidates.slice(1).find((c) => c && Number(c.center_x) > 45)
        : null;
      if (altGood && pngW > 0) {
        targetCxFrac = Math.max(0.05, Math.min(0.96, Number(altGood.center_x) / pngW));
        targetTxCss = Math.max(0.0, Math.min(bgRect.w - pieceLayoutW, Number(altGood.center_x) / scale - pieceLayoutW / 2.0));
        dragPx = Math.max(25.0, (targetTxCss - startPieceTx) / (kRatio > 0 ? kRatio : 1.0));
      } else {
        dragPx = 42.0;
      }
    }

    const hasValidHandle = Boolean(info.geom.handle && info.geom.handle.w > 0);
    const handleX = hasValidHandle
      ? info.geom.handle.x + info.geom.handle.w / 2.0
      : pieceRect.x + pieceRect.w / 2.0;
    const handleY = hasValidHandle
      ? info.geom.handle.y + info.geom.handle.h / 2.0
      : pieceRect.y + pieceRect.h / 2.0;

    const altTargets = Array.isArray(solverRes.candidates) && pngW > 0 && pngH > 0
      ? solverRes.candidates
          .slice(1, 5)
          .filter((c) => c && c.center_x > 0 && c.center_y > 0)
          .map((c) => ({
            cxFrac: Math.max(0.05, Math.min(0.96, Number(c.center_x) / pngW)),
            cyFrac: Math.max(0.05, Math.min(0.95, Number(c.center_y) / pngH))
          }))
      : [];

    if (hasValidHandle) {
      const resDrag = await humanDragLiveServo(
        page,
        cdp,
        handleX,
        handleY,
        dragPx,
        targetCxFrac,
        targetCyFrac,
        kRatio,
        useTouch,
        altTargets
      );
      if (resDrag.state && resDrag.state.moved_dist < 1.5) {
        // Nếu chế độ touch/mouse chưa bám tay kéo -> tự thử ngược lại (mouse <-> touch) rồi fallback tâm mảnh ghép
        const resAlt = await humanDragLiveServo(
          page,
          cdp,
          handleX,
          handleY,
          dragPx,
          targetCxFrac,
          targetCyFrac,
          kRatio,
          !useTouch,
          altTargets
        );
        if (resAlt.state && resAlt.state.moved_dist < 1.5) {
          await humanDragOpenLoop(cdp, pieceRect.x + pieceRect.w / 2.0, pieceRect.y + pieceRect.h / 2.0, dxCss, 0, useTouch);
        }
      }
    } else {
      await humanDragOpenLoop(cdp, handleX, handleY, dxCss, 0, useTouch);
    }

    // Chờ Shopee xác nhận (tối đa 5.5s): kiểm tra Captcha trắng TRƯỚC để không báo nhầm thành công khi bị văng /verify/traffic/error!
    const confirmDeadline = Date.now() + 5500;
    while (Date.now() < confirmDeadline) {
      await sleep(450);
      if (await isWhiteCaptchaOnPage(page)) {
        lastReason = 'Shopee chuyển sang Captcha trắng (/verify/traffic/error) sau khi kéo';
        return { solved: false, isWhiteCaptcha: true, reason: lastReason };
      }
      const cookiesRes = await cdp.send('Network.getAllCookies').catch(() => ({ cookies: [] }));
      const acCookie = (cookiesRes.cookies || []).find((c) => c.name === 'AC_CERT_D' && c.value);
      const acChanged = Boolean(acCookie && acCookie.value && acCookie.value !== prevAcCertD);
      const stillPresent = await isCaptchaPresentOnPage(page);
      if (acChanged) {
        return {
          solved: true,
          attempts: attempt,
          acCertUpdated: true,
          mode: solverRes.mode,
          confidence: solverRes.confidence,
          detail: `Giải Captcha thành công ở lượt ${attempt} (${solverRes.mode}, conf=${solverRes.confidence.toFixed(2)})`
        };
      }
      if (!stillPresent) {
        // Đợi thêm 900ms để xác nhận xem trang đi về shopee hay văng sang /verify/traffic/error
        await sleep(900);
        if (await isWhiteCaptchaOnPage(page)) {
          lastReason = 'Shopee chuyển sang Captcha trắng (/verify/traffic/error) sau khi kéo';
          return { solved: false, isWhiteCaptcha: true, reason: lastReason };
        }
        const cookiesRes2 = await cdp.send('Network.getAllCookies').catch(() => ({ cookies: [] }));
        const acCookie2 = (cookiesRes2.cookies || []).find((c) => c.name === 'AC_CERT_D' && c.value);
        const acChanged2 = Boolean(acCookie2 && acCookie2.value && acCookie2.value !== prevAcCertD);
        if (!acChanged2 && String(page.url() || '').toLowerCase().includes('/verify/captcha')) {
          // Canvas chỉ đang nạp lại ảnh mới -> tiếp tục chờ
          continue;
        }
        return {
          solved: true,
          attempts: attempt,
          acCertUpdated: acChanged2,
          mode: solverRes.mode,
          confidence: solverRes.confidence,
          detail: `Giải Captcha thành công ở lượt ${attempt} (${solverRes.mode}, conf=${solverRes.confidence.toFixed(2)})`
        };
      }
    }

    lastReason = `Lượt ${attempt}/${maxAttempts} chưa qua (Shopee nạp ảnh mới)`;
    await sleep(600);
  }

  return { solved: false, reason: lastReason };
}

function parseProxySpec(raw) {
  const s = String(raw || '').trim();
  if (!s) return null;
  let scheme = 'http';
  let body = s;
  const sm = s.match(/^([a-z0-9]+):\/\/(.*)$/i);
  if (sm) {
    scheme = sm[1].toLowerCase();
    body = sm[2];
  }
  if (body.includes('@')) {
    const [cred, hp] = body.split('@');
    const [host, port] = hp.split(':');
    const [username, ...passParts] = cred.split(':');
    return { scheme, host, port: Number(port), username, password: passParts.join(':') };
  }
  const parts = body.split(':');
  if (parts.length >= 4) {
    return { scheme, host: parts[0], port: Number(parts[1]), username: parts[2], password: parts.slice(3).join(':') };
  }
  if (parts.length >= 2) {
    return { scheme, host: parts[0], port: Number(parts[1]), username: '', password: '' };
  }
  return null;
}

function parseCookieToPuppeteerList(cookieStr, tld) {
  const seen = new Set();
  const list = [];
  for (const part of String(cookieStr || '').split(';')) {
    const trimmed = part.trim();
    if (!trimmed) continue;
    const eq = trimmed.indexOf('=');
    if (eq <= 0) continue;
    const name = trimmed.slice(0, eq).trim();
    const value = trimmed.slice(eq + 1).trim();
    if (!name || seen.has(name)) continue;
    seen.add(name);
    list.push({ name, value, domain: `.shopee.${tld}`, path: '/' });
  }
  return list;
}

/**
 * Kích hoạt khung Captcha slider ẩn trên Shopee (`shopee.<tld>`):
 * 1) Vào trang chủ `https://shopee.<tld>/` (nếu đã tự hiện slider thì dừng ngay).
 * 2) Click vào 1 sản phẩm bất kỳ (giống thao tác F12 -> bấm 1 SP) để Shopee bung slider (`action_type=3`) thay vì trang trắng.
 * 3) Dự phòng: mở trang tìm kiếm `https://shopee.<tld>/search?keyword=case` rồi click 1 sản phẩm.
 */
async function triggerShopeeSliderCaptcha(page, tld, waitSliderMs = 8000) {
  const baseShopee = `https://shopee.${tld}`;

  // QUAN TRỌNG: Tuyệt đối KHÔNG gọi page.evaluate() trong lúc Shopee đang điều hướng qua /verify/traffic -> /verify/captcha
  // vì anti-bot JS của Shopee bắt được Puppeteer utility-world khi khởi tạo và trả "Verification can't be completed".
  // Chỉ theo dõi page.url() thụ động (không chạy JS trong trang), đợi quiet settle xong rồi mới đọc DOM!
  const waitPassivelyThenCheck = async (quietMs = 5500, extraPollMs = 3500) => {
    let sawCaptchaUrlAt = 0;
    const quietEnd = Date.now() + quietMs;
    while (Date.now() < quietEnd) {
      const curUrl = String(page.url() || '').toLowerCase();
      if (curUrl.includes('/verify/traffic/error')) return 'white';
      if (curUrl.includes('/verify/captcha')) {
        if (!sawCaptchaUrlAt) sawCaptchaUrlAt = Date.now();
        // Đợi tối thiểu 3.2s sau khi vào /verify/captcha để anti-bot JS khởi tạo & vẽ xong 2 canvas
        if (Date.now() - sawCaptchaUrlAt >= 3200) break;
      }
      await sleep(300);
    }

    // Nếu vừa vào /verify/captcha ngay sát cuối quietMs -> chờ thêm cho đủ 3.2s yên tĩnh
    if (sawCaptchaUrlAt && Date.now() - sawCaptchaUrlAt < 3200) {
      await sleep(3200 - (Date.now() - sawCaptchaUrlAt));
    }

    const pollEnd = Date.now() + extraPollMs;
    while (Date.now() < pollEnd) {
      if (await isCaptchaPresentOnPage(page)) return 'slider';
      if (await isWhiteCaptchaOnPage(page)) return 'white';
      await sleep(500);
    }
    return 'none';
  };

  // Bước 1: Mở trang chủ Shopee (trên mobile F12 Shopee thường chuyển thẳng sang /verify/captcha sau 1-2s)
  await page.goto(baseShopee, { waitUntil: 'domcontentloaded', timeout: 25000 }).catch(() => {});
  let st = await waitPassivelyThenCheck(5800, 4500);
  if (st === 'slider') return 'slider';
  if (st === 'white') return 'white';

  // Bước 2: Tìm & click vào 1 thẻ sản phẩm bất kỳ (hoặc điều hướng thẳng tới URL sản phẩm trên trang chủ)
  const clickInfo = await page
    .evaluate(() => {
      const closeBtn = document.querySelector('.shopee-popup__close-btn, [aria-label="Close"]');
      if (closeBtn) {
        try { closeBtn.click(); } catch (_) {}
      }
      const links = Array.from(document.querySelectorAll('a[href]'));
      for (const a of links) {
        const href = String(a.getAttribute('href') || '');
        if (/-i\.\d+\.\d+/.test(href) || /\/product\/\d+\/\d+/.test(href)) {
          const r = a.getBoundingClientRect();
          if (r.width > 30 && r.height > 30) {
            a.click();
            return { clicked: true, href };
          }
        }
      }
      for (const a of links) {
        const href = String(a.getAttribute('href') || '');
        if (/-i\.\d+\.\d+/.test(href) || /\/product\/\d+\/\d+/.test(href)) {
          return { clicked: false, href };
        }
      }
      return { clicked: false, href: '' };
    })
    .catch(() => ({ clicked: false, href: '' }));

  if (clickInfo.href) {
    if (!clickInfo.clicked) {
      try {
        const prodUrl = new URL(clickInfo.href, baseShopee).href;
        await page.goto(prodUrl, { waitUntil: 'domcontentloaded', timeout: 20000 }).catch(() => {});
      } catch (_) {}
    }
    st = await waitPassivelyThenCheck(5200, waitSliderMs);
    if (st === 'slider') return 'slider';
    if (st === 'white') return 'white';
  }

  // Bước 3: Mở trang tìm kiếm + click sản phẩm (nếu trang chủ chưa render item)
  await page.goto(`${baseShopee}/search?keyword=phone`, { waitUntil: 'domcontentloaded', timeout: 22000 }).catch(() => {});
  st = await waitPassivelyThenCheck(5200, 3500);
  if (st === 'slider') return 'slider';
  if (st === 'white') return 'white';

  const searchClicked = await page
    .evaluate(() => {
      const a = document.querySelector('a[href*="-i."], a[data-sqe="link"]');
      if (a) {
        a.click();
        return true;
      }
      return false;
    })
    .catch(() => false);

  if (searchClicked) {
    st = await waitPassivelyThenCheck(5200, waitSliderMs);
    if (st === 'slider') return 'slider';
    if (st === 'white') return 'white';
  }

  // Bước 4: Thử gọi thẳng affiliate.shopee.<tld>/mcn xem có redirect sang /verify/captcha không
  await page.goto(`https://affiliate.shopee.${tld}/mcn`, { waitUntil: 'domcontentloaded', timeout: 20000 }).catch(() => {});
  st = await waitPassivelyThenCheck(5200, 3500);
  return st;
}

/**
 * Luồng giải Captcha đầy đủ cho 1 tài khoản/cookie:
 * - Tự khởi động Local CaptchaServer (port 8785) nếu chưa chạy.
 * - Ưu tiên mở Profile APTMBrowser khớp tên/SPC_U (nếu APTMBrowser đang có profile);
 *   nếu không có APTMBrowser -> tự mở Chrome/Edge qua `puppeteer-core` với đúng cookie & proxy.
 * - Kích hoạt Captcha ẩn Shopee -> giải bằng Clean-BG Diff + Live Adaptive 2D Secant Servo -> đọc cookie mới có `AC_CERT_D` tươi qua CDP.
 */
async function solveAccountCaptchaForCookie({
  cookie,
  country = 'ph',
  proxy = '',
  username = '',
  preferAptmBrowser = true,
  headless = false,
  maxAttempts = DEFAULT_SOLVE_ATTEMPTS
}) {
  const srv = await ensureCaptchaServerRunning();
  if (!srv.ok) {
    return { success: false, error: srv.error || 'Không khởi động được CaptchaServer' };
  }

  const cc = String(country || 'ph').trim().toLowerCase();
  const tld = COUNTRY_TLD_MAP[cc] || 'ph';
  const targetDomain = `shopee.${tld}`;
  const prevAcCertD = (String(cookie || '').match(/AC_CERT_D=([^;]+)/) || [])[1] || '';

  const res = await withBrowserSlot(async () => {
    const puppeteer = await getPuppeteer();
    let browser = null;
    let aptmProfile = null;
    let startedAptmByUs = false;
    let launchedStandalone = false;
    let page = null;
    let cdp = null;

    try {
      let openedTempTab = false;
      let isMobileMode = false;

      const applyMobileF12Emulation = async (cdpSession) => {
        await cdpSession
          .send('Emulation.setDeviceMetricsOverride', {
            width: 390,
            height: 844,
            deviceScaleFactor: 2,
            mobile: true
          })
          .catch(() => {});
        await cdpSession
          .send('Emulation.setTouchEmulationEnabled', {
            enabled: true,
            maxTouchPoints: 5
          })
          .catch(() => {});
        await cdpSession
          .send('Emulation.setUserAgentOverride', {
            userAgent:
              'Mozilla/5.0 (Linux; Android 13; SM-S908B) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36',
            platform: 'Linux armv8l',
            acceptLanguage: 'en-US,en;q=0.9',
            userAgentMetadata: {
              brands: [
                { brand: 'Google Chrome', version: '131' },
                { brand: 'Chromium', version: '131' },
                { brand: 'Not_A Brand', version: '24' }
              ],
              fullVersionList: [
                { brand: 'Google Chrome', version: '131.0.6778.200' },
                { brand: 'Chromium', version: '131.0.6778.200' },
                { brand: 'Not_A Brand', version: '24.0.0.0' }
              ],
              platform: 'Android',
              platformVersion: '13.0.0',
              architecture: '',
              model: 'SM-S908B',
              mobile: true
            }
          })
          .catch(() => {});
        isMobileMode = true;
      };

      // 1) Thử khớp & gắn vào APTMBrowser trước (nếu có sẵn trên máy — giữ đúng vân tay & proxy gốc của nick)
      if (preferAptmBrowser && username) {
        try {
          const profiles = await cookieRecoveryService.listAptmProfiles({ autoBoot: false });
          if (profiles && profiles.length > 0) {
            aptmProfile = await cookieRecoveryService.findAptmProfileForThread(
              { username, country: cc, cookie },
              profiles
            );
          }
        } catch (_) {}
      }

      if (aptmProfile) {
        const running = await cookieRecoveryService.getRunningAptmSessions({ autoBoot: false });
        const existing = running.find((s) => String(s.profileId) === String(aptmProfile.id));
        let debuggingAddress = existing?.address || null;

        if (!debuggingAddress && !existing) {
          const started = await cookieRecoveryService.startAptmProfile(aptmProfile.id, {
            cdp: true,
            headless: false,
            startUrl: `https://${targetDomain}`
          });
          debuggingAddress = started.debuggingAddress;
          startedAptmByUs = !started.alreadyRunning;
        }

        if (debuggingAddress) {
          browser = await puppeteer.connect({ browserURL: `http://${debuggingAddress}`, defaultViewport: null });
          // Mở tab riêng để bật chế độ Mobile F12 (tránh Captcha trắng Desktop /verify/traffic/error) mà không ảnh hưởng tab người dùng đang mở
          page = await browser.newPage();
          openedTempTab = true;
        }
      }

      // 2) Fallback: mở trình duyệt Chrome/Edge cục bộ ở chế độ Mobile F12 (tránh Captcha trắng desktop) với đúng cookie & proxy của nick
      if (!browser) {
        const chromePath = findChromeExecutable();
        if (!chromePath) {
          return { success: false, error: 'Không tìm thấy Chrome/Edge cục bộ và không có APTMBrowser để giải Captcha' };
        }
        const proxyObj = parseProxySpec(proxy);
        const launchArgs = [
          '--no-sandbox',
          '--disable-setuid-sandbox',
          '--disable-blink-features=AutomationControlled',
          '--window-size=440,860',
          '--lang=en-US'
        ];
        if (proxyObj && proxyObj.host && proxyObj.port) {
          const schemePrefix = proxyObj.scheme && proxyObj.scheme.startsWith('socks') ? `${proxyObj.scheme}://` : 'http://';
          launchArgs.push(`--proxy-server=${schemePrefix}${proxyObj.host}:${proxyObj.port}`);
        }

        browser = await puppeteer.launch({
          executablePath: chromePath,
          headless: headless ? 'new' : false,
          ignoreDefaultArgs: ['--enable-automation'],
          defaultViewport: {
            width: 390,
            height: 844,
            isMobile: true,
            hasTouch: true,
            deviceScaleFactor: 2
          },
          args: launchArgs
        });
        launchedStandalone = true;
        page = (await browser.pages())[0] || (await browser.newPage());

        if (proxyObj && proxyObj.username) {
          await page.authenticate({ username: proxyObj.username, password: proxyObj.password || '' });
        }
      }

      cdp = await page.createCDPSession();
      await cdp.send('Network.enable').catch(() => {});

      // Bật chế độ Mobile F12 cho cả APTMBrowser lẫn Chrome độc lập (biến Captcha trắng Desktop thành khung Slider thật)
      await applyMobileF12Emulation(cdp);

      if (launchedStandalone) {
        const cookieObjs = parseCookieToPuppeteerList(cookie, tld);
        if (!cookieObjs.some((c) => c.name === 'language')) {
          cookieObjs.push({ name: 'language', value: 'en', domain: `.shopee.${tld}`, path: '/' });
        }
        if (cookieObjs.length > 0) {
          await cdp.send('Network.setCookies', { cookies: cookieObjs }).catch(async () => {
            await page.setCookie(...cookieObjs).catch(() => {});
          });
        }
      }

      // 3) Kích hoạt Captcha slider ẩn (chờ yên tĩnh không chạy JS trong lúc /verify/captcha khởi tạo)
      const triggerState = await triggerShopeeSliderCaptcha(page, tld, 7500);
      let solveRes = null;

      if (triggerState === 'slider') {
        solveRes = await solveSliderCaptchaOnPage(page, cdp, {
          maxAttempts,
          prevAcCertD,
          useTouch: isMobileMode
        });
        if (!solveRes.solved) {
          return {
            success: false,
            triggerState,
            error: solveRes.reason || 'Kéo Captcha chưa thành công'
          };
        }
        await sleep(1200);
      } else if (triggerState === 'white') {
        // Nếu đang gắn vào profile APTMBrowser mà dính Captcha trắng (thường do vân tay/extension/cookie tracking cũ của profile)
        // -> tự thoát slot hiện tại rồi thử lại 1 lần bằng Chrome độc lập sạch (Mobile Android 13, không extension, chỉ nạp cookie phiên)
        if (!launchedStandalone && aptmProfile && preferAptmBrowser) {
          return { __retryStandalone: true };
        }
        return {
          success: false,
          triggerState: 'white',
          isWhiteCaptcha: true,
          error: 'Dính Captcha trắng cứng (/verify/traffic/error) ngay cả trên Mobile sạch — kiểm tra đúng thị trường/Proxy sạch cùng quốc gia, hoặc tài khoản đang bị khóa Captcha trắng cấp Web (cần gỡ trên App điện thoại)'
        };
      }

      // 4) Thu hoạch toàn bộ cookie mới qua CDP (bao gồm HttpOnly SPC_ST + AC_CERT_D tươi)
      const allCookiesRes = await cdp.send('Network.getAllCookies').catch(() => ({ cookies: [] }));
      const domainCookies = (allCookiesRes.cookies || []).filter((c) => {
        const d = String(c.domain || '').replace(/^\./, '').toLowerCase();
        return d === targetDomain || d.endsWith('.' + targetDomain);
      });

      const baseMap = cookieRecoveryService.parseCookieToMap(cookie);
      const mergedMap = cookieRecoveryService.buildCookieMapFromCookieObjects(domainCookies, targetDomain, baseMap);
      const newCookie = cookieRecoveryService.serializeCookieMap(mergedMap, cc);
      const newAcCertD = mergedMap.get('AC_CERT_D') || '';
      const acCertUpdated = Boolean(newAcCertD && newAcCertD !== prevAcCertD);
      if (acCertUpdated) {
        shopeeMcnGql.cacheAcCertD(cc, newAcCertD, 'spcap_solved');
      }

      return {
        success: Boolean(solveRes?.solved || acCertUpdated),
        solvedSlider: Boolean(solveRes?.solved),
        acCertUpdated,
        triggerState,
        attempts: solveRes?.attempts || 0,
        mode: solveRes?.mode || (triggerState === 'none' ? 'no_captcha_shown' : ''),
        cookie: newCookie,
        usedAptmProfile: aptmProfile ? aptmProfile.name : null,
        message: solveRes?.solved
          ? `${solveRes.detail}${acCertUpdated ? ' + đã nhận AC_CERT_D mới' : ''}`
          : acCertUpdated
          ? 'Đã làm mới AC_CERT_D từ phiên trình duyệt'
          : 'Trang Shopee không hiện khung slider Captcha (có thể cần đổi Proxy hoặc mở profile APTMBrowser gốc)'
      };
    } catch (err) {
      return {
        success: false,
        error: `Lỗi giải Captcha tự động: ${err.message}`
      };
    } finally {
      try {
        if (cdp) await cdp.detach().catch(() => {});
      } catch (_) {}
      try {
        if (openedTempTab && page && !launchedStandalone) {
          await page.close().catch(() => {});
        }
      } catch (_) {}
      try {
        if (launchedStandalone && browser) {
          await browser.close().catch(() => {});
        } else if (browser && !launchedStandalone) {
          browser.disconnect();
        }
      } catch (_) {}
      if (startedAptmByUs && aptmProfile) {
        await cookieRecoveryService.stopAptmProfile(aptmProfile.id).catch(() => {});
      }
    }
  });

  if (res && res.__retryStandalone) {
    console.log(`🔄 [SPCap] Profile APTMBrowser dính Captcha trắng -> tự thử lại bằng Chrome độc lập sạch (Mobile Android 13)...`);
    return await solveAccountCaptchaForCookie({
      cookie,
      country,
      proxy,
      username,
      preferAptmBrowser: false,
      headless,
      maxAttempts
    });
  }
  return res;
}

module.exports = {
  getCaptchaServerStatus,
  ensureCaptchaServerRunning,
  callCaptchaSolver,
  solveSliderCaptchaOnPage,
  solveAccountCaptchaForCookie,
  findCaptchaServerDir,
  findChromeExecutable
};
