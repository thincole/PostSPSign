'use strict';

/**
 * Standalone Shopee Video Upload Engine for Samsung SM-G990E Master
 * - Pure-Node MP4 duration parser (no FFmpeg required)
 * - Self-decrypting AES-128-CBC Wangsu VOD token (zero 3rd-party sigkey dependency)
 * - Direct localhost PhoneSign Master signing & in-app createpost (http://127.0.0.1:18080)
 */

const fs = require('fs');
const http = require('http');
const https = require('https');
const crypto = require('crypto');
const axios = require('axios');
const FormData = require('form-data');
const { HttpsProxyAgent } = require('https-proxy-agent');

const PHONESIGN_LOCAL = String(process.env.PHONESIGN_LOCAL || 'http://127.0.0.1:18080').replace(/\/$/, '');
const PHONESIGN_KEY = String(process.env.PHONESIGN_SECRET || 'ThinAPTM').trim();

const COUNTRIES = {
  vn: { code: 'vn', name: 'Việt Nam', tld: 'vn', timezone: 'Asia/Ho_Chi_Minh', language: 'vi', appId: 'com.shopee.vn', defaultCoverId: 'vn-11134114-7ras8-mccff7oz208s9a', musicCoverFallback: 'vn-11134233-7ras8-m2ffztot9l84a8' },
  sg: { code: 'sg', name: 'Singapore', tld: 'sg', timezone: 'Asia/Singapore', language: 'en', appId: 'com.shopee.sg', defaultCoverId: 'sg-11134114-7ras8-mccff7oz208s9a', musicCoverFallback: 'sg-11134233-7ras8-m2ffztot9l84a8' },
  ph: { code: 'ph', name: 'Philippines', tld: 'ph', timezone: 'Asia/Manila', language: 'en', appId: 'com.shopee.ph', defaultCoverId: 'ph-11134114-7ras8-mccff7oz208s9a', musicCoverFallback: 'ph-11134233-7ras8-m2ffztot9l84a8' },
  id: { code: 'id', name: 'Indonesia', tld: 'co.id', timezone: 'Asia/Jakarta', language: 'id', appId: 'com.shopee.id', defaultCoverId: 'id-11134114-7ras8-mccff7oz208s9a', musicCoverFallback: 'id-11134233-7ras8-m2ffztot9l84a8' },
  th: { code: 'th', name: 'Thailand', tld: 'co.th', timezone: 'Asia/Bangkok', language: 'th', appId: 'com.shopee.th', defaultCoverId: 'th-11134114-7ras8-mccff7oz208s9a', musicCoverFallback: 'th-11134233-7ras8-m2ffztot9l84a8' },
  my: { code: 'my', name: 'Malaysia', tld: 'com.my', timezone: 'Asia/Kuala_Lumpur', language: 'en', appId: 'com.shopee.my', defaultCoverId: 'my-11134114-7ras8-mccff7oz208s9a', musicCoverFallback: 'my-11134233-7ras8-m2ffztot9l84a8' },
  br: { code: 'br', name: 'Brazil', tld: 'com.br', timezone: 'America/Sao_Paulo', language: 'pt', appId: 'com.shopee.br', defaultCoverId: 'br-11134114-7ras8-mccff7oz208s9a', musicCoverFallback: 'br-11134233-7ras8-m2ffztot9l84a8' },
  tw: { code: 'tw', name: 'Đài Loan', tld: 'tw', timezone: 'Asia/Taipei', language: 'zh-Hant', appId: 'com.shopee.tw', defaultCoverId: 'tw-11134114-7ras8-mccff7oz208s9a', musicCoverFallback: 'tw-11134233-7ras8-m2ffztot9l84a8' }
};

const DEVICE_PROFILE = {
  sdkInt: '33',
  appVersion: '36448',
  deviceModelInfo: 'Brand/OSCAL Model/TIGER 10 OSVer/33 Manufacturer/OSCAL',
  clientInfo: 'device_id=c7498c7b5b527e19;device_model=TIGER 10;os=0;os_version=33;client_version=36448;network=1;platform=1;rn_version=6.97.5;api_source=na;cpu_model=;live_device_model=oscal+tiger+10',
  userAgent: 'okhttp/3.12.4 app_type=1 platform=native_android os_ver=33 appver=36448'
};

const VOD_AES_IV = Buffer.from('1234567887654321', 'utf8');
let _vodTokenCache = { token: '', deadlineMs: 0, uploadUrl: '' };

const directAgents = {
  httpAgent: new http.Agent({ keepAlive: true, timeout: 60000, maxSockets: 16 }),
  httpsAgent: new https.Agent({ keepAlive: true, timeout: 60000, maxSockets: 16 })
};

const localGatewayAgents = {
  httpAgent: new http.Agent({ keepAlive: false }),
  httpsAgent: new https.Agent({ keepAlive: false })
};

function sleep(ms) { return new Promise((r) => setTimeout(r, ms)); }

function getCountry(code) {
  const k = String(code || 'vn').trim().toLowerCase();
  return COUNTRIES[k] || COUNTRIES.vn;
}

function buildUrls(code) {
  const c = getCountry(code);
  const tld = c.tld;
  return {
    SV_HOST: `sv.shopee.${tld}`,
    SV_BASE: `https://sv.shopee.${tld}`,
    SHOPEE_BASE: `https://shopee.${tld}`,
    PRECHECK: `https://sv.shopee.${tld}/api/v2/biz/post/precheck`,
    CREATE_POST: `https://sv.shopee.${tld}/api/v2/biz/post/create?os_type=2&system_version=30&sdk_version=1.61.2&model=samsung%20SM-A505F&android_performance=802`,
    PREUPLOAD: `https://api-quic.mms.shopee.${tld}/uploadapi/api/v1/vod/preupload`,
    REPORT_UPLOAD: `https://api-quic.mms.shopee.${tld}/uploadapi/api/v1/vod/reportupload`,
    IMG_BASE: `https://down-${c.code}.img.susercontent.com`,
    VIDEO_UPLOAD: 'https://up-ws-vn.vod.susercontent.com/file/upload',
    VIDEO_DOWNLOAD: (vid) => `https://down-ws-global.vod.susercontent.com/${vid}.mp4`,
    SHARE_LINK: (postId) => `https://sv.shopee.${tld}/share-video/${postId}`
  };
}

function parseProxy(raw) {
  if (!raw) return null;
  if (typeof raw === 'object' && raw.host && raw.port) return raw;
  const s = String(raw).trim();
  if (!s) return null;
  let scheme = 'http';
  let body = s;
  const sm = s.match(/^(socks5h|socks5|socks4|https?):\/\/(.+)$/i);
  if (sm) { scheme = sm[1].toLowerCase(); body = sm[2]; }
  if (body.includes('@')) {
    const [cred, hp] = body.split('@');
    const [host, port] = hp.split(':');
    const [username, ...rest] = cred.split(':');
    return { host, port: parseInt(port, 10), scheme, auth: { username, password: rest.join(':') } };
  }
  const parts = body.split(':');
  if (parts.length < 2) return null;
  const obj = { host: parts[0].trim(), port: parseInt(parts[1].trim(), 10), scheme };
  if (parts.length >= 4) {
    obj.auth = { username: parts[2].trim(), password: parts.slice(3).join(':').trim() };
  }
  return obj;
}

function formatProxyString(pObj) {
  if (!pObj || !pObj.host || !pObj.port) return '';
  const prefix = pObj.scheme && pObj.scheme !== 'http' ? `${pObj.scheme}://` : '';
  const auth = pObj.auth && pObj.auth.username ? `:${pObj.auth.username}:${pObj.auth.password || ''}` : '';
  return `${prefix}${pObj.host}:${pObj.port}${auth}`;
}

function createProxyAgents(pObj) {
  if (!pObj || !pObj.host || !pObj.port) return directAgents;
  const auth = pObj.auth && pObj.auth.username
    ? `${encodeURIComponent(pObj.auth.username)}:${encodeURIComponent(pObj.auth.password || '')}@`
    : '';
  const url = `http://${auth}${pObj.host}:${pObj.port}`;
  const ag = new HttpsProxyAgent(url, { timeout: 30000 });
  return { httpAgent: ag, httpsAgent: ag };
}

function parseMP4Meta(filePath) {
  const stat = fs.statSync(filePath);
  const fileSize = stat.size;
  const fallback = { duration: 30000, width: 540, height: 960, size: fileSize };
  let fd;
  try {
    fd = fs.openSync(filePath, 'r');
    const header = Buffer.alloc(8);
    let offset = 0;
    while (offset < fileSize - 8) {
      fs.readSync(fd, header, 0, 8, offset);
      const boxSize = header.readUInt32BE(0);
      const boxType = header.toString('ascii', 4, 8);
      if (boxSize < 8 || boxSize > fileSize) break;
      if (boxType === 'moov' || boxType === 'trak' || boxType === 'mdia') {
        offset += 8;
        continue;
      }
      if (boxType === 'mvhd') {
        const dataLen = Math.min(boxSize - 8, 120);
        const data = Buffer.alloc(dataLen);
        fs.readSync(fd, data, 0, dataLen, offset + 8);
        const version = data.readUInt8(0);
        let timescale, duration;
        if (version === 0) {
          timescale = data.readUInt32BE(12);
          duration = data.readUInt32BE(16);
        } else {
          timescale = data.readUInt32BE(20);
          duration = data.readUInt32BE(24) * 0x100000000 + data.readUInt32BE(28);
        }
        if (timescale > 0 && duration > 0) {
          return { duration: Math.round((duration / timescale) * 1000), width: 540, height: 960, size: fileSize };
        }
        return fallback;
      }
      offset += boxSize;
    }
  } catch (_) {
    return fallback;
  } finally {
    if (fd !== undefined) { try { fs.closeSync(fd); } catch (_) {} }
  }
  return fallback;
}

function computeFileMd5(filePath) {
  return new Promise((resolve, reject) => {
    const h = crypto.createHash('md5');
    const s = fs.createReadStream(filePath);
    s.on('data', (c) => h.update(c));
    s.on('end', () => resolve(h.digest('hex')));
    s.on('error', reject);
  });
}

function decryptShopeeVodToken(encToken, biz = 124) {
  if (!encToken || typeof encToken !== 'string') return '';
  const trimmed = encToken.trim();
  if (!trimmed) return '';
  if (trimmed.includes(':') && trimmed.split(':').length >= 3) return trimmed;
  try {
    const bizNum = Number.isFinite(Number(biz)) && Number(biz) > 0 ? Number(biz) : 124;
    const key = Buffer.from('shopee_vod_' + String(bizNum).padStart(5, '0'), 'utf8');
    const decipher = crypto.createDecipheriv('aes-128-cbc', key, VOD_AES_IV);
    const plain = Buffer.concat([decipher.update(Buffer.from(trimmed, 'base64')), decipher.final()]).toString('utf8').trim();
    return (plain.includes(':') && plain.split(':').length >= 3) ? plain : '';
  } catch (_) {
    return '';
  }
}

function parseWcsDeadlineMs(token) {
  try {
    const parts = String(token || '').split(':');
    if (parts.length < 3) return 0;
    const policy = JSON.parse(Buffer.from(parts[2], 'base64').toString('utf8'));
    const raw = Number(policy?.deadline || 0);
    if (!Number.isFinite(raw) || raw <= 0) return 0;
    return raw < 1e12 ? raw * 1000 : raw;
  } catch (_) {
    return 0;
  }
}

function extractWsCloudFromUploadInfo(uploadInfo) {
  const data = uploadInfo?.data;
  const services = Array.isArray(data?.services) ? data.services : [];
  const ws = services.find((s) => s && s.serviceid === 'wscloud');
  if (!ws || !ws.token) return null;
  const token = decryptShopeeVodToken(ws.token, data?.biz || 124);
  if (!token) return null;
  const deadlineMs = parseWcsDeadlineMs(token) || (Date.now() + 45 * 60 * 1000);
  if (deadlineMs <= Date.now() + 60000) return null;
  const uploadUrl = ws.uploaddomain ? String(ws.uploaddomain).replace(/\/+$/, '') + '/file/upload' : '';
  if (!_vodTokenCache.token || deadlineMs >= _vodTokenCache.deadlineMs) {
    _vodTokenCache = { token, deadlineMs, uploadUrl: uploadUrl || _vodTokenCache.uploadUrl };
  }
  return { token, uploadUrl, deadlineMs };
}

async function fetchVodToken(uploadInfo) {
  const extracted = extractWsCloudFromUploadInfo(uploadInfo);
  if (extracted?.token) return extracted;
  if (_vodTokenCache.token && _vodTokenCache.deadlineMs - Date.now() > 300000) {
    return { ..._vodTokenCache };
  }
  // Fallback: localhost PhoneSign Master /generate_token
  const res = await axios.post(`${PHONESIGN_LOCAL}/generate_token`, {}, {
    headers: { 'Content-Type': 'application/json', 'X-API-Key': 'YnlNTFMyMDI1c2hvcGVlLHRlbGVncmFtOkBoYWl0cmFuNjg2ODY=' },
    timeout: 15000,
    validateStatus: () => true,
    ...localGatewayAgents
  });
  const tok = typeof res.data === 'string' ? res.data.trim() : (res.data?.token || '').trim();
  if (res.status >= 200 && res.status < 300 && tok) {
    _vodTokenCache = { token: tok, deadlineMs: parseWcsDeadlineMs(tok) || (Date.now() + 30 * 60 * 1000), uploadUrl: '' };
    return { token: tok, uploadUrl: '' };
  }
  throw new Error(`getToken failed (HTTP ${res.status})`);
}

async function httpWithProxy(reqCfg, proxyObj, retries = 3) {
  const agents = createProxyAgents(proxyObj);
  let lastErr;
  for (let i = 0; i < retries; i++) {
    try {
      const res = await axios({
        timeout: reqCfg.timeout || 45000,
        maxRedirects: 5,
        proxy: false,
        validateStatus: (s) => s < 500,
        ...agents,
        ...reqCfg
      });
      if (res.status === 407) {
        throw new Error(`Proxy ${proxyObj ? proxyObj.host + ':' + proxyObj.port : ''} lỗi 407 (Proxy Auth Required)`);
      }
      return res;
    } catch (err) {
      lastErr = err;
      if (err?.response?.status && err.response.status < 500) throw err;
      if (i < retries - 1) await sleep(1500 * (i + 1));
    }
  }
  throw lastErr;
}

async function getUploadInfo(cookie, proxyObj, urls) {
  const body = {
    biz: 124,
    ver: 3,
    reportdata: {
      sdkversion: '1.0',
      appversion: DEVICE_PROFILE.appVersion,
      ostype: '0',
      osversion: DEVICE_PROFILE.sdkInt,
      token_type: 0,
      reporttime: Date.now()
    },
    mediatype: 1
  };
  const res = await httpWithProxy({
    method: 'POST',
    url: urls.PREUPLOAD,
    headers: {
      'content-type': 'application/json; charset=utf-8',
      cookie,
      'user-agent': DEVICE_PROFILE.userAgent
    },
    data: body,
    timeout: 30000
  }, proxyObj, 3);
  const d = res.data;
  if (!d || typeof d !== 'object' || !d.data || !d.data.vid) {
    const msg = (d && (d.msg || d.message || d.error_msg)) || `HTTP ${res.status}`;
    throw new Error(`PREUPLOAD không trả về vid (${msg})`);
  }
  return d;
}

async function uploadFileToWcs(filePath, token, vid, proxyObj, uploadUrl, fallbackUrl, outerSignal = null) {
  const agents = createProxyAgents(proxyObj);
  let lastErr;
  for (let attempt = 0; attempt < 3; attempt++) {
    if (outerSignal && outerSignal.aborted) throw new Error('uploadFile aborted');
    const ac = new AbortController();
    const onOuter = () => { try { ac.abort(); } catch (_) {} };
    if (outerSignal) outerSignal.addEventListener('abort', onOuter, { once: true });
    const rs = fs.createReadStream(filePath);
    const timer = setTimeout(() => {
      try { ac.abort(); } catch (_) {}
      try { rs.destroy(new Error('uploadFile timeout 180s')); } catch (_) {}
    }, 180000);

    try {
      const form = new FormData();
      form.append('token', token);
      form.append('key', `${vid}.mp4`);
      form.append('file', rs);
      const target = (attempt > 0 && fallbackUrl) ? fallbackUrl : (uploadUrl || fallbackUrl);
      const res = await axios({
        method: 'POST',
        url: target,
        headers: {
          ...form.getHeaders(),
          'user-agent': 'WCS-Android-SDK-1.6.8',
          Accept: 'application/json, text/plain, */*',
          Connection: 'keep-alive'
        },
        data: form,
        maxContentLength: Infinity,
        maxBodyLength: Infinity,
        timeout: 180000,
        proxy: false,
        signal: ac.signal,
        ...agents,
        validateStatus: (s) => s < 400
      });
      return res.data;
    } catch (err) {
      lastErr = err;
      if (outerSignal && outerSignal.aborted) throw err;
      const st = err?.response?.status;
      if (st && st >= 400 && st < 500 && st !== 408 && st !== 429) throw err;
      if (attempt < 2) await sleep(2500 * (attempt + 1));
    } finally {
      clearTimeout(timer);
      if (outerSignal) outerSignal.removeEventListener('abort', onOuter);
      try { rs.destroy(); } catch (_) {}
    }
  }
  throw lastErr;
}

async function reportUpload(uploadInfo, meta, cookie, proxyObj, urls, country) {
  const body = {
    ver: 0,
    extendid: uploadInfo.data.vid,
    code: 0,
    vid: uploadInfo.data.vid,
    biz: 124,
    cover_md5: crypto.randomBytes(16).toString('hex'),
    fsize: meta.size,
    videourl: urls.VIDEO_DOWNLOAD(uploadInfo.data.vid),
    ab_test: 'upload_config_test_1;',
    reportdata: { ostype: '0', app_id: country.appId },
    serviceid: 'wscloud',
    fileinfos: { duration: 0, vbitrate: 0, abitrate: 0, width: 0, fps: 0, mediatype: 1, height: 0 },
    cover_fsize: 32393,
    md5: meta.md5
  };
  const res = await httpWithProxy({
    method: 'POST',
    url: urls.REPORT_UPLOAD,
    headers: {
      'content-type': 'application/json; charset=utf-8',
      cookie,
      'user-agent': 'okhttp/3.12.4 app_type=1'
    },
    data: body,
    timeout: 30000
  }, proxyObj, 3);
  if (!res.data || typeof res.data !== 'object' || res.data.code !== 0) {
    throw new Error('reportUpload rejected: ' + JSON.stringify(res.data || {}).slice(0, 180));
  }
  return res.data;
}

function generateHashtagsFromCaption(caption) {
  const out = [];
  const re = /#\w+/g;
  let m;
  while ((m = re.exec(caption || '')) !== null) {
    out.push({ hashtag_name: m[0], start: m.index, length: m[0].length });
  }
  return out;
}

async function createPostViaLocalPhoneSign(postBody, cookie, proxyObj, urls, abortSignal = null) {
  const fixedCookie = String(cookie || '').replace(/shopee_app_version=\d+/, 'shopee_app_version=' + DEVICE_PROFILE.appVersion);
  const proxyStr = formatProxyString(proxyObj);
  const dataStr = JSON.stringify(postBody);
  const queueFirstAt = Date.now();
  const maxQueueHops = 4;

  let res = null;
  let httpStatus = 0;
  let shopeeData = null;

  for (let hop = 0; hop < maxQueueHops; hop++) {
    if (abortSignal && abortSignal.aborted) throw new Error('Upload task aborted');
    res = await axios.post(
      `${PHONESIGN_LOCAL}/api/createpost`,
      { url: urls.CREATE_POST, data: dataStr, cookie: fixedCookie, proxy: proxyStr },
      {
        headers: {
          'X-API-Key': PHONESIGN_KEY,
          'X-Client-Id': 'PostMaster-SM-G990E',
          'X-Queue-First-At': String(queueFirstAt),
          'X-Queue-Attempt': String(hop + 1)
        },
        timeout: 265000,
        proxy: false,
        validateStatus: () => true,
        ...(abortSignal ? { signal: abortSignal } : {}),
        ...localGatewayAgents
      }
    );
    httpStatus = res.data?.http_status || res.status;
    shopeeData = res.data?.data;
    const retryable503 = httpStatus === 503 && (
      res.data?.retryable_queue_wait === true ||
      /hàng đợi|quá tải/i.test(String(res.data?.error || res.data?.msg || ''))
    );
    if (retryable503 && hop < maxQueueHops - 1) {
      await sleep(350 + Math.floor(Math.random() * 400));
      continue;
    }
    break;
  }

  if (httpStatus === 418) throw new Error('Xác thực thất bại (418) — đang thử lại');
  if (httpStatus >= 400) {
    throw new Error(`HTTP ${httpStatus} createPost: ${JSON.stringify(shopeeData || res?.data || {}).slice(0, 200)}`);
  }
  if (res?.data?.code === 0 && shopeeData) return shopeeData;
  if (res?.data?.error) throw new Error('PhoneSign In-App lỗi: ' + res.data.error);
  throw new Error('PhoneSign không trả về dữ liệu createPost');
}

async function processLocalVideoUpload(filePath, { cookie, proxy, caption = '', products = [], country = 'vn', isAigc = true, signal = null }) {
  const proxyObj = parseProxy(proxy);
  const cObj = getCountry(country);
  const urls = buildUrls(cObj.code);

  const stat = await fs.promises.stat(filePath);
  if (!stat || stat.size === 0) {
    throw { error: 'File video không tồn tại hoặc rỗng', failedFunction: 'validateFile' };
  }

  const meta = parseMP4Meta(filePath);
  let productArr = [];
  if (Array.isArray(products)) productArr = products;
  else if (typeof products === 'string') {
    try { productArr = JSON.parse(products); } catch (_) { productArr = []; }
  }

  const maxFlowRetry = 2;
  let postResp = null;

  for (let flow = 0; flow <= maxFlowRetry; flow++) {
    try {
      let uploadInfo;
      try {
        uploadInfo = await getUploadInfo(cookie, proxyObj, urls);
      } catch (e) {
        throw { error: `getUploadInfo failed: ${e.message}`, failedFunction: 'getUploadInfo' };
      }

      let vod;
      try {
        vod = await fetchVodToken(uploadInfo);
      } catch (e) {
        throw { error: `getToken failed: ${e.message}`, failedFunction: 'getToken' };
      }

      try {
        await uploadFileToWcs(filePath, vod.token, uploadInfo.data.vid, proxyObj, vod.uploadUrl || urls.VIDEO_UPLOAD, urls.VIDEO_UPLOAD, signal);
      } catch (e) {
        const em = String(e.message || '');
        if ((em.includes('502') || em.includes('503')) && flow < maxFlowRetry) throw { _flowRetry: true };
        throw { error: `uploadVideo failed: ${em}`, failedFunction: 'uploadVideo' };
      }

      try {
        const md5 = await computeFileMd5(filePath);
        await reportUpload(uploadInfo, { ...meta, md5 }, cookie, proxyObj, urls, cObj);
      } catch (e) {
        throw { error: `reportUpload failed: ${e.message}`, failedFunction: 'reportUpload' };
      }

      const spcU = (String(cookie || '').match(/SPC_U=(\d+)/) || [])[1] || '0';
      const coverId = uploadInfo.data.img_id || cObj.defaultCoverId;
      const mappedProducts = (productArr || []).map((p) => ({
        custom_name: '',
        item_id: Number(p.item_id),
        shop_id: Number(p.shop_id),
        source_tab: 3,
        mcn_campaign_token: '',
        free_sample_info: { free_sample_context: '', need_free_sample_proof: false, free_sample_proof_status: 0 }
      })).filter((p) => p.item_id > 0 && p.shop_id > 0);

      const postBody = {
        content: {
          from_source: `creator_id=${spcU}&pre_source=shopee_video&scene_code=my_profile_create_button`,
          caption: caption || '',
          video: {
            url: urls.VIDEO_DOWNLOAD(uploadInfo.data.vid),
            video_id: uploadInfo.data.vid,
            cover: `${urls.IMG_BASE}/${coverId}`,
            width: meta.width,
            height: meta.height,
            size: stat.size,
            duration: meta.duration,
            watermark_cover_url: coverId,
            skip_cover_check: true,
            is_ugc_cover: true
          },
          music: {
            music_id: '',
            type: 3,
            title: '',
            url: '',
            original: true,
            start: 0,
            cover: cObj.musicCoverFallback,
            duration: meta.duration,
            author_name: '',
            soundtracks: []
          },
          mentions: [],
          hashtags: generateHashtagsFromCaption(caption || ''),
          products: mappedProducts,
          post_attr: { share_to_friends: false },
          content_source: 0,
          images: [],
          content_type: 0,
          is_creator_claim_aigc: Boolean(isAigc)
        },
        app_info: {
          system_os: 'Android',
          system_version: DEVICE_PROFILE.sdkInt,
          app_version: DEVICE_PROFILE.appVersion,
          device_model: DEVICE_PROFILE.deviceModelInfo
        },
        media_sdk_info: {
          camera: { magic: [], media_type: 2, text: 0, magic_type: [], filter_id: [] },
          edit: [{ media_type: 2, text: 0, magic_type: [], filter_id: [] }],
          effect_ids: [],
          game_info: '',
          cover_text_info: '',
          game_magic_type: 1,
          ug_reward_context_value: '',
          use_product_clip: false
        },
        extra_context: 'PENDING_GATEWAY_PRECHECK',
        allow_info: { allow_stitch: false, allow_duet: false }
      };

      try {
        postResp = await createPostViaLocalPhoneSign(postBody, cookie, proxyObj, urls, signal);
      } catch (e) {
        const em = String(e?.message || '');
        const isPerm = em.includes('8300050') || em.includes('ERROR_PERMS') || em.includes('98000074');
        const is418 = em.includes('418');
        const isGwBusy = Boolean(signal && signal.aborted) || em.includes('hàng đợi') || em.includes('HTTP 503') || em.includes('aborted');
        if (!isPerm && !is418 && !isGwBusy && (em.includes('403') || em.includes('502') || em.includes('socket hang up') || em.includes('Timeout')) && flow < maxFlowRetry) {
          throw { _flowRetry: true };
        }
        throw { error: `createPost failed: ${em}`, failedFunction: 'createPost' };
      }

      if (!postResp?.data?.post_id) {
        if ((postResp?.code === 98001004 || postResp?.code === 300014) && flow < maxFlowRetry) {
          throw { _flowRetry: true };
        }
        throw { error: 'createPost no post_id: ' + JSON.stringify(postResp || {}).slice(0, 320), failedFunction: 'createPost' };
      }
      break;
    } catch (flowErr) {
      if (flowErr && flowErr._flowRetry && flow < maxFlowRetry) {
        await sleep(3000 * (flow + 1));
        continue;
      }
      throw flowErr;
    }
  }

  const postId = postResp.data.post_id;
  return {
    postId,
    videoLink: urls.SHARE_LINK(postId),
    products: productArr
  };
}

module.exports = {
  COUNTRIES,
  getCountry,
  buildUrls,
  parseProxy,
  createProxyAgents,
  parseMP4Meta,
  processLocalVideoUpload
};
