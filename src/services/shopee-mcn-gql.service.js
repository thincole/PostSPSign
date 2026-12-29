const axios = require('axios');
const Config = require('../models/config.model');
const adbService = require('./adb.service');

const MOBILE_WEBVIEW_UA =
  'Mozilla/5.0 (Linux; Android 13; TIGER 10) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/121.0.0.0 Mobile Safari/537.36 Shopee';

const COUNTRY_TIMEZONES = {
  vn: 'Asia/Ho_Chi_Minh',
  ph: 'Asia/Manila',
  my: 'Asia/Kuala_Lumpur',
  th: 'Asia/Bangkok',
  id: 'Asia/Jakarta',
  sg: 'Asia/Singapore',
  tw: 'Asia/Taipei',
  br: 'America/Sao_Paulo',
  mx: 'America/Mexico_City',
  ar: 'America/Argentina/Buenos_Aires'
};

let _cachedDebugInfo = null;
let _cachedDebugOrigin = '';
let _cachedDebugAt = 0;

// Kho chia sẻ AC_CERT_D tươi theo từng quốc gia (đã kiểm chứng live: AC_CERT_D không khóa theo SPC_U,
// chỉ cần đúng thị trường + giữ nguyên SPC_F/SPC_ST gốc của tài khoản đích là vượt 418/90309999 qua PhoneSign SAP!)
const AC_CERT_TTL_MS = 90 * 60 * 1000; // 90 phút
const _acCertCacheByCountry = new Map();

function extractAcCertD(cookieStr) {
  const m = String(cookieStr || '').match(/(?:^|;\s*)AC_CERT_D=([^;]+)/);
  return m && m[1] ? m[1].trim() : '';
}

function replaceAcCertD(cookieStr, newAcCertD) {
  const cleanAc = String(newAcCertD || '').trim();
  if (!cleanAc) return String(cookieStr || '');
  const parts = String(cookieStr || '')
    .split(';')
    .map((p) => p.trim())
    .filter(Boolean);
  let replaced = false;
  const out = parts.map((p) => {
    const eq = p.indexOf('=');
    if (eq > 0 && p.slice(0, eq).trim() === 'AC_CERT_D') {
      replaced = true;
      return `AC_CERT_D=${cleanAc}`;
    }
    return p;
  });
  if (!replaced) out.push(`AC_CERT_D=${cleanAc}`);
  return out.join('; ');
}

function cacheAcCertD(countryCode, acCertD, source = 'live') {
  const cc = String(countryCode || '').trim().toLowerCase();
  const val = String(acCertD || '').trim();
  if (!cc || val.length < 100) return false;
  _acCertCacheByCountry.set(cc, { acCertD: val, updatedAt: Date.now(), source });
  return true;
}

function getCachedAcCertD(countryCode) {
  const cc = String(countryCode || '').trim().toLowerCase();
  const entry = _acCertCacheByCountry.get(cc);
  if (!entry) return '';
  if (Date.now() - entry.updatedAt > AC_CERT_TTL_MS) {
    _acCertCacheByCountry.delete(cc);
    return '';
  }
  return entry.acCertD;
}

function getAcCertCacheStats() {
  const stats = {};
  const now = Date.now();
  for (const [cc, entry] of _acCertCacheByCountry.entries()) {
    const ageSec = Math.round((now - entry.updatedAt) / 1000);
    if (now - entry.updatedAt <= AC_CERT_TTL_MS) {
      stats[cc] = { ageSec, source: entry.source, len: entry.acCertD.length };
    }
  }
  return stats;
}

function isShopeeCaptchaResponse(payload, httpStatus) {
  if (httpStatus === 418) return true;
  if (!payload || typeof payload !== 'object') return false;
  const errCode = Number(payload.error ?? payload['3'] ?? 0);
  const actionType = Number(payload.action_type ?? payload['0'] ?? 0);
  const msg = String(payload.errors?.[0]?.message || payload.msg || payload.error_msg || '');
  if (errCode === 90309999) return true;
  if ((httpStatus === 403 || httpStatus === 200) && (actionType === 2 || actionType === 3) && (errCode === 90309999 || payload.redirect_to_error_page)) {
    return true;
  }
  if (/captcha|verify\s*traffic/i.test(msg)) return true;
  return false;
}

async function resolvePhoneSignGateway() {
  let settings = null;
  try {
    settings = await Config.getCreditSettings();
  } catch (_) {}

  const rawUrl =
    (settings && (settings.credit_url || settings.phone_sign_url)) ||
    process.env.PHONESIGN_URL ||
    'https://sign.aptm.io.vn';
  const apiKey =
    (settings && (settings.credit_key || settings.phone_sign_key)) ||
    process.env.PHONESIGN_SECRET ||
    'ThinAPTM';

  let origin = '';
  try {
    if (typeof adbService.resolveEffectiveGatewayOrigin === 'function') {
      origin = adbService.resolveEffectiveGatewayOrigin(rawUrl);
    }
  } catch (_) {}
  if (!origin) {
    origin = String(rawUrl || 'https://sign.aptm.io.vn')
      .trim()
      .replace(/\/api\/(sign|createpost|precheck)\/?$/i, '')
      .replace(/\/+$/, '');
  }
  return { origin, apiKey: String(apiKey || 'ThinAPTM').trim() };
}

async function getGatewayDebugProfile(origin, apiKey) {
  const now = Date.now();
  if (_cachedDebugInfo && _cachedDebugOrigin === origin && now - _cachedDebugAt < 60000) {
    return _cachedDebugInfo;
  }

  const agents =
    typeof adbService.getAxiosGatewayAgents === 'function'
      ? adbService.getAxiosGatewayAgents(`${origin}/api/debug_info`)
      : { proxy: false };

  try {
    const r = await axios.get(`${origin}/api/debug_info`, {
      timeout: 6000,
      headers: { 'X-API-Key': apiKey },
      validateStatus: () => true,
      ...agents
    });
    if (r.status === 200 && r.data && typeof r.data === 'object') {
      _cachedDebugInfo = r.data;
      _cachedDebugOrigin = origin;
      _cachedDebugAt = now;
      return r.data;
    }
  } catch (_) {}

  const fallbackProf =
    typeof adbService.getDefaultProfile === 'function' ? adbService.getDefaultProfile() : {};
  return {
    model: fallbackProf.model || 'SM-N950F',
    brand: fallbackProf.brand || 'samsung',
    sdk_int: fallbackProf.sdkInt || '28',
    android_id: fallbackProf.androidId || 'd7a0921ec4f323c9',
    app_version: fallbackProf.appVersion || '36448'
  };
}

async function signRequestViaPhoneSign(targetUrl, bodyStr) {
  const { origin, apiKey } = await resolvePhoneSignGateway();
  if (!origin) {
    throw new Error('Không tìm thấy cấu hình PhoneSign Gateway');
  }

  const signUrl = `${origin}/api/sign`;
  const agents =
    typeof adbService.getAxiosGatewayAgents === 'function'
      ? adbService.getAxiosGatewayAgents(signUrl)
      : { proxy: false };

  const [dbg, signRes] = await Promise.all([
    getGatewayDebugProfile(origin, apiKey),
    axios.post(
      signUrl,
      { url: targetUrl, body: bodyStr },
      {
        timeout: 10000,
        headers: {
          'Content-Type': 'application/json',
          'X-API-Key': apiKey
        },
        validateStatus: () => true,
        ...agents
      }
    )
  ]);

  if (!signRes || signRes.status !== 200 || signRes.data?.code !== 0 || !signRes.data?.data) {
    throw new Error(
      `PhoneSign /api/sign thất bại (HTTP ${signRes?.status || 'ERR'}): ${
        signRes?.data?.error || signRes?.data?.msg || 'empty'
      }`
    );
  }

  const signedHeaders = signRes.data.data;
  let szToken = signedHeaders['af-ac-enc-sz-token'] || '';
  if (!szToken) {
    for (const [k, v] of Object.entries(signedHeaders)) {
      if (k !== 'x-sap-ri' && typeof v === 'string' && v.length > 100) {
        szToken = v;
        break;
      }
    }
  }

  const sdkInt = String(dbg.sdk_int || dbg.sdkInt || '28');
  const model = String(dbg.model || 'SM-N950F');
  const androidId = String(dbg.android_id || dbg.androidId || 'd7a0921ec4f323c9');
  const appVer = String(dbg.app_version || dbg.appVersion || '36448');
  const liveModel = model.toLowerCase().replace(/\s+/g, '+');
  const clientInfo = `device_id=${androidId};device_model=${model};os=0;os_version=${sdkInt};client_version=${appVer};network=1;platform=1;rn_version=6.97.5;api_source=na;cpu_model=;live_device_model=${liveModel}`;
  const userAgent = `okhttp/3.12.4 app_type=1 platform=native_android os_ver=${sdkInt} appver=${appVer}`;

  return {
    signedHeaders,
    szToken,
    clientInfo,
    userAgent,
    appVer,
    origin
  };
}

/**
 * Gửi GraphQL MCN tới `affiliate.shopee.<tld>/api/v3/gql`:
 * 1) Thử nhanh bằng Mobile WebView UA (không tốn lượt ký PhoneSign — thông ngay trên thị trường nhẹ như MY).
 * 2) Nếu bị Shopee trả 403/418 hoặc mã 90309999 -> tự động nâng cấp ký qua PhoneSign SAP + OkHttp Native Android UA.
 *    (Đã xác minh thực tế: trên PH sau khi có AC_CERT_D tươi, cách thường vẫn dính 403 90309999 còn PhoneSign SAP trả HTTP 200).
 */
async function postAffiliateMcnGql({
  baseOrigin,
  queryParam,
  bodyObj,
  cookie,
  countryCode = 'vn',
  appId = 'com.shopee.vn',
  csrfCookie = '',
  csrfToken = '',
  netCfg = {},
  preferSap = false
}) {
  const url = queryParam
    ? `${baseOrigin}/api/v3/gql?q=${encodeURIComponent(queryParam)}`
    : `${baseOrigin}/api/v3/gql`;
  const bodyStr = typeof bodyObj === 'string' ? bodyObj : JSON.stringify(bodyObj);
  const effectiveCsrf = csrfToken || csrfCookie || '';
  const cc = String(countryCode || 'vn').trim().toLowerCase();
  const timezone = COUNTRY_TIMEZONES[cc] || 'Asia/Ho_Chi_Minh';

  let unsignedRes = null;
  if (!preferSap) {
    unsignedRes = await axios.post(url, bodyStr, {
      ...netCfg,
      headers: {
        'Content-Type': 'application/json; charset=UTF-8',
        Cookie: cookie,
        'User-Agent': MOBILE_WEBVIEW_UA,
        'X-CSRFToken': csrfCookie,
        'CSRF-token': effectiveCsrf,
        'Affiliate-Program-Type': '1',
        'x-api-source': 'rn',
        'x-requested-with': appId
      }
    });

    const okUnsigned =
      unsignedRes.status === 200 &&
      unsignedRes.data &&
      typeof unsignedRes.data === 'object' &&
      unsignedRes.data.data &&
      !isShopeeCaptchaResponse(unsignedRes.data, unsignedRes.status);

    if (okUnsigned) {
      return { res: unsignedRes, usedSap: false };
    }

    const shouldTrySap =
      unsignedRes.status === 403 ||
      unsignedRes.status === 418 ||
      isShopeeCaptchaResponse(unsignedRes.data, unsignedRes.status);

    if (!shouldTrySap) {
      return { res: unsignedRes, usedSap: false };
    }
  }

  // Nâng cấp ký Mobile Native SAP qua PhoneSign Gateway
  const sendSignedWithCookie = async (ck) => {
    const sap = await signRequestViaPhoneSign(url, bodyStr);
    const syncedCookie = String(ck || '').replace(
      /shopee_app_version=\d+/,
      `shopee_app_version=${sap.appVer}`
    );
    return await axios.post(url, bodyStr, {
      ...netCfg,
      headers: {
        'Accept-Encoding': 'gzip',
        'af-ac-enc-sz-token': sap.szToken,
        'Cache-Control': 'no-cache, no-store',
        'client-info': sap.clientInfo,
        'Content-Type': 'application/json; charset=UTF-8',
        Cookie: syncedCookie,
        'User-Agent': sap.userAgent,
        'X-CSRFToken': csrfCookie,
        'CSRF-token': effectiveCsrf,
        'Affiliate-Program-Type': '1',
        'X-SAP-Type': '1',
        'X-Shopee-Client-Timezone': timezone,
        ...sap.signedHeaders
      }
    });
  };

  try {
    const signedRes = await sendSignedWithCookie(cookie);
    const okSigned =
      signedRes.status === 200 &&
      signedRes.data &&
      typeof signedRes.data === 'object' &&
      signedRes.data.data &&
      !isShopeeCaptchaResponse(signedRes.data, signedRes.status);

    if (okSigned) {
      // Lưu lại AC_CERT_D tươi vừa vượt qua để chia sẻ cho các tài khoản cùng thị trường (kể cả nick dính Captcha trắng)
      const ownAc = extractAcCertD(cookie);
      if (ownAc) cacheAcCertD(cc, ownAc, 'sap_success');
      return { res: signedRes, usedSap: true, usedSharedAcCert: false };
    }

    // Nếu vẫn bị 418 / 90309999 -> tự động ghép AC_CERT_D tươi đang có sẵn trong kho của đúng thị trường đó (giữ nguyên SPC_F & auth gốc!)
    if (isShopeeCaptchaResponse(signedRes.data, signedRes.status)) {
      const cachedAc = getCachedAcCertD(cc);
      const currentAc = extractAcCertD(cookie);
      if (cachedAc && cachedAc !== currentAc) {
        const graftedCookie = replaceAcCertD(cookie, cachedAc);
        const graftedRes = await sendSignedWithCookie(graftedCookie);
        const okGrafted =
          graftedRes.status === 200 &&
          graftedRes.data &&
          typeof graftedRes.data === 'object' &&
          graftedRes.data.data &&
          !isShopeeCaptchaResponse(graftedRes.data, graftedRes.status);
        if (okGrafted) {
          return { res: graftedRes, usedSap: true, usedSharedAcCert: true, effectiveCookie: graftedCookie };
        }
      }
    }

    return { res: signedRes, usedSap: true, usedSharedAcCert: false };
  } catch (sapErr) {
    if (unsignedRes) {
      return { res: unsignedRes, usedSap: false, sapError: sapErr.message };
    }
    throw sapErr;
  }
}

module.exports = {
  MOBILE_WEBVIEW_UA,
  COUNTRY_TIMEZONES,
  isShopeeCaptchaResponse,
  resolvePhoneSignGateway,
  signRequestViaPhoneSign,
  postAffiliateMcnGql,
  extractAcCertD,
  replaceAcCertD,
  cacheAcCertD,
  getCachedAcCertD,
  getAcCertCacheStats
};
