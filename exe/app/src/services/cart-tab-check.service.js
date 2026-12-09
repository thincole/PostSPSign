const axios = require('axios');
const { HttpsProxyAgent } = require('https-proxy-agent');
const { SocksProxyAgent } = require('socks-proxy-agent');
const db = require('../database/connection').getConnection();

const COUNTRY_META = {
  vn: { code: 'vn', label: 'VN Việt Nam', tld: 'vn', appId: 'com.shopee.vn' },
  ph: { code: 'ph', label: 'PH Philippines', tld: 'ph', appId: 'com.shopee.ph' },
  tw: { code: 'tw', label: 'TW Taiwan', tld: 'tw', appId: 'com.shopee.tw' },
  th: { code: 'th', label: 'TH Thailand', tld: 'co.th', appId: 'com.shopee.th' },
  my: { code: 'my', label: 'MY Malaysia', tld: 'com.my', appId: 'com.shopee.my' },
  id: { code: 'id', label: 'ID Indonesia', tld: 'co.id', appId: 'com.shopee.id' },
  sg: { code: 'sg', label: 'SG Singapore', tld: 'sg', appId: 'com.shopee.sg' },
  br: { code: 'br', label: 'BR Brazil', tld: 'com.br', appId: 'com.shopee.br' },
  mx: { code: 'mx', label: 'MX México', tld: 'com.mx', appId: 'com.shopee.mx' },
  ar: { code: 'ar', label: 'AR Argentina', tld: 'com.ar', appId: 'com.shopee.ar' }
};

const DESKTOP_UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';
const MOBILE_UA =
  'Mozilla/5.0 (Linux; Android 13; TIGER 10) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/121.0.0.0 Mobile Safari/537.36 Shopee';
const APP_UA = 'Android app Shopee appver=32020 app_type=1';

const CONCURRENCY = Math.max(1, parseInt(process.env.CART_TAB_CONCURRENCY || '12', 10) || 12);
const REQUEST_TIMEOUT_MS = 10000;

let checkJob = {
  jobId: 0,
  running: false,
  stopRequested: false,
  country: 'vn',
  mode: 'input',
  total: 0,
  done: 0,
  openOk: 0,
  openBanned: 0,
  closed: 0,
  notFound: 0,
  errors: 0,
  startedAt: null,
  finishedAt: null,
  results: []
};

function getCountryMeta(code) {
  const key = String(code || 'vn').trim().toLowerCase();
  return COUNTRY_META[key] || COUNTRY_META.vn;
}

function makeAgent(raw) {
  const s = String(raw || '').trim();
  if (!s) return null;
  let scheme = 'http';
  let body = s;
  const sm = s.match(/^([a-z0-9]+):\/\/(.*)$/i);
  if (sm) {
    scheme = sm[1].toLowerCase();
    body = sm[2];
  }
  let url = '';
  if (body.includes('@')) {
    url = `${scheme}://${body}`;
  } else {
    const p = body.split(':');
    if (p.length >= 4) {
      url = `${scheme}://${encodeURIComponent(p[2])}:${encodeURIComponent(p.slice(3).join(':'))}@${p[0]}:${p[1]}`;
    } else if (p.length >= 2) {
      url = `${scheme}://${p[0]}:${p[1]}`;
    } else {
      return null;
    }
  }
  return scheme.startsWith('socks') ? new SocksProxyAgent(url) : new HttpsProxyAgent(url);
}

function queryDbAll(sql, params = []) {
  return new Promise((resolve, reject) => {
    db.all(sql, params, (err, rows) => (err ? reject(err) : resolve(rows || [])));
  });
}

function safeDecode(s) {
  try {
    return decodeURIComponent(s);
  } catch (_) {
    return s;
  }
}

function extractUidFromText(text) {
  const s = String(text || '').trim();
  if (!s) return '';
  if (/^\d{4,}$/.test(s)) return s;
  const mPath = s.match(/\/(?:profile|me|creator|user)\/(\d{4,})/i);
  if (mPath) return mPath[1];
  const mParam = s.match(/[?&](?:request_user_id|userid|user_id)=(\d{4,})/i);
  if (mParam) return mParam[1];
  return '';
}

function extractUsernameFromUrl(urlStr) {
  const m = String(urlStr || '').match(/^https?:\/\/(?:www\.|m\.)?shopee\.[a-z.]+\/([A-Za-z0-9._-]{2,64})\/?(?:\?.*)?$/i);
  if (!m) return '';
  const seg = m[1];
  const reserved = new Set(['universal-link', 'search', 'product', 'mall', 'profile', 'me', 'user', 'shop', 'buyer', 'cart', 'api']);
  if (reserved.has(seg.toLowerCase())) return '';
  return seg;
}

function detectCountryFromUrl(rawUrl, fallbackCountry) {
  const s = String(rawUrl || '').toLowerCase();
  const map = [
    ['shopee.vn', 'vn'], ['vn.shp.ee', 'vn'],
    ['shopee.ph', 'ph'], ['ph.shp.ee', 'ph'],
    ['shopee.tw', 'tw'], ['tw.shp.ee', 'tw'],
    ['shopee.co.th', 'th'], ['th.shp.ee', 'th'],
    ['shopee.com.my', 'my'], ['my.shp.ee', 'my'],
    ['shopee.co.id', 'id'], ['id.shp.ee', 'id'],
    ['shopee.sg', 'sg'], ['sg.shp.ee', 'sg'],
    ['shopee.com.br', 'br'], ['br.shp.ee', 'br'],
    ['shopee.com.mx', 'mx'], ['mx.shp.ee', 'mx'],
    ['shopee.com.ar', 'ar'], ['ar.shp.ee', 'ar']
  ];
  for (const [needle, code] of map) {
    if (s.includes(needle)) return code;
  }
  return fallbackCountry;
}

async function resolveShortLink(rawUrl, agent = null) {
  let target = String(rawUrl || '').trim();
  for (let hop = 0; hop < 6; hop++) {
    const uidDirect = extractUidFromText(safeDecode(safeDecode(target)));
    if (uidDirect) return { uid: uidDirect, username: '', finalUrl: target };

    try {
      const res = await axios.get(target, {
        timeout: REQUEST_TIMEOUT_MS,
        maxRedirects: 0,
        proxy: false,
        validateStatus: () => true,
        headers: { 'User-Agent': APP_UA },
        ...(agent ? { httpAgent: agent, httpsAgent: agent } : {})
      });
      const loc = res.headers?.location || res.headers?.Location || '';
      if (!loc) break;
      const nextUrl = loc.startsWith('http') ? loc : new URL(loc, target).toString();
      const decoded = safeDecode(safeDecode(nextUrl));
      const uidFromLoc = extractUidFromText(decoded);
      if (uidFromLoc) return { uid: uidFromLoc, username: '', finalUrl: nextUrl };
      const unameFromLoc = extractUsernameFromUrl(nextUrl);
      if (unameFromLoc) return { uid: '', username: unameFromLoc, finalUrl: nextUrl };
      target = nextUrl;
    } catch (_) {
      break;
    }
  }
  return {
    uid: extractUidFromText(target),
    username: extractUsernameFromUrl(target),
    finalUrl: target
  };
}

async function resolveUidBySearchHint(username, tld, agent = null) {
  const clean = String(username || '').trim().replace(/^@/, '');
  if (!clean) return { uid: '', hintName: '', err: '' };
  const url = `https://shopee.${tld}/api/v4/search/search_hint?search_type=3&keyword=${encodeURIComponent(clean)}&version=2&scene=3`;
  const res = await axios.get(url, {
    timeout: REQUEST_TIMEOUT_MS,
    proxy: false,
    validateStatus: () => true,
    headers: {
      'User-Agent': DESKTOP_UA,
      Referer: `https://shopee.${tld}/`
    },
    ...(agent ? { httpAgent: agent, httpsAgent: agent } : {})
  });
  if (res.status >= 400 || !res.data || typeof res.data !== 'object') {
    return { uid: '', hintName: '', err: `HTTP ${res.status}` };
  }

  const targetLow = clean.toLowerCase();
  const candidates = [];
  const kws = Array.isArray(res.data.keywords) ? res.data.keywords : [];
  for (const item of kws) {
    if (item && typeof item.creator_info === 'object' && item.creator_info) {
      candidates.push(item.creator_info);
    }
    if (item && typeof item.shop_info === 'object' && item.shop_info) {
      candidates.push(item.shop_info);
    }
  }
  if (res.data.shop_hint && typeof res.data.shop_hint === 'object') {
    candidates.push(res.data.shop_hint);
  }

  let exact = null;
  let first = null;
  for (const info of candidates) {
    const uid = String(info.user_id || info.userid || '').trim();
    if (!uid || uid === '0') continue;
    const uname = String(info.user_name || info.username || info.shopee_user_name || '').trim();
    if (!first) first = { uid, hintName: uname };
    if (uname && uname.toLowerCase() === targetLow) {
      exact = { uid, hintName: uname };
      break;
    }
  }

  if (exact) return { ...exact, err: '' };
  if (first) return { ...first, err: '' };
  return { uid: '', hintName: '', err: '' };
}

async function fetchPublicVideoDetail(uid, tld, agent = null, cookie = '') {
  const url = uid
    ? `https://sv.shopee.${tld}/api/v2/user/detail?user_id=${encodeURIComponent(uid)}`
    : `https://sv.shopee.${tld}/api/v2/user/detail`;
  const headers = {
    'User-Agent': MOBILE_UA,
    Referer: `https://shopee.${tld}/`
  };
  if (cookie) headers.Cookie = cookie;

  const res = await axios.get(url, {
    timeout: REQUEST_TIMEOUT_MS,
    proxy: false,
    validateStatus: () => true,
    headers,
    ...(agent ? { httpAgent: agent, httpsAgent: agent } : {})
  });
  return res;
}

function classifyDetailPayload(d, extra = {}) {
  const rights = Array.isArray(d.rights_list) ? d.rights_list.map((x) => Number(x)) : [];
  const hasCart = rights.includes(3) || rights.includes(4);
  const canPost = d.can_post !== false;
  const state = Number(d.state ?? 0);
  const videoPostState = Number(d.video_post_state ?? 0);
  const sgAccountState = Number(d.sg_account_state ?? 1);
  const isBanned = !canPost || state === 1 || videoPostState > 0 || sgAccountState === 3;

  let status = 'CLOSED';
  let statusText = 'Chưa mở';
  let detailReason = '';

  if (hasCart && !isBanned) {
    status = 'OPEN_OK';
    statusText = 'Đã mở';
    detailReason = `Có giỏ & đăng video OK (rights=[${rights.join(',')}], can_post=true)`;
  } else if (hasCart && isBanned) {
    status = 'OPEN_BANNED';
    statusText = 'Còn giỏ nhưng bị cấm đăng';
    const reasons = [];
    if (!canPost) reasons.push('can_post=false');
    if (state === 1) reasons.push('state=1');
    if (videoPostState > 0) reasons.push(`vpost=${videoPostState}`);
    if (sgAccountState === 3) reasons.push('sg=3');
    detailReason = `Còn quyền giỏ [${rights.join(',')}] nhưng bị cấm đăng (${reasons.join(', ')})`;
  } else {
    status = 'CLOSED';
    statusText = isBanned ? 'Chưa mở (Bị cấm đăng)' : 'Chưa mở';
    detailReason = `Không có quyền gắn giỏ (rights=[${rights.join(',')}], can_post=${canPost}, vpost=${videoPostState})`;
  }

  return {
    input: extra.input || '',
    localName: extra.localName || '',
    dbUserId: extra.dbUserId || null,
    country: extra.country || 'vn',
    userId: String(d.shopee_user_id || extra.uid || ''),
    username: String(d.shopee_user_name || d.video_user_name || extra.fallbackUsername || ''),
    nickname: String(d.shopee_nick_name || d.shop_name || ''),
    followers: Number(d.follower_count || 0),
    following: Number(d.following_count || 0),
    likes: Number(d.like_count || 0),
    hasCart,
    canPost,
    isBanned,
    rightsList: rights,
    state,
    videoPostState,
    sgAccountState,
    status,
    statusText,
    detail: detailReason
  };
}

async function checkOneEntry(entry, defaultCountry, fallbackProxies = [], idx = 0, dbLookupMap = new Map()) {
  const rawInput = String(entry.input || '').trim();
  const entryCountry = detectCountryFromUrl(rawInput, entry.country || defaultCountry);
  const meta = getCountryMeta(entryCountry);
  const tld = meta.tld;

  // Build candidate proxy chain: direct first (public API doesn't rate-limit lightly), then fallback proxies
  const proxyChain = [];
  if (entry.cookie && entry.proxy) proxyChain.push(entry.proxy);
  proxyChain.push('');
  if (fallbackProxies.length > 0) {
    const p1 = fallbackProxies[idx % fallbackProxies.length];
    const p2 = fallbackProxies[(idx + 17) % fallbackProxies.length];
    for (const p of [p1, p2]) {
      if (p && !proxyChain.includes(p)) proxyChain.push(p);
    }
  }

  // Trường hợp check trực tiếp bằng cookie (từ chế độ Nạp TK trong tool hoặc trùng DB user)
  let dbUser = entry.dbUser || null;
  let parsedLocalName = entry.localName || '';
  let cleanTarget = rawInput;

  // Hỗ trợ dán định dạng TênQL|UserShopee (từ nút Xuất User có tick kèm tên QL)
  if (!rawInput.startsWith('http://') && !rawInput.startsWith('https://') && rawInput.includes('|')) {
    const parts = rawInput.split('|').map((x) => x.trim());
    if (parts.length >= 2 && parts[1]) {
      parsedLocalName = parsedLocalName || parts[0];
      cleanTarget = parts[1];
    }
  }

  if (!dbUser && cleanTarget && !cleanTarget.startsWith('http')) {
    const keyLow = cleanTarget.replace(/^@/, '').toLowerCase();
    dbUser = dbLookupMap.get(keyLow) || null;
    if (dbUser && !parsedLocalName) parsedLocalName = dbUser.username || '';
  }

  // Nếu đang check trực tiếp bằng cookie của DB user (ưu tiên chính xác 100%, không cần search_hint)
  if (entry.preferCookie && dbUser && dbUser.cookie) {
    for (let pi = 0; pi < proxyChain.length; pi++) {
      const agent = makeAgent(proxyChain[pi]);
      try {
        const detRes = await fetchPublicVideoDetail('', tld, agent, dbUser.cookie);
        if ([403, 407, 429, 502, 503, 504].includes(detRes.status)) continue;
        const j = detRes.data;
        if (j && j.code === 0 && j.data && j.data.shopee_user_id) {
          const spName = String(j.data.shopee_user_name || j.data.video_user_name || '').trim();
          if (spName && !dbUser.shopee_username && dbUser.id) {
            db.run('UPDATE users SET shopee_username = ? WHERE id = ?', [spName, dbUser.id], () => {});
          }
          return classifyDetailPayload(j.data, {
            input: rawInput || spName || dbUser.username,
            localName: parsedLocalName || dbUser.username,
            dbUserId: dbUser.id,
            country: meta.code,
            uid: String(j.data.shopee_user_id),
            fallbackUsername: spName || dbUser.shopee_username || dbUser.username
          });
        }
        // Nếu cookie chết (code=100000) nhưng DB đã lưu shopee_username -> rơi xuống check công khai bằng shopee_username!
        if (j && j.code === 100000) {
          if (dbUser.shopee_username) {
            cleanTarget = dbUser.shopee_username;
            break;
          }
          return {
            input: rawInput || dbUser.username,
            localName: parsedLocalName || dbUser.username,
            dbUserId: dbUser.id,
            country: meta.code,
            userId: '',
            username: dbUser.shopee_username || '',
            nickname: '',
            followers: 0,
            following: 0,
            likes: 0,
            hasCart: false,
            canPost: false,
            isBanned: false,
            status: 'ERROR',
            statusText: 'Cookie hết hạn (chưa có User Shopee)',
            detail: 'Cookie mất phiên (code=100000) và TK chưa lưu User Shopee để check công khai'
          };
        }
      } catch (_) {
        continue;
      }
    }
  }

  // Public flow: resolve input -> uid -> sv.shopee.{tld}/api/v2/user/detail?user_id={uid}
  let lastErr = '';
  for (let pi = 0; pi < proxyChain.length; pi++) {
    const agent = makeAgent(proxyChain[pi]);
    try {
      let uid = '';
      let usernameCandidate = '';

      if (/^https?:\/\//i.test(cleanTarget)) {
        uid = extractUidFromText(safeDecode(safeDecode(cleanTarget)));
        if (!uid) {
          usernameCandidate = extractUsernameFromUrl(cleanTarget);
        }
        if (!uid && !usernameCandidate) {
          const resolved = await resolveShortLink(cleanTarget, agent);
          uid = resolved.uid;
          usernameCandidate = resolved.username;
        }
      } else {
        uid = extractUidFromText(cleanTarget);
        if (!uid) {
          usernameCandidate = cleanTarget.replace(/^@/, '').trim();
        }
      }

      if (!uid && usernameCandidate) {
        const hint = await resolveUidBySearchHint(usernameCandidate, tld, agent);
        if (hint.err && !hint.uid) {
          lastErr = `search_hint ${hint.err}`;
          continue;
        }
        uid = hint.uid;
      }

      // Nếu không tìm thấy bằng search_hint nhưng trùng TK trong DB có cookie -> thử lấy bằng cookie
      if (!uid && dbUser && dbUser.cookie) {
        const detOwn = await fetchPublicVideoDetail('', tld, agent, dbUser.cookie);
        if (detOwn.data && detOwn.data.code === 0 && detOwn.data.data && detOwn.data.data.shopee_user_id) {
          const d = detOwn.data.data;
          const spName = String(d.shopee_user_name || '').trim();
          if (spName && !dbUser.shopee_username && dbUser.id) {
            db.run('UPDATE users SET shopee_username = ? WHERE id = ?', [spName, dbUser.id], () => {});
          }
          return classifyDetailPayload(d, {
            input: rawInput,
            localName: parsedLocalName || dbUser.username,
            dbUserId: dbUser.id,
            country: meta.code,
            uid: String(d.shopee_user_id),
            fallbackUsername: spName || usernameCandidate
          });
        }
      }

      if (!uid) {
        return {
          input: rawInput,
          localName: parsedLocalName,
          dbUserId: dbUser ? dbUser.id : null,
          country: meta.code,
          userId: '',
          username: usernameCandidate || '',
          nickname: '',
          followers: 0,
          following: 0,
          likes: 0,
          hasCart: false,
          canPost: false,
          isBanned: false,
          status: 'NOT_FOUND',
          statusText: 'Không tìm thấy kênh',
          detail: `Không tìm thấy UID trên server ${meta.code.toUpperCase()} (${tld})`
        };
      }

      const detRes = await fetchPublicVideoDetail(uid, tld, agent, '');
      if ([403, 407, 429, 502, 503, 504].includes(detRes.status)) {
        lastErr = `sv detail HTTP ${detRes.status}`;
        continue;
      }
      const j = detRes.data;
      if (!j || typeof j !== 'object') {
        lastErr = `Non-JSON (${detRes.status})`;
        continue;
      }
      if (j.code === 97900001 || !j.data || !j.data.shopee_user_id) {
        return {
          input: rawInput,
          localName: parsedLocalName,
          dbUserId: dbUser ? dbUser.id : null,
          country: meta.code,
          userId: uid,
          username: usernameCandidate || '',
          nickname: '',
          followers: 0,
          following: 0,
          likes: 0,
          hasCart: false,
          canPost: false,
          isBanned: false,
          status: 'NOT_FOUND',
          statusText: 'Không tìm thấy kênh',
          detail: `UID ${uid} không tồn tại trên ${meta.code.toUpperCase()} (code=${j.code})`
        };
      }

      return classifyDetailPayload(j.data, {
        input: rawInput,
        localName: parsedLocalName,
        dbUserId: dbUser ? dbUser.id : null,
        country: meta.code,
        uid,
        fallbackUsername: usernameCandidate
      });
    } catch (err) {
      lastErr = err?.code || err?.message || 'Lỗi mạng';
      continue;
    }
  }

  return {
    input: rawInput,
    localName: parsedLocalName,
    dbUserId: dbUser ? dbUser.id : null,
    country: meta.code,
    userId: '',
    username: '',
    nickname: '',
    followers: 0,
    following: 0,
    likes: 0,
    hasCart: false,
    canPost: false,
    isBanned: false,
    status: 'ERROR',
    statusText: 'Lỗi kết nối',
    detail: lastErr || 'Không kết nối được tới Shopee'
  };
}

function getStatus(sinceIndex = 0) {
  const idx = Math.max(0, parseInt(sinceIndex, 10) || 0);
  return {
    jobId: checkJob.jobId,
    running: checkJob.running,
    country: checkJob.country,
    mode: checkJob.mode,
    total: checkJob.total,
    done: checkJob.done,
    openOk: checkJob.openOk,
    openBanned: checkJob.openBanned,
    closed: checkJob.closed,
    notFound: checkJob.notFound,
    errors: checkJob.errors,
    startedAt: checkJob.startedAt,
    finishedAt: checkJob.finishedAt,
    nextIndex: checkJob.results.length,
    updates: checkJob.results.slice(idx)
  };
}

function stopCheck() {
  if (checkJob.running) {
    checkJob.stopRequested = true;
  }
  return getStatus(0);
}

async function startCheck({ country = 'vn', inputs = [], useToolUsers = false, activeFilter = 'all' } = {}) {
  if (checkJob.running) {
    return { alreadyRunning: true, ...getStatus(0) };
  }

  const normCountry = String(country || 'vn').trim().toLowerCase();
  const dbRows = await queryDbAll(
    `SELECT u.id, u.username, u.shopee_username, u.cookie, u.proxy, u.country, u.is_active
     FROM users u ORDER BY u.id ASC`
  ).catch(() => []);

  const dbLookupMap = new Map();
  for (const r of dbRows) {
    if (r.shopee_username && String(r.shopee_username).trim()) {
      dbLookupMap.set(String(r.shopee_username).trim().toLowerCase(), r);
    }
    if (r.username && String(r.username).trim()) {
      const k = String(r.username).trim().toLowerCase();
      if (!dbLookupMap.has(k)) dbLookupMap.set(k, r);
    }
  }

  const proxyRows = await queryDbAll(
    `SELECT proxy FROM proxies WHERE proxy IS NOT NULL AND TRIM(proxy) != '' LIMIT 100`
  ).catch(() => []);
  const fallbackProxies = proxyRows.map((p) => p.proxy);

  let entries = [];
  if (useToolUsers) {
    const filtered = dbRows.filter((u) => {
      const c = String(u.country || 'vn').trim().toLowerCase();
      const isAct = u.is_active !== 0;
      if (normCountry !== 'all' && c !== normCountry) return false;
      if (activeFilter === 'active' && !isAct) return false;
      if (activeFilter === 'inactive' && isAct) return false;
      return true;
    });
    entries = filtered.map((u) => ({
      input: (u.shopee_username && String(u.shopee_username).trim()) || u.username,
      localName: u.username,
      country: String(u.country || 'vn').trim().toLowerCase(),
      cookie: u.cookie || '',
      proxy: u.proxy || '',
      dbUser: u,
      preferCookie: Boolean(u.cookie)
    }));
  } else {
    const rawList = Array.isArray(inputs)
      ? inputs
      : String(inputs || '').split(/\r?\n/);
    const seen = new Set();
    for (const line of rawList) {
      const s = String(line || '').trim();
      if (!s || s.startsWith('#')) continue;
      const key = s.toLowerCase();
      if (seen.has(key)) continue;
      seen.add(key);
      entries.push({
        input: s,
        country: normCountry === 'all' ? 'vn' : normCountry,
        preferCookie: false
      });
    }
  }

  checkJob = {
    jobId: Date.now(),
    running: true,
    stopRequested: false,
    country: normCountry,
    mode: useToolUsers ? 'tool_users' : 'input',
    total: entries.length,
    done: 0,
    openOk: 0,
    openBanned: 0,
    closed: 0,
    notFound: 0,
    errors: 0,
    startedAt: Date.now(),
    finishedAt: null,
    results: []
  };

  if (entries.length === 0) {
    checkJob.running = false;
    checkJob.finishedAt = Date.now();
    return { alreadyRunning: false, ...getStatus(0) };
  }

  (async () => {
    let cursor = 0;
    const workerCount = Math.min(CONCURRENCY, entries.length);
    const workers = Array.from({ length: workerCount }, async () => {
      while (!checkJob.stopRequested) {
        const i = cursor++;
        if (i >= entries.length) break;
        const result = await checkOneEntry(entries[i], normCountry === 'all' ? 'vn' : normCountry, fallbackProxies, i, dbLookupMap);
        checkJob.done++;
        if (result.status === 'OPEN_OK') checkJob.openOk++;
        else if (result.status === 'OPEN_BANNED') checkJob.openBanned++;
        else if (result.status === 'CLOSED') checkJob.closed++;
        else if (result.status === 'NOT_FOUND') checkJob.notFound++;
        else checkJob.errors++;
        checkJob.results.push(result);
      }
    });
    try {
      await Promise.all(workers);
    } finally {
      checkJob.running = false;
      checkJob.finishedAt = Date.now();
    }
  })();

  return { alreadyRunning: false, ...getStatus(0) };
}

module.exports = {
  startCheck,
  getStatus,
  stopCheck,
  checkOneEntry,
  classifyDetailPayload
};
