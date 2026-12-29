const axios = require('axios');
const { HttpsProxyAgent } = require('https-proxy-agent');
const { SocksProxyAgent } = require('socks-proxy-agent');
const db = require('../database/connection').getConnection();
const User = require('../models/user.model');
const shopeeMcnGql = require('./shopee-mcn-gql.service');
const shopeeCaptchaService = require('./shopee-captcha.service');

const COUNTRY_MCN_MAP = {
  vn: { tld: 'vn', appId: 'com.shopee.vn' },
  ph: { tld: 'ph', appId: 'com.shopee.ph' },
  id: { tld: 'co.id', appId: 'com.shopee.id' },
  th: { tld: 'co.th', appId: 'com.shopee.th' },
  my: { tld: 'com.my', appId: 'com.shopee.my' },
  sg: { tld: 'sg', appId: 'com.shopee.sg' },
  br: { tld: 'com.br', appId: 'com.shopee.br' },
  tw: { tld: 'tw', appId: 'com.shopee.tw' },
  mx: { tld: 'com.mx', appId: 'com.shopee.mx' },
  ar: { tld: 'com.ar', appId: 'com.shopee.ar' }
};

const MOBILE_WEBVIEW_UA =
  'Mozilla/5.0 (Linux; Android 13; TIGER 10) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/121.0.0.0 Mobile Safari/537.36 Shopee';

const MCN_GQL_QUERY = `query mcnOngoingPartnershipDetailAndPendingRequest {
  mcnOngoingPartnershipDetailAndPendingRequest {
    partnershipDetail {
      mcnId
      affiliateId
      partnershipId
      mcnFeeRatePercent
      startDateTimestamp
      endDateTimestamp
      isExpiredSoon
      cancellationStatus
      displayPartnershipLeftExpiredDays
    }
    mcnBasicInfo {
      mcnId
      mcnName
    }
  }
}`;

const CONCURRENCY = Math.max(1, parseInt(process.env.MCN_CHECK_CONCURRENCY || '10', 10) || 10);
const REQUEST_TIMEOUT_MS = 12000;

let batchJob = {
  jobId: 0,
  running: false,
  autoSolveCaptcha: false,
  total: 0,
  done: 0,
  active: 0,
  expiringSoon: 0,
  none: 0,
  captcha: 0,
  captchaSolved: 0,
  errors: 0,
  startedAt: null,
  finishedAt: null,
  results: []
};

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

async function getProxyCandidates(userRow) {
  const rawList = [];
  if (userRow.thread_proxy_host && userRow.thread_proxy_port) {
    const tRaw = userRow.thread_proxy_username
      ? `${userRow.thread_proxy_host}:${userRow.thread_proxy_port}:${userRow.thread_proxy_username}:${userRow.thread_proxy_password || ''}`
      : `${userRow.thread_proxy_host}:${userRow.thread_proxy_port}`;
    rawList.push(tRaw);
  }
  const uRaw = String(userRow.proxy || '').trim();
  if (uRaw && !rawList.includes(uRaw)) {
    rawList.push(uRaw);
  }
  const fallbackProxies = await getRandomFallbackProxies(2).catch(() => []);
  for (const fp of fallbackProxies) {
    if (fp && !rawList.includes(fp)) {
      rawList.push(fp);
    }
  }
  const agents = rawList.map((raw) => ({ raw, agent: parseRawProxyToAgent(raw) })).filter((x) => x.agent);
  return agents.length > 0 ? agents : [{ raw: 'direct', agent: null }];
}

function isShopeeCaptchaBlock(payload, httpStatus) {
  return shopeeMcnGql.isShopeeCaptchaResponse(payload, httpStatus);
}

function computeDaysLeft(endTsSec) {
  if (!endTsSec || Number(endTsSec) <= 0) return null;
  return Math.floor((Number(endTsSec) * 1000 - Date.now()) / 86400000);
}

function isProxyTransportError(err, httpStatus) {
  if (httpStatus === 407 || httpStatus === 502 || httpStatus === 503) return true;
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
    code.includes('EPROTO') ||
    code.includes('ECONNABORTED')
  );
}

function evaluateCommissionOrdersList(list = []) {
  let validCount = 0;
  for (const it of list) {
    if (!it || typeof it !== 'object') continue;
    const cs = String(it.checkout_status || '').toLowerCase();
    // conversion_status: 1=Pending, 2=Completed/Waiting payment, 3=Invalid/Cancelled
    if (it.conversion_status === 3 || cs.includes('cancel') || cs.includes('invalid')) continue;
    const comm =
      Number(it.estimated_total_commission || 0) +
      Number(it.total_brand_commission || 0) +
      Number(it.gross_commission || 0) +
      Number(it.net_commission || 0) +
      Number(it.capped_commission || 0);
    if (comm > 0) validCount++;
  }
  return validCount;
}

function extractReportMcnFromOrders(list = []) {
  for (const it of list) {
    if (!it || typeof it !== 'object') continue;
    const mcnName = String(it.linked_mcn_name || '').trim();
    const mcnId = String(it.linked_mcn_id || '').trim();
    const agreementId = String(it.mcn_agreement_id || '').trim();
    if (mcnName || mcnId) {
      return { mcn_name: mcnName, mcn_id: mcnId, agreement_id: agreementId };
    }
  }
  return null;
}

async function fetchCommission30dWithNetCfg(baseOrigin, cookie, appId, netCfg) {
  const now = Math.floor(Date.now() / 1000);
  const start30d = now - 30 * 86400;
  const headers = {
    Cookie: cookie,
    'Affiliate-Program-Type': '1',
    'User-Agent': MOBILE_WEBVIEW_UA,
    'x-api-source': 'rn',
    'x-requested-with': appId
  };

  const url1 = `${baseOrigin}/api/v3/report/list?page_size=30&page_num=1&purchase_time_s=${start30d}&purchase_time_e=${now}`;
  const res1 = await axios.get(url1, { ...netCfg, headers });
  if (!res1 || !res1.data || typeof res1.data !== 'object') {
    return { transportError: true, status: res1?.status || 0 };
  }
  const j1 = res1.data;
  if (j1.code === 30002 || j1.code === 19) {
    return { deadCookie: true, code: j1.code };
  }
  if (j1.code === 30001 || j1.code === 10001) {
    return { ok: true, has_commission_30d: 0, commission_orders_30d: 0, notAffiliate: true, reportMcn: null };
  }
  if (j1.code !== 0 || !j1.data) {
    return { ok: false, status: res1.status, code: j1.code, msg: j1.msg || `HTTP ${res1.status}` };
  }

  const totalCount = Number(j1.data.total_count || 0);
  const list1 = Array.isArray(j1.data.list) ? j1.data.list : [];
  let validCount = evaluateCommissionOrdersList(list1);
  let reportMcn = extractReportMcnFromOrders(list1);

  // Rare edge case: >30 orders in 30d but the newest 30 are all cancelled/invalid -> peek page 2
  if (totalCount > 30 && validCount === 0) {
    const url2 = `${baseOrigin}/api/v3/report/list?page_size=30&page_num=2&purchase_time_s=${start30d}&purchase_time_e=${now}`;
    const res2 = await axios.get(url2, { ...netCfg, headers }).catch(() => null);
    if (res2?.data?.code === 0 && Array.isArray(res2.data.data?.list)) {
      validCount += evaluateCommissionOrdersList(res2.data.data.list);
      if (!reportMcn) {
        reportMcn = extractReportMcnFromOrders(res2.data.data.list);
      }
    }
  }

  return {
    ok: true,
    has_commission_30d: validCount > 0 ? 1 : 0,
    commission_orders_30d: totalCount,
    valid_orders_sample: validCount,
    reportMcn
  };
}

async function fetchUserMcnInfo(userRow, options = {}) {
  const checkedAt = Math.floor(Date.now() / 1000);
  const autoSolveCaptcha = Boolean(options && options.autoSolveCaptcha);
  const cookie = String(userRow.cookie || '').trim();
  if (!cookie) {
    return {
      id: userRow.id,
      username: userRow.username,
      mcn_end_at: userRow.mcn_end_at || null,
      mcn_days_left: userRow.mcn_end_at ? computeDaysLeft(userRow.mcn_end_at) : null,
      mcn_name: userRow.mcn_name || '',
      mcn_status: 'error',
      mcn_checked_at: checkedAt,
      error: 'Thiếu cookie'
    };
  }

  const { tld, appId } = getCountryMeta(userRow.country);
  const baseOrigin = `https://affiliate.shopee.${tld}`;
  let activeCookie = cookie;
  let csrfCookie = (activeCookie.match(/csrftoken=([^;]+)/) || [])[1] || '';
  const candidates = await getProxyCandidates(userRow);

  let lastErrMsg = 'Lỗi kết nối';
  let isCaptcha = false;
  let capturedAffId = '';
  let commExtra = {};
  let reportMcn = null;
  let cookieUpdated = false;
  let captchaSolved = false;

  const persistAndBuildActiveOrNone = async (payload, gqlStatus, usedSap) => {
    const ongoing = payload?.data?.mcnOngoingPartnershipDetailAndPendingRequest;
    if (gqlStatus === 200 && ongoing && ongoing.partnershipDetail && Number(ongoing.partnershipDetail.endDateTimestamp) > 0) {
      const pd = ongoing.partnershipDetail;
      if (!capturedAffId && pd.affiliateId) {
        capturedAffId = String(pd.affiliateId).trim();
        if (capturedAffId) {
          await User.updateAffiliateId(userRow.id, capturedAffId).catch(() => {});
        }
      }
      const endAt = Number(pd.endDateTimestamp);
      const daysLeft =
        pd.displayPartnershipLeftExpiredDays !== undefined && pd.displayPartnershipLeftExpiredDays !== null
          ? Number(pd.displayPartnershipLeftExpiredDays)
          : computeDaysLeft(endAt);
      const mcnName = ongoing.mcnBasicInfo?.mcnName || reportMcn?.mcn_name || '';

      const info = {
        mcn_end_at: endAt,
        mcn_days_left: daysLeft,
        mcn_name: mcnName,
        mcn_status: 'active',
        mcn_checked_at: checkedAt
      };
      await User.updateMcnInfo(userRow.id, info);
      return {
        id: userRow.id,
        username: userRow.username,
        affiliate_id: capturedAffId || userRow.affiliate_id || '',
        ...commExtra,
        ...info,
        usedSap: !!usedSap,
        cookieUpdated,
        captchaSolved,
        ...(cookieUpdated ? { cookie: activeCookie } : {})
      };
    }

    if (gqlStatus === 200 && payload?.data && !payload?.errors) {
      const info = {
        mcn_end_at: null,
        mcn_days_left: null,
        mcn_name: '',
        mcn_status: 'none',
        mcn_checked_at: checkedAt
      };
      await User.updateMcnInfo(userRow.id, info);
      return {
        id: userRow.id,
        username: userRow.username,
        affiliate_id: capturedAffId || userRow.affiliate_id || '',
        ...commExtra,
        ...info,
        usedSap: !!usedSap,
        cookieUpdated,
        captchaSolved,
        ...(cookieUpdated ? { cookie: activeCookie } : {})
      };
    }

    return null;
  };

  for (let idx = 0; idx < candidates.length; idx++) {
    const { raw: proxyRaw, agent } = candidates[idx];
    const netCfg = {
      timeout: REQUEST_TIMEOUT_MS,
      proxy: false,
      validateStatus: () => true,
      ...(agent ? { httpAgent: agent, httpsAgent: agent } : {})
    };

    try {
      // Bước 1: lấy CSRF-token mới + Affiliate ID từ /api/v3/user/profile và kiểm tra hoa hồng 30 ngày + MCN từ report song song
      const [profRes, commProbe] = await Promise.all([
        axios.get(`${baseOrigin}/api/v3/user/profile`, {
          ...netCfg,
          headers: {
            Cookie: activeCookie,
            'Affiliate-Program-Type': '1',
            'User-Agent': MOBILE_WEBVIEW_UA,
            'x-api-source': 'rn',
            'x-requested-with': appId
          }
        }),
        fetchCommission30dWithNetCfg(baseOrigin, activeCookie, appId, netCfg).catch(() => null)
      ]);

      if (isProxyTransportError(null, profRes.status) && idx < candidates.length - 1) {
        lastErrMsg = `HTTP ${profRes.status}`;
        continue;
      }

      let csrfToken = profRes.headers?.['csrf-token'] || csrfCookie;
      capturedAffId =
        profRes.data?.code === 0 && profRes.data?.data?.affiliate_id
          ? String(profRes.data.data.affiliate_id).trim()
          : '';
      if (capturedAffId) {
        await User.updateAffiliateId(userRow.id, capturedAffId).catch(() => {});
      }
      if (commProbe && commProbe.ok) {
        if (commProbe.reportMcn) {
          reportMcn = commProbe.reportMcn;
        }
        commExtra = {
          has_commission_30d: commProbe.has_commission_30d,
          commission_orders_30d: commProbe.commission_orders_30d,
          commission_checked_at: checkedAt
        };
        await User.updateCommissionInfo(userRow.id, commExtra).catch(() => {});
      }

      // Bước 2: gọi GraphQL lấy chi tiết hợp đồng MCN (tự nâng cấp sang PhoneSign SAP nếu bị 403/418/90309999)
      const gqlBody = {
        operationName: 'mcnOngoingPartnershipDetailAndPendingRequest',
        query: MCN_GQL_QUERY
      };
      let gqlWrap = await shopeeMcnGql.postAffiliateMcnGql({
        baseOrigin,
        queryParam: 'mcnOngoingPartnershipDetailAndPendingRequest',
        bodyObj: gqlBody,
        cookie: activeCookie,
        countryCode: userRow.country,
        appId,
        csrfCookie,
        csrfToken,
        netCfg
      });
      let gqlRes = gqlWrap.res;

      if (isProxyTransportError(null, gqlRes.status) && idx < candidates.length - 1) {
        lastErrMsg = `HTTP ${gqlRes.status}`;
        continue;
      }

      let payload = gqlRes.data;
      const doneFirst = await persistAndBuildActiveOrNone(payload, gqlRes.status, gqlWrap.usedSap);
      if (doneFirst) return doneFirst;

      if (isShopeeCaptchaBlock(payload, gqlRes.status) || isShopeeCaptchaBlock(profRes.data, profRes.status)) {
        isCaptcha = true;

        // Bước 3 (tuỳ chọn): Tự động kéo Captcha bằng SPCap (Clean-BG Diff + Live Adaptive 2D Secant Servo) rồi check lại bằng PhoneSign SAP
        if (autoSolveCaptcha) {
          const solved = await shopeeCaptchaService.solveAccountCaptchaForCookie({
            cookie: activeCookie,
            country: userRow.country || 'ph',
            proxy: proxyRaw !== 'direct' ? proxyRaw : '',
            username: userRow.username || ''
          });

          if (solved && solved.success && solved.cookie) {
            activeCookie = solved.cookie;
            csrfCookie = (activeCookie.match(/csrftoken=([^;]+)/) || [])[1] || csrfCookie;
            cookieUpdated = true;
            captchaSolved = true;
            await User.updateCookie(userRow.id, activeCookie).catch(() => {});

            const retryProf = await axios
              .get(`${baseOrigin}/api/v3/user/profile`, {
                ...netCfg,
                headers: {
                  Cookie: activeCookie,
                  'Affiliate-Program-Type': '1',
                  'User-Agent': MOBILE_WEBVIEW_UA,
                  'x-api-source': 'rn',
                  'x-requested-with': appId
                }
              })
              .catch(() => null);
            csrfToken = retryProf?.headers?.['csrf-token'] || csrfCookie;

            gqlWrap = await shopeeMcnGql.postAffiliateMcnGql({
              baseOrigin,
              queryParam: 'mcnOngoingPartnershipDetailAndPendingRequest',
              bodyObj: gqlBody,
              cookie: activeCookie,
              countryCode: userRow.country,
              appId,
              csrfCookie,
              csrfToken,
              netCfg,
              preferSap: true
            });
            gqlRes = gqlWrap.res;
            payload = gqlRes.data;

            const doneAfterSolve = await persistAndBuildActiveOrNone(payload, gqlRes.status, gqlWrap.usedSap);
            if (doneAfterSolve) return doneAfterSolve;

            if (!isShopeeCaptchaBlock(payload, gqlRes.status)) {
              isCaptcha = false;
              lastErrMsg =
                payload?.errors?.[0]?.message ||
                payload?.msg ||
                (payload?.error ? `Shopee ${payload.error}` : `HTTP ${gqlRes.status}`);
              break;
            }
            lastErrMsg = `Đã kéo Captcha (${solved.message || 'OK'}) nhưng Shopee vẫn yêu cầu xác minh (HTTP ${gqlRes.status})`;
            break;
          }

          lastErrMsg = solved?.error || 'Tự kéo Captcha (SPCap) chưa thành công';
          break;
        }

        lastErrMsg = 'Cần giải Captcha (90309999) — Bấm 🧩 Giải Captcha (SPCap) hoặc giải trên trình duyệt rồi lấy lại cookie mới';
        break;
      }

      lastErrMsg =
        payload?.errors?.[0]?.message ||
        payload?.msg ||
        (payload?.error ? `Shopee ${payload.error}` : `HTTP ${gqlRes.status}`);
      break;
    } catch (err) {
      lastErrMsg = err.code || err.message || 'Lỗi kết nối';
      if (isProxyTransportError(err, null) && idx < candidates.length - 1) {
        continue;
      }
      break;
    }
  }

  // Giữ nguyên mcn_end_at cũ nếu trước đó đã từng kiểm tra hợp lệ; nếu dính Captcha vẫn tận dụng tên MCN từ /api/v3/report/list (nếu có)
  const preserveEndAt = userRow.mcn_end_at && Number(userRow.mcn_end_at) > 0 ? Number(userRow.mcn_end_at) : null;
  const fallbackMcnName =
    (preserveEndAt ? (userRow.mcn_name || '') : '') ||
    reportMcn?.mcn_name ||
    userRow.mcn_name ||
    '';
  const info = {
    mcn_end_at: preserveEndAt,
    mcn_days_left: preserveEndAt ? computeDaysLeft(preserveEndAt) : null,
    mcn_name: fallbackMcnName,
    mcn_status: isCaptcha ? 'captcha' : (preserveEndAt ? 'active' : 'error'),
    mcn_checked_at: checkedAt
  };
  await User.updateMcnInfo(userRow.id, info).catch(() => {});
  return {
    id: userRow.id,
    username: userRow.username,
    affiliate_id: capturedAffId || userRow.affiliate_id || '',
    ...commExtra,
    ...info,
    reportMcn,
    isCaptcha,
    cookieUpdated,
    captchaSolved,
    ...(cookieUpdated ? { cookie: activeCookie } : {}),
    error: lastErrMsg
  };
}

async function checkUserMcnById(userId, options = {}) {
  await User.ensureMcnColumns();
  const rows = await User.getForMcnCheck([Number(userId)]);
  if (!rows || rows.length === 0) {
    throw new Error('Không tìm thấy tài khoản');
  }
  return await fetchUserMcnInfo(rows[0], options);
}

async function solveMcnCaptchaForUser(userId) {
  return await checkUserMcnById(userId, { autoSolveCaptcha: true });
}

function getBatchStatus(sinceIndex = 0) {
  const idx = Math.max(0, parseInt(sinceIndex, 10) || 0);
  return {
    jobId: batchJob.jobId,
    running: batchJob.running,
    autoSolveCaptcha: !!batchJob.autoSolveCaptcha,
    total: batchJob.total,
    done: batchJob.done,
    active: batchJob.active,
    expiringSoon: batchJob.expiringSoon,
    none: batchJob.none,
    captcha: batchJob.captcha,
    captchaSolved: batchJob.captchaSolved || 0,
    errors: batchJob.errors,
    startedAt: batchJob.startedAt,
    finishedAt: batchJob.finishedAt,
    nextIndex: batchJob.results.length,
    updates: batchJob.results.slice(idx)
  };
}

async function startBatchMcnCheck(userIds = [], options = {}) {
  await User.ensureMcnColumns();
  if (batchJob.running) {
    return { alreadyRunning: true, ...getBatchStatus(0) };
  }

  const autoSolveCaptcha = Boolean(options && options.autoSolveCaptcha);
  const cleanIds = Array.isArray(userIds)
    ? userIds.map((v) => parseInt(v, 10)).filter((v) => !isNaN(v) && v > 0)
    : [];
  const rows = await User.getForMcnCheck(cleanIds);

  batchJob = {
    jobId: Date.now(),
    running: true,
    autoSolveCaptcha,
    total: rows.length,
    done: 0,
    active: 0,
    expiringSoon: 0,
    none: 0,
    captcha: 0,
    captchaSolved: 0,
    errors: 0,
    startedAt: Date.now(),
    finishedAt: null,
    results: []
  };

  if (rows.length === 0) {
    batchJob.running = false;
    batchJob.finishedAt = Date.now();
    return { alreadyRunning: false, ...getBatchStatus(0) };
  }

  // Chạy pool song song trong background để tránh timeout HTTP khi quét hàng trăm tài khoản
  (async () => {
    let cursor = 0;
    const workerCount = Math.min(autoSolveCaptcha ? 3 : CONCURRENCY, rows.length);
    const workers = Array.from({ length: workerCount }, async () => {
      while (true) {
        const current = cursor++;
        if (current >= rows.length) break;
        const result = await fetchUserMcnInfo(rows[current], { autoSolveCaptcha });
        batchJob.done++;
        if (result.captchaSolved) {
          batchJob.captchaSolved++;
        }
        if (result.mcn_status === 'captcha' || result.isCaptcha) {
          batchJob.captcha++;
        } else if (result.error) {
          batchJob.errors++;
        } else if (result.mcn_status === 'active' && result.mcn_end_at) {
          batchJob.active++;
          const dLeft = computeDaysLeft(result.mcn_end_at);
          if (dLeft !== null && dLeft < 7) {
            batchJob.expiringSoon++;
          }
        } else {
          batchJob.none++;
        }
        batchJob.results.push(result);
      }
    });
    try {
      await Promise.all(workers);
    } finally {
      batchJob.running = false;
      batchJob.finishedAt = Date.now();
    }
  })();

  return { alreadyRunning: false, ...getBatchStatus(0) };
}

function getRandomFallbackProxies(limit = 3) {
  return new Promise((resolve) => {
    db.all(
      'SELECT proxy FROM proxies WHERE proxy IS NOT NULL AND TRIM(proxy) != "" ORDER BY RANDOM() LIMIT ?',
      [limit],
      (err, rows) => {
        if (err || !Array.isArray(rows)) return resolve([]);
        resolve(rows.map((r) => String(r.proxy || '').trim()).filter(Boolean));
      }
    );
  });
}

async function fetchShopeeUsernameById(userId) {
  await User.ensureMcnColumns();
  const rows = await User.getForMcnCheck([Number(userId)]);
  if (!rows || rows.length === 0) {
    const err = new Error('Không tìm thấy tài khoản');
    err.statusCode = 404;
    throw err;
  }

  const userRow = rows[0];
  const cookie = String(userRow.cookie || '').trim();
  if (!cookie) {
    const err = new Error('Tài khoản chưa có cookie');
    err.statusCode = 400;
    throw err;
  }

  const { tld, appId } = getCountryMeta(userRow.country);
  const referer = `https://shopee.${tld}/`;
  const accInfoUrl = `https://shopee.${tld}/api/v4/account/basic/get_account_info`;
  const profileV2Url = `https://shopee.${tld}/api/v2/user/profile/get`;
  const affProfileUrl = `https://affiliate.shopee.${tld}/api/v3/user/profile`;

  const rawList = [];
  if (userRow.thread_proxy_host && userRow.thread_proxy_port) {
    const tRaw = userRow.thread_proxy_username
      ? `${userRow.thread_proxy_host}:${userRow.thread_proxy_port}:${userRow.thread_proxy_username}:${userRow.thread_proxy_password || ''}`
      : `${userRow.thread_proxy_host}:${userRow.thread_proxy_port}`;
    rawList.push(tRaw);
  }
  const uRaw = String(userRow.proxy || '').trim();
  if (uRaw && !rawList.includes(uRaw)) {
    rawList.push(uRaw);
  }
  const ownProxyCount = rawList.length;

  const fallbackPool = await getRandomFallbackProxies(3);
  for (const fp of fallbackPool) {
    if (fp && !rawList.includes(fp)) rawList.push(fp);
  }

  const candidates = rawList
    .map((raw) => ({ raw, agent: parseRawProxyToAgent(raw) }))
    .filter((x) => x.agent);
  candidates.push({ raw: 'direct', agent: null });

  const retryHttpStatuses = new Set([403, 407, 429, 500, 502, 503, 504]);
  let lastErrMsg = 'Không lấy được username Shopee';

  for (let idx = 0; idx < candidates.length; idx++) {
    const { agent } = candidates[idx];
    const netCfg = {
      timeout: REQUEST_TIMEOUT_MS,
      proxy: false,
      validateStatus: () => true,
      ...(agent ? { httpAgent: agent, httpsAgent: agent } : {})
    };

    try {
      // 1. Gọi song song get_account_info (username realtime) + affiliate /api/v3/user/profile (Affiliate ID) + 30d commission
      const [accRes, affRes, commRes] = await Promise.all([
        axios
          .get(accInfoUrl, {
            ...netCfg,
            headers: {
              Cookie: cookie,
              'User-Agent': MOBILE_WEBVIEW_UA,
              Referer: referer,
              'x-api-source': 'pc',
              'x-requested-with': 'XMLHttpRequest'
            }
          })
          .catch(() => null),
        axios
          .get(affProfileUrl, {
            ...netCfg,
            headers: {
              Cookie: cookie,
              'Affiliate-Program-Type': '1',
              'User-Agent': MOBILE_WEBVIEW_UA,
              'x-api-source': 'rn',
              'x-requested-with': appId
            }
          })
          .catch(() => null),
        fetchCommission30dWithNetCfg(`https://affiliate.shopee.${tld}`, cookie, appId, netCfg).catch(() => null)
      ]);

      const accTransportErr = !accRes || retryHttpStatuses.has(accRes.status) || !accRes.data || typeof accRes.data !== 'object';
      const affTransportErr = !affRes || retryHttpStatuses.has(affRes.status) || !affRes.data || typeof affRes.data !== 'object';

      if (accTransportErr && affTransportErr) {
        lastErrMsg = `HTTP ${accRes?.status || affRes?.status || 'ERR'}`;
        continue;
      }

      const accData = !accTransportErr ? accRes.data : {};
      const affData = !affTransportErr ? affRes.data : {};
      const affId =
        affData.code === 0 && affData.data && affData.data.affiliate_id
          ? String(affData.data.affiliate_id).trim()
          : '';

      if (affId) {
        await User.updateAffiliateId(userRow.id, affId);
      }
      let commExtra = {};
      if (commRes && commRes.ok) {
        commExtra = {
          has_commission_30d: commRes.has_commission_30d,
          commission_orders_30d: commRes.commission_orders_30d,
          commission_checked_at: Math.floor(Date.now() / 1000)
        };
        await User.updateCommissionInfo(userRow.id, commExtra).catch(() => {});
      }

      if (accData.error === 0 && accData.data && accData.data.username) {
        const shopeeUsername = String(accData.data.username).trim();
        await User.updateShopeeUsername(userRow.id, shopeeUsername);
        return {
          id: userRow.id,
          username: userRow.username,
          shopee_username: shopeeUsername,
          affiliate_id: affId || userRow.affiliate_id || '',
          ...commExtra,
          shopee_userid: accData.data.userid || null,
          usedFallbackProxy: ownProxyCount > 0 && idx >= ownProxyCount
        };
      }

      if ((accData.error === 19 || accData.error === 2) && !affId) {
        const err = new Error('Cookie hết hạn hoặc chưa đăng nhập Shopee');
        err.statusCode = 400;
        throw err;
      }

      // 2. Dự phòng: /api/v2/user/profile/get & affiliate profile
      const v2Res = await axios
        .get(profileV2Url, {
          ...netCfg,
          headers: { Cookie: cookie, 'User-Agent': MOBILE_WEBVIEW_UA, Referer: referer }
        })
        .catch(() => null);

      const fallbackName =
        (v2Res?.data?.error === 0 && v2Res?.data?.data?.username) ||
        (affData.code === 0 && (affData.data?.shopee_user_name || affData.data?.name)) ||
        '';

      if (fallbackName || affId) {
        const shopeeUsername = String(fallbackName || userRow.shopee_username || '').trim();
        if (fallbackName) {
          await User.updateShopeeUsername(userRow.id, shopeeUsername);
        }
        return {
          id: userRow.id,
          username: userRow.username,
          shopee_username: shopeeUsername,
          affiliate_id: affId || userRow.affiliate_id || '',
          shopee_userid: v2Res?.data?.data?.userid || affData.data?.user_id || null,
          usedFallbackProxy: ownProxyCount > 0 && idx >= ownProxyCount
        };
      }

      if (affData.code === 30002 || v2Res?.data?.error === 19) {
        const err = new Error('Cookie hết hạn hoặc chưa đăng nhập Shopee');
        err.statusCode = 400;
        throw err;
      }

      lastErrMsg = accData.error_msg || (accData.error ? `Shopee error ${accData.error}` : 'Không có dữ liệu username');
    } catch (err) {
      if (err.statusCode === 400 || err.statusCode === 404) throw err;
      lastErrMsg = err.code || err.message || 'Lỗi kết nối';
    }
  }

  const err = new Error(lastErrMsg);
  err.statusCode = 502;
  throw err;
}

async function fetchAffiliateIdById(userId) {
  await User.ensureMcnColumns();
  const rows = await User.getForMcnCheck([Number(userId)]);
  if (!rows || rows.length === 0) {
    const err = new Error('Không tìm thấy tài khoản');
    err.statusCode = 404;
    throw err;
  }

  const userRow = rows[0];
  const cookie = String(userRow.cookie || '').trim();
  if (!cookie) {
    const err = new Error('Tài khoản chưa có cookie');
    err.statusCode = 400;
    throw err;
  }

  const { tld, appId } = getCountryMeta(userRow.country);
  const affProfileUrl = `https://affiliate.shopee.${tld}/api/v3/user/profile`;

  const rawList = [];
  if (userRow.thread_proxy_host && userRow.thread_proxy_port) {
    const tRaw = userRow.thread_proxy_username
      ? `${userRow.thread_proxy_host}:${userRow.thread_proxy_port}:${userRow.thread_proxy_username}:${userRow.thread_proxy_password || ''}`
      : `${userRow.thread_proxy_host}:${userRow.thread_proxy_port}`;
    rawList.push(tRaw);
  }
  const uRaw = String(userRow.proxy || '').trim();
  if (uRaw && !rawList.includes(uRaw)) rawList.push(uRaw);
  const ownProxyCount = rawList.length;

  const fallbackPool = await getRandomFallbackProxies(3);
  for (const fp of fallbackPool) {
    if (fp && !rawList.includes(fp)) rawList.push(fp);
  }

  const candidates = rawList
    .map((raw) => ({ raw, agent: parseRawProxyToAgent(raw) }))
    .filter((x) => x.agent);
  candidates.push({ raw: 'direct', agent: null });

  const retryHttpStatuses = new Set([403, 407, 429, 500, 502, 503, 504]);
  let lastErrMsg = 'Không lấy được Affiliate ID';

  for (let idx = 0; idx < candidates.length; idx++) {
    const { agent } = candidates[idx];
    const netCfg = {
      timeout: REQUEST_TIMEOUT_MS,
      proxy: false,
      validateStatus: () => true,
      ...(agent ? { httpAgent: agent, httpsAgent: agent } : {})
    };

    try {
      const affRes = await axios.get(affProfileUrl, {
        ...netCfg,
        headers: {
          Cookie: cookie,
          'Affiliate-Program-Type': '1',
          'User-Agent': MOBILE_WEBVIEW_UA,
          'x-api-source': 'rn',
          'x-requested-with': appId
        }
      });

      if (retryHttpStatuses.has(affRes.status) || !affRes.data || typeof affRes.data !== 'object') {
        lastErrMsg = `HTTP ${affRes.status}`;
        continue;
      }

      const affData = affRes.data;
      if (affData.code === 0 && affData.data && affData.data.affiliate_id) {
        const affId = String(affData.data.affiliate_id).trim();
        await User.updateAffiliateId(userRow.id, affId);
        let shopeeUsername = String(userRow.shopee_username || '').trim();
        if (!shopeeUsername) {
          const fallbackUser = String(affData.data.shopee_user_name || affData.data.name || '').trim();
          if (fallbackUser) {
            shopeeUsername = fallbackUser;
            await User.updateShopeeUsername(userRow.id, shopeeUsername);
          }
        }
        return {
          id: userRow.id,
          username: userRow.username,
          affiliate_id: affId,
          shopee_username: shopeeUsername,
          usedFallbackProxy: ownProxyCount > 0 && idx >= ownProxyCount
        };
      }

      if (affData.code === 30002 || affData.code === 19) {
        const err = new Error('Cookie hết hạn hoặc chưa đăng nhập Shopee');
        err.statusCode = 400;
        throw err;
      }

      if (affData.code === 30001 || affData.code === 10001) {
        const err = new Error('Tài khoản chưa đăng ký Shopee Affiliate');
        err.statusCode = 400;
        throw err;
      }

      lastErrMsg = affData.msg || `Affiliate API code ${affData.code ?? affRes.status}`;
    } catch (err) {
      if (err.statusCode === 400 || err.statusCode === 404) throw err;
      lastErrMsg = err.code || err.message || 'Lỗi kết nối';
    }
  }

  const err = new Error(lastErrMsg);
  err.statusCode = 502;
  throw err;
}

let spUserBatchJob = {
  jobId: 0,
  running: false,
  stopRequested: false,
  country: 'all',
  total: 0,
  done: 0,
  fetched: 0,
  skipped: 0,
  errors: 0,
  startedAt: null,
  finishedAt: null,
  results: []
};

function getShopeeUserFetchStatus(sinceIndex = 0) {
  const idx = Math.max(0, parseInt(sinceIndex, 10) || 0);
  return {
    jobId: spUserBatchJob.jobId,
    running: spUserBatchJob.running,
    country: spUserBatchJob.country,
    total: spUserBatchJob.total,
    done: spUserBatchJob.done,
    fetched: spUserBatchJob.fetched,
    skipped: spUserBatchJob.skipped,
    errors: spUserBatchJob.errors,
    startedAt: spUserBatchJob.startedAt,
    finishedAt: spUserBatchJob.finishedAt,
    nextIndex: spUserBatchJob.results.length,
    updates: spUserBatchJob.results.slice(idx)
  };
}

function stopBatchFetchShopeeUsernames() {
  if (spUserBatchJob.running) {
    spUserBatchJob.stopRequested = true;
  }
  return getShopeeUserFetchStatus(0);
}

async function startBatchFetchShopeeUsernames({ country = 'all', userIds = [], onlyMissing = true, missingField = 'any' } = {}) {
  await User.ensureMcnColumns();
  if (spUserBatchJob.running) {
    return { alreadyRunning: true, ...getShopeeUserFetchStatus(0) };
  }

  const normalizedCountry = String(country || 'all').trim().toLowerCase();
  const cleanIds = Array.isArray(userIds)
    ? userIds.map((v) => parseInt(v, 10)).filter((v) => !isNaN(v) && v > 0)
    : [];

  const whereParts = ["cookie IS NOT NULL AND TRIM(cookie) != ''"];
  const params = [];
  if (normalizedCountry && normalizedCountry !== 'all') {
    whereParts.push("LOWER(COALESCE(NULLIF(country, ''), 'vn')) = ?");
    params.push(normalizedCountry);
  }
  if (cleanIds.length > 0) {
    whereParts.push(`id IN (${cleanIds.map(() => '?').join(',')})`);
    params.push(...cleanIds);
  }
  if (onlyMissing) {
    if (missingField === 'username') {
      whereParts.push("(shopee_username IS NULL OR TRIM(shopee_username) = '')");
    } else if (missingField === 'affiliate_id') {
      whereParts.push("(affiliate_id IS NULL OR TRIM(affiliate_id) = '')");
    } else {
      whereParts.push("(shopee_username IS NULL OR TRIM(shopee_username) = '' OR affiliate_id IS NULL OR TRIM(affiliate_id) = '')");
    }
  }

  const rows = await new Promise((resolve, reject) => {
    db.all(
      `SELECT id, username, country FROM users WHERE ${whereParts.join(' AND ')} ORDER BY id ASC`,
      params,
      (err, list) => (err ? reject(err) : resolve(list || []))
    );
  });

  spUserBatchJob = {
    jobId: Date.now(),
    running: true,
    stopRequested: false,
    country: normalizedCountry,
    total: rows.length,
    done: 0,
    fetched: 0,
    skipped: 0,
    errors: 0,
    startedAt: Date.now(),
    finishedAt: null,
    results: []
  };

  if (rows.length === 0) {
    spUserBatchJob.running = false;
    spUserBatchJob.finishedAt = Date.now();
    return { alreadyRunning: false, ...getShopeeUserFetchStatus(0) };
  }

  (async () => {
    let cursor = 0;
    const workerCount = Math.min(CONCURRENCY, rows.length);
    const workers = Array.from({ length: workerCount }, async () => {
      while (!spUserBatchJob.stopRequested) {
        const idx = cursor++;
        if (idx >= rows.length) break;
        const row = rows[idx];
        try {
          const data = await fetchShopeeUsernameById(row.id);
          spUserBatchJob.done++;
          spUserBatchJob.fetched++;
          spUserBatchJob.results.push({
            id: row.id,
            username: row.username,
            country: (row.country || 'vn').toLowerCase(),
            ok: true,
            shopee_username: data.shopee_username || '',
            affiliate_id: data.affiliate_id || '',
            has_commission_30d: data.has_commission_30d ?? null,
            commission_orders_30d: data.commission_orders_30d ?? null
          });
        } catch (err) {
          spUserBatchJob.done++;
          spUserBatchJob.errors++;
          spUserBatchJob.results.push({
            id: row.id,
            username: row.username,
            country: (row.country || 'vn').toLowerCase(),
            ok: false,
            error: err?.message || 'Lỗi lấy User Shopee'
          });
        }
      }
    });
    try {
      await Promise.all(workers);
    } finally {
      spUserBatchJob.running = false;
      spUserBatchJob.finishedAt = Date.now();
    }
  })();

  return { alreadyRunning: false, ...getShopeeUserFetchStatus(0) };
}

async function checkUserCommission30dById(userId) {
  await User.ensureMcnColumns();
  const rows = await User.getForMcnCheck([Number(userId)]);
  if (!rows || rows.length === 0) {
    const err = new Error('Không tìm thấy tài khoản');
    err.statusCode = 404;
    throw err;
  }
  const userRow = rows[0];
  const cookie = String(userRow.cookie || '').trim();
  if (!cookie) {
    const err = new Error('Tài khoản chưa có cookie');
    err.statusCode = 400;
    throw err;
  }

  const { tld, appId } = getCountryMeta(userRow.country);
  const baseOrigin = `https://affiliate.shopee.${tld}`;

  const rawList = [];
  if (userRow.thread_proxy_host && userRow.thread_proxy_port) {
    const tRaw = userRow.thread_proxy_username
      ? `${userRow.thread_proxy_host}:${userRow.thread_proxy_port}:${userRow.thread_proxy_username}:${userRow.thread_proxy_password || ''}`
      : `${userRow.thread_proxy_host}:${userRow.thread_proxy_port}`;
    rawList.push(tRaw);
  }
  const uRaw = String(userRow.proxy || '').trim();
  if (uRaw && !rawList.includes(uRaw)) rawList.push(uRaw);
  const fallbackPool = await getRandomFallbackProxies(3);
  for (const fp of fallbackPool) {
    if (fp && !rawList.includes(fp)) rawList.push(fp);
  }

  const candidates = rawList
    .map((raw) => ({ raw, agent: parseRawProxyToAgent(raw) }))
    .filter((x) => x.agent);
  candidates.push({ raw: 'direct', agent: null });

  const retryHttpStatuses = new Set([403, 407, 429, 500, 502, 503, 504]);
  let lastErrMsg = 'Không kiểm tra được hoa hồng 30 ngày';

  for (let idx = 0; idx < candidates.length; idx++) {
    const { agent } = candidates[idx];
    const netCfg = {
      timeout: REQUEST_TIMEOUT_MS,
      proxy: false,
      validateStatus: () => true,
      ...(agent ? { httpAgent: agent, httpsAgent: agent } : {})
    };
    try {
      const res = await fetchCommission30dWithNetCfg(baseOrigin, cookie, appId, netCfg);
      if (res.transportError || retryHttpStatuses.has(res.status)) {
        lastErrMsg = `HTTP ${res.status || 'ERR'}`;
        continue;
      }
      if (res.deadCookie) {
        const err = new Error('Cookie hết hạn hoặc chưa đăng nhập Shopee');
        err.statusCode = 400;
        throw err;
      }
      if (res.ok) {
        const checkedAt = Math.floor(Date.now() / 1000);
        const info = {
          has_commission_30d: res.has_commission_30d,
          commission_orders_30d: res.commission_orders_30d,
          commission_checked_at: checkedAt
        };
        await User.updateCommissionInfo(userRow.id, info);
        return { id: userRow.id, username: userRow.username, ...info };
      }
      lastErrMsg = res.msg || `Affiliate API ${res.code ?? res.status}`;
    } catch (err) {
      if (err.statusCode === 400 || err.statusCode === 404) throw err;
      lastErrMsg = err.code || err.message || 'Lỗi kết nối';
    }
  }
  const err = new Error(lastErrMsg);
  err.statusCode = 502;
  throw err;
}

let commBatchJob = {
  jobId: 0,
  running: false,
  stopRequested: false,
  country: 'all',
  total: 0,
  done: 0,
  hasComm: 0,
  noComm: 0,
  errors: 0,
  startedAt: null,
  finishedAt: null,
  results: []
};

function getCommissionBatchStatus(sinceIndex = 0) {
  const idx = Math.max(0, parseInt(sinceIndex, 10) || 0);
  return {
    jobId: commBatchJob.jobId,
    running: commBatchJob.running,
    country: commBatchJob.country,
    total: commBatchJob.total,
    done: commBatchJob.done,
    hasComm: commBatchJob.hasComm,
    noComm: commBatchJob.noComm,
    errors: commBatchJob.errors,
    startedAt: commBatchJob.startedAt,
    finishedAt: commBatchJob.finishedAt,
    nextIndex: commBatchJob.results.length,
    updates: commBatchJob.results.slice(idx)
  };
}

function stopBatchCheckCommission() {
  if (commBatchJob.running) {
    commBatchJob.stopRequested = true;
  }
  return getCommissionBatchStatus(0);
}

async function startBatchCheckCommission({ country = 'all', userIds = [], onlyUnchecked = false } = {}) {
  await User.ensureMcnColumns();
  if (commBatchJob.running) {
    return { alreadyRunning: true, ...getCommissionBatchStatus(0) };
  }

  const normalizedCountry = String(country || 'all').trim().toLowerCase();
  const cleanIds = Array.isArray(userIds)
    ? userIds.map((v) => parseInt(v, 10)).filter((v) => !isNaN(v) && v > 0)
    : [];

  const whereParts = ["cookie IS NOT NULL AND TRIM(cookie) != ''"];
  const params = [];
  if (normalizedCountry && normalizedCountry !== 'all') {
    whereParts.push("LOWER(COALESCE(NULLIF(country, ''), 'vn')) = ?");
    params.push(normalizedCountry);
  }
  if (cleanIds.length > 0) {
    whereParts.push(`id IN (${cleanIds.map(() => '?').join(',')})`);
    params.push(...cleanIds);
  }
  if (onlyUnchecked) {
    whereParts.push('has_commission_30d IS NULL');
  }

  const rows = await new Promise((resolve, reject) => {
    db.all(
      `SELECT id, username, country FROM users WHERE ${whereParts.join(' AND ')} ORDER BY id ASC`,
      params,
      (err, list) => (err ? reject(err) : resolve(list || []))
    );
  });

  commBatchJob = {
    jobId: Date.now(),
    running: true,
    stopRequested: false,
    country: normalizedCountry,
    total: rows.length,
    done: 0,
    hasComm: 0,
    noComm: 0,
    errors: 0,
    startedAt: Date.now(),
    finishedAt: null,
    results: []
  };

  if (rows.length === 0) {
    commBatchJob.running = false;
    commBatchJob.finishedAt = Date.now();
    return { alreadyRunning: false, ...getCommissionBatchStatus(0) };
  }

  (async () => {
    let cursor = 0;
    const workerCount = Math.min(CONCURRENCY, rows.length);
    const workers = Array.from({ length: workerCount }, async () => {
      while (!commBatchJob.stopRequested) {
        const idx = cursor++;
        if (idx >= rows.length) break;
        const row = rows[idx];
        try {
          const data = await checkUserCommission30dById(row.id);
          commBatchJob.done++;
          if (data.has_commission_30d) commBatchJob.hasComm++;
          else commBatchJob.noComm++;
          commBatchJob.results.push({
            id: row.id,
            username: row.username,
            country: (row.country || 'vn').toLowerCase(),
            ok: true,
            has_commission_30d: data.has_commission_30d,
            commission_orders_30d: data.commission_orders_30d
          });
        } catch (err) {
          commBatchJob.done++;
          commBatchJob.errors++;
          commBatchJob.results.push({
            id: row.id,
            username: row.username,
            country: (row.country || 'vn').toLowerCase(),
            ok: false,
            error: err?.message || 'Lỗi kiểm tra hoa hồng'
          });
        }
      }
    });
    try {
      await Promise.all(workers);
    } finally {
      commBatchJob.running = false;
      commBatchJob.finishedAt = Date.now();
    }
  })();

  return { alreadyRunning: false, ...getCommissionBatchStatus(0) };
}

module.exports = {
  checkUserMcnById,
  solveMcnCaptchaForUser,
  fetchUserMcnInfo,
  fetchCommission30dWithNetCfg,
  fetchShopeeUsernameById,
  fetchAffiliateIdById,
  checkUserCommission30dById,
  startBatchCheckCommission,
  getCommissionBatchStatus,
  stopBatchCheckCommission,
  startBatchFetchShopeeUsernames,
  getShopeeUserFetchStatus,
  stopBatchFetchShopeeUsernames,
  startBatchMcnCheck,
  getBatchStatus,
  computeDaysLeft
};
