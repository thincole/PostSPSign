const axios = require('axios');
const fs = require('fs');
const path = require('path');
const { spawn } = require('child_process');
const { HttpsProxyAgent } = require('https-proxy-agent');
const { SocksProxyAgent } = require('socks-proxy-agent');
const db = require('../database/connection').getConnection();
const { getCountry, buildUrls } = require('../utils/country');

const APTM_BROWSER_DIR =
  process.env.APTM_BROWSER_DIR ||
  (fs.existsSync('E:\\1 -APTMBrowser') ? 'E:\\1 -APTMBrowser' : 'E:\\1 - ShardBrowser');
const TIGER10_MOBILE_EXT_DIR =
  process.env.TIGER10_MOBILE_EXT_DIR ||
  (fs.existsSync('E:\\1 -APTMBrowser\\cookie_shopee_Tiger10')
    ? 'E:\\1 -APTMBrowser\\cookie_shopee_Tiger10'
    : 'E:\\cookie_shopee_Tiger10');
const APTM_BROWSER_API_ENV = (process.env.APTM_BROWSER_API_URL || '').trim().replace(/\/+$/, '');
const APTM_PORT_CANDIDATES = [40325, 40335, 40336, 40337, 40338, 40339];

let _cachedAptmApiBase = APTM_BROWSER_API_ENV || null;
let _cachedAptmDataRoot = path.join(APTM_BROWSER_DIR, 'data');

const TIGER10_SPECS = {
  appVersion: '36448',
  rnbv: '6081003',
  rnVersion: '1763129064',
  mobileUa: 'Mozilla/5.0 (Linux; Android 13; TIGER 10) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/121.0.0.0 Mobile Safari/537.36',
  appUa: 'Android app Shopee appver=36448 app_type=1'
};

const COUNTRY_DEFAULT_LANG = {
  vn: 'vi',
  ph: 'en',
  id: 'id',
  th: 'th',
  my: 'en',
  sg: 'en',
  br: 'pt-BR',
  tw: 'zh-Hant'
};

function getWebSocketConstructor() {
  if (typeof WebSocket !== 'undefined') return WebSocket;
  try {
    return require('ws');
  } catch (_) {
    return null;
  }
}

function getShopeeDomainByCountry(countryCode = 'vn') {
  const c = getCountry(countryCode);
  return `shopee.${c.tld}`;
}

function parseCookieToMap(cookieStr = '') {
  const map = new Map();
  if (!cookieStr || typeof cookieStr !== 'string') return map;
  const parts = cookieStr.split(';');
  for (const part of parts) {
    const trimmed = part.trim();
    if (!trimmed) continue;
    const eqIdx = trimmed.indexOf('=');
    if (eqIdx <= 0) continue;
    const key = trimmed.substring(0, eqIdx).trim();
    const val = trimmed.substring(eqIdx + 1).trim();
    if (!key) continue;
    map.set(key, val);
  }
  return map;
}

function serializeCookieMap(cookieMap, countryCode = 'vn') {
  const cCode = (countryCode || 'vn').toLowerCase();
  const defaultLang = COUNTRY_DEFAULT_LANG[cCode] || 'en';

  // Luôn chuẩn hóa language theo đúng quốc gia của tài khoản (VD: PH -> en, VN -> vi)
  cookieMap.set('language', defaultLang);
  cookieMap.set('SPC_RNBV', TIGER10_SPECS.rnbv);
  cookieMap.set('shopee_app_version', TIGER10_SPECS.appVersion);
  cookieMap.set('shopee_rn_bundle_version', TIGER10_SPECS.rnbv);
  cookieMap.set('shopee_rn_version', TIGER10_SPECS.rnVersion);

  const pairs = [];
  for (const [k, v] of cookieMap.entries()) {
    if (k && v !== undefined && v !== null && String(v) !== '') {
      pairs.push(`${k}=${v}`);
    }
  }
  return pairs.join('; ');
}

function extractCookieIdentifiers(cookieInput) {
  const map = cookieInput instanceof Map ? cookieInput : parseCookieToMap(cookieInput);
  const rawSpcU = map.get('SPC_U') || '';
  const rawSpcEc = map.get('SPC_EC') || '';
  const rawSpcSt = map.get('SPC_ST') || '';
  return {
    spc_u: rawSpcU !== '-' ? rawSpcU : '',
    spc_f: map.get('SPC_F') || '',
    csrftoken: map.get('csrftoken') || '',
    hasSpcSt: Boolean(rawSpcSt && rawSpcSt !== '-'),
    hasSpcEc: Boolean(rawSpcEc && rawSpcEc !== '-'),
    hasRefreshToken: Boolean(map.get('SPC_R_T_ID') || map.get('SPC_T_ID')),
    keyCount: map.size
  };
}

function isCookieDeadError(errMsg = '') {
  if (!errMsg) return false;
  const lower = String(errMsg).toLowerCase();
  // Ưu tiên kết quả đã kiểm tra thực tế qua 3 API Shopee (video-cart-check.service.js)
  if (lower.includes('cookie chết')) return true;
  if (
    lower.includes('cấm đăng video') ||
    lower.includes('khóa giỏ') ||
    lower.includes('cookie & giỏ vẫn ok')
  ) {
    return false;
  }
  // Lỗi 418 trên Shopee (error=90309999) là dính Captcha kéo hình (shopee.ph/verify/captcha),
  // không phải lỗi hết hạn Cookie thông thường mà Lớp 1 (GET user/detail) có thể tự làm mới.
  if (lower.includes('418')) return false;
  if (lower.includes('400002') || lower.includes('daily upload limit')) return false;
  if (
    lower.includes('8300050') ||
    lower.includes('error_perms') ||
    lower.includes('98000074') ||
    lower.includes('errorillegaluserstate')
  ) {
    return false;
  }
  if (
    lower.includes('econnrefused') ||
    lower.includes('econnreset') ||
    lower.includes('etimedout') ||
    lower.includes('enotfound') ||
    lower.includes('connection reset') ||
    lower.includes('socket hang up') ||
    lower.includes('timeout') ||
    lower.includes('http 500') ||
    lower.includes('http 502') ||
    lower.includes('http 503') ||
    lower.includes('http 504') ||
    lower.includes('http 520') ||
    lower.includes('http 521') ||
    lower.includes('http 522') ||
    lower.includes('http 523') ||
    lower.includes('http 524') ||
    lower.includes('http 525') ||
    lower.includes('http 526') ||
    lower.includes('http 530') ||
    lower.includes('error-1033') ||
    lower.includes('cloudflare') ||
    lower.includes('argo tunnel') ||
    lower.includes('phonesign') ||
    lower.includes('phone sign') ||
    lower.includes('failed to connect') ||
    lower.includes('unable to resolve host') ||
    lower.includes('sockettimeoutexception') ||
    lower.includes('connectexception') ||
    lower.includes('broken pipe') ||
    lower.includes('hàng đợi') ||
    lower.includes('unable to reach the origin') ||
    lower.includes('context canceled')
  ) {
    return false;
  }
  return (
    lower.includes('cookie expired') ||
    lower.includes('cookie hết hạn') ||
    lower.includes('cookie không hợp lệ') ||
    lower.includes('getuploadinfo failed: cookie') ||
    lower.includes('user token invalid') ||
    lower.includes('10038') ||
    lower.includes('failed to authenticate') ||
    lower.includes('xác thực thất bại') ||
    lower.includes('authentication failed') ||
    lower.includes('not logged in') ||
    lower.includes('error_not_logged_in') ||
    lower.includes('err_code=9') ||
    lower.includes('status code 401') ||
    lower.includes('status code 403') ||
    lower.includes('http 403') ||
    lower.includes('403 forbidden')
  );
}

function buildAxiosProxyConfig(proxyObj) {
  if (!proxyObj || !proxyObj.host || !proxyObj.port) return {};
  const scheme = (proxyObj.scheme || 'http').toLowerCase();
  const authPart =
    proxyObj.auth && proxyObj.auth.username
      ? `${encodeURIComponent(proxyObj.auth.username)}:${encodeURIComponent(proxyObj.auth.password || '')}@`
      : '';
  const proxyUrl = `${scheme}://${authPart}${proxyObj.host}:${proxyObj.port}`;
  const agent = scheme.startsWith('socks')
    ? new SocksProxyAgent(proxyUrl)
    : new HttpsProxyAgent(proxyUrl);
  return {
    httpAgent: agent,
    httpsAgent: agent,
    proxy: false
  };
}

function mergeSetCookieHeaders(cookieMap, setCookieHeaders) {
  const updatedKeys = [];
  if (!setCookieHeaders) return updatedKeys;
  const list = Array.isArray(setCookieHeaders) ? setCookieHeaders : [setCookieHeaders];

  for (const raw of list) {
    if (!raw || typeof raw !== 'string') continue;
    const firstPart = raw.split(';')[0].trim();
    const eqIdx = firstPart.indexOf('=');
    if (eqIdx <= 0) continue;
    const key = firstPart.substring(0, eqIdx).trim();
    const val = firstPart.substring(eqIdx + 1).trim();
    const lowerRaw = raw.toLowerCase();
    // Bỏ qua các lệnh xóa cookie hoặc gán rỗng '-' từ server
    if (
      !val ||
      val === '-' ||
      val === '""' ||
      val === "''" ||
      val.toLowerCase() === 'deleted' ||
      lowerRaw.includes('max-age=0') ||
      lowerRaw.includes('expires=thu, 01 jan 1970')
    ) {
      continue;
    }
    if (cookieMap.get(key) !== val) {
      updatedKeys.push(key);
    }
    cookieMap.set(key, val);
  }
  return updatedKeys;
}

/**
 * LỚP 1: Silent Cookie Auto-Refresh & Verify trực tiếp qua Shopee Video API (TIGER 10 - 36448)
 */
async function silentRefreshCookie(cookieStr, countryCode = 'vn', proxyObj = null) {
  const cookieMap = parseCookieToMap(cookieStr);
  if (cookieMap.size === 0) {
    return { success: false, cookie: cookieStr, reason: 'Cookie rỗng' };
  }

  const country = getCountry(countryCode);
  const urls = buildUrls(country.code);
  const proxyConfig = buildAxiosProxyConfig(proxyObj);
  const allUpdatedKeys = new Set();

  const callUserDetail = async (useProxy) => {
    const currentCookie = serializeCookieMap(cookieMap, country.code);
    return axios.get(urls.USER_DETAIL, {
      headers: {
        'Accept': 'application/json',
        'Accept-Encoding': 'gzip',
        'Cookie': currentCookie,
        'Host': urls.SV_HOST,
        'User-Agent': TIGER10_SPECS.appUa,
        'Connection': 'Keep-Alive'
      },
      timeout: 12000,
      validateStatus: () => true,
      ...(useProxy ? proxyConfig : {})
    });
  };

  try {
    let accRes;
    try {
      accRes = await callUserDetail(true);
    } catch (_) {
      // Nếu proxy của luồng đang lỗi kết nối, thử kiểm tra trực tiếp không qua proxy để tránh báo sai trạng thái Cookie
      accRes = await callUserDetail(false);
    }

    const keys = mergeSetCookieHeaders(cookieMap, accRes.headers?.['set-cookie']);
    keys.forEach(k => allUpdatedKeys.add(k));

    const accData = accRes.data?.data;
    const realUserId = accData?.shopee_user_id || accData?.user_id || accData?.userid || accData?.live_info?.user_id;
    const isValid = accRes.data?.code === 0 && Boolean(realUserId);

    if (isValid) {
      if (realUserId && (!cookieMap.get('SPC_U') || cookieMap.get('SPC_U') === '-')) {
        cookieMap.set('SPC_U', String(realUserId));
      }
      return {
        success: true,
        cookie: serializeCookieMap(cookieMap, country.code),
        userId: realUserId,
        username: accData.shopee_user_name || accData.video_user_name || accData.user_name || accData.username || '',
        updatedKeys: Array.from(allUpdatedKeys),
        reason: 'Cookie sống & hợp lệ (TIGER 10 - 36448)'
      };
    }

    return {
      success: false,
      cookie: serializeCookieMap(cookieMap, country.code),
      updatedKeys: Array.from(allUpdatedKeys),
      reason: `Phiên đăng nhập hết hạn (code=${accRes.data?.code ?? accRes.status})`
    };
  } catch (err) {
    return {
      success: false,
      cookie: serializeCookieMap(cookieMap, country.code),
      updatedKeys: Array.from(allUpdatedKeys),
      reason: `Lỗi kết nối khi kiểm tra Cookie: ${err.message}`
    };
  }
}

/**
 * Kiểm tra xem URL có phải server APTMBrowser (E:\1 - ShardBrowser) đang sống không
 */
async function probeAptmHealth(baseUrl, timeoutMs = 800) {
  try {
    const res = await axios.get(`${baseUrl}/api/health`, { timeout: timeoutMs });
    if (res.data && res.data.ok && res.data.app === 'APTMBrowser') {
      return true;
    }
  } catch (_) {}
  return false;
}

/**
 * Khởi động ngầm server APTMBrowser (không bật cửa sổ UI) nếu chưa chạy
 */
async function bootAptmServerIfNeeded() {
  const entry = path.join(APTM_BROWSER_DIR, 'server', 'index.mjs');
  if (!fs.existsSync(entry)) return null;

  const sysNode = 'C:\\Program Files\\nodejs\\node.exe';
  const nodeBin = fs.existsSync(sysNode) ? sysNode : process.execPath;

  try {
    console.log(`🚀 [APTMBrowser] Đang tự động khởi động server nền tại ${APTM_BROWSER_DIR}...`);
    const child = spawn(nodeBin, ['--no-warnings', entry], {
      cwd: APTM_BROWSER_DIR,
      stdio: 'ignore',
      detached: true,
      windowsHide: true
    });
    child.unref();
  } catch (err) {
    console.error('[APTMBrowser] Lỗi khởi động server nền:', err.message);
    return null;
  }

  const deadline = Date.now() + 7000;
  while (Date.now() < deadline) {
    for (const port of APTM_PORT_CANDIDATES) {
      const candidate = `http://127.0.0.1:${port}`;
      if (await probeAptmHealth(candidate, 500)) {
        _cachedAptmApiBase = candidate;
        return candidate;
      }
    }
    await new Promise(r => setTimeout(r, 350));
  }
  return null;
}

/**
 * Tự động phát hiện địa chỉ Local API của APTMBrowser (mặc định http://127.0.0.1:40325)
 */
async function resolveAptmApiBase(options = {}) {
  const { autoBoot = false } = options;

  if (APTM_BROWSER_API_ENV) {
    if (await probeAptmHealth(APTM_BROWSER_API_ENV, 1200)) {
      _cachedAptmApiBase = APTM_BROWSER_API_ENV;
      return APTM_BROWSER_API_ENV;
    }
  }

  if (_cachedAptmApiBase && await probeAptmHealth(_cachedAptmApiBase, 600)) {
    return _cachedAptmApiBase;
  }

  for (const port of APTM_PORT_CANDIDATES) {
    const candidate = `http://127.0.0.1:${port}`;
    if (await probeAptmHealth(candidate, 500)) {
      _cachedAptmApiBase = candidate;
      try {
        const bootRes = await axios.get(`${candidate}/api/settings`, { timeout: 1500 });
        if (bootRes.data?.settings?.dataRoot) {
          _cachedAptmDataRoot = bootRes.data.settings.dataRoot;
        }
      } catch (_) {}
      return candidate;
    }
  }

  if (autoBoot) {
    return bootAptmServerIfNeeded();
  }
  return null;
}

/**
 * Đọc danh sách tất cả Profiles từ APTMBrowser Local API (http://127.0.0.1:40325/api/profiles)
 */
async function listAptmProfiles(options = {}) {
  try {
    const apiBase = await resolveAptmApiBase(options);
    if (!apiBase) return [];
    const res = await axios.get(`${apiBase}/api/profiles`, { timeout: 8000 });
    if (res.data && Array.isArray(res.data.profiles)) {
      return res.data.profiles;
    }
  } catch (_) {}
  return [];
}

/**
 * Trích xuất địa chỉ debuggingAddress (127.0.0.1:<port>) từ cdpUrl / cdpPort / DevToolsActivePort
 */
function parseDebuggingAddress(cdpUrl, cdpPort = null, profileId = null) {
  if (cdpPort && Number.isFinite(Number(cdpPort)) && Number(cdpPort) > 0) {
    return `127.0.0.1:${Number(cdpPort)}`;
  }
  if (cdpUrl && typeof cdpUrl === 'string') {
    const m = cdpUrl.match(/127\.0\.0\.1:(\d+)|localhost:(\d+)/i);
    if (m) {
      const port = m[1] || m[2];
      return `127.0.0.1:${port}`;
    }
  }
  if (profileId) {
    try {
      const marker = path.join(_cachedAptmDataRoot, 'user-data', String(profileId), 'DevToolsActivePort');
      if (fs.existsSync(marker)) {
        const firstLine = fs.readFileSync(marker, 'utf8').split(/\r?\n/)[0].trim();
        const port = parseInt(firstLine, 10);
        if (!Number.isNaN(port) && port > 0) {
          return `127.0.0.1:${port}`;
        }
      }
    } catch (_) {}
  }
  return null;
}

/**
 * Lấy danh sách các Profile APTMBrowser đang mở (từ GET /api/running)
 */
async function getRunningAptmSessions(options = {}) {
  try {
    const apiBase = await resolveAptmApiBase(options);
    if (!apiBase) return [];
    const res = await axios.get(`${apiBase}/api/running`, { timeout: 4000 });
    const list = Array.isArray(res.data?.running) ? res.data.running : [];
    return list.map(s => {
      const address = parseDebuggingAddress(s.cdpUrl, s.cdpPort, s.id);
      return {
        id: String(s.id),
        profileId: String(s.id),
        pid: s.pid || null,
        startedAt: s.startedAt || null,
        cdpUrl: s.cdpUrl || null,
        address
      };
    });
  } catch (_) {
    return [];
  }
}

/**
 * Gọi API khởi động 1 Profile trên APTMBrowser kèm CDP (tự động giải nén Zstd nếu profile đang nén)
 */
async function startAptmProfile(profileId, { cdp = true, headless = false, startUrl = '' } = {}) {
  const apiBase = await resolveAptmApiBase({ autoBoot: true });
  if (!apiBase) {
    throw new Error(`Không kết nối được APTMBrowser (${APTM_BROWSER_DIR}). Hãy mở APTMBrowser.exe rồi thử lại!`);
  }
  const res = await axios.post(
    `${apiBase}/api/profiles/${encodeURIComponent(String(profileId))}/start`,
    { cdp, headless, startUrl },
    { timeout: 45000 }
  );
  const data = res.data || {};
  const debuggingAddress = parseDebuggingAddress(data.cdpUrl, data.cdpPort, profileId);
  return {
    ...data,
    debuggingAddress
  };
}

/**
 * Gọi API đóng 1 Profile trên APTMBrowser (tự động prune cache / cold-pack theo cấu hình APTMBrowser)
 */
async function stopAptmProfile(profileId) {
  try {
    const apiBase = await resolveAptmApiBase();
    if (!apiBase) return false;
    await axios.post(
      `${apiBase}/api/profiles/${encodeURIComponent(String(profileId))}/stop`,
      {},
      { timeout: 10000 }
    );
    return true;
  } catch (_) {
    return false;
  }
}

/**
 * Ghép danh sách cookie objects [{domain, name, value}] thành Map ưu tiên domain chính (shopee.<tld> / .shopee.<tld>)
 */
function buildCookieMapFromCookieObjects(cookieObjs, targetDomain, baseCookieMap = null) {
  const map = baseCookieMap ? new Map(baseCookieMap) : new Map();
  const cleanTarget = (targetDomain || '').replace(/^\./, '').toLowerCase();

  // Phân loại: cookies của subdomain (seller., affiliate.) nạp trước, cookies của root domain (.shopee.ph, shopee.ph) nạp sau để ưu tiên
  const subDomainCookies = [];
  const rootDomainCookies = [];

  for (const c of cookieObjs || []) {
    if (!c || !c.name || !c.value) continue;
    const d = (c.domain || '').replace(/^\./, '').toLowerCase();
    if (!cleanTarget || d === cleanTarget) {
      rootDomainCookies.push(c);
    } else if (d.endsWith('.' + cleanTarget)) {
      subDomainCookies.push(c);
    }
  }

  for (const c of subDomainCookies) {
    if (!map.has(c.name) && c.value !== '-') {
      map.set(c.name, c.value);
    }
  }
  for (const c of rootDomainCookies) {
    if (c.value === '-' && map.get(c.name) && map.get(c.name) !== '-') {
      continue;
    }
    map.set(c.name, c.value);
  }
  return map;
}

/**
 * Fallback đọc cookies qua page target (Network.getAllCookies) nếu browser-level Storage.getCookies trả về rỗng
 */
async function getCookiesViaPageCDP(debuggingAddress) {
  try {
    const listRes = await axios.get(`http://${debuggingAddress}/json/list`, { timeout: 3500 });
    const pages = (listRes.data || []).filter(t => t.type === 'page' && t.webSocketDebuggerUrl);
    if (pages.length === 0) return [];

    const WS = getWebSocketConstructor();
    if (!WS) return [];

    return await new Promise((resolve) => {
      let settled = false;
      const finish = (val) => {
        if (settled) return;
        settled = true;
        try { ws.close(); } catch (_) {}
        resolve(val);
      };
      const timer = setTimeout(() => finish([]), 5000);
      const ws = new WS(pages[0].webSocketDebuggerUrl);
      ws.onerror = () => { clearTimeout(timer); finish([]); };
      ws.onopen = () => {
        ws.send(JSON.stringify({ id: 1, method: 'Network.getAllCookies' }));
      };
      ws.onmessage = (event) => {
        try {
          const msg = JSON.parse(typeof event.data === 'string' ? event.data : event.data.toString());
          if (msg.id === 1) {
            clearTimeout(timer);
            finish(Array.isArray(msg.result?.cookies) ? msg.result.cookies : []);
          }
        } catch (_) {}
      };
    });
  } catch (_) {
    return [];
  }
}

/**
 * Lấy toàn bộ Cookies thông qua Chrome DevTools Protocol (Storage.getCookies + fallback Network.getAllCookies)
 */
async function getCookiesViaCDP(debuggingAddress, options = {}) {
  const { navigateDomain = null, waitMs = 4500 } = options;
  if (!debuggingAddress) return [];
  try {
    const verRes = await axios.get(`http://${debuggingAddress}/json/version`, { timeout: 4000 });
    const wsUrl = verRes.data?.webSocketDebuggerUrl;
    if (!wsUrl) return [];

    const WS = getWebSocketConstructor();
    if (!WS) return [];

    const cookies = await new Promise((resolve) => {
      let settled = false;
      const finish = (val) => {
        if (settled) return;
        settled = true;
        try { ws.close(); } catch (_) {}
        resolve(val);
      };

      const timer = setTimeout(() => finish([]), (navigateDomain ? waitMs : 0) + 8000);
      const ws = new WS(wsUrl);

      ws.onerror = () => {
        clearTimeout(timer);
        finish([]);
      };

      ws.onopen = () => {
        if (navigateDomain) {
          // Mở tab Shopee để trình duyệt tự làm mới SPC_ST nếu cần
          ws.send(JSON.stringify({
            id: 10,
            method: 'Target.createTarget',
            params: { url: `https://${navigateDomain}/?is_from_login=true` }
          }));
          setTimeout(() => {
            ws.send(JSON.stringify({ id: 1, method: 'Storage.getCookies' }));
          }, waitMs);
        } else {
          ws.send(JSON.stringify({ id: 1, method: 'Storage.getCookies' }));
        }
      };

      ws.onmessage = (event) => {
        try {
          const msg = JSON.parse(typeof event.data === 'string' ? event.data : event.data.toString());
          if (msg.id === 1) {
            clearTimeout(timer);
            finish(Array.isArray(msg.result?.cookies) ? msg.result.cookies : []);
          }
        } catch (_) {}
      };
    });

    if (cookies.length > 0) return cookies;
    return await getCookiesViaPageCDP(debuggingAddress);
  } catch (_) {
    return [];
  }
}

function normalizeProfileName(str = '') {
  return String(str || '').trim().toLowerCase();
}

function compactProfileName(str = '') {
  return normalizeProfileName(str).replace(/[_\-\s]+/g, '');
}

/**
 * Tách tiền tố quốc gia khỏi username (VD: MYPH4060 -> PH4060, 4060; ID2106 -> 2106; PH_3002 -> 3002; TH99 -> 99)
 */
function stripCountryPrefixCandidates(rawName = '', countryCode = '') {
  const raw = String(rawName || '').trim();
  if (!raw) return [];
  const cc = normalizeProfileName(countryCode);
  const prefixes = [];
  if (cc && /^[a-z]{2}$/.test(cc)) prefixes.push(cc);
  for (const code of ['my', 'ph', 'vn', 'id', 'th', 'sg', 'tw', 'br', 'mx', 'co', 'cl']) {
    if (!prefixes.includes(code)) prefixes.push(code);
  }
  const results = [];
  const seen = new Set([compactProfileName(raw)]);
  const queue = [{ text: raw, depth: 0 }];

  while (queue.length > 0) {
    const { text, depth } = queue.shift();
    if (depth >= 3) continue;
    for (const p of prefixes) {
      const patterns = [
        // Tiền tố + dãy số cuối (VD: ID2106 -> 2106, PH_3002 -> 3002, TH99 -> 99)
        new RegExp(`^${p}[_\\-\\s]*(\\d+)$`, 'i'),
        // Tiền tố + dấu phân cách + phần còn lại
        new RegExp(`^${p}[_\\-\\s]+([a-z0-9][a-z0-9_\\-\\s]+)$`, 'i'),
        // Tiền tố ghép tiền tố / tên (VD: MYPH4060 -> PH4060 -> 4060)
        new RegExp(`^${p}([a-z][a-z0-9_\\-\\s]{2,})$`, 'i'),
      ];
      for (const re of patterns) {
        const m = text.match(re);
        if (!m || !m[1]) continue;
        const cand = m[1].trim();
        const key = compactProfileName(cand);
        if (!key || seen.has(key)) continue;
        seen.add(key);
        results.push(cand);
        queue.push({ text: cand, depth: depth + 1 });
      }
    }
  }
  return results;
}

/**
 * Tự động làm giàu (enrich) cookie từ APTMBrowser (CDP của các profile đang mở) nếu extension gửi lên thiếu HttpOnly cookies (SPC_ST, SPC_F, SPC_U)
 */
async function enrichCookieFromAptmBrowser(partialCookieStr, countryCode = 'vn', hintUsername = '') {
  const baseMap = parseCookieToMap(partialCookieStr);
  const ids = extractCookieIdentifiers(baseMap);
  const targetDomain = getShopeeDomainByCountry(countryCode);
  const hintNorm = normalizeProfileName(hintUsername);
  const hintCompact = compactProfileName(hintUsername);
  const hintStrippedCompacts = stripCountryPrefixCandidates(hintUsername, countryCode).map(compactProfileName);

  let matchedProfileId = null;
  let matchedProfileName = '';
  let cdpCookies = [];

  const runningSessions = await getRunningAptmSessions();
  const cdpSessions = runningSessions.filter(s => Boolean(s.address));
  if (cdpSessions.length > 0) {
    const profiles = await listAptmProfiles();
    const profileById = new Map(profiles.map(p => [String(p.id), p]));

    for (const rb of cdpSessions) {
      const pInfo = profileById.get(String(rb.profileId));
      const allCookies = await getCookiesViaCDP(rb.address);
      const domainCookies = allCookies.filter(c => {
        const d = (c.domain || '').replace(/^\./, '').toLowerCase();
        return d === targetDomain || d.endsWith('.' + targetDomain);
      });
      if (domainCookies.length === 0) continue;

      const candidateMap = buildCookieMapFromCookieObjects(domainCookies, targetDomain);
      const pNorm = pInfo ? normalizeProfileName(pInfo.name) : '';
      const pCompact = pInfo ? compactProfileName(pInfo.name) : '';
      const isMatch =
        (hintNorm && (pNorm === hintNorm || (hintCompact && pCompact === hintCompact) || (pCompact && hintStrippedCompacts.includes(pCompact)))) ||
        (ids.csrftoken && candidateMap.get('csrftoken') === ids.csrftoken) ||
        (ids.spc_f && candidateMap.get('SPC_F') === ids.spc_f) ||
        (ids.spc_u && candidateMap.get('SPC_U') === ids.spc_u) ||
        cdpSessions.length === 1;

      if (isMatch) {
        matchedProfileId = rb.profileId;
        matchedProfileName = pInfo ? String(pInfo.name || '').trim() : '';
        cdpCookies = domainCookies;
        break;
      }
    }
  }

  if (cdpCookies.length > 0) {
    const mergedMap = buildCookieMapFromCookieObjects(cdpCookies, targetDomain, baseMap);
    return {
      cookie: serializeCookieMap(mergedMap, countryCode),
      profileId: matchedProfileId,
      profileName: matchedProfileName,
      source: 'aptmbrowser-cdp'
    };
  }

  return {
    cookie: serializeCookieMap(baseMap, countryCode),
    profileId: null,
    profileName: '',
    source: 'extension'
  };
}

/**
 * Tìm tất cả các luồng kèm thông tin định danh Cookie (SPC_U, SPC_F, username)
 */
function getAllThreadsWithUsers() {
  return new Promise((resolve, reject) => {
    db.all(
      `SELECT threads.*, users.cookie, users.username, users.proxy AS user_proxy
       FROM threads
       INNER JOIN users ON threads.user_id = users.id
       ORDER BY threads.id DESC`,
      [],
      (err, rows) => (err ? reject(err) : resolve(rows || []))
    );
  });
}

/**
 * Cập nhật Cookie mới cho User + Xóa lỗi luồng + Cho chạy lại luồng ngay
 */
async function applyRecoveredCookieToThread(thread, newCookie, autoStart = true) {
  const nowSec = Math.floor(Date.now() / 1000);
  await new Promise((res, rej) => {
    db.run(
      'UPDATE users SET cookie = ? WHERE id = ?',
      [newCookie, thread.user_id],
      (err) => (err ? rej(err) : res())
    );
  });

  if (autoStart) {
    // Nếu user có các video failed và không còn pending, tự động chuyển failed -> pending để chạy tiếp
    await new Promise((res) => {
      db.get(
        "SELECT COUNT(*) AS cnt FROM video_tasks WHERE user_id = ? AND status = 'pending'",
        [thread.user_id],
        (err, row) => {
          if (!err && (!row || row.cnt === 0)) {
            db.run(
              "UPDATE video_tasks SET status = 'pending', error = NULL WHERE user_id = ? AND status = 'failed'",
              [thread.user_id],
              () => res()
            );
          } else {
            res();
          }
        }
      );
    });

    await new Promise((res, rej) => {
      db.run(
        "UPDATE threads SET error = NULL, status = 'inprogress', next_run_at = ? WHERE id = ?",
        [nowSec + 2, thread.id],
        (err) => (err ? rej(err) : res())
      );
    });
  } else {
    await new Promise((res, rej) => {
      db.run(
        'UPDATE threads SET error = NULL WHERE id = ?',
        [thread.id],
        (err) => (err ? rej(err) : res())
      );
    });
  }
}

/**
 * LỚP 2: Đồng bộ Cookie từ Chrome Extension (cookie_shopee) về Tool MLS
 */
async function syncCookieFromExtension({ cookie, domain, country, threadId, username, autoStart = true }) {
  let detectedCountry = (country || '').toLowerCase();
  if (!detectedCountry && domain) {
    const d = domain.toLowerCase();
    if (d.includes('shopee.ph')) detectedCountry = 'ph';
    else if (d.includes('shopee.co.id')) detectedCountry = 'id';
    else if (d.includes('shopee.co.th')) detectedCountry = 'th';
    else if (d.includes('shopee.com.my')) detectedCountry = 'my';
    else if (d.includes('shopee.sg')) detectedCountry = 'sg';
    else if (d.includes('shopee.com.br')) detectedCountry = 'br';
    else if (d.includes('shopee.tw')) detectedCountry = 'tw';
    else detectedCountry = 'vn';
  }
  if (!detectedCountry) detectedCountry = 'vn';

  // Tự động làm giàu cookie từ APTMBrowser CDP nếu extension bị trình duyệt ẩn HttpOnly cookies
  const enriched = await enrichCookieFromAptmBrowser(cookie, detectedCountry, username);
  const fullCookieStr = enriched.cookie;
  const ids = extractCookieIdentifiers(fullCookieStr);
  const effectiveUsername = (username || enriched.profileName || '').trim();

  const threads = await getAllThreadsWithUsers();
  let matchedThread = null;
  let matchBy = '';

  // 1. Khớp theo threadId chỉ định trực tiếp
  if (threadId) {
    matchedThread = threads.find(t => Number(t.id) === Number(threadId));
    if (matchedThread) matchBy = 'threadId';
  }

  // 2. Khớp theo SPC_U (Shopee User ID - chính xác tuyệt đối 100%)
  if (!matchedThread && ids.spc_u) {
    matchedThread = threads.find(t => {
      const tIds = extractCookieIdentifiers(t.cookie);
      return tIds.spc_u && tIds.spc_u === ids.spc_u;
    });
    if (matchedThread) matchBy = `SPC_U (${ids.spc_u})`;
  }

  // 3. Khớp theo SPC_F (Device Fingerprint ID)
  if (!matchedThread && ids.spc_f) {
    matchedThread = threads.find(t => {
      const tIds = extractCookieIdentifiers(t.cookie);
      return tIds.spc_f && tIds.spc_f === ids.spc_f;
    });
    if (matchedThread) matchBy = `SPC_F`;
  }

  // 4. Khớp theo Username / Tên Profile APTMBrowser (VD: PH3009, PH_1230, ID2106 <-> 2106, MYPH4060 <-> PH4060/4060)
  if (!matchedThread && effectiveUsername) {
    const effNorm = normalizeProfileName(effectiveUsername);
    const effCompact = compactProfileName(effectiveUsername);
    const effStrippedCompacts = stripCountryPrefixCandidates(effectiveUsername, detectedCountry).map(compactProfileName);
    const prefixedCompact = detectedCountry && effCompact ? `${detectedCountry}${effCompact}` : '';
    const sameCountryThreads = threads.filter(t => normalizeProfileName(t.country || 'vn') === detectedCountry);
    const matchesThreadUsername = (t) => {
      const tNorm = normalizeProfileName(t.username);
      const tComp = compactProfileName(t.username);
      const tStripped = stripCountryPrefixCandidates(t.username, t.country).map(compactProfileName);
      return (
        tNorm === effNorm ||
        (effCompact && tComp === effCompact) ||
        (prefixedCompact && tComp === prefixedCompact) ||
        (effCompact && tStripped.includes(effCompact)) ||
        (effStrippedCompacts.length > 0 && effStrippedCompacts.includes(tComp))
      );
    };
    matchedThread = sameCountryThreads.find(matchesThreadUsername);
    if (!matchedThread) {
      matchedThread = threads.find(
        t => normalizeProfileName(t.username) === effNorm || (effCompact && compactProfileName(t.username) === effCompact)
      );
    }
    if (!matchedThread) {
      matchedThread = threads.find(matchesThreadUsername);
    }
    if (matchedThread) matchBy = `Username (${effectiveUsername})`;
  }

  if (matchedThread) {
    const finalCookie = serializeCookieMap(parseCookieToMap(fullCookieStr), matchedThread.country || detectedCountry);
    await applyRecoveredCookieToThread(matchedThread, finalCookie, autoStart);
    console.log(`✅ [Cookie-Sync] Đã đồng bộ Cookie (${ids.keyCount} keys, nguồn: ${enriched.source}) cho luồng #${matchedThread.id} (${matchedThread.username}) qua ${matchBy}`);
    return {
      success: true,
      cookie: finalCookie,
      keyCount: ids.keyCount,
      hasSpcSt: ids.hasSpcSt,
      source: enriched.source,
      matchBy,
      matchedThread: {
        id: matchedThread.id,
        user_id: matchedThread.user_id,
        username: matchedThread.username,
        country: matchedThread.country,
        status: autoStart ? 'inprogress' : matchedThread.status
      }
    };
  }

  // Ngay cả khi chưa khớp luồng nào trong DB, vẫn trả về chuỗi Cookie đầy đủ cho Popup hiển thị!
  return {
    success: false,
    cookie: fullCookieStr,
    keyCount: ids.keyCount,
    hasSpcSt: ids.hasSpcSt,
    source: enriched.source,
    profileName: effectiveUsername,
    error: 'Đã lấy đủ Cookie nhưng chưa tìm thấy luồng khớp tự động. Hãy chọn luồng trong danh sách bên dưới.'
  };
}

/**
 * Tìm Profile APTMBrowser tương ứng với một Luồng / Tài khoản
 * Ưu tiên: tên chính xác -> tên chuẩn hóa (bỏ _/-/khoảng trắng) -> ghép mã quốc gia + số (VD: ph + 101 -> PH101 / PH_101) -> khớp CDP đang mở theo SPC_U/SPC_F -> khớp gần đúng an toàn
 */
async function findAptmProfileForThread(thread, profilesList = null) {
  const profiles = profilesList || (await listAptmProfiles({ autoBoot: true }));
  if (!profiles || profiles.length === 0) return null;

  const rawUser = String(thread.username || '').trim();
  const userNorm = normalizeProfileName(rawUser);
  const userCompact = compactProfileName(rawUser);
  const countryCode = normalizeProfileName(thread.country || 'vn');
  const threadIds = extractCookieIdentifiers(thread.cookie);
  const targetDomain = getShopeeDomainByCountry(countryCode);

  // 1. Khớp chính xác theo tên Profile === Username (VD: PH3001 === PH3001)
  if (userNorm) {
    const exactMatch = profiles.find(p => normalizeProfileName(p.name) === userNorm);
    if (exactMatch) return exactMatch;
  }

  // 2. Khớp chuẩn hóa bỏ gạch dưới / khoảng trắng (VD: PH1230 === PH_1230)
  if (userCompact) {
    const compactMatch = profiles.find(p => compactProfileName(p.name) === userCompact);
    if (compactMatch) return compactMatch;
  }

  // 2b. Tách tiền tố quốc gia (VD: ID2106 -> 2106, PH3002 -> 3002, MYPH540 -> PH540 / 540, IDPH101 -> PH101 / 101)
  const strippedCandidates = stripCountryPrefixCandidates(rawUser, countryCode);
  for (const cand of strippedCandidates) {
    const candNorm = normalizeProfileName(cand);
    const exactStripped = profiles.find(p => normalizeProfileName(p.name) === candNorm);
    if (exactStripped) return exactStripped;
    const candCompact = compactProfileName(cand);
    const compactStripped = profiles.find(p => compactProfileName(p.name) === candCompact);
    if (compactStripped) return compactStripped;
  }

  // 2c. Fallback dãy số cuối nếu username dạng TIỀN_TỐ_HOA + SỐ (VD: ID2106, KH2106, SP_2106 -> profile "2106")
  const trailingDigitsMatch = rawUser.match(/^[A-Z]{2,4}[_\-\s]*(\d{2,})$/);
  if (trailingDigitsMatch && trailingDigitsMatch[1]) {
    const digits = trailingDigitsMatch[1];
    const digitMatch = profiles.find(p => compactProfileName(p.name) === digits);
    if (digitMatch) return digitMatch;
  }

  // 3. Nếu username dạng số (VD: 101, 2001) -> thử khớp tiền tố quốc gia (VD: PH101, PH_101)
  if (userCompact && /^\d+$/.test(userCompact) && countryCode) {
    const prefixedCompact = `${countryCode}${userCompact}`;
    const prefixedMatch = profiles.find(p => compactProfileName(p.name) === prefixedCompact);
    if (prefixedMatch) return prefixedMatch;
  }

  // 4. Kiểm tra các Profile APTMBrowser đang mở có CDP xem profile nào chứa đúng SPC_U / SPC_F
  if (threadIds.spc_u || threadIds.spc_f) {
    const running = await getRunningAptmSessions();
    const profileById = new Map(profiles.map(p => [String(p.id), p]));
    for (const rb of running) {
      if (!rb.address) continue;
      const cdpCookies = await getCookiesViaCDP(rb.address);
      const domainCookies = cdpCookies.filter(c => {
        const d = (c.domain || '').replace(/^\./, '').toLowerCase();
        return d === targetDomain || d.endsWith('.' + targetDomain);
      });
      if (domainCookies.length === 0) continue;
      const cMap = buildCookieMapFromCookieObjects(domainCookies, targetDomain);
      if (
        (threadIds.spc_u && cMap.get('SPC_U') === threadIds.spc_u) ||
        (threadIds.spc_f && cMap.get('SPC_F') === threadIds.spc_f)
      ) {
        const matched = profileById.get(String(rb.profileId));
        if (matched) return matched;
      }
    }
  }

  // 5. Khớp gần đúng an toàn (chỉ cho username dạng chữ >= 4 ký tự, tránh số ngắn như "101" khớp nhầm "PH_1101")
  if (userNorm && userNorm.length >= 4 && !/^\d+$/.test(userNorm)) {
    const partialMatch = profiles.find(p => normalizeProfileName(p.name).includes(userNorm));
    if (partialMatch) return partialMatch;
  }

  return null;
}

// Hàng đợi tuần tự cho việc bật trình duyệt APTMBrowser (tránh bật 20 Chrome cùng lúc gây tràn RAM)
let _aptmBrowserQueue = Promise.resolve();
function enqueueAptmBrowserTask(taskFn) {
  const next = _aptmBrowserQueue.then(() => taskFn()).catch((err) => ({
    success: false,
    error: err?.message || 'Lỗi hàng đợi APTMBrowser'
  }));
  _aptmBrowserQueue = next.then(() => {}, () => {});
  return next;
}

const _activeInteractiveWatchers = new Map();

/**
 * Điều hướng tab trống (chrome://newtab/) của trình duyệt vừa mở tới trang Shopee để người dùng thao tác ngay
 */
async function navigateBlankTabToShopee(debuggingAddress, targetDomain) {
  if (!debuggingAddress) return;
  try {
    const listRes = await axios.get(`http://${debuggingAddress}/json/list`, { timeout: 3000 });
    const pages = (listRes.data || []).filter(t => t.type === 'page');
    const hasShopeeTab = pages.some(t => String(t.url || '').includes(targetDomain));
    if (hasShopeeTab) return;

    const blankTab = pages.find(t => !t.url || t.url.startsWith('chrome://') || t.url === 'about:blank') || pages[0];
    if (!blankTab || !blankTab.webSocketDebuggerUrl) return;

    const WS = getWebSocketConstructor();
    if (!WS) return;

    await new Promise((resolve) => {
      const ws = new WS(blankTab.webSocketDebuggerUrl);
      const timer = setTimeout(() => {
        try { ws.close(); } catch (_) {}
        resolve();
      }, 3000);
      ws.onopen = () => {
        ws.send(JSON.stringify({
          id: 1,
          method: 'Page.navigate',
          params: { url: `https://${targetDomain}` }
        }));
        setTimeout(() => {
          clearTimeout(timer);
          try { ws.close(); } catch (_) {}
          resolve();
        }, 400);
      };
      ws.onerror = () => {
        clearTimeout(timer);
        resolve();
      };
    });
  } catch (_) {}
}

/**
 * Theo dõi ngầm trình duyệt APTMBrowser đang mở cho người dùng tương tác bằng tay:
 * - Cứ mỗi 2.5s đọc tĩnh CDP Storage.getCookies để lưu bản Cookie hợp lệ mới nhất vào bộ nhớ tạm.
 * - Ngay khi người dùng đóng cửa sổ trình duyệt APTMBrowser, tự động lưu Cookie mới nhất vào DB và cho chạy lại luồng!
 */
function startInteractiveAptmWatcher({ profile, debuggingAddress, targetDomain, countryCode, thread, userId, username, autoStart = true }) {
  const profId = String(profile.id);
  if (_activeInteractiveWatchers.has(profId)) {
    clearInterval(_activeInteractiveWatchers.get(profId).timer);
    _activeInteractiveWatchers.delete(profId);
  }

  const state = {
    latestCookie: null,
    busy: false,
    timer: null
  };

  state.timer = setInterval(async () => {
    if (state.busy) return;
    state.busy = true;
    try {
      await axios.get(`http://${debuggingAddress}/json/version`, { timeout: 1500 });
      // Trình duyệt vẫn đang mở -> đọc tĩnh Cookies qua CDP
      const cdpCookies = await getCookiesViaCDP(debuggingAddress);
      const domainCookies = cdpCookies.filter(c => {
        const d = (c.domain || '').replace(/^\./, '').toLowerCase();
        return d === targetDomain || d.endsWith('.' + targetDomain);
      });
      if (domainCookies.length > 0) {
        const mergedMap = buildCookieMapFromCookieObjects(domainCookies, targetDomain);
        if (mergedMap.get('SPC_ST') && mergedMap.get('SPC_U') && mergedMap.get('SPC_U') !== '-') {
          state.latestCookie = serializeCookieMap(mergedMap, countryCode);
        }
      }
    } catch (_) {
      // Trình duyệt đã được người dùng đóng lại -> tự động lưu Cookie mới nhất thu được
      clearInterval(state.timer);
      _activeInteractiveWatchers.delete(profId);
      if (state.latestCookie) {
        try {
          if (thread && thread.id) {
            await applyRecoveredCookieToThread(thread, state.latestCookie, autoStart);
          } else if (userId) {
            await new Promise((res, rej) =>
              db.run('UPDATE users SET cookie = ? WHERE id = ?', [state.latestCookie, userId], err => (err ? rej(err) : res()))
            );
          }
          console.log(`✅ [APTMBrowser Interactive] Người dùng đã đóng profile ${profile.name} (${profile.id}) -> Tự động lưu Cookie mới cho ${username}!`);
        } catch (saveErr) {
          console.error('[APTMBrowser Interactive] Lỗi lưu Cookie khi đóng trình duyệt:', saveErr.message);
        }
      }
    } finally {
      state.busy = false;
    }
  }, 2500);

  _activeInteractiveWatchers.set(profId, state);
}

/**
 * Chế độ tương tác bằng tay khi bấm nút "🔑" (Chìa khóa):
 * - Bấm lần 1 (khi trình duyệt chưa mở): Bật đúng APTMBrowser Profile lên màn hình, mở trang Shopee và giữ nguyên để người dùng thao tác bằng tay.
 * - Bấm lần 2 (khi trình duyệt đang mở): Lấy Cookie mới nhất từ trình duyệt, lưu vào DB, đóng trình duyệt và cho chạy lại luồng.
 */
async function openOrHarvestAptmInteractive({ profile, targetDomain, countryCode, thread = null, userId = null, username = '', autoStart = true }) {
  const profId = String(profile.id);
  const runningBefore = await getRunningAptmSessions({ autoBoot: true });
  const alreadyOpen = runningBefore.find(b => String(b.profileId) === profId);

  // TRƯỜNG HỢP 1: Profile chưa mở -> Bật APTMBrowser Profile lên để người dùng thao tác bằng tay
  if (!alreadyOpen) {
    try {
      // Tạm dừng luồng trong lúc người dùng đang thao tác trên trình duyệt để tránh xung đột request
      if (thread && thread.id) {
        await new Promise((res) =>
          db.run("UPDATE threads SET status = 'paused' WHERE id = ?", [thread.id], () => res())
        );
      }

      console.log(`🖐️ [APTMBrowser Interactive] Đang bật profile ${profile.name} (${profile.id}) cho người dùng thao tác bằng tay...`);
      const started = await startAptmProfile(profile.id, {
        cdp: true,
        headless: false,
        startUrl: `https://${targetDomain}`
      });
      const debuggingAddress = started.debuggingAddress;

      if (!debuggingAddress) {
        return {
          success: false,
          threadId: thread ? thread.id : null,
          userId,
          username,
          error: `Không lấy được cổng CDP của Profile APTMBrowser ${profile.name} (${profile.id})`
        };
      }

      await navigateBlankTabToShopee(debuggingAddress, targetDomain);
      startInteractiveAptmWatcher({
        profile,
        debuggingAddress,
        targetDomain,
        countryCode,
        thread,
        userId: userId || (thread ? thread.user_id : null),
        username,
        autoStart
      });

      return {
        success: true,
        openedOnly: true,
        layer: '3B-Interactive',
        method: `APTMBrowser Interactive (${profile.name} - ${profile.id})`,
        profileId: profile.id,
        profileName: profile.name,
        threadId: thread ? thread.id : null,
        userId: userId || (thread ? thread.user_id : null),
        username,
        message: `Đã bật Profile APTMBrowser ${profile.name}! Hãy thao tác bằng tay trên trình duyệt, sau đó bấm lại nút 🔑 (hoặc đóng trình duyệt) để lưu Cookie.`
      };
    } catch (err) {
      return {
        success: false,
        threadId: thread ? thread.id : null,
        userId,
        username,
        error: `Lỗi bật APTMBrowser ${profile.name}: ${err.message}`
      };
    }
  }

  // TRƯỜNG HỢP 2: Profile đang mở sẵn -> Người dùng bấm 🔑 lần 2 sau khi thao tác xong -> Thu hoạch Cookie & đóng trình duyệt
  if (!alreadyOpen.address) {
    return {
      success: false,
      threadId: thread ? thread.id : null,
      userId,
      username,
      error: `Profile APTMBrowser ${profile.name} đang được mở thủ công (không có cổng CDP). Hãy đóng cửa sổ profile đó trên APTMBrowser rồi bấm lại 🔑!`
    };
  }

  if (_activeInteractiveWatchers.has(profId)) {
    clearInterval(_activeInteractiveWatchers.get(profId).timer);
    _activeInteractiveWatchers.delete(profId);
  }

  try {
    const cdpCookies = await getCookiesViaCDP(alreadyOpen.address);
    const domainCookies = cdpCookies.filter(c => {
      const d = (c.domain || '').replace(/^\./, '').toLowerCase();
      return d === targetDomain || d.endsWith('.' + targetDomain);
    });
    const mergedMap = buildCookieMapFromCookieObjects(domainCookies, targetDomain);
    const finalCookie = serializeCookieMap(mergedMap, countryCode);
    const finalIds = extractCookieIdentifiers(finalCookie);

    if (!finalIds.spc_u || (!finalIds.hasSpcSt && !finalIds.hasSpcEc)) {
      return {
        success: false,
        threadId: thread ? thread.id : null,
        userId,
        username,
        error: `Trình duyệt APTMBrowser ${profile.name} chưa đăng nhập Shopee (SPC_U=-). Hãy đăng nhập trên trình duyệt đang mở rồi bấm lại 🔑!`
      };
    }

    if (thread && thread.id) {
      await applyRecoveredCookieToThread(thread, finalCookie, autoStart);
    } else if (userId) {
      await new Promise((res, rej) =>
        db.run('UPDATE users SET cookie = ? WHERE id = ?', [finalCookie, userId], err => (err ? rej(err) : res()))
      );
    }

    await stopAptmProfile(profile.id);

    return {
      success: true,
      openedOnly: false,
      layer: '3B-Interactive',
      method: `APTMBrowser (${profile.name})`,
      profileId: profile.id,
      profileName: profile.name,
      threadId: thread ? thread.id : null,
      userId: userId || (thread ? thread.user_id : null),
      username,
      keyCount: finalIds.keyCount,
      cookie: finalCookie,
      message: `[${username}] Đã lưu Cookie mới (${finalIds.keyCount} keys) từ APTMBrowser ${profile.name} & tự chạy lại!`
    };
  } catch (err) {
    return {
      success: false,
      threadId: thread ? thread.id : null,
      userId,
      username,
      error: `Lỗi đọc Cookie từ APTMBrowser ${profile.name}: ${err.message}`
    };
  }
}

/**
 * Helper chung cho Lớp 3B: mở profile APTMBrowser qua Local API (có CDP), lấy cookie Shopee và tự đóng profile nếu do Tool mở
 */
async function harvestCookieFromAptmBrowserAuto({ profile, targetDomain, countryCode, thread = null, userId = null, username = '', autoStart = true }) {
  return enqueueAptmBrowserTask(async () => {
    const runningBefore = await getRunningAptmSessions({ autoBoot: true });
    const alreadyOpen = runningBefore.find(b => String(b.profileId) === String(profile.id));
    let debuggingAddress = alreadyOpen ? alreadyOpen.address : null;
    let startedByUs = false;

    try {
      if (alreadyOpen && !debuggingAddress) {
        return {
          success: false,
          threadId: thread ? thread.id : null,
          userId,
          username,
          error: `Profile APTMBrowser ${profile.name} đang mở thủ công không có cổng CDP — hãy đóng profile đó rồi thử lại!`
        };
      }

      if (!debuggingAddress) {
        console.log(`🚀 [Lớp 3B - APTMBrowser API] Đang mở profile ${profile.name} (${profile.id}) để lấy lại Cookie...`);
        const started = await startAptmProfile(profile.id, {
          cdp: true,
          headless: false
        });
        debuggingAddress = started.debuggingAddress;
        startedByUs = !started.alreadyRunning;
      }

      if (!debuggingAddress) {
        return {
          success: false,
          threadId: thread ? thread.id : null,
          userId,
          username,
          error: `APTMBrowser không trả về cổng CDP cho profile ${profile.name} (${profile.id})`
        };
      }

      // Đọc trực tiếp từ bộ nhớ trình duyệt qua CDP (không mở tab mới nếu đã có đủ SPC_ST & SPC_U để tránh kích hoạt Captcha)
      let cdpCookies = await getCookiesViaCDP(debuggingAddress);
      let domainCookies = cdpCookies.filter(c => {
        const d = (c.domain || '').replace(/^\./, '').toLowerCase();
        return d === targetDomain || d.endsWith('.' + targetDomain);
      });
      let mergedMap = buildCookieMapFromCookieObjects(domainCookies, targetDomain);

      if (!mergedMap.get('SPC_ST') || !mergedMap.get('SPC_U') || mergedMap.get('SPC_U') === '-') {
        if (!alreadyOpen) {
          console.log(`🔄 [Lớp 3B - APTMBrowser CDP] Đang làm mới phiên Shopee (${targetDomain}) trên profile ${profile.name}...`);
          cdpCookies = await getCookiesViaCDP(debuggingAddress, {
            navigateDomain: targetDomain,
            waitMs: 5000
          });
          domainCookies = cdpCookies.filter(c => {
            const d = (c.domain || '').replace(/^\./, '').toLowerCase();
            return d === targetDomain || d.endsWith('.' + targetDomain);
          });
          mergedMap = buildCookieMapFromCookieObjects(domainCookies, targetDomain, mergedMap);
        }
      }

      const finalCookie = serializeCookieMap(mergedMap, countryCode);
      const finalIds = extractCookieIdentifiers(finalCookie);

      if (!finalIds.spc_u || (!finalIds.hasSpcSt && !finalIds.hasSpcEc)) {
        return {
          success: false,
          threadId: thread ? thread.id : null,
          userId,
          username,
          error: `Profile APTMBrowser ${profile.name} (${profile.id}) đã bị văng đăng nhập Shopee (SPC_U=-). Vui lòng mở APTMBrowser đăng nhập lại!`
        };
      }

      // Xác minh Cookie vừa đọc thực sự còn sống trên Shopee Video API (tránh báo ✅ ảo trên cookie chết cũ)
      const verifyLive = await silentRefreshCookie(finalCookie, countryCode, null);
      if (!verifyLive.success) {
        return {
          success: false,
          threadId: thread ? thread.id : null,
          userId,
          username,
          error: `Cookie trong profile APTMBrowser ${profile.name} cũng đã hết hạn (${verifyLive.reason})`
        };
      }
      const verifiedCookie = verifyLive.cookie || finalCookie;

      if (thread && thread.id) {
        await applyRecoveredCookieToThread(thread, verifiedCookie, autoStart);
      } else if (userId) {
        await new Promise((res, rej) =>
          db.run('UPDATE users SET cookie = ? WHERE id = ?', [verifiedCookie, userId], err => (err ? rej(err) : res()))
        );
      }

      console.log(`✅ [Lớp 3B - APTMBrowser CDP] Đã khôi phục Cookie sống (${finalIds.keyCount} keys) từ APTMBrowser ${profile.name} cho ${username}`);

      return {
        success: true,
        layer: '3B',
        method: `APTMBrowser (${profile.name})`,
        profileId: profile.id,
        profileName: profile.name,
        threadId: thread ? thread.id : null,
        userId: userId || (thread ? thread.user_id : null),
        username,
        keyCount: finalIds.keyCount,
        cookie: verifiedCookie
      };
    } catch (err) {
      return {
        success: false,
        threadId: thread ? thread.id : null,
        userId,
        username,
        error: `Lỗi kết nối APTMBrowser API: ${err.message}`
      };
    } finally {
      // Tự động đóng trình duyệt APTMBrowser nếu do Tool MLS mở ra
      if (startedByUs) {
        const closed = await stopAptmProfile(profile.id);
        if (closed) {
          console.log(`🔒 [Lớp 3B - APTMBrowser API] Đã tự động đóng profile ${profile.name} (${profile.id})`);
        }
      }
    }
  });
}

/**
 * LỚP 3M (Tiger10 Mobile via APTMBrowser /api/getcookie/start):
 * Chạy extension E:\1 -APTMBrowser\cookie_shopee_Tiger10 (mode="mobile") trên APTMBrowser:
 * - Tự xóa cookie cũ, bật UA Android TIGER 10, tự đăng nhập từ Google Sheet/Login Data, tự xác minh Gmail IVS,
 * - Lấy bộ cookie mobile mới đầy đủ & nạp ngay vào SQLite + tự chạy lại luồng ngay khi từng profile hoàn tất.
 */
async function recoverTargetsViaAptmTiger10Mobile(targetEntries = [], options = {}) {
  const { autoStart = true } = options;
  if (!Array.isArray(targetEntries) || targetEntries.length === 0) {
    return { supported: true, results: [] };
  }

  const apiBase = await resolveAptmApiBase({ autoBoot: true });
  if (!apiBase) {
    return {
      supported: false,
      error: `Không kết nối được APTMBrowser (${APTM_BROWSER_DIR}). Hãy mở APTMBrowser.exe rồi thử lại!`,
      results: targetEntries.map(e => ({
        success: false,
        threadId: e.thread ? e.thread.id : null,
        userId: e.userId || (e.thread ? e.thread.user_id : null),
        username: e.username,
        error: `Không kết nối được APTMBrowser (${APTM_BROWSER_DIR})`
      }))
    };
  }

  let getCookieCfg = null;
  try {
    const cfgRes = await axios.get(`${apiBase}/api/getcookie/config`, { timeout: 6000 });
    getCookieCfg = cfgRes.data || null;
  } catch (_) {
    return { supported: false, results: [] };
  }

  if (!getCookieCfg || typeof getCookieCfg !== 'object') {
    return { supported: false, results: [] };
  }

  const mobileExtPath =
    (getCookieCfg.cookieExtMobilePath && fs.existsSync(getCookieCfg.cookieExtMobilePath))
      ? getCookieCfg.cookieExtMobilePath
      : (fs.existsSync(TIGER10_MOBILE_EXT_DIR) ? TIGER10_MOBILE_EXT_DIR : '');

  if (!mobileExtPath) {
    return { supported: false, results: [] };
  }

  if (getCookieCfg.job && getCookieCfg.job.status === 'running') {
    const busyMsg = 'APTMBrowser đang chạy một phiên GetCookie khác — chờ hoàn tất hoặc bấm Dừng trên APTMBrowser rồi thử lại!';
    return {
      supported: true,
      error: busyMsg,
      results: targetEntries.map(e => ({
        success: false,
        threadId: e.thread ? e.thread.id : null,
        userId: e.userId || (e.thread ? e.thread.user_id : null),
        username: e.username,
        error: busyMsg
      }))
    };
  }

  const resultsByKey = new Map();
  const entryKey = (e, idx) => `${e.thread ? 't' + e.thread.id : 'u' + e.userId}_${idx}`;

  // Tải danh sách Profile APTMBrowser 1 lần duy nhất thay vì gọi API lặp lại cho từng acc
  const allProfiles = await listAptmProfiles({ autoBoot: true });

  // Khớp từng tài khoản với Profile trên APTMBrowser & gom nhóm theo quốc gia (thị trường Shopee)
  const groupsByCountry = new Map();
  for (let i = 0; i < targetEntries.length; i++) {
    const entry = targetEntries[i];
    const k = entryKey(entry, i);
    const country = String(entry.country || 'vn').trim().toLowerCase();
    const profile = await findAptmProfileForThread({
      username: entry.username,
      cookie: entry.cookie || '',
      country
    }, allProfiles);
    if (!profile) {
      resultsByKey.set(k, {
        success: false,
        threadId: entry.thread ? entry.thread.id : null,
        userId: entry.userId || (entry.thread ? entry.thread.user_id : null),
        username: entry.username,
        error: `Không tìm thấy Profile APTMBrowser nào khớp với tài khoản "${entry.username}"`
      });
      continue;
    }
    if (!groupsByCountry.has(country)) groupsByCountry.set(country, []);
    groupsByCountry.get(country).push({ key: k, entry, profile });
  }

  const savedCfg = getCookieCfg.config || {};
  const countryList = Array.isArray(getCookieCfg.countries) ? getCookieCfg.countries : [];

  for (const [country, group] of groupsByCountry.entries()) {
    const domain = getShopeeDomainByCountry(country);
    const countryMeta = countryList.find(c => String(c.domain || '').toLowerCase() === domain.toLowerCase());
    const userCol = (countryMeta && countryMeta.defaultUserCol) || savedCfg.userCol || 'F';
    const profileIds = [...new Set(group.map(g => String(g.profile.id)))];
    const entriesByProfId = new Map();
    for (const g of group) {
      const pid = String(g.profile.id);
      if (!entriesByProfId.has(pid)) entriesByProfId.set(pid, []);
      entriesByProfId.get(pid).push(g);
    }

    const startPayload = {
      profileIds,
      mode: 'mobile',
      domain,
      cookieExtMobilePath: mobileExtPath,
      sheetUrl: savedCfg.sheetUrl || '',
      userCol,
      profileCol: savedCfg.profileCol || 'E',
      emailCol: savedCfg.emailCol || 'H',
      defaultPass: savedCfg.defaultPass || '',
      batchSize: Math.max(1, Math.min(12, Number(savedCfg.batchSize || 3))),
      skipProxy: Boolean(savedCfg.skipProxy),
      closeAfterDone: true,
      waitForManualAuthSec: Math.max(30, Math.min(180, Number(savedCfg.waitForManualAuthSec || 90))),
      skipEmptySheetUser: false
    };

    console.log(
      `📱 [Tiger10 Mobile] Khởi chạy GetCookie Mobile (${domain}) cho ${profileIds.length} profile qua APTMBrowser (Ext: ${mobileExtPath})...`
    );

    try {
      await axios.post(`${apiBase}/api/getcookie/start`, startPayload, { timeout: 30000 });
    } catch (startErr) {
      const msg = startErr.response?.data?.error || startErr.message || 'Không khởi động được GetCookie Mobile trên APTMBrowser';
      for (const g of group) {
        resultsByKey.set(g.key, {
          success: false,
          threadId: g.entry.thread ? g.entry.thread.id : null,
          userId: g.entry.userId || (g.entry.thread ? g.entry.thread.user_id : null),
          username: g.entry.username,
          error: msg
        });
      }
      continue;
    }

    const appliedProfIds = new Set();
    const maxWaitMs = Math.max(180000, profileIds.length * 140000);
    const deadline = Date.now() + maxWaitMs;
    let lastStatus = null;

    while (Date.now() < deadline) {
      await new Promise(r => setTimeout(r, 1500));
      let st = null;
      try {
        const stRes = await axios.get(`${apiBase}/api/getcookie/status`, { timeout: 8000 });
        st = stRes.data;
      } catch (_) {
        continue;
      }
      if (!st) continue;
      lastStatus = st;

      const items = Array.isArray(st.items) ? st.items : [];
      for (const it of items) {
        const pid = String(it.id || '');
        if (!pid || appliedProfIds.has(pid)) continue;
        if (it.status !== 'done' || !it.cookie) continue;
        appliedProfIds.add(pid);

        const mapped = entriesByProfId.get(pid) || [];
        const finalCookie = serializeCookieMap(parseCookieToMap(it.cookie), country);
        const shopeeName = String(it.username || '').trim();

        for (const g of mapped) {
          const { entry, profile } = g;
          try {
            if (entry.thread && entry.thread.id) {
              await applyRecoveredCookieToThread(entry.thread, finalCookie, autoStart);
            } else if (entry.userId) {
              await new Promise((res, rej) =>
                db.run('UPDATE users SET cookie = ? WHERE id = ?', [finalCookie, entry.userId], err => (err ? rej(err) : res()))
              );
            }
            const uid = entry.userId || (entry.thread ? entry.thread.user_id : null);
            if (uid && shopeeName) {
              await new Promise((res) =>
                db.run('UPDATE users SET shopee_username = ? WHERE id = ?', [shopeeName, uid], () => res())
              );
            }
            console.log(`✅ [Tiger10 Mobile] ${entry.username} (${shopeeName || profile.name}) -> Đã nạp cookie mobile mới${entry.thread ? ' & tự chạy lại' : ''}!`);
            resultsByKey.set(g.key, {
              success: true,
              layer: '3M-Tiger10',
              method: `APTMBrowser Tiger10 Mobile (${profile.name})`,
              profileId: profile.id,
              profileName: profile.name,
              threadId: entry.thread ? entry.thread.id : null,
              userId: uid,
              username: entry.username,
              shopee_username: shopeeName,
              cookie: finalCookie
            });
          } catch (saveErr) {
            resultsByKey.set(g.key, {
              success: false,
              threadId: entry.thread ? entry.thread.id : null,
              userId: entry.userId || (entry.thread ? entry.thread.user_id : null),
              username: entry.username,
              error: `Lưu cookie lỗi: ${saveErr.message}`
            });
          }
        }
      }

      if (st.status !== 'running') break;
    }

    // Ghi nhận các profile lỗi / bị bỏ qua / quá giờ chưa xong
    const finalItems = Array.isArray(lastStatus?.items) ? lastStatus.items : [];
    const itemById = new Map(finalItems.map(it => [String(it.id || ''), it]));
    for (const g of group) {
      if (resultsByKey.has(g.key)) continue;
      const it = itemById.get(String(g.profile.id));
      const errMsg = (it && it.message) ? String(it.message).replace(/^❌\s*/, '') : 'Quá thời gian hoặc không lấy được cookie mobile';
      console.log(`❌ [Tiger10 Mobile] ${g.entry.username} (${g.profile.name}): ${errMsg}`);
      resultsByKey.set(g.key, {
        success: false,
        threadId: g.entry.thread ? g.entry.thread.id : null,
        userId: g.entry.userId || (g.entry.thread ? g.entry.thread.user_id : null),
        username: g.entry.username,
        error: errMsg
      });
    }
  }

  const orderedResults = targetEntries.map((e, i) => resultsByKey.get(entryKey(e, i))).filter(Boolean);
  return { supported: true, results: orderedResults };
}

/**
 * LỚP 3: Khôi phục Cookie cho 1 luồng kết hợp Lớp 1 (Silent HTTP Refresh) + Lớp 3M (APTMBrowser Tiger10 Mobile) / Interactive
 */
async function recoverThreadCookie(threadId, options = {}) {
  const forceBrowser = Boolean(options.forceAptmBrowser || options.forceGemLogin);
  const { interactive = false, autoStart = true } = options;
  const threads = await getAllThreadsWithUsers();
  const thread = threads.find(t => Number(t.id) === Number(threadId));
  if (!thread) {
    return { success: false, error: `Không tìm thấy luồng #${threadId}` };
  }

  const targetDomain = getShopeeDomainByCountry(thread.country || 'vn');

  if (interactive) {
    const apiBase = await resolveAptmApiBase({ autoBoot: true });
    if (!apiBase) {
      return {
        success: false,
        threadId: thread.id,
        username: thread.username,
        error: `Không kết nối được APTMBrowser (${APTM_BROWSER_DIR}). Hãy mở APTMBrowser.exe rồi thử lại!`
      };
    }
    const profile = await findAptmProfileForThread(thread);
    if (!profile) {
      return {
        success: false,
        threadId: thread.id,
        username: thread.username,
        error: `Không tìm thấy Profile APTMBrowser nào khớp với tài khoản "${thread.username}"`
      };
    }
    return openOrHarvestAptmInteractive({
      profile,
      targetDomain,
      countryCode: thread.country || 'vn',
      thread,
      userId: thread.user_id,
      username: thread.username,
      autoStart
    });
  }

  const proxyObj = thread.proxy_host && thread.proxy_port
    ? {
        host: thread.proxy_host,
        port: thread.proxy_port,
        scheme: 'http',
        auth: thread.proxy_username ? { username: thread.proxy_username, password: thread.proxy_password || '' } : null
      }
    : null;

  // BƯỚC 1 (Lớp 1): Thử Silent HTTP Refresh trước (nếu không ép buộc mở APTMBrowser)
  if (!forceBrowser && thread.cookie) {
    const l1 = await silentRefreshCookie(thread.cookie, thread.country, proxyObj);
    if (l1.success) {
      await applyRecoveredCookieToThread(thread, l1.cookie, autoStart);
      console.log(`⚡ [Lớp 1 - Silent Refresh] Khôi phục Cookie thành công cho luồng #${thread.id} (${thread.username})`);
      return {
        success: true,
        layer: 1,
        method: 'Lớp 1 (Silent HTTP Refresh)',
        threadId: thread.id,
        username: thread.username,
        cookie: l1.cookie
      };
    }
  }

  // BƯỚC 2 (Lớp 3M): Ưu tiên chạy Extension cookie_shopee_Tiger10 (Mobile) qua APTMBrowser /api/getcookie/start
  const mobRes = await recoverTargetsViaAptmTiger10Mobile(
    [{ thread, userId: thread.user_id, username: thread.username, country: thread.country || 'vn', cookie: thread.cookie || '' }],
    { autoStart }
  );
  if (mobRes.supported && mobRes.results.length > 0) {
    return mobRes.results[0];
  }

  // Fallback nếu APTMBrowser không có /api/getcookie
  const apiBase = await resolveAptmApiBase({ autoBoot: true });
  if (!apiBase) {
    return {
      success: false,
      threadId: thread.id,
      username: thread.username,
      error: `Không kết nối được APTMBrowser (${APTM_BROWSER_DIR}). Hãy mở APTMBrowser.exe rồi thử lại!`
    };
  }

  const profile = await findAptmProfileForThread(thread);
  if (!profile) {
    return {
      success: false,
      threadId: thread.id,
      username: thread.username,
      error: `Không tìm thấy Profile APTMBrowser nào khớp với tài khoản "${thread.username}"`
    };
  }

  return harvestCookieFromAptmBrowserAuto({
    profile,
    targetDomain,
    countryCode: thread.country || 'vn',
    thread,
    userId: thread.user_id,
    username: thread.username,
    autoStart
  });
}

/**
 * Khôi phục hàng loạt cho tất cả các luồng đang bị lỗi Cookie (hoặc danh sách threadIds được chọn)
 * Luồng tối ưu: Lớp 1 Silent Refresh song song -> Gom toàn bộ acc chết chạy 1 batch Tiger10 Mobile trên APTMBrowser!
 */
async function recoverAllDeadCookies(options = {}) {
  const { threadIds = [] } = options;
  const forceAptmBrowser = Boolean(options.forceAptmBrowser || options.forceGemLogin);
  const threads = await getAllThreadsWithUsers();

  let targets = [];
  if (Array.isArray(threadIds) && threadIds.length > 0) {
    const idSet = new Set(threadIds.map(id => Number(id)));
    targets = threads.filter(t => idSet.has(Number(t.id)));
  } else {
    targets = threads.filter(t => isCookieDeadError(t.error) || !t.cookie || !t.cookie.includes('SPC_ST='));
  }

  if (targets.length === 0) {
    return {
      success: true,
      total: 0,
      recovered: 0,
      failed: 0,
      results: [],
      message: 'Không có luồng nào bị lỗi Cookie cần khôi phục.'
    };
  }

  const results = [];
  const needMobile = [];

  // Bước 1: Kiểm tra nhanh Lớp 1 (Silent Refresh) để tránh mở browser cho acc cookie vẫn sống
  if (!forceAptmBrowser) {
    for (const t of targets) {
      if (t.cookie) {
        const proxyObj = t.proxy_host && t.proxy_port
          ? { host: t.proxy_host, port: t.proxy_port, scheme: 'http', auth: t.proxy_username ? { username: t.proxy_username, password: t.proxy_password || '' } : null }
          : null;
        const l1 = await silentRefreshCookie(t.cookie, t.country, proxyObj);
        if (l1.success) {
          await applyRecoveredCookieToThread(t, l1.cookie, true);
          console.log(`⚡ [Lớp 1 - Silent Refresh] Khôi phục Cookie thành công cho luồng #${t.id} (${t.username})`);
          results.push({ success: true, layer: 1, method: 'Lớp 1 (Silent HTTP Refresh)', threadId: t.id, userId: t.user_id, username: t.username, cookie: l1.cookie });
          continue;
        }
      }
      needMobile.push({ thread: t, userId: t.user_id, username: t.username, country: t.country || 'vn', cookie: t.cookie || '' });
    }
  } else {
    for (const t of targets) {
      needMobile.push({ thread: t, userId: t.user_id, username: t.username, country: t.country || 'vn', cookie: t.cookie || '' });
    }
  }

  // Bước 2: Chạy batch Tiger10 Mobile (E:\1 -APTMBrowser\cookie_shopee_Tiger10) cho toàn bộ acc cần đăng nhập lại
  let batchFatalError = '';
  if (needMobile.length > 0) {
    const mobBatch = await recoverTargetsViaAptmTiger10Mobile(needMobile, { autoStart: true });
    if (mobBatch.supported) {
      if (mobBatch.error) batchFatalError = mobBatch.error;
      results.push(...mobBatch.results);
    } else {
      for (const item of needMobile) {
        results.push(await recoverThreadCookie(item.thread.id, { forceAptmBrowser: true, autoStart: true }));
      }
    }
  }

  const recovered = results.filter(r => r && r.success).length;
  const failed = results.length - recovered;

  if (batchFatalError && recovered === 0) {
    return {
      success: false,
      total: targets.length,
      recovered,
      failed,
      results,
      error: batchFatalError
    };
  }

  return {
    success: true,
    total: targets.length,
    recovered,
    failed,
    results,
    message: `Đã khôi phục (Tiger10 Mobile) thành công ${recovered}/${targets.length} luồng${failed > 0 ? ` (${failed} luồng lỗi)` : ''}${batchFatalError ? ` — ${batchFatalError}` : ''}!`
  };
}

/**
 * Khôi phục Cookie cho 1 tài khoản trong bảng users (kể cả khi tài khoản đã có luồng hoặc chưa tạo luồng)
 */
async function recoverUserCookie(userId, options = {}) {
  const forceAptmBrowser = Boolean(options.forceAptmBrowser || options.forceGemLogin);
  const { interactive = false, autoStart = true } = options;

  // Kiểm tra nếu user này đã có luồng trong bảng threads thì gọi luôn recoverThreadCookie để đồng bộ cả 2 bảng
  const existingThread = await new Promise((resolve) => {
    db.get('SELECT id FROM threads WHERE user_id = ?', [userId], (err, row) => resolve(err ? null : row));
  });
  if (existingThread && existingThread.id) {
    return recoverThreadCookie(existingThread.id, { forceAptmBrowser, interactive, autoStart });
  }

  // Trường hợp user chưa tạo luồng: lấy trực tiếp từ bảng users
  const user = await new Promise((resolve) => {
    db.get('SELECT * FROM users WHERE id = ?', [userId], (err, row) => resolve(err ? null : row));
  });
  if (!user) {
    return { success: false, error: `Không tìm thấy người dùng #${userId}` };
  }

  const userCountry = (user.country || 'vn').toLowerCase();
  const targetDomain = getShopeeDomainByCountry(userCountry);

  if (interactive) {
    const apiBase = await resolveAptmApiBase({ autoBoot: true });
    if (!apiBase) {
      return {
        success: false,
        userId: user.id,
        username: user.username,
        error: `Không kết nối được APTMBrowser (${APTM_BROWSER_DIR}). Hãy mở APTMBrowser.exe rồi thử lại!`
      };
    }
    const profile = await findAptmProfileForThread({
      username: user.username,
      cookie: user.cookie || '',
      country: userCountry
    });
    if (!profile) {
      return {
        success: false,
        userId: user.id,
        username: user.username,
        error: `Không tìm thấy Profile APTMBrowser nào khớp với tài khoản "${user.username}"`
      };
    }
    return openOrHarvestAptmInteractive({
      profile,
      targetDomain,
      countryCode: userCountry,
      thread: null,
      userId: user.id,
      username: user.username,
      autoStart
    });
  }

  let proxyObj = null;
  if (user.proxy) {
    const parts = String(user.proxy).replace(/^https?:\/\//i, '').split(':');
    if (parts.length >= 2) {
      proxyObj = {
        host: parts[0],
        port: parseInt(parts[1], 10),
        scheme: 'http',
        auth: parts.length >= 4 ? { username: parts[2], password: parts[3] } : null
      };
    }
  }

  // Lớp 1: Silent HTTP Refresh
  if (!forceAptmBrowser && user.cookie) {
    const l1 = await silentRefreshCookie(user.cookie, userCountry, proxyObj);
    if (l1.success) {
      await new Promise((res, rej) =>
        db.run('UPDATE users SET cookie = ? WHERE id = ?', [l1.cookie, user.id], err => (err ? rej(err) : res()))
      );
      return {
        success: true,
        layer: 1,
        method: 'Lớp 1 (Silent HTTP Refresh)',
        userId: user.id,
        username: user.username,
        cookie: l1.cookie
      };
    }
  }

  // Lớp 3M: Ưu tiên chạy Extension cookie_shopee_Tiger10 (Mobile) qua APTMBrowser
  const mobSingle = await recoverTargetsViaAptmTiger10Mobile(
    [{ thread: null, userId: user.id, username: user.username, country: userCountry, cookie: user.cookie || '' }],
    { autoStart }
  );
  if (mobSingle.supported && mobSingle.results.length > 0) {
    return mobSingle.results[0];
  }

  // Fallback Lớp 3B nếu APTMBrowser không có /api/getcookie
  const apiBase = await resolveAptmApiBase({ autoBoot: true });
  if (!apiBase) {
    return {
      success: false,
      userId: user.id,
      username: user.username,
      error: `Không kết nối được APTMBrowser (${APTM_BROWSER_DIR}). Hãy mở APTMBrowser.exe rồi thử lại!`
    };
  }

  const profile = await findAptmProfileForThread({
    username: user.username,
    cookie: user.cookie || '',
    country: userCountry
  });

  if (!profile) {
    return {
      success: false,
      userId: user.id,
      username: user.username,
      error: `Không tìm thấy Profile APTMBrowser nào khớp với tài khoản "${user.username}"`
    };
  }

  return harvestCookieFromAptmBrowserAuto({
    profile,
    targetDomain,
    countryCode: userCountry,
    thread: null,
    userId: user.id,
    username: user.username,
    autoStart
  });
}

/**
 * Khôi phục Cookie hàng loạt cho danh sách người dùng ở tab Quản Lý Người Dùng
 * (Tích hợp Extension E:\1 -APTMBrowser\cookie_shopee_Tiger10 chế độ Mobile + tự đồng bộ luồng)
 */
async function recoverBatchUsersCookies(options = {}) {
  const { userIds = [] } = options;
  const forceAptmBrowser = Boolean(options.forceAptmBrowser || options.forceGemLogin);

  const allThreads = await getAllThreadsWithUsers();
  const threadByUserId = new Map(allThreads.map(t => [Number(t.user_id), t]));

  const allUsers = await new Promise((resolve, reject) => {
    db.all(
      `SELECT users.*, threads.error AS thread_error
       FROM users
       LEFT JOIN threads ON threads.user_id = users.id
       ORDER BY users.id DESC`,
      [],
      (err, rows) => (err ? reject(err) : resolve(rows || []))
    );
  });

  let targets = [];
  if (Array.isArray(userIds) && userIds.length > 0) {
    const idSet = new Set(userIds.map(id => Number(id)));
    targets = allUsers.filter(u => idSet.has(Number(u.id)));
  } else {
    targets = allUsers.filter(u => isCookieDeadError(u.thread_error) || !u.cookie || !u.cookie.includes('SPC_ST='));
    if (targets.length === 0) {
      targets = allUsers;
    }
  }

  if (targets.length === 0) {
    return {
      success: true,
      total: 0,
      recovered: 0,
      failed: 0,
      results: [],
      message: 'Không có người dùng nào cần lấy lại Cookie.'
    };
  }

  const results = [];
  const needMobile = [];

  for (const u of targets) {
    const th = threadByUserId.get(Number(u.id)) || null;
    const uCountry = String((th && th.country) || u.country || 'vn').toLowerCase();
    if (!forceAptmBrowser && u.cookie) {
      let proxyObj = null;
      if (th && th.proxy_host && th.proxy_port) {
        proxyObj = { host: th.proxy_host, port: th.proxy_port, scheme: 'http', auth: th.proxy_username ? { username: th.proxy_username, password: th.proxy_password || '' } : null };
      } else if (u.proxy) {
        const parts = String(u.proxy).replace(/^https?:\/\//i, '').split(':');
        if (parts.length >= 2) proxyObj = { host: parts[0], port: parseInt(parts[1], 10), scheme: 'http', auth: parts.length >= 4 ? { username: parts[2], password: parts[3] } : null };
      }
      const l1 = await silentRefreshCookie(u.cookie, uCountry, proxyObj);
      if (l1.success) {
        if (th && th.id) {
          await applyRecoveredCookieToThread(th, l1.cookie, true);
        } else {
          await new Promise((res, rej) => db.run('UPDATE users SET cookie = ? WHERE id = ?', [l1.cookie, u.id], err => (err ? rej(err) : res())));
        }
        results.push({ success: true, layer: 1, method: 'Lớp 1 (Silent HTTP Refresh)', threadId: th ? th.id : null, userId: u.id, username: u.username, cookie: l1.cookie });
        continue;
      }
    }
    needMobile.push({ thread: th, userId: u.id, username: u.username, country: uCountry, cookie: u.cookie || '' });
  }

  let batchFatalError = '';
  if (needMobile.length > 0) {
    const mobBatch = await recoverTargetsViaAptmTiger10Mobile(needMobile, { autoStart: true });
    if (mobBatch.supported) {
      if (mobBatch.error) batchFatalError = mobBatch.error;
      results.push(...mobBatch.results);
    } else {
      for (const item of needMobile) {
        results.push(await recoverUserCookie(item.userId, { forceAptmBrowser: true, autoStart: true }));
      }
    }
  }

  const recovered = results.filter(r => r && r.success).length;
  const failed = results.length - recovered;

  if (batchFatalError && recovered === 0) {
    return {
      success: false,
      total: targets.length,
      recovered,
      failed,
      results,
      error: batchFatalError
    };
  }

  return {
    success: true,
    total: targets.length,
    recovered,
    failed,
    results,
    message: `Đã lấy lại Cookie (Tiger10 Mobile) thành công ${recovered}/${targets.length} tài khoản${failed > 0 ? ` (${failed} tài khoản lỗi)` : ''}${batchFatalError ? ` — ${batchFatalError}` : ''}!`
  };
}

/**
 * Copy thư mục an toàn bằng fs.copyFileSync (tránh lỗi crash fs.cpSync của Node 22 trên thư mục gốc ổ đĩa Windows)
 */
function copyDirRecursiveSync(srcDir, destDir) {
  fs.mkdirSync(destDir, { recursive: true });
  const entries = fs.readdirSync(srcDir, { withFileTypes: true });
  for (const ent of entries) {
    const srcPath = path.join(srcDir, ent.name);
    const destPath = path.join(destDir, ent.name);
    if (ent.isDirectory()) {
      copyDirRecursiveSync(srcPath, destPath);
    } else if (ent.isFile()) {
      fs.copyFileSync(srcPath, destPath);
    }
  }
}

/**
 * Đồng bộ Extension cookie_shopee (TIGER 10) sang thư mục extension của APTMBrowser
 * (E:\1 - ShardBrowser\cookie_shopee_Tiger10 và E:\cookie_shopee_Tiger10 nếu tồn tại)
 * mà không thay đổi trạng thái bật/tắt (enabled_default) của APTMBrowser.
 */
function ensureAptmBrowserExtensionSynced() {
  try {
    const srcExtDir = path.resolve(__dirname, '../../cookie_shopee');
    if (!fs.existsSync(srcExtDir)) return false;

    // Không ghi đè E:\1 -APTMBrowser\cookie_shopee_Tiger10 (bản v3.2 chính của APTMBrowser)
    const targetDirs = [
      'E:\\1 - ShardBrowser\\cookie_shopee_Tiger10'
    ];

    let syncedAny = false;
    for (const destDir of targetDirs) {
      if (fs.existsSync(destDir)) {
        copyDirRecursiveSync(srcExtDir, destDir);
        syncedAny = true;
      }
    }
    return syncedAny;
  } catch (err) {
    console.error('[APTMBrowser-Ext] Lỗi đồng bộ extension:', err.message);
    return false;
  }
}

// Tự động đồng bộ Extension cookie_shopee sang APTMBrowser ngay khi khởi động
ensureAptmBrowserExtensionSynced();

module.exports = {
  TIGER10_SPECS,
  APTM_BROWSER_DIR,
  TIGER10_MOBILE_EXT_DIR,
  parseCookieToMap,
  serializeCookieMap,
  extractCookieIdentifiers,
  isCookieDeadError,
  silentRefreshCookie,
  resolveAptmApiBase,
  listAptmProfiles,
  getRunningAptmSessions,
  findAptmProfileForThread,
  startAptmProfile,
  stopAptmProfile,
  buildCookieMapFromCookieObjects,
  syncCookieFromExtension,
  recoverTargetsViaAptmTiger10Mobile,
  recoverThreadCookie,
  recoverAllDeadCookies,
  recoverUserCookie,
  recoverBatchUsersCookies,
  getAllThreadsWithUsers,
  ensureAptmBrowserExtensionSynced,
  ensureGemLoginGlobalExtensionInstalled: ensureAptmBrowserExtensionSynced
};
