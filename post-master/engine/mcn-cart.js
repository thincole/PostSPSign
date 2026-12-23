'use strict';

/**
 * Standalone MCN Checker, Shopee Username Fetcher, and Video-Cart Diagnostic Engine
 * Runs directly on Samsung SM-G990E Master against PostgreSQL `post_master` (zero PC required)
 */

const axios = require('axios');
const { HttpsProxyAgent } = require('https-proxy-agent');

const COUNTRY_META = {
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

const MOBILE_UA =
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

function getMeta(cc) {
  return COUNTRY_META[String(cc || 'vn').trim().toLowerCase()] || COUNTRY_META.vn;
}

function makeProxyAgent(raw) {
  const s = String(raw || '').trim();
  if (!s) return null;
  let body = s.replace(/^https?:\/\//i, '');
  if (s.toLowerCase().startsWith('socks')) return null; // Master uses HTTP proxies
  let url = '';
  if (body.includes('@')) {
    url = `http://${body}`;
  } else {
    const p = body.split(':');
    if (p.length >= 4) {
      url = `http://${encodeURIComponent(p[2])}:${encodeURIComponent(p.slice(3).join(':'))}@${p[0]}:${p[1]}`;
    } else if (p.length >= 2) {
      url = `http://${p[0]}:${p[1]}`;
    } else {
      return null;
    }
  }
  return new HttpsProxyAgent(url, { timeout: 12000 });
}

function computeDaysLeft(endTsSec) {
  if (!endTsSec || Number(endTsSec) <= 0) return null;
  return Math.floor((Number(endTsSec) * 1000 - Date.now()) / 86400000);
}

function isTransportErr(err, status) {
  if (status === 407 || status === 502 || status === 503 || status === 504) return true;
  if (!err) return false;
  const s = String(err?.code || err?.message || '').toUpperCase();
  return /ETIMEDOUT|ECONNRESET|ECONNREFUSED|EAI_AGAIN|ENOTFOUND|407|PROXY|TIMEOUT|SOCKET HANG UP/.test(s);
}

async function checkSingleUserMcn(pool, userRow) {
  const checkedAt = Math.floor(Date.now() / 1000);
  const cookie = String(userRow.cookie || '').trim();
  if (!cookie) {
    return { id: userRow.id, username: userRow.username, mcn_status: 'error', error: 'Thiếu cookie' };
  }
  const { tld, appId } = getMeta(userRow.country);
  const baseOrigin = `https://affiliate.shopee.${tld}`;
  const csrfCookie = (cookie.match(/csrftoken=([^;]+)/) || [])[1] || '';

  const proxyCandidates = [];
  if (userRow.proxy && String(userRow.proxy).trim()) proxyCandidates.push(makeProxyAgent(userRow.proxy));
  proxyCandidates.push(null);

  let lastErr = 'Lỗi kết nối';
  for (let i = 0; i < proxyCandidates.length; i++) {
    const ag = proxyCandidates[i];
    const netCfg = { timeout: 12000, proxy: false, validateStatus: () => true, ...(ag ? { httpAgent: ag, httpsAgent: ag } : {}) };
    try {
      const profRes = await axios.get(`${baseOrigin}/api/v3/user/profile`, {
        ...netCfg,
        headers: { Cookie: cookie, 'Affiliate-Program-Type': '1', 'User-Agent': MOBILE_UA, 'x-api-source': 'rn', 'x-requested-with': appId }
      });
      if (isTransportErr(null, profRes.status) && i < proxyCandidates.length - 1) { lastErr = `HTTP ${profRes.status}`; continue; }
      const csrfToken = profRes.headers?.['csrf-token'] || csrfCookie;

      const gqlRes = await axios.post(
        `${baseOrigin}/api/v3/gql?q=mcnOngoingPartnershipDetailAndPendingRequest`,
        JSON.stringify({ operationName: 'mcnOngoingPartnershipDetailAndPendingRequest', query: MCN_GQL_QUERY }),
        {
          ...netCfg,
          headers: {
            'Content-Type': 'application/json; charset=UTF-8',
            Cookie: cookie,
            'User-Agent': MOBILE_UA,
            'X-CSRFToken': csrfCookie,
            'CSRF-token': csrfToken,
            'Affiliate-Program-Type': '1',
            'x-api-source': 'rn',
            'x-requested-with': appId
          }
        }
      );
      if (isTransportErr(null, gqlRes.status) && i < proxyCandidates.length - 1) { lastErr = `HTTP ${gqlRes.status}`; continue; }

      const payload = gqlRes.data;
      const ongoing = payload?.data?.mcnOngoingPartnershipDetailAndPendingRequest;

      if (gqlRes.status === 200 && ongoing?.partnershipDetail && Number(ongoing.partnershipDetail.endDateTimestamp) > 0) {
        const pd = ongoing.partnershipDetail;
        const endAt = Number(pd.endDateTimestamp);
        const daysLeft = pd.displayPartnershipLeftExpiredDays != null ? Number(pd.displayPartnershipLeftExpiredDays) : computeDaysLeft(endAt);
        const mcnName = ongoing.mcnBasicInfo?.mcnName || '';
        await pool.query(
          `UPDATE users SET mcn_end_at=$1, mcn_days_left=$2, mcn_name=$3, mcn_status='active', mcn_checked_at=$4, synced_at=NOW() WHERE id=$5`,
          [endAt, daysLeft, mcnName, checkedAt, userRow.id]
        );
        return { id: userRow.id, username: userRow.username, mcn_status: 'active', mcn_end_at: endAt, mcn_days_left: daysLeft, mcn_name: mcnName };
      }

      if (gqlRes.status === 200 && payload?.data && !payload?.errors) {
        await pool.query(
          `UPDATE users SET mcn_end_at=NULL, mcn_days_left=NULL, mcn_name='', mcn_status='none', mcn_checked_at=$1, synced_at=NOW() WHERE id=$2`,
          [checkedAt, userRow.id]
        );
        return { id: userRow.id, username: userRow.username, mcn_status: 'none' };
      }

      lastErr = `GQL HTTP ${gqlRes.status}`;
      break;
    } catch (e) {
      lastErr = e?.code || e?.message || 'Lỗi mạng';
      if (isTransportErr(e, 0) && i < proxyCandidates.length - 1) continue;
      break;
    }
  }

  await pool.query(`UPDATE users SET mcn_status='error', mcn_checked_at=$1, synced_at=NOW() WHERE id=$2`, [checkedAt, userRow.id]).catch(() => {});
  return { id: userRow.id, username: userRow.username, mcn_status: 'error', error: lastErr };
}

let mcnJob = { jobId: 0, running: false, total: 0, done: 0, active: 0, expiring: 0, none: 0, errors: 0, startedAt: null, finishedAt: null };

async function startBatchMcnCheck(pool, { country = 'all', userIds = [] } = {}) {
  if (mcnJob.running) return { alreadyRunning: true, ...mcnJob };
  let rows;
  if (Array.isArray(userIds) && userIds.length > 0) {
    rows = (await pool.query('SELECT * FROM users WHERE id = ANY($1::int[]) ORDER BY id ASC', [userIds])).rows;
  } else if (country && country !== 'all') {
    rows = (await pool.query('SELECT * FROM users WHERE LOWER(country) = $1 ORDER BY id ASC', [country.toLowerCase()])).rows;
  } else {
    rows = (await pool.query('SELECT * FROM users ORDER BY id ASC')).rows;
  }

  mcnJob = { jobId: mcnJob.jobId + 1, running: true, total: rows.length, done: 0, active: 0, expiring: 0, none: 0, errors: 0, startedAt: Date.now(), finishedAt: null };

  (async () => {
    let idx = 0;
    const workers = Array.from({ length: Math.min(8, Math.max(1, rows.length)) }, async () => {
      while (idx < rows.length) {
        const row = rows[idx++];
        try {
          const r = await checkSingleUserMcn(pool, row);
          mcnJob.done++;
          if (r.mcn_status === 'active') {
            mcnJob.active++;
            if (r.mcn_days_left != null && r.mcn_days_left < 7) mcnJob.expiring++;
          } else if (r.mcn_status === 'none') {
            mcnJob.none++;
          } else {
            mcnJob.errors++;
          }
        } catch (_) {
          mcnJob.done++;
          mcnJob.errors++;
        }
      }
    });
    try { await Promise.all(workers); } finally { mcnJob.running = false; mcnJob.finishedAt = Date.now(); }
  })();

  return { alreadyRunning: false, ...mcnJob };
}

function getMcnJobStatus() { return { ...mcnJob }; }

function classifyCart(r) {
  if (r.error) return 'NET_ERR';
  if (r.accErr === 19 || r.detCode === 100000 || r.affCode === 30002) return 'DEAD_COOKIE';
  if (r.can_post === true && r.state === 0 && r.video_post_state === 0 && r.sg_account_state === 1 && Array.isArray(r.rights_list) && r.rights_list.includes(4)) {
    if (r.affCode !== 0 || !r.affId) return 'NO_AFFILIATE';
    if (r.frozen_reason) return 'AFF_FROZEN';
    return 'OK';
  }
  if (r.can_post === false) {
    if (r.state === 1 && r.video_post_state > 0) return 'LOCKED_FULL_VPOST';
    if (r.state === 1 || r.sg_account_state === 3) return 'LOCKED_VIDEO_RIGHTS';
    if (r.video_post_state > 0) return 'LOCKED_VPOST_ONLY';
    return 'LOCKED_OTHER';
  }
  if (!Array.isArray(r.rights_list) || !r.rights_list.includes(4)) return 'NO_LINK_RIGHT';
  return 'OTHER';
}

function cartLabel(cat, r = {}) {
  const map = {
    OK: 'Đã mở lại giỏ (Đăng video gắn link OK)',
    LOCKED_VIDEO_RIGHTS: 'Vẫn khóa giỏ / quyền video (state=1 / sg=3)',
    LOCKED_FULL_VPOST: 'Khóa toàn bộ đăng video & giỏ',
    LOCKED_VPOST_ONLY: 'Vẫn khóa quyền đăng video',
    NO_LINK_RIGHT: 'Chưa mở quyền gắn giỏ hàng (thiếu quyền #4)',
    NO_AFFILIATE: 'Mở video nhưng chưa kích hoạt Affiliate',
    AFF_FROZEN: `Affiliate bị đóng băng${r.frozen_reason ? ': ' + r.frozen_reason : ''}`,
    DEAD_COOKIE: 'Cookie hết hạn / mất đăng nhập',
    NO_COOKIE: 'Thiếu cookie',
    LOCKED_OTHER: 'Vẫn đang bị hạn chế đăng video'
  };
  return map[cat] || (cat === 'NET_ERR' ? `Lỗi mạng / proxy (${r.error || ''})` : 'Trạng thái chưa rõ');
}

async function checkSingleUserCart(u, fallbackProxies = [], idx = 0) {
  const cookie = String(u.cookie || '').trim();
  const country = String(u.country || 'vn').trim().toLowerCase();
  if (!cookie) return { id: u.id, username: u.username, country, category: 'NO_COOKIE', label: cartLabel('NO_COOKIE'), canActivate: false };

  const { tld, appId } = getMeta(country);
  const proxyList = [];
  if (u.proxy) proxyList.push(u.proxy);
  if (fallbackProxies.length > 0) {
    proxyList.push(fallbackProxies[idx % fallbackProxies.length]);
    proxyList.push(fallbackProxies[(idx + 17) % fallbackProxies.length]);
  }
  proxyList.push('');

  let lastErr = '';
  for (const pRaw of [...new Set(proxyList)]) {
    const ag = makeProxyAgent(pRaw);
    const cfg = { timeout: 9000, proxy: false, validateStatus: () => true, ...(ag ? { httpAgent: ag, httpsAgent: ag } : {}) };
    try {
      const [detR, affR, accR] = await Promise.all([
        axios.get(`https://sv.shopee.${tld}/api/v2/user/detail`, { ...cfg, headers: { Cookie: cookie, 'User-Agent': MOBILE_UA, Referer: `https://shopee.${tld}/` } }),
        axios.get(`https://affiliate.shopee.${tld}/api/v3/user/profile`, { ...cfg, headers: { Cookie: cookie, 'Affiliate-Program-Type': '1', 'User-Agent': MOBILE_UA, 'x-api-source': 'rn', 'x-requested-with': appId } }),
        axios.get(`https://shopee.${tld}/api/v4/account/basic/get_account_info`, { ...cfg, headers: { Cookie: cookie, 'User-Agent': MOBILE_UA, Referer: `https://shopee.${tld}/` } })
      ]);
      const bad = [407, 429, 502, 503, 504];
      if (bad.includes(detR.status) || bad.includes(affR.status) || bad.includes(accR.status)) {
        lastErr = `HTTP ${detR.status}/${affR.status}/${accR.status}`;
        continue;
      }
      if (!detR.data || typeof detR.data !== 'object' || !accR.data || typeof accR.data !== 'object') {
        lastErr = 'non-JSON';
        continue;
      }
      const d = detR.data?.data || {};
      const a = affR.data?.data || {};
      const ac = accR.data || {};
      const raw = {
        accErr: ac.error,
        detCode: detR.data?.code ?? detR.data?.error ?? null,
        can_post: d.can_post,
        state: d.state,
        video_post_state: d.video_post_state,
        sg_account_state: d.sg_account_state,
        rights_list: d.rights_list,
        affCode: affR.data?.code ?? affR.data?.error ?? null,
        affId: a.affiliate_id || null,
        frozen_reason: a.frozen_reason || ''
      };
      const category = classifyCart(raw);
      return {
        id: u.id,
        username: u.username,
        country,
        category,
        label: cartLabel(category, raw),
        canActivate: category === 'OK',
        shopeeName: ac.data?.username || d.shopee_user_name || ''
      };
    } catch (e) {
      lastErr = e?.code || e?.message || 'Lỗi mạng';
    }
  }
  return { id: u.id, username: u.username, country, category: 'NET_ERR', label: cartLabel('NET_ERR', { error: lastErr }), canActivate: false };
}

async function diagnoseThreadError(pool, threadRow, triggerCode = '8300050') {
  const proxiesRes = await pool.query('SELECT proxy FROM proxies LIMIT 40').catch(() => ({ rows: [] }));
  const fallback = proxiesRes.rows.map((r) => r.proxy);
  const res = await checkSingleUserCart(
    { id: threadRow.user_id, username: threadRow.username, cookie: threadRow.cookie, country: threadRow.country || 'vn', proxy: threadRow.user_proxy || '' },
    fallback,
    Number(threadRow.id || 0)
  );
  if (res.category === 'DEAD_COOKIE' || res.category === 'NO_COOKIE') {
    return { category: 'DEAD_COOKIE', shouldDeactivate: false, message: `Cookie chết (${triggerCode}) — Lấy lại Cookie mới rồi chạy lại` };
  }
  if (['LOCKED_VIDEO_RIGHTS', 'LOCKED_FULL_VPOST', 'LOCKED_VPOST_ONLY', 'NO_LINK_RIGHT', 'NO_AFFILIATE', 'AFF_FROZEN', 'LOCKED_OTHER'].includes(res.category)) {
    return { category: res.category, shouldDeactivate: true, message: `Cấm đăng video / khóa giỏ (${triggerCode}): ${res.label}` };
  }
  if (res.category === 'OK') {
    return { category: 'OK', shouldDeactivate: false, message: `Lỗi ${triggerCode} tạm thời (Cookie & giỏ vẫn OK) — thử đổi proxy/chạy lại` };
  }
  return { category: res.category, shouldDeactivate: false, message: `Tạm dừng do ${triggerCode} (${res.label})` };
}

let cartJob = { jobId: 0, running: false, country: 'all', total: 0, done: 0, unlocked: 0, locked: 0, deadCookie: 0, errors: 0, results: [], startedAt: null, finishedAt: null };

async function startBatchInactiveCartCheck(pool, country = 'all', autoActivate = false) {
  if (cartJob.running) return { alreadyRunning: true, ...cartJob };
  const rows = country && country !== 'all'
    ? (await pool.query('SELECT * FROM users WHERE is_active = 0 AND LOWER(country) = $1 ORDER BY id ASC', [country.toLowerCase()])).rows
    : (await pool.query('SELECT * FROM users WHERE is_active = 0 ORDER BY id ASC')).rows;
  const fallback = (await pool.query('SELECT proxy FROM proxies LIMIT 60')).rows.map((r) => r.proxy);

  cartJob = { jobId: cartJob.jobId + 1, running: true, country, total: rows.length, done: 0, unlocked: 0, locked: 0, deadCookie: 0, errors: 0, results: [], startedAt: Date.now(), finishedAt: null };

  (async () => {
    let idx = 0;
    const workers = Array.from({ length: Math.min(10, Math.max(1, rows.length)) }, async () => {
      while (idx < rows.length) {
        const myIdx = idx++;
        const u = rows[myIdx];
        try {
          const r = await checkSingleUserCart(u, fallback, myIdx);
          cartJob.done++;
          if (r.category === 'OK') {
            cartJob.unlocked++;
            if (autoActivate) {
              await pool.query('UPDATE users SET is_active = 1, synced_at = NOW() WHERE id = $1', [u.id]).catch(() => {});
            }
          } else if (r.category === 'DEAD_COOKIE' || r.category === 'NO_COOKIE') {
            cartJob.deadCookie++;
          } else if (r.category === 'NET_ERR') {
            cartJob.errors++;
          } else {
            cartJob.locked++;
          }
          cartJob.results.push(r);
        } catch (_) {
          cartJob.done++;
          cartJob.errors++;
        }
      }
    });
    try { await Promise.all(workers); } finally { cartJob.running = false; cartJob.finishedAt = Date.now(); }
  })();

  return { alreadyRunning: false, ...cartJob };
}

function getCartJobStatus() { return { ...cartJob }; }

async function fetchShopeeUsername(pool, userRow) {
  const proxiesRes = await pool.query('SELECT proxy FROM proxies LIMIT 20').catch(() => ({ rows: [] }));
  const r = await checkSingleUserCart(userRow, proxiesRes.rows.map((x) => x.proxy), userRow.id || 0);
  if (r.shopeeName) {
    await pool.query('UPDATE users SET shopee_username = $1, synced_at = NOW() WHERE id = $2', [r.shopeeName, userRow.id]);
    return { success: true, shopee_username: r.shopeeName, category: r.category };
  }
  return { success: false, error: r.label || 'Không lấy được User Shopee', category: r.category };
}

module.exports = {
  checkSingleUserMcn,
  startBatchMcnCheck,
  getMcnJobStatus,
  checkSingleUserCart,
  diagnoseThreadError,
  startBatchInactiveCartCheck,
  getCartJobStatus,
  fetchShopeeUsername
};
