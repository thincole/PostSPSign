const crypto = require('crypto');
const http = require('http');
const https = require('https');
const FormData = require('form-data');
const { HttpsProxyAgent } = require('https-proxy-agent');
const { SocksProxyAgent } = require('socks-proxy-agent');
const db = require('../database/connection').getConnection();

const COUNTRY_META = {
  vn: { tld: 'vn', label: 'Việt Nam' },
  ph: { tld: 'ph', label: 'Philippines' },
  my: { tld: 'com.my', label: 'Malaysia' },
  id: { tld: 'co.id', label: 'Indonesia' },
  th: { tld: 'co.th', label: 'Thái Lan' },
  sg: { tld: 'sg', label: 'Singapore' },
  tw: { tld: 'tw', label: 'Đài Loan' },
  br: { tld: 'com.br', label: 'Brazil' },
  mx: { tld: 'com.mx', label: 'México' },
  ar: { tld: 'com.ar', label: 'Argentina' }
};

const PC_UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/121.0.0.0 Safari/537.36';

// Authentic everyday name pools per market — vetted against political, royal,
// religious, brand, and profanity sensitivities across PH / MY / VN / ID / TH.
const NAME_POOLS = {
  ph: {
    first: [
      'Joy', 'Camille', 'Bea', 'Jasmine', 'Clarissa', 'Andrea', 'Rica', 'Mae', 'Angelica', 'Nicole',
      'Trisha', 'Lovely', 'Katrina', 'Shiela', 'Mikaela', 'Bianca', 'Danica', 'Erika', 'Trixie', 'Sheena',
      'Althea', 'Jessa', 'Kaye', 'Kristine', 'Mariel', 'Cheska', 'Abigail', 'Tricia', 'Irish', 'Janine',
      'Maricel', 'Giselle', 'Rochelle', 'Hazel', 'Ailene', 'Rhea', 'Charmaine', 'Lorraine', 'Clarice', 'Daphne',
      'Celine', 'Denise', 'Elaine', 'Faye', 'Hannah', 'Isabel', 'Kyla', 'Marga', 'Nadine', 'Pia',
      'Paolo', 'Mateo', 'Kevin', 'Jerome', 'Mark', 'Carlo', 'Joshua', 'Rafael', 'Miguel', 'Enzo',
      'Bryan', 'Daniel', 'Justin', 'Ryan', 'Ken', 'Adrian', 'Ivan', 'Carl', 'Jay', 'Renz',
      'Nico', 'Patrick', 'Angelo', 'John', 'Vincent', 'Gabriel', 'Jayson', 'Mico', 'Gelo', 'Aldrin',
      'Jomar', 'Arvin', 'Renzo', 'Lance', 'Kyle', 'Aaron', 'Nathan', 'Liam'
    ],
    last: [
      'Reyes', 'Santos', 'Cruz', 'Bautista', 'Garcia', 'Mendoza', 'Torres', 'Flores', 'Villanueva', 'Alcantara',
      'Castillo', 'Rivera', 'Fernandez', 'Navarro', 'Lim', 'Tan', 'Ong', 'De Leon', 'Del Rosario', 'De Guzman',
      'Salazar', 'Mercado', 'Castro', 'Morales', 'Domingo', 'Valdez', 'Soriano', 'Perez', 'Lopez', 'Evangelista',
      'Aguilar', 'Pascual', 'Cortez', 'Ocampo', 'Santiago', 'Tolentino', 'Velasco', 'Diaz', 'Belen', 'Dela Cruz',
      'Alvarez', 'Gutierrez', 'Medina', 'Padilla', 'Cabrera', 'Ortega', 'Enriquez', 'Miranda', 'Vargas', 'Bernardo',
      'Galvez', 'Dizon', 'Fajardo', 'Marquez', 'Sison', 'Pineda', 'Gomez', 'Jimenez', 'Luna', 'Herrera',
      'Concepcion', 'David', 'Magbanua', 'Robles', 'Arellano', 'Natividad', 'Serrano', 'Panganiban', 'Chua', 'Rosales',
      'Francisco', 'Samonte', 'Villamor', 'Corpuz', 'Solis', 'Tiongson'
    ]
  },
  my: {
    subpools: [
      {
        // Malay — strictly excludes royal/noble titles (Puteri/Putera/Tengku/Raja/Datuk/Iskandar),
        // standalone Asmaul Husna attributes without "Abdul", and Malaysian political surnames.
        first: [
          'Aisyah', 'Nurul', 'Farah', 'Siti', 'Amira', 'Hidayah', 'Nabilah', 'Syafiqah', 'Izzah', 'Aina',
          'Hana', 'Nadhirah', 'Balqis', 'Qistina', 'Dania', 'Sofia', 'Alya', 'Natasha', 'Maisarah', 'Aqilah',
          'Ain', 'Anis', 'Intan', 'Nadia', 'Fazira', 'Syasya', 'Irdina', 'Miza', 'Liyana', 'Suraya',
          'Haziq', 'Amirul', 'Danish', 'Irfan', 'Aiman', 'Syazwan', 'Farhan', 'Zaki', 'Firdaus', 'Haikal',
          'Naufal', 'Adam', 'Luqman', 'Aqil', 'Faiz', 'Hazim', 'Imran', 'Akmal', 'Harith', 'Zarif',
          'Rayyan', 'Hariz', 'Muaz', 'Taufiq', 'Azim'
        ],
        last: [
          'Yusof', 'Hassan', 'Omar', 'Zainal', 'Othman', 'Salleh', 'Ahmad', 'Kamaruddin', 'Mansor', 'Sulaiman',
          'Jaafar', 'Daud', 'Kassim', 'Jamil', 'Noor', 'Roslan', 'Azman', 'Mazlan', 'Zulkifli', 'Shamsul',
          'Fauzi', 'Bahari', 'Harun', 'Musa', 'Ramli', 'Shukor', 'Nasir', 'Ridzuan', 'Saiful', 'Nizam',
          'Zamri', 'Khairul', 'Hisham', 'Kamal', 'Azhar', 'Farid', 'Idris', 'Mustafa', 'Tarmizi', 'Syukri'
        ]
      },
      {
        // Malaysian Chinese
        first: [
          'Chloe', 'Mei Ling', 'Hui Min', 'Jia Yi', 'Xin Yee', 'Rachel', 'Yvonne', 'Michelle', 'Joey', 'Sherlyn',
          'Pei Shan', 'Shu Wen', 'Yi Xuan', 'Zhi Ling', 'Carmen', 'Eunice', 'Joyce', 'Samantha', 'Vivian', 'Nicole',
          'Wei Jie', 'Jun Wei', 'Darren', 'Bryan', 'Ryan', 'Jason', 'Kelvin', 'Marcus', 'Ethan', 'Alvin',
          'Kai Wen', 'Jia Hao', 'Zhi Hao', 'Yong Kang', 'Eric', 'Justin', 'Ivan', 'Daniel', 'Aaron', 'Sean'
        ],
        last: [
          'Tan', 'Lim', 'Lee', 'Wong', 'Chong', 'Ng', 'Ong', 'Chan', 'Goh', 'Koh',
          'Low', 'Chin', 'Yap', 'Teh', 'Lau', 'Chew', 'Khor', 'Teoh', 'Yong', 'Liew',
          'Foong', 'Chai', 'Sim', 'Kwan', 'Gan', 'Pang', 'Chua', 'Yeo', 'Loh', 'Soon'
        ]
      },
      {
        // Malaysian Indian — avoids deity/sacred names and self-repeating pairs
        first: [
          'Kavitha', 'Priya', 'Divya', 'Nisha', 'Shreya', 'Deepa', 'Anjali', 'Meena', 'Lavanya', 'Shalini',
          'Sanjay', 'Arjun', 'Ravin', 'Suresh', 'Kiran', 'Vikram', 'Pravin', 'Dinesh', 'Karthik', 'Rohan'
        ],
        last: [
          'Nair', 'Menon', 'Subramaniam', 'Rao', 'Pillai', 'Nathan', 'Selvam', 'Murali', 'Velan', 'Sundaram',
          'Kumar', 'Balan'
        ]
      }
    ]
  },
  vn: {
    first: [
      'Minh Anh', 'Ngọc Anh', 'Thu Hà', 'Lan Anh', 'Bảo Trâm', 'Khánh Linh', 'Phương Thảo', 'Hải Yến', 'Minh Thư', 'Ngọc Hân',
      'Thanh Trúc', 'Quỳnh Anh', 'Thùy Linh', 'Yến Nhi', 'Hồng Nhung', 'Kim Ngân', 'Tú Anh', 'Mai Phương', 'Trà My', 'Tuyết Nhi',
      'Diễm My', 'Nhật Hạ', 'Bích Ngọc', 'Thảo Vy', 'Hà My', 'Mỹ Duyên', 'Cẩm Tú', 'Kiều Trang', 'Ngọc Diệp', 'Khánh Vy',
      'Gia Huy', 'Minh Quân', 'Hoàng Nam', 'Đức Anh', 'Thành Đạt', 'Tuấn Kiệt', 'Quốc Bảo', 'Hải Đăng', 'Anh Khoa', 'Trung Kiên',
      'Việt Anh', 'Đức Minh', 'Hoàng Long', 'Quang Huy', 'Hữu Nghĩa', 'Minh Khôi', 'Nhật Minh', 'Phúc An', 'Tiến Đạt', 'Thanh Tùng',
      'Xuân Bách', 'Tấn Tài', 'Gia Khánh', 'Bình Minh', 'Thiên Ân', 'Văn Hùng', 'Hồng Sơn', 'Ngọc Hải', 'Minh Trí', 'Trọng Nhân'
    ],
    last: [
      'Nguyễn', 'Trần', 'Lê', 'Phạm', 'Hoàng', 'Huỳnh', 'Phan', 'Vũ', 'Võ', 'Đặng',
      'Bùi', 'Đỗ', 'Ngô', 'Dương', 'Lý', 'Đinh', 'Mai', 'Trương', 'Cao', 'Đào',
      'Lâm', 'Tạ', 'Chu', 'Lưu', 'Tăng', 'Kiều', 'Hà', 'Thái', 'Nghiêm', 'Quách',
      'Lương', 'Đoàn', 'Trịnh'
    ]
  },
  id: {
    subpools: [
      {
        // Indonesian Female
        first: [
          'Putri', 'Siti', 'Rina', 'Dewi', 'Nabila', 'Ayu', 'Wulan', 'Fitri', 'Dina', 'Tiara',
          'Intan', 'Nadia', 'Ratna', 'Citra', 'Salsa', 'Aulia', 'Bunga', 'Indah', 'Melati', 'Shinta',
          'Vina', 'Yuni', 'Maya', 'Nisa', 'Tania'
        ],
        last: [
          'Sari', 'Lestari', 'Permata', 'Kusuma', 'Utami', 'Rahmawati', 'Puspita', 'Saputri', 'Anggraini', 'Kartika',
          'Rahayu', 'Handayani', 'Wulandari', 'Safitri', 'Pertiwi', 'Mulyani', 'Oktaviani', 'Cahyani'
        ]
      },
      {
        // Indonesian Male
        first: [
          'Budi', 'Andi', 'Rizky', 'Fajar', 'Dimas', 'Bagas', 'Arif', 'Rendi', 'Yoga', 'Agus',
          'Hendra', 'Eko', 'Wahyu', 'Ilham', 'Bayu', 'Galih', 'Reza', 'Aditya', 'Raka', 'Farhan',
          'Taufik', 'Yusuf', 'Dicky', 'Nanda', 'Gilang'
        ],
        last: [
          'Pratama', 'Saputra', 'Wijaya', 'Setiawan', 'Hidayat', 'Santoso', 'Kurniawan', 'Nugroho', 'Maulana', 'Ramadhan',
          'Gunawan', 'Hartono', 'Susanto', 'Wibowo', 'Suryadi', 'Fauzi', 'Firmansyah', 'Budiman'
        ]
      }
    ]
  },
  th: {
    first: [
      'Ploy', 'Mint', 'Fern', 'May', 'Nong', 'Beam', 'Pim', 'Nok', 'Bow', 'Gina',
      'Bank', 'Arm', 'Ton', 'First', 'Ice', 'Mark', 'Natt', 'Top', 'Ball', 'Win',
      'Film', 'Dome', 'Poom', 'Mild', 'June'
    ],
    last: [
      'Sukjai', 'Srisai', 'Boonma', 'Chaiyo', 'Wattanapong', 'Sombat', 'Preecha', 'Kanya', 'Thongchai', 'Narong',
      'Suwan', 'Wichai', 'Kittisak', 'Rattana', 'Chantra', 'Supachai', 'Tawan', 'Panya', 'Somchai', 'Charoen'
    ]
  }
};

// Safety guard: blocks political/royal/religious/brand/profanity terms & self-repeating words
const FORBIDDEN_NAME_PHRASES = [
  // Platform / brand impersonation
  'shopee', 'official', 'admin', 'support', 'staff', 'system', 'zara', 'gucci', 'apple', 'nike', 'adidas',
  // Royal / noble titles (especially sensitive in MY, TH, ID)
  'sultan', 'agong', 'raja', 'tengku', 'tuanku', 'datuk', 'dato', 'tan sri', 'puteri', 'putera',
  'princess', 'prince', 'maharani', 'chakri', 'bhumibol', 'vajira', 'sirikit', 'chulalongkorn', 'iskandar',
  // Political / historical leaders & sensitive religious figures (VN / PH / MY / ID / TH)
  'marcos', 'duterte', 'aquino', 'estrada', 'magsaysay', 'arroyo', 'macapagal', 'roxas', 'manalo', 'quiboloy',
  'mahathir', 'najib', 'razak', 'anwar', 'ibrahim', 'muhyiddin', 'badawi',
  'jokowi', 'widodo', 'prabowo', 'soekarno', 'suharto', 'megawati', 'yudhoyono',
  'thaksin', 'shinawatra', 'prayut',
  'ho chi minh', 'vo nguyen giap', 'nguyen phu trong', 'to lam', 'huynh tan phat', 'pham van dong',
  // Religious / extremist / profanity / scam / Shopee-blocked keywords
  'allah', 'jesus', 'christ', 'buddha', 'muhammad', 'prophet', 'satan', 'devil', 'talib', 'isis', 'hitler', 'nazi',
  'porn', 'sex', 'fuck', 'shit', 'bitch', 'dick', 'scam', 'hack', 'casino', 'drug', 'terror', 'hashim'
];

function stripAccentsLower(str) {
  return String(str || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/đ/gi, 'd')
    .toLowerCase()
    .trim();
}

function isSafeGeneratedName(fullName, firstPart, lastPart) {
  const norm = stripAccentsLower(fullName);
  if (!norm || norm.length < 4 || norm.length > 36) return false;

  // Avoid repeated words across surname & given name (e.g. "Hoàng Hoàng Nam", "Mai Mai Phương", "Kumar Kumar")
  const firstTokens = new Set(stripAccentsLower(firstPart).split(/\s+/).filter(Boolean));
  const lastTokens = stripAccentsLower(lastPart).split(/\s+/).filter(Boolean);
  for (const tok of lastTokens) {
    if (firstTokens.has(tok)) return false;
  }

  // Block forbidden phrases (word-boundary check for short words, substring for explicit profanity/brands)
  const padded = ` ${norm} `;
  for (const term of FORBIDDEN_NAME_PHRASES) {
    if (term.includes(' ')) {
      if (norm.includes(term)) return false;
    } else if (['porn', 'fuck', 'shit', 'bitch', 'scam', 'shopee', 'hitler', 'nazi', 'terror'].includes(term)) {
      if (norm.includes(term)) return false;
    } else if (padded.includes(` ${term} `)) {
      return false;
    }
  }
  return true;
}

function isSafeGeneratedUsername(cand) {
  const u = String(cand || '').trim().toLowerCase();
  if (!/^[a-z][a-z0-9._]{4,29}$/.test(u)) return false;
  if (/[._]$/.test(u) || /[._]{2}/.test(u)) return false;
  const spaced = u.replace(/[._0-9]+/g, ' ').replace(/\s+/g, ' ').trim();
  const padded = ` ${spaced} `;
  for (const term of FORBIDDEN_NAME_PHRASES) {
    if (term.includes(' ')) {
      if (spaced.includes(term) || u.includes(term.replace(/\s+/g, ''))) return false;
    } else if (['porn', 'fuck', 'shit', 'bitch', 'scam', 'shopee', 'hitler', 'nazi', 'terror', 'allah', 'satan', 'devil'].includes(term)) {
      if (u.includes(term)) return false;
    } else if (padded.includes(` ${term} `)) {
      return false;
    }
  }
  return true;
}

function isCleanNicknameForCountry(nickname, country) {
  const s = String(nickname || '').trim();
  if (!s || s.length < 4 || s.length > 36) return false;
  // For PH/MY/ID/TH, reject old Vietnamese diacritic nicknames (e.g. "Ngọc Huyền") so username stays native
  if (country !== 'vn' && /[^\x20-\x7E]/.test(s)) return false;
  const parts = s.split(/\s+/).filter(Boolean);
  if (parts.length < 2) return false;
  return isSafeGeneratedName(s, parts[0], parts.slice(1).join(' '));
}

function generateCandidateUsername(baseName, country, usedUsernames, oldUsername = '', attempt = 0) {
  const oldNorm = String(oldUsername || '').trim().toLowerCase();
  const norm = stripAccentsLower(baseName);
  const tokens = norm.match(/[a-z]+/g) || [];
  let firstPart = tokens[0] || 'user';
  let lastPart = tokens.length > 1 ? tokens.slice(1).join('') : '';
  if (tokens.length >= 3) {
    if (country === 'vn') {
      // Vietnamese: "tran minh tri" -> either "tranminhtri" or "minhtri.tran"
      firstPart = tokens.slice(1).join('');
      lastPart = tokens[0];
    } else {
      firstPart = tokens.slice(0, -1).join('');
      lastPart = tokens[tokens.length - 1];
    }
  }

  const pickDigits = (len) => {
    for (let k = 0; k < 20; k++) {
      const min = len === 2 ? 11 : (len === 3 ? 102 : 1012);
      const max = len === 2 ? 98 : (len === 3 ? 989 : 9897);
      const n = min + Math.floor(Math.random() * (max - min + 1));
      if (n === 69 || n === 420 || n === 666) continue;
      return String(n);
    }
    return String(10 + (Date.now() % 89));
  };

  const baseSeed = Math.floor(Math.random() * 4);
  for (let sub = 0; sub < 12; sub++) {
    const style = (baseSeed + attempt + sub) % 4;
    const digits = attempt + sub < 3 ? pickDigits(2) : (attempt + sub < 7 ? pickDigits(3) : pickDigits(4));
    let stem = '';
    if (!lastPart) {
      stem = firstPart;
    } else if (style === 0) {
      stem = `${firstPart}${lastPart}`;
    } else if (style === 1) {
      stem = `${firstPart}.${lastPart}`;
    } else if (style === 2) {
      stem = `${firstPart}_${lastPart}`;
    } else {
      stem = country === 'vn' ? `${lastPart}${firstPart}` : `${firstPart}${lastPart}`;
    }
    // Clamp stem so total length stays 8..22 chars and never cuts off digits
    const maxStem = 22 - digits.length;
    if (stem.length > maxStem) {
      stem = stem.slice(0, maxStem).replace(/[._]+$/, '');
    }
    const cand = `${stem}${digits}`.toLowerCase();
    if (cand === oldNorm || usedUsernames.has(cand)) continue;
    if (!isSafeGeneratedUsername(cand)) continue;
    return cand;
  }
  return '';
}

let renameJob = {
  jobId: 0,
  running: false,
  stopRequested: false,
  countries: [],
  changeNickname: true,
  changeUsername: false,
  changeAvatar: false,
  total: 0,
  done: 0,
  success: 0,
  skipped: 0,
  usernameOk: 0,
  usernameLocked: 0,
  usernameErr: 0,
  avatarOk: 0,
  avatarErr: 0,
  deadCookie: 0,
  errors: 0,
  startedAt: null,
  finishedAt: null,
  results: []
};

function generateUniqueNativeName(countryCode, usedSet, oldName = '') {
  const key = String(countryCode || 'ph').trim().toLowerCase();
  const pool = NAME_POOLS[key] || NAME_POOLS.ph;
  const oldNorm = String(oldName || '').trim().toLowerCase();

  const pickPair = () => {
    if (Array.isArray(pool.subpools) && pool.subpools.length > 0) {
      // Weighted pick roughly reflecting everyday MY diversity (60% Malay, 30% MY-Chinese, 10% MY-Indian)
      const r = Math.random();
      const sub = pool.subpools.length === 3
        ? (r < 0.60 ? pool.subpools[0] : (r < 0.90 ? pool.subpools[1] : pool.subpools[2]))
        : pool.subpools[Math.floor(Math.random() * pool.subpools.length)];
      return {
        f: sub.first[Math.floor(Math.random() * sub.first.length)],
        l: sub.last[Math.floor(Math.random() * sub.last.length)]
      };
    }
    return {
      f: pool.first[Math.floor(Math.random() * pool.first.length)],
      l: pool.last[Math.floor(Math.random() * pool.last.length)]
    };
  };

  for (let attempt = 0; attempt < 300; attempt++) {
    const { f, l } = pickPair();
    // Vietnamese puts surname first ("Nguyễn Minh Anh"); PH/MY/ID/TH put given name first ("Joy Reyes")
    const full = key === 'vn' ? `${l} ${f}` : `${f} ${l}`;
    if (!isSafeGeneratedName(full, f, l)) continue;
    const norm = full.toLowerCase();
    if (!usedSet.has(norm) && norm !== oldNorm) {
      usedSet.add(norm);
      return full;
    }
  }
  // Fallback with subtle 2-digit suffix if pool somehow saturated
  for (let n = 10; n < 999; n++) {
    const { f, l } = pickPair();
    const full = key === 'vn' ? `${l} ${f} ${n}` : `${f} ${l} ${n}`;
    if (!isSafeGeneratedName(full, f, l)) continue;
    const norm = full.toLowerCase();
    if (!usedSet.has(norm) && norm !== oldNorm) {
      usedSet.add(norm);
      return full;
    }
  }
  return `User ${Date.now() % 100000}`;
}

function makeAgent(raw) {
  const s = String(raw || '').trim();
  if (!s) return undefined;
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
      return undefined;
    }
  }
  return scheme.startsWith('socks') ? new SocksProxyAgent(url) : new HttpsProxyAgent(url);
}

function httpJsonRequest(method, url, headers, agent, bodyObj = null, timeoutMs = 10000) {
  return new Promise((resolve) => {
    const data = bodyObj !== null ? JSON.stringify(bodyObj) : null;
    const reqHeaders = { ...headers };
    if (data !== null) {
      reqHeaders['Content-Type'] = 'application/json';
      reqHeaders['Content-Length'] = Buffer.byteLength(data);
    }
    const req = https.request(url, { method, headers: reqHeaders, agent, timeout: timeoutMs }, (res) => {
      let body = '';
      res.on('data', (c) => (body += c));
      res.on('end', () => {
        try {
          resolve({ status: res.statusCode, data: JSON.parse(body) });
        } catch {
          resolve({ status: res.statusCode, nonJson: true, raw: body.slice(0, 120) });
        }
      });
    });
    req.on('timeout', () => {
      req.destroy();
      resolve({ error: 'ETIMEDOUT' });
    });
    req.on('error', (err) => resolve({ error: err.code || err.message || 'NET_ERR' }));
    if (data !== null) req.write(data);
    req.end();
  });
}

function httpDownloadBuffer(url, timeoutMs = 12000, maxRedirects = 5) {
  return new Promise((resolve) => {
    if (maxRedirects < 0) return resolve({ error: 'TOO_MANY_REDIRECTS' });
    let parsed;
    try {
      parsed = new URL(url);
    } catch {
      return resolve({ error: 'INVALID_URL' });
    }
    const lib = parsed.protocol === 'http:' ? http : https;
    const req = lib.get(
      url,
      {
        headers: {
          'User-Agent': PC_UA,
          Accept: 'image/jpeg,image/png,image/*;q=0.8'
        },
        timeout: timeoutMs
      },
      (res) => {
        if ([301, 302, 303, 307, 308].includes(res.statusCode) && res.headers.location) {
          res.resume();
          const nextUrl = new URL(res.headers.location, url).toString();
          resolve(httpDownloadBuffer(nextUrl, timeoutMs, maxRedirects - 1));
          return;
        }
        if (res.statusCode !== 200) {
          res.resume();
          resolve({ error: `IMG_HTTP_${res.statusCode}` });
          return;
        }
        const contentType = String(res.headers['content-type'] || '').toLowerCase();
        const chunks = [];
        let total = 0;
        res.on('data', (c) => {
          total += c.length;
          if (total > 1000000) {
            req.destroy();
            resolve({ error: 'IMG_TOO_LARGE' });
            return;
          }
          chunks.push(c);
        });
        res.on('end', () => {
          const buf = Buffer.concat(chunks);
          if (!contentType.startsWith('image/')) {
            resolve({ error: 'NOT_IMAGE' });
            return;
          }
          if (buf.length < 2000) {
            resolve({ error: 'IMG_TOO_SMALL' });
            return;
          }
          resolve({ buf, contentType: contentType.split(';')[0] || 'image/jpeg' });
        });
      }
    );
    req.on('timeout', () => {
      req.destroy();
      resolve({ error: 'IMG_TIMEOUT' });
    });
    req.on('error', (err) => resolve({ error: err.code || err.message || 'IMG_NET_ERR' }));
  });
}

async function fetchShuffledPicsumIds(targetCount = 600) {
  const pagesNeeded = Math.min(12, Math.max(2, Math.ceil((targetCount * 1.4) / 100)));
  const idSet = new Set();
  const fetchPage = (page) => new Promise((resolve) => {
    const req = https.get(
      `https://picsum.photos/v2/list?page=${page}&limit=100`,
      { headers: { 'User-Agent': PC_UA }, timeout: 10000 },
      (res) => {
        if (res.statusCode !== 200) {
          res.resume();
          return resolve([]);
        }
        let body = '';
        res.on('data', (c) => (body += c));
        res.on('end', () => {
          try {
            const arr = JSON.parse(body);
            resolve(Array.isArray(arr) ? arr.map((x) => String(x.id)).filter(Boolean) : []);
          } catch {
            resolve([]);
          }
        });
      }
    );
    req.on('timeout', () => { req.destroy(); resolve([]); });
    req.on('error', () => resolve([]));
  });

  const pages = Array.from({ length: pagesNeeded }, (_, i) => i + 1);
  const results = await Promise.all(pages.map(fetchPage));
  for (const list of results) {
    for (const id of list) idSet.add(id);
  }
  const ids = Array.from(idSet);
  // Fisher-Yates shuffle
  for (let i = ids.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [ids[i], ids[j]] = [ids[j], ids[i]];
  }
  return ids;
}

async function downloadUniqueRandomAvatar(usedImageHashes, picsumIdQueue = []) {
  let lastErr = 'IMG_ERR';
  for (let attempt = 0; attempt < 14; attempt++) {
    const seed = crypto.randomBytes(6).toString('hex');
    const queuedId = Array.isArray(picsumIdQueue) && picsumIdQueue.length > 0 ? picsumIdQueue.pop() : null;
    const url = queuedId !== null
      ? `https://picsum.photos/id/${encodeURIComponent(queuedId)}/400/400`
      : (attempt < 10
          ? `https://picsum.photos/seed/${seed}/400/400`
          : `https://picsum.photos/400/400?random=${seed}`);
    const res = await httpDownloadBuffer(url, 12000);
    if (res.error) {
      lastErr = res.error;
      continue;
    }
    const sha = crypto.createHash('sha256').update(res.buf).digest('hex');
    if (usedImageHashes.has(sha)) {
      lastErr = 'IMG_DUPLICATE';
      continue;
    }
    usedImageHashes.add(sha);
    const ext = res.contentType.includes('png') ? 'png' : 'jpg';
    return {
      buf: res.buf,
      contentType: ext === 'png' ? 'image/png' : 'image/jpeg',
      filename: `avatar_${queuedId || seed}.${ext}`,
      sha
    };
  }
  return { error: lastErr };
}

function httpMultipartUpload(url, img, headers, agent, timeoutMs = 15000) {
  return new Promise((resolve) => {
    const fd = new FormData();
    fd.append('images', img.buf, {
      filename: img.filename || 'avatar.jpg',
      contentType: img.contentType || 'image/jpeg'
    });
    fd.append('thumbnail_size', '120');

    const reqHeaders = { ...headers, ...fd.getHeaders() };
    try {
      reqHeaders['Content-Length'] = fd.getLengthSync();
    } catch (_) {}

    const req = https.request(url, { method: 'POST', headers: reqHeaders, agent, timeout: timeoutMs }, (res) => {
      let body = '';
      res.on('data', (c) => (body += c));
      res.on('end', () => {
        try {
          resolve({ status: res.statusCode, data: JSON.parse(body) });
        } catch {
          resolve({ status: res.statusCode, nonJson: true, raw: body.slice(0, 120) });
        }
      });
    });
    req.on('timeout', () => {
      req.destroy();
      resolve({ error: 'ETIMEDOUT' });
    });
    req.on('error', (err) => resolve({ error: err.code || err.message || 'NET_ERR' }));
    fd.pipe(req);
  });
}

function dbAll(sql, params = []) {
  return new Promise((resolve, reject) => {
    db.all(sql, params, (err, rows) => (err ? reject(err) : resolve(rows || [])));
  });
}

function dbRun(sql, params = []) {
  return new Promise((resolve, reject) => {
    db.run(sql, params, function (err) {
      if (err) return reject(err);
      resolve(this);
    });
  });
}

async function getCountryCounts() {
  const rows = await dbAll(`
    SELECT LOWER(COALESCE(country, 'vn')) AS country,
           COUNT(*) AS total,
           SUM(CASE WHEN is_active != 0 AND TRIM(COALESCE(cookie, '')) != '' THEN 1 ELSE 0 END) AS active
    FROM users
    GROUP BY LOWER(COALESCE(country, 'vn'))
    ORDER BY active DESC, total DESC
  `);
  return rows.map((r) => ({
    country: r.country,
    label: COUNTRY_META[r.country]?.label || r.country.toUpperCase(),
    total: r.total || 0,
    active: r.active || 0
  }));
}

async function renameSingleUser(user, usedNames, usedUsernames, usedImageHashes, picsumIdQueue, fallbackProxies, idx, options = {}) {
  const changeNickname = options.changeNickname !== false;
  const changeUsername = Boolean(options.changeUsername);
  const changeAvatar = Boolean(options.changeAvatar);
  const country = String(user.country || 'vn').trim().toLowerCase();
  const meta = COUNTRY_META[country] || COUNTRY_META.vn;
  const cookie = String(user.cookie || '').trim();

  const makeEmpty = (status, message, extra = {}) => ({
    id: user.id,
    username: user.username,
    country,
    oldName: '',
    newName: '',
    oldShopeeUsername: '',
    newShopeeUsername: '',
    usernameStatus: changeUsername ? 'error' : 'skip',
    usernameMessage: changeUsername ? message : '',
    avatarStatus: changeAvatar ? 'error' : 'skip',
    avatarHash: '',
    avatarMessage: changeAvatar ? message : '',
    status,
    message,
    ...extra
  });

  if (!cookie) {
    return makeEmpty('error', 'Thiếu cookie');
  }

  // Shopee PC POST endpoints validate Double-Submit CSRF (csrftoken cookie == x-csrftoken header).
  // Mobile-extracted cookies often omit csrftoken; synthesizing a matching 32-char token prevents error_forbidden.
  const existingCsrf = (cookie.match(/(?:^|;\s*)csrftoken=([^;]+)/i) || [])[1] || '';
  const csrf = existingCsrf || crypto.randomBytes(16).toString('hex');
  const effectiveCookie = existingCsrf ? cookie : `${cookie.replace(/;\s*$/, '')}; csrftoken=${csrf}`;

  const baseHeaders = {
    Cookie: effectiveCookie,
    'User-Agent': PC_UA,
    'x-csrftoken': csrf,
    'x-api-source': 'pc',
    'x-requested-with': 'XMLHttpRequest',
    Referer: `https://shopee.${meta.tld}/user/account/profile`,
    Origin: `https://shopee.${meta.tld}`
  };
  const uploadHeaders = {
    Cookie: effectiveCookie,
    'User-Agent': PC_UA,
    'x-csrftoken': csrf,
    Accept: '*/*',
    Referer: `https://shopee.${meta.tld}/user/account/profile`,
    Origin: `https://shopee.${meta.tld}`
  };

  const proxyCandidates = [];
  if (user.thread_proxy) proxyCandidates.push(user.thread_proxy);
  if (user.proxy && !proxyCandidates.includes(user.proxy)) proxyCandidates.push(user.proxy);
  if (fallbackProxies.length > 0) {
    for (const off of [0, 17, 41]) {
      const px = fallbackProxies[(idx + off) % fallbackProxies.length];
      if (px && !proxyCandidates.includes(px)) proxyCandidates.push(px);
    }
  }
  if (proxyCandidates.length === 0) {
    proxyCandidates.push('');
  }

  let lastErr = '';
  let cachedOldName = null;
  let cachedOldShopeeUser = '';
  let cachedEditableUsername = false;
  let cachedIsSeller = false;
  let cachedNewName = '';

  let usernameDone = !changeUsername;
  let usernameStatus = changeUsername ? 'pending' : 'skip';
  let newShopeeUsername = '';
  let usernameMessage = '';
  let usernameBaseName = '';

  let cachedAvatarImg = null;
  let uploadedAvatarHash = '';
  let avatarDownloadError = '';
  let avatarUploadError = '';

  for (let pi = 0; pi < proxyCandidates.length; pi++) {
    const agent = makeAgent(proxyCandidates[pi]);

    // 1. Verify cookie & fetch current profile once
    if (cachedOldName === null) {
      const infoRes = await httpJsonRequest(
        'GET',
        `https://shopee.${meta.tld}/api/v4/account/basic/get_account_info`,
        baseHeaders,
        agent
      );

      if (infoRes.error || infoRes.nonJson || [407, 429, 502, 503, 504].includes(infoRes.status)) {
        lastErr = infoRes.error || `HTTP ${infoRes.status}`;
        continue;
      }

      if (infoRes.data?.error === 19 || infoRes.data?.error === 100000) {
        return makeEmpty('dead_cookie', 'Cookie hết hạn / mất đăng nhập', {
          usernameMessage: changeUsername ? 'Cookie chết' : '',
          avatarMessage: changeAvatar ? 'Cookie chết' : ''
        });
      }

      const d = infoRes.data?.data || {};
      cachedOldName = String(d.nickname || '').trim();
      cachedOldShopeeUser = String(d.username || '').trim();
      cachedEditableUsername = Boolean(d.editable_username);
      cachedIsSeller = Boolean(d.is_seller);

      if (changeNickname) {
        cachedNewName = generateUniqueNativeName(country, usedNames, cachedOldName);
      }
      if (changeUsername) {
        if (!cachedEditableUsername) {
          usernameDone = true;
          usernameStatus = 'locked';
          usernameMessage = 'Đã đổi trước đó (Shopee khóa)';
        } else {
          // Prefer new nickname, else existing clean native nickname, else freshly generated native name
          if (cachedNewName) {
            usernameBaseName = cachedNewName;
          } else if (isCleanNicknameForCountry(cachedOldName, country)) {
            usernameBaseName = cachedOldName;
          } else {
            usernameBaseName = generateUniqueNativeName(country, new Set(), '');
          }
        }
      }
    }

    // 2. Check availability & change Shopee username (only once per account, policy: 2=ChangeOnce, 1=ChangeInterval)
    if (changeUsername && !usernameDone) {
      const policy = cachedIsSeller ? 1 : 2;
      let proxyRetry = false;
      let changed = false;
      let lastUserErr = '';

      let currentBase = usernameBaseName;
      for (let attempt = 0; attempt < 8; attempt++) {
        const cand = generateCandidateUsername(currentBase, country, usedUsernames, cachedOldShopeeUser, attempt);
        if (!cand) {
          currentBase = generateUniqueNativeName(country, new Set(), '');
          lastUserErr = 'Không sinh được username hợp lệ';
          continue;
        }

        const chkRes = await httpJsonRequest(
          'POST',
          `https://shopee.${meta.tld}/api/v4/account/management/check_username`,
          baseHeaders,
          agent,
          { username: cand, policy }
        );

        if (chkRes.error || chkRes.nonJson || [407, 429, 502, 503, 504].includes(chkRes.status)) {
          lastErr = chkRes.error || `CheckUser HTTP ${chkRes.status}`;
          proxyRetry = true;
          break;
        }

        if (chkRes.data?.error === 19 || chkRes.data?.error === 100000) {
          return makeEmpty('dead_cookie', 'Cookie hết hạn / mất đăng nhập', {
            oldName: cachedOldName || '(trống)',
            oldShopeeUsername: cachedOldShopeeUser,
            usernameMessage: 'Cookie chết',
            avatarMessage: changeAvatar ? 'Cookie chết' : ''
          });
        }

        if (chkRes.status !== 200 || chkRes.data?.error !== 0) {
          const errCode = chkRes.data?.error;
          lastUserErr = chkRes.data?.error_msg || `Username đã tồn tại/không hợp lệ (${errCode ?? chkRes.status})`;
          // Error 5200230 = Shopee keyword/format filter blocked the stem (e.g. "hashim" contains "hash").
          // Switch to a fresh native name immediately instead of retrying the same blocked stem!
          if (errCode === 5200230 || attempt >= 2) {
            currentBase = generateUniqueNativeName(country, new Set(), '');
          }
          continue;
        }

        const chgRes = await httpJsonRequest(
          'POST',
          `https://shopee.${meta.tld}/api/v4/account/management/change_username`,
          baseHeaders,
          agent,
          { username: cand, policy }
        );

        if (chgRes.error || chgRes.nonJson || [407, 429, 502, 503, 504].includes(chgRes.status)) {
          lastErr = chgRes.error || `ChangeUser HTTP ${chgRes.status}`;
          proxyRetry = true;
          break;
        }

        if (chgRes.data?.error === 19 || chgRes.data?.error === 100000) {
          return makeEmpty('dead_cookie', 'Cookie hết hạn / mất đăng nhập', {
            oldName: cachedOldName || '(trống)',
            oldShopeeUsername: cachedOldShopeeUser,
            usernameMessage: 'Cookie chết',
            avatarMessage: changeAvatar ? 'Cookie chết' : ''
          });
        }

        if (chgRes.status === 200 && chgRes.data?.error === 0) {
          usedUsernames.add(cand);
          newShopeeUsername = cand;
          usernameStatus = 'ok';
          usernameMessage = 'Đã đổi username';
          usernameDone = true;
          changed = true;
          // Keep Tool Post's users.shopee_username column in sync automatically
          try {
            await dbRun('UPDATE users SET shopee_username = ? WHERE id = ?', [cand, user.id]);
          } catch (_) {}
          break;
        }

        lastUserErr = chgRes.data?.error_msg || `Lỗi đổi username (${chgRes.data?.error ?? chgRes.status})`;
        // If Shopee rejected due to non-retryable account restriction, stop trying more candidates
        if (chgRes.data?.error && ![10002, 10001].includes(chgRes.data.error)) {
          break;
        }
      }

      if (proxyRetry) continue;
      if (!changed && !usernameDone) {
        usernameDone = true;
        usernameStatus = 'error';
        usernameMessage = lastUserErr || 'Không đổi được username';
      }
    }

    // 3. Download unique random avatar & upload to Shopee if requested
    if (changeAvatar && !uploadedAvatarHash && !avatarUploadError) {
      if (!cachedAvatarImg && !avatarDownloadError) {
        const dl = await downloadUniqueRandomAvatar(usedImageHashes, picsumIdQueue);
        if (dl.error) {
          avatarDownloadError = dl.error;
        } else {
          cachedAvatarImg = dl;
        }
      }

      if (cachedAvatarImg) {
        const upRes = await httpMultipartUpload(
          `https://shopee.${meta.tld}/api/v4/image_upload`,
          cachedAvatarImg,
          uploadHeaders,
          agent
        );

        if (upRes.error || upRes.nonJson || [407, 429, 502, 503, 504].includes(upRes.status)) {
          lastErr = upRes.error || `Upload HTTP ${upRes.status}`;
          continue;
        }

        if (upRes.data?.error === 19 || upRes.data?.error === 100000) {
          return makeEmpty('dead_cookie', 'Cookie hết hạn / mất đăng nhập', {
            oldName: cachedOldName || '(trống)',
            oldShopeeUsername: cachedOldShopeeUser,
            newShopeeUsername,
            usernameStatus,
            usernameMessage,
            avatarMessage: 'Cookie chết'
          });
        }

        const hash = upRes.data?.data?.filenames?.[0] || '';
        if (upRes.status === 200 && upRes.data?.error === 0 && hash) {
          uploadedAvatarHash = hash;
        } else {
          avatarUploadError = upRes.data?.error_msg || `Upload lỗi (${upRes.data?.error ?? upRes.status})`;
        }
      }
    }

    // 4. Build update_profile payload (nickname and/or portrait)
    const needProfileUpdate = changeNickname || changeAvatar;
    const payload = {};
    if (changeNickname && cachedNewName) payload.nickname = cachedNewName;
    if (changeAvatar && uploadedAvatarHash) payload.portrait = uploadedAvatarHash;

    if (!needProfileUpdate) {
      // Only username was requested
      const overallStatus = usernameStatus === 'ok' ? 'ok' : (usernameStatus === 'locked' ? 'skipped' : 'error');
      return {
        id: user.id,
        username: user.username,
        country,
        oldName: cachedOldName || '',
        newName: '',
        oldShopeeUsername: cachedOldShopeeUser,
        newShopeeUsername,
        usernameStatus,
        usernameMessage,
        avatarStatus: 'skip',
        avatarHash: '',
        avatarMessage: '',
        status: overallStatus,
        message: usernameMessage || (overallStatus === 'ok' ? 'Đã đổi username' : 'Lỗi đổi username')
      };
    }

    if (Object.keys(payload).length === 0) {
      const avErr = avatarUploadError || avatarDownloadError || 'Không có ảnh để cập nhật';
      const overallStatus = (changeUsername && usernameStatus === 'ok') ? 'ok' : 'error';
      return {
        id: user.id,
        username: user.username,
        country,
        oldName: cachedOldName || '(trống)',
        newName: '',
        oldShopeeUsername: cachedOldShopeeUser,
        newShopeeUsername,
        usernameStatus,
        usernameMessage,
        avatarStatus: changeAvatar ? 'error' : 'skip',
        avatarHash: '',
        avatarMessage: avErr,
        status: overallStatus,
        message: changeUsername && usernameStatus === 'ok' ? `Đã đổi username, lỗi ảnh (${avErr})` : avErr
      };
    }

    const updRes = await httpJsonRequest(
      'POST',
      `https://shopee.${meta.tld}/api/v4/account/update_profile`,
      baseHeaders,
      agent,
      payload
    );

    if (updRes.error || updRes.nonJson || [407, 429, 502, 503, 504].includes(updRes.status)) {
      lastErr = updRes.error || `HTTP ${updRes.status}`;
      continue;
    }

    if (updRes.status === 200 && updRes.data?.error === 0) {
      const savedName = changeNickname ? (updRes.data?.data?.nickname || cachedNewName) : '';
      const savedPortrait = changeAvatar ? (updRes.data?.data?.portrait || uploadedAvatarHash) : '';
      const avStatus = !changeAvatar ? 'skip' : (savedPortrait ? 'ok' : 'error');
      const avMsg = !changeAvatar
        ? ''
        : (savedPortrait ? 'Đã đổi ảnh' : (avatarUploadError || avatarDownloadError || 'Không lưu được ảnh'));
      const msgParts = [];
      if (changeNickname) msgParts.push('Đã đổi tên');
      if (changeUsername) {
        if (usernameStatus === 'ok') msgParts.push('Đã đổi username');
        else if (usernameStatus === 'locked') msgParts.push('Username đã khóa');
        else msgParts.push(`Lỗi username (${usernameMessage})`);
      }
      if (changeAvatar) msgParts.push(avStatus === 'ok' ? 'Đã đổi avatar' : `Lỗi avatar (${avMsg})`);
      return {
        id: user.id,
        username: user.username,
        country,
        oldName: changeNickname ? (cachedOldName || '(trống)') : (cachedOldName || ''),
        newName: savedName,
        oldShopeeUsername: cachedOldShopeeUser,
        newShopeeUsername,
        usernameStatus,
        usernameMessage,
        avatarStatus: avStatus,
        avatarHash: savedPortrait || '',
        avatarMessage: avMsg,
        status: 'ok',
        message: msgParts.join(', ')
      };
    }

    if (updRes.data?.error === 19 || updRes.data?.error === 100000) {
      return makeEmpty('dead_cookie', 'Cookie hết hạn / mất đăng nhập', {
        oldName: cachedOldName || '(trống)',
        oldShopeeUsername: cachedOldShopeeUser,
        newShopeeUsername,
        usernameStatus,
        usernameMessage,
        avatarMessage: changeAvatar ? 'Cookie chết' : ''
      });
    }

    return {
      id: user.id,
      username: user.username,
      country,
      oldName: cachedOldName || '(trống)',
      newName: cachedNewName,
      oldShopeeUsername: cachedOldShopeeUser,
      newShopeeUsername,
      usernameStatus,
      usernameMessage,
      avatarStatus: changeAvatar ? 'error' : 'skip',
      avatarHash: uploadedAvatarHash || '',
      avatarMessage: changeAvatar ? (updRes.data?.error_msg || `Lỗi lưu (${updRes.data?.error ?? updRes.status})`) : '',
      status: 'error',
      message: updRes.data?.error_msg || `Lỗi Shopee (${updRes.data?.error ?? updRes.status})`
    };
  }

  return {
    id: user.id,
    username: user.username,
    country,
    oldName: cachedOldName || '',
    newName: '',
    oldShopeeUsername: cachedOldShopeeUser,
    newShopeeUsername,
    usernameStatus: changeUsername && usernameStatus === 'pending' ? 'error' : usernameStatus,
    usernameMessage: changeUsername && usernameStatus === 'pending' ? `Lỗi mạng (${lastErr || 'proxy'})` : usernameMessage,
    avatarStatus: changeAvatar ? 'error' : 'skip',
    avatarHash: uploadedAvatarHash || '',
    avatarMessage: changeAvatar ? `Lỗi mạng (${lastErr || 'proxy'})` : '',
    status: 'error',
    message: `Lỗi mạng / proxy (${lastErr || 'không kết nối được'})`
  };
}

async function startBatchRename({
  countries = [],
  onlyActive = true,
  userIds = [],
  changeNickname = true,
  changeUsername = false,
  changeAvatar = false
} = {}) {
  if (renameJob.running) {
    return { success: false, message: 'Đang có 1 tác vụ cập nhật hồ sơ khác chạy. Vui lòng chờ hoặc bấm Dừng.' };
  }

  const doNick = Boolean(changeNickname);
  const doUser = Boolean(changeUsername);
  const doAvatar = Boolean(changeAvatar);
  if (!doNick && !doUser && !doAvatar) {
    return { success: false, message: 'Vui lòng chọn ít nhất 1 mục: Nickname, Username hoặc Avatar.' };
  }

  const cleanCountries = Array.isArray(countries)
    ? countries.map((c) => String(c || '').trim().toLowerCase()).filter(Boolean)
    : [];
  if (cleanCountries.length === 0) {
    return { success: false, message: 'Vui lòng chọn ít nhất 1 quốc gia.' };
  }

  const where = [];
  const params = [];
  if (!cleanCountries.includes('all')) {
    where.push(`LOWER(COALESCE(u.country, 'vn')) IN (${cleanCountries.map(() => '?').join(',')})`);
    params.push(...cleanCountries);
  }
  if (onlyActive) {
    where.push("u.is_active != 0 AND TRIM(COALESCE(u.cookie, '')) != ''");
  }
  if (Array.isArray(userIds) && userIds.length > 0) {
    const cleanIds = userIds.map((x) => parseInt(x, 10)).filter((x) => Number.isFinite(x) && x > 0);
    if (cleanIds.length > 0) {
      where.push(`u.id IN (${cleanIds.map(() => '?').join(',')})`);
      params.push(...cleanIds);
    }
  }

  const sql = `
    SELECT u.id, u.username, LOWER(COALESCE(u.country, 'vn')) AS country, u.cookie, u.proxy,
           (
             SELECT CASE
               WHEN t.proxy_host IS NOT NULL AND t.proxy_port IS NOT NULL THEN
                 CASE WHEN t.proxy_username IS NOT NULL AND t.proxy_password IS NOT NULL
                   THEN t.proxy_host || ':' || t.proxy_port || ':' || t.proxy_username || ':' || t.proxy_password
                   ELSE t.proxy_host || ':' || t.proxy_port
                 END
               ELSE ''
             END
             FROM threads t WHERE t.user_id = u.id ORDER BY t.id DESC LIMIT 1
           ) AS thread_proxy
    FROM users u
    ${where.length > 0 ? 'WHERE ' + where.join(' AND ') : ''}
    ORDER BY u.country, u.username
  `;

  const targets = await dbAll(sql, params);
  if (targets.length === 0) {
    return { success: false, message: 'Không có tài khoản phù hợp để cập nhật.' };
  }

  const proxyRows = await dbAll('SELECT proxy FROM proxies ORDER BY RANDOM() LIMIT 60');
  const fallbackProxies = proxyRows.map((r) => r.proxy).filter(Boolean);

  const jobId = ++renameJob.jobId;
  renameJob = {
    jobId,
    running: true,
    stopRequested: false,
    countries: cleanCountries,
    changeNickname: doNick,
    changeUsername: doUser,
    changeAvatar: doAvatar,
    total: targets.length,
    done: 0,
    success: 0,
    skipped: 0,
    usernameOk: 0,
    usernameLocked: 0,
    usernameErr: 0,
    avatarOk: 0,
    avatarErr: 0,
    deadCookie: 0,
    errors: 0,
    startedAt: new Date().toISOString(),
    finishedAt: null,
    results: []
  };

  // Run in background with controlled concurrency so UI polls live smoothly
  const CONCURRENCY = Math.min(doAvatar ? 4 : 6, targets.length);
  const usedNames = new Set();
  const usedUsernames = new Set();
  const usedImageHashes = new Set();
  const picsumIdQueue = doAvatar ? await fetchShuffledPicsumIds(targets.length) : [];
  let nextIdx = 0;

  (async () => {
    const workers = [];
    for (let w = 0; w < CONCURRENCY; w++) {
      workers.push((async () => {
        while (true) {
          if (renameJob.jobId !== jobId || renameJob.stopRequested) return;
          const idx = nextIdx++;
          if (idx >= targets.length) return;
          const res = await renameSingleUser(
            targets[idx],
            usedNames,
            usedUsernames,
            usedImageHashes,
            picsumIdQueue,
            fallbackProxies,
            idx,
            { changeNickname: doNick, changeUsername: doUser, changeAvatar: doAvatar }
          );
          if (renameJob.jobId !== jobId) return;
          renameJob.done++;
          if (res.status === 'ok') renameJob.success++;
          else if (res.status === 'skipped') renameJob.skipped++;
          else if (res.status === 'dead_cookie') renameJob.deadCookie++;
          else renameJob.errors++;
          if (doUser) {
            if (res.usernameStatus === 'ok') renameJob.usernameOk++;
            else if (res.usernameStatus === 'locked') renameJob.usernameLocked++;
            else if (res.usernameStatus === 'error') renameJob.usernameErr++;
          }
          if (doAvatar) {
            if (res.avatarStatus === 'ok') renameJob.avatarOk++;
            else if (res.avatarStatus === 'error') renameJob.avatarErr++;
          }
          renameJob.results.unshift(res);
          if (renameJob.results.length > 1000) renameJob.results.length = 1000;
          await new Promise((r) => setTimeout(r, doAvatar ? (180 + Math.floor(Math.random() * 180)) : (120 + Math.floor(Math.random() * 140))));
        }
      })());
    }
    await Promise.all(workers);
    if (renameJob.jobId === jobId) {
      renameJob.running = false;
      renameJob.finishedAt = new Date().toISOString();
    }
  })().catch((err) => {
    console.error('[nickname-rename] Batch error:', err);
    if (renameJob.jobId === jobId) {
      renameJob.running = false;
      renameJob.finishedAt = new Date().toISOString();
    }
  });

  const parts = [];
  if (doNick) parts.push('Nickname');
  if (doUser) parts.push('Username');
  if (doAvatar) parts.push('Avatar');

  return {
    success: true,
    message: `Đã bắt đầu đổi ${parts.join(' + ')} cho ${targets.length} tài khoản (${cleanCountries.join(', ').toUpperCase()})`,
    total: targets.length,
    jobId
  };
}

function getRenameStatus() {
  return {
    jobId: renameJob.jobId,
    running: renameJob.running,
    stopRequested: renameJob.stopRequested,
    countries: renameJob.countries,
    changeNickname: renameJob.changeNickname,
    changeUsername: renameJob.changeUsername,
    changeAvatar: renameJob.changeAvatar,
    total: renameJob.total,
    done: renameJob.done,
    success: renameJob.success,
    skipped: renameJob.skipped,
    usernameOk: renameJob.usernameOk,
    usernameLocked: renameJob.usernameLocked,
    usernameErr: renameJob.usernameErr,
    avatarOk: renameJob.avatarOk,
    avatarErr: renameJob.avatarErr,
    deadCookie: renameJob.deadCookie,
    errors: renameJob.errors,
    startedAt: renameJob.startedAt,
    finishedAt: renameJob.finishedAt,
    results: renameJob.results
  };
}

function stopBatchRename() {
  if (!renameJob.running) return { success: false, message: 'Không có tác vụ cập nhật hồ sơ nào đang chạy.' };
  renameJob.stopRequested = true;
  return { success: true, message: 'Đang dừng tác vụ...' };
}

module.exports = {
  getCountryCounts,
  startBatchRename,
  getRenameStatus,
  stopBatchRename,
  generateUniqueNativeName,
  generateCandidateUsername
};
