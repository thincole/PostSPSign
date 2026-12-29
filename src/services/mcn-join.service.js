const axios = require('axios');
const { HttpsProxyAgent } = require('https-proxy-agent');
const { SocksProxyAgent } = require('socks-proxy-agent');
const db = require('../database/connection');
const User = require('../models/user.model');
const shopeeMcnGql = require('./shopee-mcn-gql.service');
const shopeeCaptchaService = require('./shopee-captcha.service');

const COUNTRY_MCN_MAP = {
  vn: { code: 'vn', label: 'Vietnam', tld: 'vn', appId: 'com.shopee.vn' },
  ph: { code: 'ph', label: 'Philippines', tld: 'ph', appId: 'com.shopee.ph' },
  my: { code: 'my', label: 'Malaysia', tld: 'com.my', appId: 'com.shopee.my' },
  th: { code: 'th', label: 'Thailand', tld: 'co.th', appId: 'com.shopee.th' },
  id: { code: 'id', label: 'Indonesia', tld: 'co.id', appId: 'com.shopee.id' },
  sg: { code: 'sg', label: 'Singapore', tld: 'sg', appId: 'com.shopee.sg' },
  br: { code: 'br', label: 'Brazil', tld: 'com.br', appId: 'com.shopee.br' },
  tw: { code: 'tw', label: 'Taiwan', tld: 'tw', appId: 'com.shopee.tw' },
  mx: { code: 'mx', label: 'Mexico', tld: 'com.mx', appId: 'com.shopee.mx' },
  ar: { code: 'ar', label: 'Argentina', tld: 'com.ar', appId: 'com.shopee.ar' }
};

const MOBILE_WEBVIEW_UA =
  'Mozilla/5.0 (Linux; Android 13; TIGER 10) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/121.0.0.0 Mobile Safari/537.36 Shopee';

const CONCURRENCY = Math.max(1, parseInt(process.env.MCN_JOIN_CONCURRENCY || '8', 10) || 8);
const REQUEST_TIMEOUT_MS = 14000;

const MCN_CHECK_INVITE_QUERY = `query mcnPendingPartnershipInvitationList($pagination: MCNPaginationInput) {
  mcnPendingPartnershipInvitationList(pagination: $pagination) {
    invitationDetailList {
      mcnBasicInfo {
        mcnId
        mcnName
        mcnLogo
      }
      invitationDetail {
        requestId
        requestType
        requestStatus
        operatorType
        reason
        createTime
        expiredTime
        newMcnFeeRatePercent
        oldMcnFeeRatePercent
        displayLeftExpiredDays
      }
    }
    pagination {
      totalCount
      pageNum
      pageSize
    }
  }
  mcnOngoingPartnershipDetailAndPendingRequest {
    partnershipDetail {
      mcnId
      affiliateId
      partnershipId
      mcnFeeRatePercent
      startDateTimestamp
      endDateTimestamp
      displayPartnershipLeftExpiredDays
    }
    mcnBasicInfo {
      mcnId
      mcnName
      mcnLogo
    }
    pendingRequest {
      requestId
      requestType
      requestStatus
      operatorType
      reason
      createTime
      expiredTime
      newMcnFeeRatePercent
      oldMcnFeeRatePercent
      displayLeftExpiredDays
    }
  }
  mcnEntryPointInfo {
    isHaveOngoingPartnership
    pendingRequestCount
    isVisible
  }
}`;

const MCN_REPLY_MUTATION = `mutation mcnKOLReplyToMCNRequest($requestId: Long!, $mcnId: Long!, $isAccept: Boolean!, $requestType: RequestType!) {
  mcnKOLReplyToMCNRequest(
    requestId: $requestId
    mcnId: $mcnId
    isAccept: $isAccept
    requestType: $requestType
  ) {
    isSuccess
  }
}`;

let batchJob = {
  jobId: 0,
  mode: 'idle', // 'check' | 'accept'
  country: 'vn',
  running: false,
  stopRequested: false,
  total: 0,
  done: 0,
  stats: {
    hasInvitation: 0,
    joined: 0,
    inMcn: 0,
    noInvitation: 0,
    captcha: 0,
    cookieError: 0,
    error: 0
  },
  startedAt: null,
  finishedAt: null,
  results: []
};

// Lưu map idx -> cookie tạm trong bộ nhớ cho phiên check gần nhất để nút "Tham gia" từng dòng / tất cả không phải đẩy lại cookie thừa
let sessionCookieMap = new Map();

function getCountryMeta(countryCode) {
  const key = String(countryCode || 'vn').trim().toLowerCase();
  return COUNTRY_MCN_MAP[key] || COUNTRY_MCN_MAP.vn;
}

function parseRawProxyToAgent(raw) {
  const s = String(raw || '').trim();
  if (!s) return null;

  let scheme = 'http';
  let body = s;
  const schemeMatch = s.match(/^([a-z0-9]+):\/\/(.*)$/i);
  if (schemeMatch) {
    scheme = schemeMatch[1].toLowerCase();
    body = schemeMatch[2];
  }

  let proxyUrl = '';
  if (body.includes('@')) {
    proxyUrl = `${scheme}://${body}`;
  } else {
    const parts = body.split(':');
    if (parts.length >= 4) {
      const host = parts[0];
      const port = parts[1];
      const user = parts[2];
      const pass = parts.slice(3).join(':');
      proxyUrl = `${scheme}://${encodeURIComponent(user)}:${encodeURIComponent(pass)}@${host}:${port}`;
    } else if (parts.length >= 2) {
      proxyUrl = `${scheme}://${parts[0]}:${parts[1]}`;
    } else {
      return null;
    }
  }

  if (scheme.startsWith('socks')) {
    return new SocksProxyAgent(proxyUrl);
  }
  return new HttpsProxyAgent(proxyUrl);
}

function isProxyTransportError(err, httpStatus) {
  if (httpStatus === 407 || httpStatus === 429 || httpStatus === 502 || httpStatus === 503 || httpStatus === 504) {
    return true;
  }
  if (!err) return false;
  const code = String(err?.code || err?.message || '').toUpperCase();
  return (
    code.includes('ETIMEDOUT') ||
    code.includes('ECONNRESET') ||
    code.includes('ECONNREFUSED') ||
    code.includes('EAI_AGAIN') ||
    code.includes('ENOTFOUND') ||
    code.includes('407') ||
    code.includes('PROXY') ||
    code.includes('TIMEOUT') ||
    code.includes('SOCKET HANG UP') ||
    code.includes('EPROTO')
  );
}

function loadProxyPool() {
  return new Promise((resolve) => {
    try {
      const conn = db.getConnection();
      if (!conn) return resolve([]);
      conn.all('SELECT proxy FROM proxies WHERE proxy IS NOT NULL AND length(trim(proxy)) > 0', [], (err, rows) => {
        if (err || !Array.isArray(rows)) return resolve([]);
        const list = rows.map((r) => String(r.proxy || '').trim()).filter(Boolean);
        // Fisher-Yates shuffle
        for (let i = list.length - 1; i > 0; i--) {
          const j = Math.floor(Math.random() * (i + 1));
          [list[i], list[j]] = [list[j], list[i]];
        }
        resolve(list);
      });
    } catch (_) {
      resolve([]);
    }
  });
}

function buildProxyCandidates(proxyPool, seedIdx) {
  const candidates = [];
  if (Array.isArray(proxyPool) && proxyPool.length > 0) {
    const p1 = proxyPool[seedIdx % proxyPool.length];
    const a1 = parseRawProxyToAgent(p1);
    if (a1) candidates.push({ raw: p1, agent: a1 });
    if (proxyPool.length > 1) {
      const p2 = proxyPool[(seedIdx + Math.max(1, Math.floor(proxyPool.length / 2))) % proxyPool.length];
      if (p2 !== p1) {
        const a2 = parseRawProxyToAgent(p2);
        if (a2) candidates.push({ raw: p2, agent: a2 });
      }
    }
  }
  candidates.push({ raw: 'direct', agent: null });
  return candidates;
}

function parseCookieLines(rawText) {
  const lines = String(rawText || '').split(/\r?\n/);
  const items = [];
  for (const rawLine of lines) {
    const trimmed = rawLine.trim();
    if (!trimmed) continue;

    let label = '';
    let cookie = trimmed;

    // Hỗ trợ định dạng "username|cookie..." hoặc "username\tcookie..." (phần nhãn không chứa dấu '=')
    const pipeIdx = trimmed.indexOf('|');
    if (pipeIdx > 0 && pipeIdx < 80) {
      const left = trimmed.slice(0, pipeIdx).trim();
      const right = trimmed.slice(pipeIdx + 1).trim();
      if (left && !left.includes('=') && right.includes('=')) {
        label = left;
        cookie = right;
      }
    } else {
      const tabIdx = trimmed.indexOf('\t');
      if (tabIdx > 0 && tabIdx < 80) {
        const left = trimmed.slice(0, tabIdx).trim();
        const right = trimmed.slice(tabIdx + 1).trim();
        if (left && !left.includes('=') && right.includes('=')) {
          label = left;
          cookie = right;
        }
      }
    }

    items.push({
      idx: items.length + 1,
      label,
      cookie,
      cookiePreview: cookie.length > 42 ? cookie.slice(0, 42) + '...' : cookie
    });
  }
  return items;
}

function syncFreshCookieToUsersDb(oldCookie, newCookie) {
  return new Promise((resolve) => {
    try {
      const m =
        String(newCookie || '').match(/(?:^|;\s*)SPC_U=(\d+)/) ||
        String(oldCookie || '').match(/(?:^|;\s*)SPC_U=(\d+)/);
      if (!m || !m[1]) return resolve(0);
      const spcU = m[1];
      const conn = db.getConnection();
      if (!conn) return resolve(0);
      conn.all(
        'SELECT id FROM users WHERE cookie LIKE ?',
        [`%SPC_U=${spcU}%`],
        async (err, rows) => {
          if (err || !Array.isArray(rows) || rows.length === 0) return resolve(0);
          let updated = 0;
          for (const r of rows) {
            try {
              await User.updateCookie(r.id, newCookie);
              updated++;
            } catch (_) {}
          }
          resolve(updated);
        }
      );
    } catch (_) {
      resolve(0);
    }
  });
}

function applySeedCookieForCountry(countryCode, seedCookie) {
  const raw = String(seedCookie || '').trim();
  if (!raw) return false;
  const cc = getCountryMeta(countryCode).code;
  let acVal = shopeeMcnGql.extractAcCertD(raw);
  // Hỗ trợ dán trực tiếp chuỗi giá trị AC_CERT_D trần (bắt đầu bằng gqR...) hoặc nguyên dòng cookie đầy đủ
  if (!acVal && !raw.includes('=') && raw.length >= 100) {
    acVal = raw;
  }
  if (acVal && acVal.length >= 100) {
    return shopeeMcnGql.cacheAcCertD(cc, acVal, 'user_seed');
  }
  return false;
}

function normalizeCookieError(gqlPayload, profPayload, httpStatus, extra = {}) {
  const err0 = gqlPayload?.errors?.[0];
  const extCode = String(err0?.extensions?.code || '');
  const msg = String(err0?.message || gqlPayload?.msg || profPayload?.msg || '');
  if (
    extCode === '30002' ||
    /cookie\s*incorrect|not\s*login|unauth|invalid\s*cookie|login\s*required/i.test(msg) ||
    httpStatus === 401
  ) {
    return { isCookieError: true, isCaptcha: false, isHardWhiteCaptcha: false, message: 'Cookie hết hạn hoặc sai thị trường' };
  }
  if (
    shopeeMcnGql.isShopeeCaptchaResponse(gqlPayload, httpStatus) ||
    shopeeMcnGql.isShopeeCaptchaResponse(profPayload, httpStatus)
  ) {
    const actionType = Number(gqlPayload?.action_type ?? gqlPayload?.['0'] ?? 0);
    const isHardWhite = actionType === 2 && Boolean(extra.triedSharedAcCert);
    return {
      isCookieError: false,
      isCaptcha: true,
      isHardWhiteCaptcha: isHardWhite,
      message: isHardWhite
        ? 'Captcha trắng cứng cấp TK (action_type=2) — Shopee khóa trực tiếp UID này (không nhận AC_CERT_D mồi, kể cả trên mcn.toolshopee.vn)'
        : 'Cần giải Captcha (90309999) — Dán 1 cookie mồi có AC_CERT_D tươi cùng thị trường hoặc bấm 🧩 Giải Captcha (SPCap)'
    };
  }
  if (httpStatus === 403) {
    return { isCookieError: false, isCaptcha: false, isHardWhiteCaptcha: false, message: `Shopee chặn yêu cầu (HTTP ${httpStatus})` };
  }
  return {
    isCookieError: false,
    isCaptcha: false,
    isHardWhiteCaptcha: false,
    message: msg || (gqlPayload?.error ? `Shopee error ${gqlPayload.error}` : `HTTP ${httpStatus}`)
  };
}

function buildNetConfig(agent) {
  return {
    timeout: REQUEST_TIMEOUT_MS,
    proxy: false,
    validateStatus: () => true,
    ...(agent ? { httpAgent: agent, httpsAgent: agent } : {})
  };
}

function buildRnHeaders(cookie, appId, csrfCookie, csrfToken, isJson = false) {
  const h = {
    Cookie: cookie,
    'User-Agent': MOBILE_WEBVIEW_UA,
    'Affiliate-Program-Type': '1',
    'x-api-source': 'rn',
    'x-requested-with': appId
  };
  if (isJson) {
    h['Content-Type'] = 'application/json; charset=UTF-8';
    h['X-CSRFToken'] = csrfCookie || '';
    h['CSRF-token'] = csrfToken || csrfCookie || '';
  }
  return h;
}

async function fetchProfileAndCsrf(baseOrigin, appId, cookie, netCfg) {
  const csrfCookie = (cookie.match(/csrftoken=([^;]+)/) || [])[1] || '';
  const profRes = await axios.get(`${baseOrigin}/api/v3/user/profile`, {
    ...netCfg,
    headers: buildRnHeaders(cookie, appId, csrfCookie, csrfCookie, false)
  });
  const csrfToken = profRes.headers?.['csrf-token'] || csrfCookie;
  const pData = profRes.data?.data || {};
  return {
    status: profRes.status,
    raw: profRes.data,
    csrfCookie,
    csrfToken,
    username: pData.shopee_user_name || pData.nick_name || pData.name || '',
    affiliateId: pData.affiliate_id ? String(pData.affiliate_id) : '',
    userId: pData.user_id ? String(pData.user_id) : ''
  };
}

function extractInvitations(gqlData) {
  const invitations = [];
  const seenReqIds = new Set();

  const rawList = gqlData?.mcnPendingPartnershipInvitationList?.invitationDetailList;
  if (Array.isArray(rawList)) {
    for (const item of rawList) {
      const basic = item?.mcnBasicInfo || {};
      const det = item?.invitationDetail || {};
      const reqId = det.requestId ? String(det.requestId) : '';
      const mcnId = basic.mcnId ? String(basic.mcnId) : '';
      if (!reqId || !mcnId || seenReqIds.has(reqId)) continue;
      seenReqIds.add(reqId);
      invitations.push({
        requestId: reqId,
        mcnId,
        mcnName: basic.mcnName || `MCN #${mcnId}`,
        mcnLogo: basic.mcnLogo || '',
        requestType: det.requestType || 'InvitationRequest',
        requestStatus: det.requestStatus || 'RequestPending',
        operatorType: det.operatorType || 'MCN',
        source: 'pending_list',
        feeRatePercent:
          det.newMcnFeeRatePercent !== undefined && det.newMcnFeeRatePercent !== null
            ? Number(det.newMcnFeeRatePercent)
            : null,
        oldFeeRatePercent:
          det.oldMcnFeeRatePercent !== undefined && det.oldMcnFeeRatePercent !== null
            ? Number(det.oldMcnFeeRatePercent)
            : null,
        createTime: det.createTime ? Number(det.createTime) : null,
        expiredTime: det.expiredTime ? Number(det.expiredTime) : null,
        leftExpiredDays:
          det.displayLeftExpiredDays !== undefined && det.displayLeftExpiredDays !== null
            ? Number(det.displayLeftExpiredDays)
            : null,
        partnershipExpiredDays: null,
        reason: det.reason || ''
      });
    }
  }

  // Kiểm tra thêm pendingRequest trong mcnOngoingPartnershipDetailAndPendingRequest (trường hợp lời mời gia hạn/điều chỉnh phí từ MCN)
  const ongoing = gqlData?.mcnOngoingPartnershipDetailAndPendingRequest;
  const pr = ongoing?.pendingRequest;
  if (
    pr &&
    pr.requestId &&
    (!pr.requestStatus ||
      pr.requestStatus === 'RequestPending' ||
      pr.requestStatus === 'RequestPendingUntilPartnershipExpired') &&
    pr.operatorType !== 'KOL' &&
    !seenReqIds.has(String(pr.requestId))
  ) {
    const mcnId = ongoing?.mcnBasicInfo?.mcnId || ongoing?.partnershipDetail?.mcnId;
    if (mcnId) {
      seenReqIds.add(String(pr.requestId));
      const pd = ongoing?.partnershipDetail;
      const partnershipExpiredDays =
        pd?.displayPartnershipLeftExpiredDays !== undefined && pd?.displayPartnershipLeftExpiredDays !== null
          ? Number(pd.displayPartnershipLeftExpiredDays)
          : pd?.endDateTimestamp
          ? Math.floor((Number(pd.endDateTimestamp) * 1000 - Date.now()) / 86400000)
          : null;
      invitations.push({
        requestId: String(pr.requestId),
        mcnId: String(mcnId),
        mcnName: ongoing?.mcnBasicInfo?.mcnName || `MCN #${mcnId}`,
        mcnLogo: ongoing?.mcnBasicInfo?.mcnLogo || '',
        requestType: pr.requestType || 'InvitationRequest',
        requestStatus: pr.requestStatus || 'RequestPending',
        operatorType: pr.operatorType || 'MCN',
        source: 'ongoing_partnership',
        feeRatePercent:
          pr.newMcnFeeRatePercent !== undefined && pr.newMcnFeeRatePercent !== null
            ? Number(pr.newMcnFeeRatePercent)
            : null,
        oldFeeRatePercent:
          pr.oldMcnFeeRatePercent !== undefined && pr.oldMcnFeeRatePercent !== null
            ? Number(pr.oldMcnFeeRatePercent)
            : null,
        createTime: pr.createTime ? Number(pr.createTime) : null,
        expiredTime: pr.expiredTime ? Number(pr.expiredTime) : null,
        leftExpiredDays:
          pr.displayLeftExpiredDays !== undefined && pr.displayLeftExpiredDays !== null
            ? Number(pr.displayLeftExpiredDays)
            : null,
        partnershipExpiredDays,
        reason: pr.reason || ''
      });
    }
  }

  return invitations;
}

function extractOngoingMcn(gqlData) {
  const ongoing = gqlData?.mcnOngoingPartnershipDetailAndPendingRequest;
  const pd = ongoing?.partnershipDetail;
  if (!pd || !Number(pd.endDateTimestamp)) return null;
  const endTs = Number(pd.endDateTimestamp);
  const daysLeft =
    pd.displayPartnershipLeftExpiredDays !== undefined && pd.displayPartnershipLeftExpiredDays !== null
      ? Number(pd.displayPartnershipLeftExpiredDays)
      : Math.floor((endTs * 1000 - Date.now()) / 86400000);
  return {
    mcnId: pd.mcnId ? String(pd.mcnId) : (ongoing?.mcnBasicInfo?.mcnId ? String(ongoing.mcnBasicInfo.mcnId) : ''),
    mcnName: ongoing?.mcnBasicInfo?.mcnName || '',
    partnershipId: pd.partnershipId ? String(pd.partnershipId) : '',
    feeRatePercent:
      pd.mcnFeeRatePercent !== undefined && pd.mcnFeeRatePercent !== null ? Number(pd.mcnFeeRatePercent) : null,
    startDateTimestamp: pd.startDateTimestamp ? Number(pd.startDateTimestamp) : null,
    endDateTimestamp: endTs,
    daysLeft
  };
}

async function checkCookieInvitation(item, countryCode, proxyPool = [], options = {}) {
  const { tld, appId, code } = getCountryMeta(countryCode);
  const baseOrigin = `https://affiliate.shopee.${tld}`;
  const autoSolveCaptcha = Boolean(options && options.autoSolveCaptcha);
  const preferSap = Boolean(options && options.preferSap);
  let activeCookie = String(item.cookie || '').trim();
  const baseResult = {
    idx: item.idx,
    label: item.label || '',
    cookiePreview: item.cookiePreview || (activeCookie.length > 42 ? activeCookie.slice(0, 42) + '...' : activeCookie),
    country: code,
    username: '',
    affiliateId: '',
    status: 'error', // 'has_invitation' | 'in_mcn' | 'no_invitation' | 'captcha' | 'cookie_error' | 'error'
    invitations: [],
    ongoingMcn: null,
    pendingRequestCount: 0,
    joinStatus: null, // null | 'joined' | 'failed'
    usedSap: false,
    usedSharedAcCert: false,
    captchaSolved: false,
    cookieUpdated: false,
    message: ''
  };

  if (!activeCookie || !activeCookie.includes('=')) {
    return { ...baseResult, status: 'cookie_error', message: 'Cookie không hợp lệ' };
  }

  const gqlBody = {
    operationName: 'mcnPendingPartnershipInvitationList',
    query: MCN_CHECK_INVITE_QUERY,
    variables: {
      pagination: {
        pageNum: '1',
        pageSize: '20'
      }
    }
  };

  const candidates = buildProxyCandidates(proxyPool, item.idx || 0);
  let lastErr = { isCookieError: false, isCaptcha: false, message: 'Lỗi kết nối' };
  let lastProf = null;
  let captchaSolved = false;
  let cookieUpdated = false;

  const parseSuccessPayload = (payload, prof, usedSap, usedSharedAcCert = false) => {
    const invitations = extractInvitations(payload.data);
    const ongoingMcn = extractOngoingMcn(payload.data);
    const pendingRequestCount = Number(payload.data?.mcnEntryPointInfo?.pendingRequestCount || invitations.length);
    const username = prof?.username || item.label || (prof?.affiliateId ? `Aff#${prof.affiliateId}` : '');
    const affiliateId = prof?.affiliateId || '';
    const extraFlags = { usedSap: !!usedSap, usedSharedAcCert: !!usedSharedAcCert, captchaSolved, cookieUpdated };

    if (invitations.length > 0) {
      return {
        ...baseResult,
        ...extraFlags,
        username,
        affiliateId,
        status: 'has_invitation',
        invitations,
        ongoingMcn,
        pendingRequestCount,
        message: `Có ${invitations.length} lời mời đang chờ (${invitations.map((x) => x.mcnName).join(', ')})`
      };
    }

    if (ongoingMcn) {
      return {
        ...baseResult,
        ...extraFlags,
        username,
        affiliateId,
        status: 'in_mcn',
        invitations: [],
        ongoingMcn,
        pendingRequestCount: 0,
        message: `Đang trong MCN: ${ongoingMcn.mcnName || ongoingMcn.mcnId} (còn ${ongoingMcn.daysLeft} ngày)`
      };
    }

    if (payload?.errors?.length) {
      const parsedErr = normalizeCookieError(payload, prof?.raw, 200);
      return {
        ...baseResult,
        ...extraFlags,
        username,
        affiliateId,
        status: parsedErr.isCaptcha ? 'captcha' : (parsedErr.isCookieError ? 'cookie_error' : 'error'),
        message: parsedErr.message
      };
    }

    return {
      ...baseResult,
      ...extraFlags,
      username,
      affiliateId,
      status: 'no_invitation',
      invitations: [],
      ongoingMcn: null,
      pendingRequestCount: 0,
      message: 'Không có lời mời MCN nào'
    };
  };

  for (let c = 0; c < candidates.length; c++) {
    const proxyRaw = candidates[c].raw;
    const netCfg = buildNetConfig(candidates[c].agent);
    try {
      let prof = await fetchProfileAndCsrf(baseOrigin, appId, activeCookie, netCfg);
      if (isProxyTransportError(null, prof.status) && c < candidates.length - 1) {
        lastErr = { isCookieError: false, isCaptcha: false, message: `HTTP ${prof.status}` };
        continue;
      }
      lastProf = prof;

      let gqlWrap = await shopeeMcnGql.postAffiliateMcnGql({
        baseOrigin,
        queryParam: 'mcnPendingPartnershipInvitationList',
        bodyObj: gqlBody,
        cookie: activeCookie,
        countryCode: code,
        appId,
        csrfCookie: prof.csrfCookie,
        csrfToken: prof.csrfToken,
        netCfg,
        preferSap
      });
      let gqlRes = gqlWrap.res;

      if (isProxyTransportError(null, gqlRes.status) && c < candidates.length - 1) {
        lastErr = { isCookieError: false, isCaptcha: false, message: `HTTP ${gqlRes.status}` };
        continue;
      }

      let payload = gqlRes.data;
      if (gqlRes.status === 200 && payload?.data) {
        const resParsed = parseSuccessPayload(payload, prof, gqlWrap.usedSap, gqlWrap.usedSharedAcCert);
        if (resParsed.status !== 'captcha' || !autoSolveCaptcha) {
          return resParsed;
        }
        lastErr = { isCookieError: false, isCaptcha: true, message: resParsed.message };
      } else {
        lastErr = normalizeCookieError(payload, prof.raw, gqlRes.status, {
          triedSharedAcCert: Boolean(shopeeMcnGql.getCachedAcCertD(code))
        });
      }

      // Tự động kéo Captcha bằng SPCap nếu dính 90309999 / 418 và đã bật autoSolveCaptcha
      if (lastErr.isCaptcha && autoSolveCaptcha) {
        const solved = await shopeeCaptchaService.solveAccountCaptchaForCookie({
          cookie: activeCookie,
          country: code,
          proxy: proxyRaw !== 'direct' ? proxyRaw : '',
          username: prof.username || item.label || ''
        });

        if (solved && solved.success && solved.cookie) {
          const oldCookie = activeCookie;
          activeCookie = solved.cookie;
          item.cookie = activeCookie;
          item.cookiePreview = activeCookie.length > 42 ? activeCookie.slice(0, 42) + '...' : activeCookie;
          baseResult.cookiePreview = item.cookiePreview;
          captchaSolved = true;
          cookieUpdated = true;

          if (item.idx && sessionCookieMap.has(Number(item.idx))) {
            const cached = sessionCookieMap.get(Number(item.idx));
            sessionCookieMap.set(Number(item.idx), {
              ...cached,
              cookie: activeCookie,
              cookiePreview: item.cookiePreview
            });
          }
          await syncFreshCookieToUsersDb(oldCookie, activeCookie);

          prof = await fetchProfileAndCsrf(baseOrigin, appId, activeCookie, netCfg).catch(() => prof);
          lastProf = prof;

          gqlWrap = await shopeeMcnGql.postAffiliateMcnGql({
            baseOrigin,
            queryParam: 'mcnPendingPartnershipInvitationList',
            bodyObj: gqlBody,
            cookie: activeCookie,
            countryCode: code,
            appId,
            csrfCookie: prof.csrfCookie,
            csrfToken: prof.csrfToken,
            netCfg,
            preferSap: true
          });
          gqlRes = gqlWrap.res;
          payload = gqlRes.data;

          if (gqlRes.status === 200 && payload?.data) {
            return parseSuccessPayload(payload, prof, gqlWrap.usedSap, gqlWrap.usedSharedAcCert);
          }
          lastErr = normalizeCookieError(payload, prof.raw, gqlRes.status);
          if (lastErr.isCaptcha) {
            lastErr.message = `Đã kéo Captcha (${solved.message || 'OK'}) nhưng Shopee vẫn chặn (HTTP ${gqlRes.status})`;
          }
        } else {
          lastErr = {
            isCookieError: false,
            isCaptcha: true,
            message: solved?.error || 'Tự kéo Captcha (SPCap) chưa thành công'
          };
        }
      }
      break;
    } catch (err) {
      lastErr = { isCookieError: false, isCaptcha: false, message: err.code || err.message || 'Lỗi kết nối' };
      if (isProxyTransportError(err, null) && c < candidates.length - 1) {
        continue;
      }
      break;
    }
  }

  return {
    ...baseResult,
    username: lastProf?.username || item.label || (lastProf?.affiliateId ? `Aff#${lastProf.affiliateId}` : ''),
    affiliateId: lastProf?.affiliateId || '',
    captchaSolved,
    cookieUpdated,
    status: lastErr.isCaptcha ? 'captcha' : (lastErr.isCookieError ? 'cookie_error' : 'error'),
    message: lastErr.message
  };
}

async function acceptSingleInvitation({
  country,
  cookie,
  requestId,
  mcnId,
  requestType = 'InvitationRequest',
  proxyPool = [],
  seedIdx = 0,
  autoSolveCaptcha = false,
  username = ''
}) {
  const { tld, appId, code } = getCountryMeta(country);
  const baseOrigin = `https://affiliate.shopee.${tld}`;
  let activeCookie = String(cookie || '').trim();
  if (!activeCookie) {
    return { success: false, isCookieError: true, isCaptcha: false, message: 'Thiếu cookie' };
  }
  if (!requestId || !mcnId) {
    return { success: false, isCookieError: false, isCaptcha: false, message: 'Thiếu requestId hoặc mcnId' };
  }

  const gqlBody = {
    operationName: 'mcnKOLReplyToMCNRequest',
    query: MCN_REPLY_MUTATION,
    variables: {
      requestId: String(requestId),
      mcnId: String(mcnId),
      isAccept: true,
      requestType: String(requestType || 'InvitationRequest')
    }
  };

  const candidates = buildProxyCandidates(proxyPool, seedIdx);
  let lastErr = { isCookieError: false, isCaptcha: false, message: 'Lỗi kết nối' };
  let captchaSolved = false;
  let cookieUpdated = false;

  for (let c = 0; c < candidates.length; c++) {
    const proxyRaw = candidates[c].raw;
    const netCfg = buildNetConfig(candidates[c].agent);
    try {
      let prof = await fetchProfileAndCsrf(baseOrigin, appId, activeCookie, netCfg);
      if (isProxyTransportError(null, prof.status) && c < candidates.length - 1) {
        lastErr = { isCookieError: false, isCaptcha: false, message: `HTTP ${prof.status}` };
        continue;
      }

      let gqlWrap = await shopeeMcnGql.postAffiliateMcnGql({
        baseOrigin,
        queryParam: 'mcnKOLReplyToMCNRequest',
        bodyObj: gqlBody,
        cookie: activeCookie,
        countryCode: code,
        appId,
        csrfCookie: prof.csrfCookie,
        csrfToken: prof.csrfToken,
        netCfg
      });
      let gqlRes = gqlWrap.res;

      if (isProxyTransportError(null, gqlRes.status) && c < candidates.length - 1) {
        lastErr = { isCookieError: false, isCaptcha: false, message: `HTTP ${gqlRes.status}` };
        continue;
      }

      let payload = gqlRes.data;
      let reply = payload?.data?.mcnKOLReplyToMCNRequest;
      if (gqlRes.status === 200 && reply && reply.isSuccess === true) {
        return {
          success: true,
          isCookieError: false,
          isCaptcha: false,
          usedSap: !!gqlWrap.usedSap,
          captchaSolved,
          cookieUpdated,
          username: prof.username || '',
          affiliateId: prof.affiliateId || '',
          message: 'Đã chấp nhận tham gia MCN thành công'
        };
      }

      lastErr = normalizeCookieError(payload, prof.raw, gqlRes.status);
      if (lastErr.isCaptcha && autoSolveCaptcha) {
        const solved = await shopeeCaptchaService.solveAccountCaptchaForCookie({
          cookie: activeCookie,
          country: code,
          proxy: proxyRaw !== 'direct' ? proxyRaw : '',
          username: prof.username || username || ''
        });
        if (solved && solved.success && solved.cookie) {
          const oldCookie = activeCookie;
          activeCookie = solved.cookie;
          captchaSolved = true;
          cookieUpdated = true;
          await syncFreshCookieToUsersDb(oldCookie, activeCookie);

          prof = await fetchProfileAndCsrf(baseOrigin, appId, activeCookie, netCfg).catch(() => prof);
          gqlWrap = await shopeeMcnGql.postAffiliateMcnGql({
            baseOrigin,
            queryParam: 'mcnKOLReplyToMCNRequest',
            bodyObj: gqlBody,
            cookie: activeCookie,
            countryCode: code,
            appId,
            csrfCookie: prof.csrfCookie,
            csrfToken: prof.csrfToken,
            netCfg,
            preferSap: true
          });
          gqlRes = gqlWrap.res;
          payload = gqlRes.data;
          reply = payload?.data?.mcnKOLReplyToMCNRequest;
          if (gqlRes.status === 200 && reply && reply.isSuccess === true) {
            return {
              success: true,
              isCookieError: false,
              isCaptcha: false,
              usedSap: !!gqlWrap.usedSap,
              captchaSolved: true,
              cookieUpdated: true,
              newCookie: activeCookie,
              username: prof.username || '',
              affiliateId: prof.affiliateId || '',
              message: 'Đã tự giải Captcha (SPCap) & chấp nhận tham gia MCN thành công'
            };
          }
          lastErr = normalizeCookieError(payload, prof.raw, gqlRes.status);
        } else {
          lastErr = {
            isCookieError: false,
            isCaptcha: true,
            message: solved?.error || 'Tự kéo Captcha (SPCap) chưa thành công'
          };
        }
      }

      if (gqlRes.status === 200 && reply && reply.isSuccess === false && !payload?.errors?.length) {
        lastErr = { isCookieError: false, isCaptcha: false, message: 'Shopee từ chối chấp nhận lời mời (isSuccess=false)' };
      }
      break;
    } catch (err) {
      lastErr = { isCookieError: false, isCaptcha: false, message: err.code || err.message || 'Lỗi kết nối' };
      if (isProxyTransportError(err, null) && c < candidates.length - 1) {
        continue;
      }
      break;
    }
  }

  return {
    success: false,
    isCookieError: lastErr.isCookieError,
    isCaptcha: !!lastErr.isCaptcha,
    captchaSolved,
    cookieUpdated,
    ...(cookieUpdated ? { newCookie: activeCookie } : {}),
    message: lastErr.message
  };
}

function getBatchStatus(sinceIndex = 0) {
  const idx = Math.max(0, parseInt(sinceIndex, 10) || 0);
  return {
    jobId: batchJob.jobId,
    mode: batchJob.mode,
    country: batchJob.country,
    running: batchJob.running,
    stopRequested: batchJob.stopRequested,
    total: batchJob.total,
    done: batchJob.done,
    stats: { ...batchJob.stats },
    startedAt: batchJob.startedAt,
    finishedAt: batchJob.finishedAt,
    nextIndex: batchJob.results.length,
    results: batchJob.results.slice(idx)
  };
}

function stopBatch() {
  if (batchJob.running) {
    batchJob.stopRequested = true;
    return { success: true, message: 'Đang dừng tiến trình MCN...' };
  }
  return { success: true, message: 'Không có tiến trình nào đang chạy' };
}

function tallyStatus(result) {
  if (result.joinStatus === 'joined') {
    batchJob.stats.joined++;
  } else if (result.status === 'has_invitation') {
    batchJob.stats.hasInvitation++;
  } else if (result.status === 'in_mcn') {
    batchJob.stats.inMcn++;
  } else if (result.status === 'no_invitation') {
    batchJob.stats.noInvitation++;
  } else if (result.status === 'captcha') {
    batchJob.stats.captcha++;
  } else if (result.status === 'cookie_error') {
    batchJob.stats.cookieError++;
  } else {
    batchJob.stats.error++;
  }
}

async function startCheckBatch({ country, cookiesText, seedCookie = '', autoSolveCaptcha = false }) {
  if (batchJob.running) {
    return { alreadyRunning: true, ...getBatchStatus(0) };
  }

  const items = parseCookieLines(cookiesText);
  if (items.length === 0) {
    throw new Error('Vui lòng nhập ít nhất 1 cookie (mỗi dòng 1 cookie)');
  }

  const meta = getCountryMeta(country);
  applySeedCookieForCountry(meta.code, seedCookie);
  sessionCookieMap = new Map();
  for (const it of items) {
    sessionCookieMap.set(it.idx, it);
  }

  const jobId = batchJob.jobId + 1;
  batchJob = {
    jobId,
    mode: 'check',
    country: meta.code,
    running: true,
    stopRequested: false,
    total: items.length,
    done: 0,
    stats: {
      hasInvitation: 0,
      joined: 0,
      inMcn: 0,
      noInvitation: 0,
      captcha: 0,
      cookieError: 0,
      error: 0
    },
    startedAt: Date.now(),
    finishedAt: null,
    results: []
  };

  const proxyPool = await loadProxyPool();
  let cursor = 0;

  const worker = async () => {
    while (true) {
      if (batchJob.stopRequested || batchJob.jobId !== jobId) return;
      const i = cursor++;
      if (i >= items.length) return;
      const item = items[i];
      let res;
      try {
        res = await checkCookieInvitation(item, meta.code, proxyPool, { autoSolveCaptcha: Boolean(autoSolveCaptcha) });
      } catch (e) {
        res = {
          idx: item.idx,
          label: item.label,
          cookiePreview: item.cookiePreview,
          country: meta.code,
          username: '',
          affiliateId: '',
          status: 'error',
          invitations: [],
          ongoingMcn: null,
          pendingRequestCount: 0,
          joinStatus: null,
          message: e.message || 'Lỗi không xác định'
        };
      }
      if (batchJob.jobId !== jobId) return;
      batchJob.done++;
      tallyStatus(res);
      batchJob.results.push(res);
    }
  };

  const workerCount = Math.min(autoSolveCaptcha ? 3 : CONCURRENCY, items.length);
  Promise.all(Array.from({ length: workerCount }, () => worker())).finally(() => {
    if (batchJob.jobId === jobId) {
      batchJob.running = false;
      batchJob.finishedAt = Date.now();
    }
  });

  return { alreadyRunning: false, ...getBatchStatus(0) };
}

async function startAcceptBatch({ country, cookiesText, targets, seedCookie = '', autoSolveCaptcha = false }) {
  if (batchJob.running) {
    return { alreadyRunning: true, ...getBatchStatus(0) };
  }

  const meta = getCountryMeta(country);
  applySeedCookieForCountry(meta.code, seedCookie);
  let workItems = [];

  // Trường hợp 1: Frontend gửi danh sách targets đã check sẵn ({ idx, requestId, mcnId, requestType, mcnName, username, affiliateId, cookie? })
  if (Array.isArray(targets) && targets.length > 0) {
    for (const t of targets) {
      const cached = sessionCookieMap.get(Number(t.idx));
      const cookie = String(t.cookie || cached?.cookie || '').trim();
      if (!cookie) continue;
      workItems.push({
        idx: Number(t.idx) || workItems.length + 1,
        label: t.label || cached?.label || '',
        cookie,
        cookiePreview: cached?.cookiePreview || (cookie.length > 42 ? cookie.slice(0, 42) + '...' : cookie),
        username: t.username || '',
        affiliateId: t.affiliateId || '',
        preCheckedInvite:
          t.requestId && t.mcnId
            ? {
                requestId: String(t.requestId),
                mcnId: String(t.mcnId),
                mcnName: t.mcnName || `MCN #${t.mcnId}`,
                requestType: t.requestType || 'InvitationRequest',
                feeRatePercent: t.feeRatePercent ?? null,
                expiredTime: t.expiredTime ?? null,
                leftExpiredDays: t.leftExpiredDays ?? null
              }
            : null
      });
    }
  } else {
    // Trường hợp 2: Bấm thẳng "Tham gia MCN" khi chưa bấm Check -> tự động check rồi accept luôn
    const parsed = parseCookieLines(cookiesText);
    sessionCookieMap = new Map();
    for (const it of parsed) {
      sessionCookieMap.set(it.idx, it);
      workItems.push({
        ...it,
        username: '',
        affiliateId: '',
        preCheckedInvite: null
      });
    }
  }

  if (workItems.length === 0) {
    throw new Error('Không có tài khoản / lời mời hợp lệ để tham gia MCN');
  }

  const jobId = batchJob.jobId + 1;
  batchJob = {
    jobId,
    mode: 'accept',
    country: meta.code,
    running: true,
    stopRequested: false,
    total: workItems.length,
    done: 0,
    stats: {
      hasInvitation: 0,
      joined: 0,
      inMcn: 0,
      noInvitation: 0,
      captcha: 0,
      cookieError: 0,
      error: 0
    },
    startedAt: Date.now(),
    finishedAt: null,
    results: []
  };

  const proxyPool = await loadProxyPool();
  let cursor = 0;

  const worker = async () => {
    while (true) {
      if (batchJob.stopRequested || batchJob.jobId !== jobId) return;
      const i = cursor++;
      if (i >= workItems.length) return;
      const item = workItems[i];

      let res;
      try {
        let invite = item.preCheckedInvite;
        let checkRes = null;

        if (!invite) {
          checkRes = await checkCookieInvitation(item, meta.code, proxyPool, { autoSolveCaptcha: Boolean(autoSolveCaptcha) });
          if (checkRes.status !== 'has_invitation' || !checkRes.invitations.length) {
            res = checkRes;
          } else {
            invite = checkRes.invitations[0];
          }
        }

        if (invite) {
          const acceptRes = await acceptSingleInvitation({
            country: meta.code,
            cookie: item.cookie,
            requestId: invite.requestId,
            mcnId: invite.mcnId,
            requestType: invite.requestType || 'InvitationRequest',
            proxyPool,
            seedIdx: item.idx,
            autoSolveCaptcha: Boolean(autoSolveCaptcha),
            username: checkRes?.username || item.username || item.label || ''
          });
          if (acceptRes.newCookie && item.idx && sessionCookieMap.has(Number(item.idx))) {
            const cached = sessionCookieMap.get(Number(item.idx));
            sessionCookieMap.set(Number(item.idx), { ...cached, cookie: acceptRes.newCookie });
          }

          const username = acceptRes.username || checkRes?.username || item.username || item.label || '';
          const affiliateId = acceptRes.affiliateId || checkRes?.affiliateId || item.affiliateId || '';

          res = {
            idx: item.idx,
            label: item.label || '',
            cookiePreview: item.cookiePreview,
            country: meta.code,
            username,
            affiliateId,
            status: acceptRes.success
              ? 'joined'
              : acceptRes.isCaptcha
              ? 'captcha'
              : acceptRes.isCookieError
              ? 'cookie_error'
              : 'error',
            invitations: checkRes?.invitations || [invite],
            ongoingMcn: checkRes?.ongoingMcn || null,
            pendingRequestCount: acceptRes.success ? 0 : (checkRes?.pendingRequestCount || 1),
            joinStatus: acceptRes.success ? 'joined' : 'failed',
            joinedMcnName: acceptRes.success ? invite.mcnName : '',
            captchaSolved: Boolean(acceptRes.captchaSolved || checkRes?.captchaSolved),
            cookieUpdated: Boolean(acceptRes.cookieUpdated || checkRes?.cookieUpdated),
            message: acceptRes.success
              ? `Đã tham gia MCN: ${invite.mcnName} (ID: ${invite.mcnId})`
              : `Tham gia thất bại (${invite.mcnName}): ${acceptRes.message}`
          };
        }
      } catch (e) {
        res = {
          idx: item.idx,
          label: item.label || '',
          cookiePreview: item.cookiePreview,
          country: meta.code,
          username: item.username || '',
          affiliateId: item.affiliateId || '',
          status: 'error',
          invitations: item.preCheckedInvite ? [item.preCheckedInvite] : [],
          ongoingMcn: null,
          pendingRequestCount: 0,
          joinStatus: 'failed',
          message: e.message || 'Lỗi không xác định'
        };
      }

      if (batchJob.jobId !== jobId) return;
      batchJob.done++;
      tallyStatus(res);
      batchJob.results.push(res);
    }
  };

  const workerCount = Math.min(CONCURRENCY, workItems.length);
  Promise.all(Array.from({ length: workerCount }, () => worker())).finally(() => {
    if (batchJob.jobId === jobId) {
      batchJob.running = false;
      batchJob.finishedAt = Date.now();
    }
  });

  return { alreadyRunning: false, ...getBatchStatus(0) };
}

async function acceptOneBySession({ idx, country, cookie, seedCookie = '', requestId, mcnId, requestType, autoSolveCaptcha = false }) {
  applySeedCookieForCountry(country, seedCookie);
  const cached = sessionCookieMap.get(Number(idx));
  const finalCookie = String(cookie || cached?.cookie || '').trim();
  if (!finalCookie) {
    throw new Error('Không tìm thấy cookie cho dòng này — vui lòng Check lời mời lại');
  }
  const proxyPool = await loadProxyPool();
  const res = await acceptSingleInvitation({
    country,
    cookie: finalCookie,
    requestId,
    mcnId,
    requestType: requestType || 'InvitationRequest',
    proxyPool,
    seedIdx: Number(idx) || 0,
    autoSolveCaptcha: Boolean(autoSolveCaptcha),
    username: cached?.label || ''
  });
  if (res.newCookie && cached) {
    sessionCookieMap.set(Number(idx), { ...cached, cookie: res.newCookie });
  }
  return res;
}

async function solveCaptchaOneBySession({ idx, country, cookie }) {
  const numIdx = Number(idx) || 1;
  const cached = sessionCookieMap.get(numIdx);
  const finalCookie = String(cookie || cached?.cookie || '').trim();
  if (!finalCookie) {
    throw new Error('Không tìm thấy cookie cho dòng này — vui lòng Check lời mời lại');
  }
  const item = cached
    ? { ...cached, cookie: finalCookie }
    : {
        idx: numIdx,
        label: '',
        cookie: finalCookie,
        cookiePreview: finalCookie.length > 42 ? finalCookie.slice(0, 42) + '...' : finalCookie
      };
  const proxyPool = await loadProxyPool();
  const row = await checkCookieInvitation(item, country, proxyPool, { autoSolveCaptcha: true });
  if (item.cookie && item.cookie !== finalCookie) {
    sessionCookieMap.set(numIdx, { ...item });
  }
  return {
    success: row.status !== 'captcha' && row.status !== 'error' && row.status !== 'cookie_error',
    row,
    message: row.message
  };
}

async function startSolveCaptchaBatch({ country, idxs = [] }) {
  if (batchJob.running) {
    return { alreadyRunning: true, ...getBatchStatus(0) };
  }

  const meta = getCountryMeta(country || batchJob.country || 'vn');
  const wantedSet = new Set(
    Array.isArray(idxs)
      ? idxs.map((v) => Number(v)).filter((v) => !isNaN(v) && v > 0)
      : []
  );

  const workItems = [];
  if (wantedSet.size > 0) {
    for (const idx of wantedSet) {
      const cached = sessionCookieMap.get(idx);
      if (cached && cached.cookie) workItems.push({ ...cached });
    }
  } else {
    for (const r of batchJob.results || []) {
      if (r.status === 'captcha') {
        const cached = sessionCookieMap.get(Number(r.idx));
        if (cached && cached.cookie) workItems.push({ ...cached });
      }
    }
  }

  if (workItems.length === 0) {
    throw new Error('Không có dòng nào đang ở trạng thái Cần giải Captcha trong phiên hiện tại');
  }

  const jobId = batchJob.jobId + 1;
  batchJob = {
    jobId,
    mode: 'solve_captcha',
    country: meta.code,
    running: true,
    stopRequested: false,
    total: workItems.length,
    done: 0,
    stats: {
      hasInvitation: 0,
      joined: 0,
      inMcn: 0,
      noInvitation: 0,
      captcha: 0,
      cookieError: 0,
      error: 0
    },
    startedAt: Date.now(),
    finishedAt: null,
    results: []
  };

  const proxyPool = await loadProxyPool();
  let cursor = 0;

  const worker = async () => {
    while (true) {
      if (batchJob.stopRequested || batchJob.jobId !== jobId) return;
      const i = cursor++;
      if (i >= workItems.length) return;
      const item = workItems[i];
      let res;
      try {
        res = await checkCookieInvitation(item, meta.code, proxyPool, { autoSolveCaptcha: true });
      } catch (e) {
        res = {
          idx: item.idx,
          label: item.label || '',
          cookiePreview: item.cookiePreview,
          country: meta.code,
          username: '',
          affiliateId: '',
          status: 'captcha',
          invitations: [],
          ongoingMcn: null,
          pendingRequestCount: 0,
          joinStatus: null,
          message: e.message || 'Lỗi giải Captcha tự động'
        };
      }
      if (batchJob.jobId !== jobId) return;
      batchJob.done++;
      tallyStatus(res);
      batchJob.results.push(res);
    }
  };

  const workerCount = Math.min(2, workItems.length);
  Promise.all(Array.from({ length: workerCount }, () => worker())).finally(() => {
    if (batchJob.jobId === jobId) {
      batchJob.running = false;
      batchJob.finishedAt = Date.now();
    }
  });

  return { alreadyRunning: false, ...getBatchStatus(0) };
}

async function solveSeedCookieCaptcha({ country, seedCookie = '' }) {
  const meta = getCountryMeta(country || 'ph');
  const raw = String(seedCookie || '').trim();
  if (!raw || !raw.includes('=')) {
    throw new Error('Vui lòng dán 1 cookie sạch cùng thị trường vào ô Cookie mồi trước khi bấm Kéo mồi');
  }

  const proxyPool = await loadProxyPool();
  const candidates = [''];
  if (proxyPool.length > 0) candidates.push(proxyPool[0]);

  let lastRes = null;
  for (const px of candidates) {
    const solved = await shopeeCaptchaService.solveAccountCaptchaForCookie({
      cookie: raw,
      country: meta.code,
      proxy: px,
      username: '',
      preferAptmBrowser: false,
      headless: false,
      maxAttempts: 8
    });
    lastRes = solved;
    if (solved && solved.success && solved.cookie) {
      const freshAc = shopeeMcnGql.extractAcCertD(solved.cookie);
      if (freshAc) {
        shopeeMcnGql.cacheAcCertD(meta.code, freshAc, 'seed_spcap');
      }
      return {
        success: true,
        country: meta.code,
        cookie: solved.cookie,
        hasAcCertD: Boolean(freshAc),
        acLen: freshAc.length,
        attempts: solved.attempts || 0,
        message: freshAc
          ? `Đã kéo lấy AC_CERT_D tươi (${freshAc.length} ký tự) cho thị trường ${meta.code.toUpperCase()} — sẵn sàng mồi cho cả danh sách!`
          : solved.message || 'Đã giải Captcha nhưng chưa thấy AC_CERT_D mới'
      };
    }
    if (!solved?.isWhiteCaptcha) break;
  }

  return {
    success: false,
    country: meta.code,
    message: lastRes?.error || lastRes?.message || 'Kéo Captcha mồi chưa thành công — thử dùng 1 cookie sạch khác (không dính Captcha trắng)'
  };
}

module.exports = {
  COUNTRY_MCN_MAP,
  parseCookieLines,
  applySeedCookieForCountry,
  solveSeedCookieCaptcha,
  checkCookieInvitation,
  acceptSingleInvitation,
  acceptOneBySession,
  solveCaptchaOneBySession,
  startSolveCaptchaBatch,
  startCheckBatch,
  startAcceptBatch,
  getBatchStatus,
  stopBatch
};
