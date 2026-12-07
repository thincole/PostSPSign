// PhoneSign Live Monitor — Scriptable Widget for iOS
// Nguồn dữ liệu: https://sign.aptm.io.vn/api/routing_stats
// Hỗ trợ: Small / Medium / Large Widget + Chạm widget để làm mới tức thì

const CONFIG = {
  gatewayUrl: "https://sign.aptm.io.vn",
  refreshMinutes: 5, // iOS tự quyết định lịch tối thiểu (~10-15p), chạm widget để làm mới ngay
  requestTimeoutSec: 8,
  pcNames: {
    "Xeon-CT2A": "CT2a",
    "XEON-CT2A": "CT2a",
    "local": "CT2a",
    "100.79.170.67": "CT2a",
    "127.0.0.1": "CT2a",
    "100.98.18.80": "Khoa01",
    "100.115.64.74": "Thin02",
    "100.70.107.86": "Khoa02",
    "100.75.45.107": "PC5",
    "100.65.86.55": "PC6",
    "100.126.108.19": "PC7"
  }
};

// Bảng màu khớp bản PhoneSign Desktop
const C = {
  bg: new Color("#0F172A"),
  card: new Color("#1E293B", 0.88),
  cardStall: new Color("#45121C", 0.92),
  border: new Color("#475569", 0.45),
  borderStall: new Color("#F87171", 0.78),
  pillBg: new Color("#1E293B", 0.75),
  pillWarnBorder: new Color("#FBBF24", 0.65),
  text: new Color("#F1F5F9"),
  muted: new Color("#94A3B8"),
  green: new Color("#34D399"),
  cyan: new Color("#38BDF8"),
  amber: new Color("#FBBF24"),
  red: new Color("#F87171")
};

const CACHE_FILE = "phonesign_rate_cache_v1.json";
const PORT_META_CACHE_FILE = "phonesign_port_meta_v1.json";

// Bản đồ cổng mặc định để hiển thị tên máy/serial ngay cả khi Gateway vừa restart (ports=[])
const DEFAULT_PORT_META = {
  "8080": { serial: "R3CN20H8F0W", model: "SM-G981N", group: "SAMSUNG_SM_G981N" },
  "8081": { serial: "R3CN90KHNAF", model: "SM-G781N", group: "SAMSUNG_SM_G781N" },
  "8082": { serial: "R3CNA09EVKE", model: "SM-G781N", group: "SAMSUNG_SM_G781N" },
  "8084": { serial: "R5CRC3DKRFD", model: "SM-G990E", group: "SAMSUNG_SM_G990E" },
  "8085": { serial: "RFCT70KGECE", model: "SM-G990E", group: "SAMSUNG_SM_G990E" },
  "8086": { serial: "TIGER10VN0000277", model: "TIGER 10", group: "TIGER" },
  "8087": { serial: "TIGER10VN0000332", model: "TIGER 10", group: "TIGER" },
  "8088": { serial: "TIGER10VN0000859", model: "TIGER 10", group: "TIGER" },
  "8089": { serial: "TIGER10VN0001115", model: "TIGER 10", group: "TIGER" }
};

function loadJsonFile(name) {
  try {
    const fm = FileManager.local();
    const path = fm.joinPath(fm.documentsDirectory(), name);
    if (fm.fileExists(path)) {
      return JSON.parse(fm.readString(path));
    }
  } catch (_) {}
  return null;
}

function saveJsonFile(name, obj) {
  try {
    const fm = FileManager.local();
    const path = fm.joinPath(fm.documentsDirectory(), name);
    fm.writeString(path, JSON.stringify(obj));
  } catch (_) {}
}

function loadPrevCache() {
  return loadJsonFile(CACHE_FILE);
}

function saveCache(obj) {
  saveJsonFile(CACHE_FILE, obj);
}

function loadPortMetaCache() {
  const saved = loadJsonFile(PORT_META_CACHE_FILE);
  return Object.assign({}, DEFAULT_PORT_META, saved && typeof saved === "object" ? saved : {});
}

function shortSerial(s) {
  if (!s) return "-";
  if (s.startsWith("TIGER10VN0000")) return "T10-" + s.slice(13);
  if (s.startsWith("TIGER10VN000")) return "T10-" + s.slice(12);
  return s.length > 12 ? s.slice(-11) : s;
}

function compactModel(model, serial) {
  if (!model) return shortSerial(serial);
  return model.replace(/^SM-/, "SM ");
}

function formatAgo(sec) {
  if (sec < 0) return "-";
  if (sec < 60) return `${sec}s`;
  if (sec < 3600) return `${Math.floor(sec / 60)}m${sec % 60}s`;
  return `${Math.floor(sec / 3600)}h`;
}

function formatGroupBadge(grp, count) {
  if (!grp || count <= 1) return "Đơn máy";
  if (grp === "TIGER") return `TIGER x${count}`;
  let shortName = grp.replace("SAMSUNG_SM_", "").replace("SAMSUNG_", "").replace(/_/g, "-");
  if (shortName.length > 7) shortName = shortName.slice(0, 7);
  return `${shortName} x${count}`;
}

function resolvePcName(ip) {
  if (!ip) return "unknown";
  if (CONFIG.pcNames[ip]) return CONFIG.pcNames[ip];
  const atIdx = ip.indexOf("@");
  if (atIdx > 0) {
    const hostPart = ip.slice(0, atIdx);
    const ipPart = ip.slice(atIdx + 1);
    for (const k of Object.keys(CONFIG.pcNames)) {
      if (k.toLowerCase() === hostPart.toLowerCase()) return CONFIG.pcNames[k];
    }
    if (CONFIG.pcNames[ipPart]) return CONFIG.pcNames[ipPart];
    return hostPart;
  }
  return ip.length > 18 && ip.includes(":") ? ip.slice(0, 14) + "…" : ip;
}

function formatNumber(n) {
  return Math.round(n || 0).toString().replace(/\B(?=(\d{3})+(?!\d))/g, ",");
}

function formatTimeHHMMSS(d) {
  const pad = (x) => String(x).padStart(2, "0");
  return `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
}

async function fetchSnapshot() {
  const now = new Date();
  const nowMs = now.getTime();
  const snap = {
    online: false,
    error: "",
    totalPhones: 0,
    stalledPhones: 0,
    queueLength: 0,
    droppedTimeout: 0,
    totalRate: null,
    totalOk: 0,
    totalPosts: 0,
    phones: [],
    clients: [],
    updatedAt: now
  };

  let data = null;
  try {
    const req = new Request(CONFIG.gatewayUrl.replace(/\/+$/, "") + "/api/routing_stats");
    req.timeoutInterval = CONFIG.requestTimeoutSec;
    data = await req.loadJSON();
  } catch (e) {
    snap.error = String(e && e.message ? e.message : e);
    return snap;
  }

  if (!data || typeof data !== "object") {
    snap.error = "Dữ liệu Gateway rỗng";
    return snap;
  }

  snap.online = true;
  const activeUrls = new Set(Array.isArray(data.activeUrls) ? data.activeUrls : []);
  const busyUrls = new Set(Array.isArray(data.busyUrls) ? data.busyUrls : []);
  const queueByGroup = data.waitQueueByGroup || {};
  const stickyBySerial = data.stickyUsersBySerial || {};

  snap.queueLength = Number(data.waitQueueLength || 0);
  snap.droppedTimeout = Number(data.droppedTimeoutCount || 0);

  const prev = loadPrevCache();
  const dtSec = prev && prev.ts ? (nowMs - prev.ts) / 1000 : -1;
  const canComputeRate = dtSec >= 3 && dtSec <= 3600 && prev && prev.posts;

  const phoneMap = new Map();
  const seenUrls = new Set();
  const nextPostsCache = {};
  const portMetaCache = loadPortMetaCache();
  let portMetaChanged = false;

  for (const d of Array.isArray(data.ports) ? data.ports : []) {
    if (!d || typeof d !== "object") continue;
    const serial = String(d.serial || "");
    const url = String(d.url || "");
    if (activeUrls.size > 0 && url && !activeUrls.has(url)) continue;
    if (!serial || serial.toLowerCase() === "unknown") continue;

    let portNum = 0;
    const pm = url.match(/:(\d+)$/);
    if (pm) portNum = parseInt(pm[1], 10) || 0;

    const rawModel = String(d.model || "");
    const grp = String(d.group || "");
    const posts = Number(d.createposts || 0);
    const okPosts = Number(d.successPosts || 0);

    if (portNum > 0) {
      const pk = String(portNum);
      const prevMeta = portMetaCache[pk];
      if (!prevMeta || prevMeta.serial !== serial || (rawModel && prevMeta.model !== rawModel) || (grp && prevMeta.group !== grp)) {
        portMetaCache[pk] = { serial, model: rawModel || (prevMeta && prevMeta.model) || "", group: grp || (prevMeta && prevMeta.group) || "" };
        portMetaChanged = true;
      }
    }

    let lastAgo = -1;
    if (d.lastAt) {
      const parsed = Date.parse(d.lastAt);
      if (!Number.isNaN(parsed)) {
        lastAgo = Math.max(0, Math.floor((nowMs - parsed) / 1000));
      }
    }

    const existing = phoneMap.get(serial);
    if (existing) {
      const newer = lastAgo >= 0 && (existing.lastAgo < 0 || lastAgo < existing.lastAgo);
      if (!newer && existing.posts >= posts) continue;
    }

    const rateKey = `${serial}|${portNum}`;
    nextPostsCache[rateKey] = posts;

    let rate = null;
    if (canComputeRate && typeof prev.posts[rateKey] === "number") {
      const delta = posts - prev.posts[rateKey];
      if (delta >= 0) rate = (delta / dtSec) * 60.0;
    }

    if (url) seenUrls.add(url);
    phoneMap.set(serial, {
      serial,
      model: compactModel(rawModel, serial),
      port: portNum,
      group: grp,
      busy: busyUrls.has(url),
      posts,
      okPosts,
      rate,
      stickyCount: Number(stickyBySerial[serial] || 0),
      groupQueue: Number(queueByGroup[grp] || 0),
      lastAgo
    });
  }

  // Merge các máy đã kết nối trong activeUrls nhưng chưa ký bài nào sau khi Gateway restart (ports = [])
  for (const url of activeUrls) {
    if (!url || seenUrls.has(url)) continue;
    let portNum = 0;
    const pm = url.match(/:(\d+)$/);
    if (pm) portNum = parseInt(pm[1], 10) || 0;
    const meta = portNum > 0 ? portMetaCache[String(portNum)] : null;
    const serial = (meta && meta.serial) ? meta.serial : `PORT-${portNum || url}`;
    if (phoneMap.has(serial)) continue;
    const rawModel = (meta && meta.model) ? meta.model : (portNum > 0 ? `Máy :${portNum}` : "Phone");
    const grp = (meta && meta.group) ? meta.group : "";

    phoneMap.set(serial, {
      serial,
      model: compactModel(rawModel, serial),
      port: portNum,
      group: grp,
      busy: busyUrls.has(url),
      posts: 0,
      okPosts: 0,
      rate: null,
      stickyCount: Number(stickyBySerial[serial] || 0),
      groupQueue: Number(queueByGroup[grp] || 0),
      lastAgo: -1
    });
  }

  if (portMetaChanged) {
    saveJsonFile(PORT_META_CACHE_FILE, portMetaCache);
  }

  // Chỉ cập nhật cache mốc tốc độ nếu đã cách mốc cũ >= 15s (tránh đè mất delta khi refresh liên tục trong 1-2s)
  if (!prev || !prev.ts || dtSec >= 15 || dtSec < 0) {
    saveCache({ ts: nowMs, posts: nextPostsCache });
  }

  const phones = Array.from(phoneMap.values()).sort((a, b) => {
    const pa = a.port > 0 ? a.port : 9999;
    const pb = b.port > 0 ? b.port : 9999;
    if (pa !== pb) return pa - pb;
    return a.serial.localeCompare(b.serial);
  });

  const groupCounts = {};
  for (const p of phones) {
    if (p.group) groupCounts[p.group] = (groupCounts[p.group] || 0) + 1;
  }

  let hasAnyRate = false;
  let sumRate = 0;

  for (const p of phones) {
    p.groupBadge = formatGroupBadge(p.group, groupCounts[p.group] || 1);
    p.pct = p.posts > 0 ? (p.okPosts * 100.0) / p.posts : 100.0;
    p.isStalled = snap.queueLength > 0 && p.groupQueue > 0 && p.lastAgo >= 45;
    p.isSlow = !p.isStalled && p.groupQueue > 0 && p.lastAgo >= 25;
    if (p.isStalled) snap.stalledPhones += 1;
    snap.totalPosts += p.posts;
    snap.totalOk += p.okPosts;
    if (p.rate !== null) {
      hasAnyRate = true;
      sumRate += p.rate;
    }
  }

  snap.phones = phones;
  snap.totalPhones = phones.length;
  snap.totalRate = hasAnyRate ? sumRate : null;

  const clientMap = new Map();
  const servedObj = data.servedByClient || {};
  for (const ip of Object.keys(servedObj)) {
    clientMap.set(ip, {
      ip,
      label: resolvePcName(ip),
      queued: 0,
      served: Number(servedObj[ip] || 0)
    });
  }
  const queuedObj = data.waitQueueByClient || {};
  for (const ip of Object.keys(queuedObj)) {
    if (!clientMap.has(ip)) {
      clientMap.set(ip, { ip, label: resolvePcName(ip), queued: 0, served: 0 });
    }
    clientMap.get(ip).queued = Number(queuedObj[ip] || 0);
  }
  snap.clients = Array.from(clientMap.values()).sort((a, b) => {
    if (b.queued !== a.queued) return b.queued - a.queued;
    return b.served - a.served;
  });

  return snap;
}

function addText(parent, str, font, color, opts = {}) {
  const t = parent.addText(str);
  t.font = font;
  t.textColor = color;
  t.lineLimit = opts.lineLimit ?? 1;
  t.minimumScaleFactor = opts.minScale ?? 0.72;
  if (opts.align === "right") t.rightAlignText();
  else if (opts.align === "center") t.centerAlignText();
  return t;
}

function buildHeader(w, snap, compact) {
  const hdr = w.addStack();
  hdr.layoutHorizontally();
  hdr.centerAlignContent();

  const dotColor = (!snap.online || snap.totalPhones === 0) ? C.red : (snap.stalledPhones > 0 ? C.amber : C.green);
  addText(hdr, "● ", Font.boldSystemFont(compact ? 9 : 10), dotColor);
  addText(hdr, "PHONESIGN", Font.heavySystemFont(compact ? 11 : 12), C.text);

  if (!snap.online) {
    hdr.addSpacer(6);
    addText(hdr, "OFFLINE", Font.boldSystemFont(11), C.red);
    hdr.addSpacer();
    addText(hdr, formatTimeHHMMSS(snap.updatedAt), Font.regularMonospacedSystemFont(9), C.muted);
    return;
  }

  hdr.addSpacer(6);
  const cntColor = snap.totalPhones > 0 && snap.stalledPhones === 0 ? C.green : C.amber;
  addText(hdr, `${snap.totalPhones}/${snap.totalPhones} máy`, Font.boldSystemFont(compact ? 10 : 10.5), cntColor);

  if (snap.totalRate !== null) {
    hdr.addSpacer(6);
    addText(hdr, `${snap.totalRate.toFixed(1)}/p`, Font.semiboldMonospacedSystemFont(compact ? 9.5 : 10.5), C.cyan);
  }

  hdr.addSpacer(6);
  const qColor = snap.queueLength >= 100 ? C.red : (snap.queueLength >= 30 ? C.amber : C.green);
  addText(hdr, `Q:${snap.queueLength}`, Font.boldMonospacedSystemFont(compact ? 9.5 : 10.5), qColor);

  if (snap.droppedTimeout > 0) {
    hdr.addSpacer(5);
    addText(hdr, `Rớt:${snap.droppedTimeout}`, Font.boldMonospacedSystemFont(compact ? 9 : 10), C.red);
  }

  if (snap.stalledPhones > 0 && !compact) {
    hdr.addSpacer(5);
    addText(hdr, `⚠${snap.stalledPhones}`, Font.boldSystemFont(10), C.amber);
  }

  hdr.addSpacer();
  addText(hdr, formatTimeHHMMSS(snap.updatedAt), Font.regularMonospacedSystemFont(8.5), C.muted);
}

function buildLargeWidget(w, snap) {
  w.setPadding(9, 10, 8, 10);
  buildHeader(w, snap, false);

  if (!snap.online) {
    w.addSpacer(14);
    addText(w, "Mất kết nối Gateway sign.aptm.io.vn", Font.semiboldSystemFont(12), C.red, { lineLimit: 2 });
    w.addSpacer(4);
    addText(w, snap.error || "Không phản hồi", Font.regularMonospacedSystemFont(10), C.muted, { lineLimit: 3 });
    w.addSpacer();
    return;
  }

  w.addSpacer(4);

  // Tiêu đề cột
  const colHdr = w.addStack();
  colHdr.layoutHorizontally();
  colHdr.setPadding(0, 6, 0, 6);

  const ch0 = colHdr.addStack(); ch0.size = new Size(116, 11);
  addText(ch0, "MÁY / CỔNG", Font.semiboldSystemFont(8), C.muted);
  ch0.addSpacer();

  const ch1 = colHdr.addStack(); ch1.size = new Size(66, 11);
  addText(ch1, "KÝ OK / TỔNG", Font.semiboldSystemFont(8), C.muted);
  ch1.addSpacer();

  const ch2 = colHdr.addStack(); ch2.size = new Size(44, 11);
  addText(ch2, "TỐC ĐỘ", Font.semiboldSystemFont(8), C.muted);
  ch2.addSpacer();

  const ch3 = colHdr.addStack(); ch3.size = new Size(46, 11);
  addText(ch3, "HÀNG ĐỢI", Font.semiboldSystemFont(8), C.muted);
  ch3.addSpacer();

  colHdr.addSpacer();
  addText(colHdr, "GẦN NHẤT", Font.semiboldSystemFont(8), C.muted, { align: "right" });

  w.addSpacer(3);

  const maxRows = 9;
  const visiblePhones = snap.phones.slice(0, maxRows);
  const tight = visiblePhones.length >= 9;

  for (let i = 0; i < visiblePhones.length; i++) {
    const p = visiblePhones[i];
    const row = w.addStack();
    row.layoutHorizontally();
    row.centerAlignContent();
    row.backgroundColor = p.isStalled ? C.cardStall : C.card;
    row.cornerRadius = 6;
    row.borderWidth = 1;
    row.borderColor = p.isStalled ? C.borderStall : C.border;
    row.setPadding(tight ? 3 : 4, 6, tight ? 3 : 4, 6);

    // Col 0: Dot + Model :Port / Serial • TK
    const c0 = row.addStack();
    c0.layoutHorizontally();
    c0.centerAlignContent();
    c0.size = new Size(116, 0);

    const dotCol = p.isStalled ? C.red : (p.isSlow ? C.amber : (p.busy ? C.green : C.cyan));
    addText(c0, "●", Font.boldSystemFont(7.5), dotCol);
    c0.addSpacer(4);

    const nameCol = c0.addStack();
    nameCol.layoutVertically();
    const topName = nameCol.addStack();
    topName.layoutHorizontally();
    topName.bottomAlignContent();
    addText(topName, p.model, Font.boldSystemFont(tight ? 9.5 : 10), C.text);
    if (p.port > 0) {
      topName.addSpacer(2);
      addText(topName, `:${p.port}`, Font.semiboldMonospacedSystemFont(tight ? 8.5 : 9), C.cyan);
    }
    const subStr = shortSerial(p.serial) + (p.stickyCount > 0 ? ` • ${p.stickyCount} TK` : "");
    addText(nameCol, subStr, Font.regularMonospacedSystemFont(7.5), C.muted);
    c0.addSpacer();

    // Col 1: OK/Total + % OK
    const c1 = row.addStack();
    c1.layoutVertically();
    c1.size = new Size(66, 0);
    addText(c1, `${p.okPosts}/${p.posts}`, Font.semiboldMonospacedSystemFont(tight ? 9 : 9.5), C.text);
    const pctColor = p.pct >= 98 ? C.green : (p.pct >= 90 ? C.amber : C.red);
    addText(c1, p.posts > 0 ? `${p.pct.toFixed(1)}% OK` : "Sẵn sàng", Font.regularMonospacedSystemFont(7.8), pctColor);

    // Col 2: Speed /p
    const c2 = row.addStack();
    c2.layoutHorizontally();
    c2.centerAlignContent();
    c2.size = new Size(44, 0);
    const rateTxt = p.rate !== null ? `${p.rate.toFixed(1)}/p` : "--/p";
    const rateColor = p.rate === null ? C.muted : (p.rate >= 10 ? C.green : (p.rate > 0 ? C.cyan : C.muted));
    addText(c2, rateTxt, Font.semiboldMonospacedSystemFont(9), rateColor);
    c2.addSpacer();

    // Col 3: Queue + Group
    const c3 = row.addStack();
    c3.layoutVertically();
    c3.size = new Size(46, 0);
    const qCol = p.groupQueue >= 40 ? C.red : (p.groupQueue >= 15 ? C.amber : C.muted);
    addText(c3, `Q:${p.groupQueue}`, Font.semiboldMonospacedSystemFont(9), qCol);
    addText(c3, p.groupBadge, Font.regularSystemFont(7.5), C.muted);

    // Col 4: Last Ago
    row.addSpacer();
    const agoTxt = p.isStalled ? `!${formatAgo(p.lastAgo)}` : formatAgo(p.lastAgo);
    const agoCol = p.isStalled ? C.red : (p.isSlow ? C.amber : C.green);
    addText(row, agoTxt, p.isStalled ? Font.boldMonospacedSystemFont(9.5) : Font.semiboldMonospacedSystemFont(9.5), agoCol, { align: "right" });

    if (i < visiblePhones.length - 1) w.addSpacer(tight ? 2.5 : 3.5);
  }

  if (snap.phones.length > maxRows) {
    w.addSpacer(2);
    addText(w, `+${snap.phones.length - maxRows} máy khác đang chạy`, Font.regularSystemFont(8), C.muted);
  }

  w.addSpacer();

  // PC Clients bar
  if (snap.clients.length > 0) {
    const cliRow = w.addStack();
    cliRow.layoutHorizontally();
    cliRow.centerAlignContent();
    const maxCli = Math.min(3, snap.clients.length);
    for (let i = 0; i < maxCli; i++) {
      const cl = snap.clients[i];
      const pill = cliRow.addStack();
      pill.layoutHorizontally();
      pill.centerAlignContent();
      pill.backgroundColor = C.pillBg;
      pill.cornerRadius = 5;
      pill.borderWidth = 1;
      pill.borderColor = cl.queued >= 50 ? C.pillWarnBorder : C.border;
      pill.setPadding(2, 5, 2, 5);
      addText(pill, cl.label, Font.semiboldSystemFont(8.5), C.text);
      addText(pill, ` Q:${cl.queued} • ${formatNumber(cl.served)}`, Font.regularMonospacedSystemFont(8), cl.queued >= 50 ? C.amber : C.muted);
      if (i < maxCli - 1) cliRow.addSpacer(4);
    }
    cliRow.addSpacer();
  }
}

function buildMediumWidget(w, snap) {
  w.setPadding(9, 10, 8, 10);
  buildHeader(w, snap, true);

  if (!snap.online) {
    w.addSpacer(10);
    addText(w, "Mất kết nối Gateway", Font.semiboldSystemFont(12), C.red);
    addText(w, snap.error || "", Font.regularMonospacedSystemFont(9), C.muted, { lineLimit: 2 });
    w.addSpacer();
    return;
  }

  w.addSpacer(5);

  // Lưới 2 cột hiển thị tối đa 10 máy gọn gàng
  const phones = snap.phones.slice(0, 10);
  const rows = Math.ceil(phones.length / 2);

  for (let r = 0; r < rows; r++) {
    const rowStack = w.addStack();
    rowStack.layoutHorizontally();
    rowStack.centerAlignContent();

    for (let c = 0; c < 2; c++) {
      const idx = r * 2 + c;
      if (idx < phones.length) {
        const p = phones[idx];
        const cell = rowStack.addStack();
        cell.layoutHorizontally();
        cell.centerAlignContent();
        cell.backgroundColor = p.isStalled ? C.cardStall : C.card;
        cell.cornerRadius = 5;
        cell.borderWidth = 1;
        cell.borderColor = p.isStalled ? C.borderStall : C.border;
        cell.setPadding(2.5, 5, 2.5, 5);
        cell.size = new Size(148, 19);

        const dotCol = p.isStalled ? C.red : (p.isSlow ? C.amber : (p.busy ? C.green : C.cyan));
        addText(cell, "●", Font.boldSystemFont(7), dotCol);
        cell.addSpacer(3);
        const shortM = p.model.replace("SM ", "").replace("TIGER ", "T");
        addText(cell, `${shortM}`, Font.boldSystemFont(8.5), C.text);
        if (p.port > 0) {
          addText(cell, `:${String(p.port).slice(-2)}`, Font.regularMonospacedSystemFont(8), C.cyan);
        }
        cell.addSpacer();
        const pctColor = p.pct >= 98 ? C.green : (p.pct >= 90 ? C.amber : C.red);
        addText(cell, `${Math.round(p.pct)}%`, Font.regularMonospacedSystemFont(8), pctColor);
        cell.addSpacer(4);
        const agoCol = p.isStalled ? C.red : (p.isSlow ? C.amber : C.green);
        addText(cell, p.isStalled ? `!${formatAgo(p.lastAgo)}` : formatAgo(p.lastAgo), Font.semiboldMonospacedSystemFont(8), agoCol, { align: "right" });
      } else {
        const empty = rowStack.addStack();
        empty.size = new Size(148, 19);
      }
      if (c === 0) rowStack.addSpacer(5);
    }

    if (r < rows - 1) w.addSpacer(3);
  }

  w.addSpacer();
}

function buildSmallWidget(w, snap) {
  w.setPadding(11, 11, 10, 11);

  const top = w.addStack();
  top.layoutHorizontally();
  top.centerAlignContent();
  const dotColor = (!snap.online || snap.totalPhones === 0) ? C.red : (snap.stalledPhones > 0 ? C.amber : C.green);
  addText(top, "● ", Font.boldSystemFont(9), dotColor);
  addText(top, "PHONESIGN", Font.heavySystemFont(11), C.text);
  top.addSpacer();

  w.addSpacer(6);

  if (!snap.online) {
    addText(w, "OFFLINE", Font.heavySystemFont(18), C.red);
    w.addSpacer(4);
    addText(w, "Mất kết nối Gateway", Font.regularSystemFont(10), C.muted, { lineLimit: 2 });
    w.addSpacer();
    addText(w, formatTimeHHMMSS(snap.updatedAt), Font.regularMonospacedSystemFont(9), C.muted);
    return;
  }

  const cntColor = snap.totalPhones === 0 ? C.red : (snap.stalledPhones > 0 ? C.amber : C.green);
  addText(w, `${snap.totalPhones}/${snap.totalPhones} máy`, Font.heavySystemFont(20), cntColor);

  w.addSpacer(3);
  const okStr = snap.totalPosts > 0
    ? `${formatNumber(snap.totalOk)}/${formatNumber(snap.totalPosts)} (${((snap.totalOk * 100) / snap.totalPosts).toFixed(1)}%)`
    : (snap.totalPhones > 0 ? "0/0 (Sẵn sàng)" : "Chưa có cổng");
  addText(w, okStr, Font.semiboldMonospacedSystemFont(9.5), C.text);

  w.addSpacer(4);
  const kpi = w.addStack();
  kpi.layoutHorizontally();
  const qCol = snap.queueLength >= 100 ? C.red : (snap.queueLength >= 30 ? C.amber : C.green);
  addText(kpi, `Q:${snap.queueLength}`, Font.boldMonospacedSystemFont(11), qCol);
  if (snap.totalRate !== null) {
    kpi.addSpacer(6);
    addText(kpi, `${snap.totalRate.toFixed(1)}/p`, Font.semiboldMonospacedSystemFont(10.5), C.cyan);
  }
  if (snap.droppedTimeout > 0) {
    kpi.addSpacer(6);
    addText(kpi, `Rớt:${snap.droppedTimeout}`, Font.boldMonospacedSystemFont(10), C.red);
  }

  w.addSpacer(5);
  if (snap.totalPhones === 0) {
    addText(w, "⚠ Chưa có máy kết nối", Font.boldSystemFont(10), C.red);
  } else if (snap.stalledPhones > 0) {
    const stalledPorts = snap.phones.filter((p) => p.isStalled).map((p) => `:${p.port}`).join(" ");
    addText(w, `⚠ ${snap.stalledPhones} treo ${stalledPorts}`, Font.boldSystemFont(10), C.red);
  } else if (snap.totalPosts === 0) {
    addText(w, "✓ Sẵn sàng ký", Font.semiboldSystemFont(10), C.cyan);
  } else {
    addText(w, "✓ Toàn bộ ổn định", Font.semiboldSystemFont(10), C.green);
  }

  w.addSpacer();
  addText(w, `Cập nhật ${formatTimeHHMMSS(snap.updatedAt)}`, Font.regularMonospacedSystemFont(8.5), C.muted);
}

async function createWidget() {
  const snap = await fetchSnapshot();
  const w = new ListWidget();
  w.backgroundColor = C.bg;
  w.refreshAfterDate = new Date(Date.now() + CONFIG.refreshMinutes * 60 * 1000);
  // Chạm widget sẽ chạy lại script để làm mới ngay tức thì
  w.url = "scriptable:///run/" + encodeURIComponent(Script.name());

  const family = config.widgetFamily || "large";
  if (family === "small") {
    buildSmallWidget(w, snap);
  } else if (family === "medium") {
    buildMediumWidget(w, snap);
  } else {
    buildLargeWidget(w, snap);
  }
  return w;
}

const widget = await createWidget();
if (config.runsInWidget) {
  Script.setWidget(widget);
} else {
  Script.setWidget(widget);
  await widget.presentLarge();
}
Script.complete();
