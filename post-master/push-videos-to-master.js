'use strict';

/**
 * Đẩy nhanh video .mp4 từ thư mục PC (VD: F:\Video AI\PH\MuseAI) lên kho Samsung Master (201 GB)
 * Sau khi đẩy xong có thể tắt hẳn CT2A để Master tự post 24/7!
 *
 * Dùng: node push-videos-to-master.js "<folder>" <country> [maxCount]
 * VD:   node push-videos-to-master.js "F:\Video AI\PH\MuseAI" ph 500
 */

const fs = require('fs');
const path = require('path');
const http = require('http');

const folder = process.argv[2];
const country = (process.argv[3] || 'ph').toLowerCase();
const maxCount = parseInt(process.argv[4] || '0', 10) || 0;
const MASTER_HOST = process.env.POST_MASTER_HOST || '192.168.1.81';
const MASTER_PORT = parseInt(process.env.POST_MASTER_PORT || '18620', 10) || 18620;
const ADMIN_KEY = process.env.POST_MASTER_ADMIN_KEY || 'ThinAPTM';
const CONCURRENCY = Math.max(1, parseInt(process.env.PUSH_CONCURRENCY || '4', 10) || 4);

if (!folder || !fs.existsSync(folder)) {
  console.error('Cach dung: node push-videos-to-master.js "<folder_mp4>" <country> [so_luong]');
  process.exit(1);
}

function uploadOne(filePath, filename) {
  return new Promise((resolve, reject) => {
    const stat = fs.statSync(filePath);
    const req = http.request({
      hostname: MASTER_HOST,
      port: MASTER_PORT,
      path: `/api/media/upload?country=${encodeURIComponent(country)}&filename=${encodeURIComponent(filename)}`,
      method: 'POST',
      headers: {
        'x-admin-key': ADMIN_KEY,
        'Content-Type': 'application/octet-stream',
        'Content-Length': stat.size
      },
      timeout: 120000
    }, (res) => {
      let body = '';
      res.on('data', (c) => { body += c; });
      res.on('end', () => {
        if (res.statusCode >= 200 && res.statusCode < 300) resolve({ ok: true, size: stat.size });
        else reject(new Error(`HTTP ${res.statusCode}: ${body.slice(0, 120)}`));
      });
    });
    req.on('error', reject);
    fs.createReadStream(filePath).pipe(req);
  });
}

(async () => {
  let files = fs.readdirSync(folder).filter((f) => /\.(mp4|mov|avi|mkv|webm|flv|m4v)$/i.test(f));
  if (maxCount > 0) files = files.slice(0, maxCount);
  console.log(`Bat dau day ${files.length} video (${country.toUpperCase()}) -> http://${MASTER_HOST}:${MASTER_PORT}`);
  const t0 = Date.now();
  let idx = 0, ok = 0, fail = 0, totalBytes = 0;

  const workers = Array.from({ length: Math.min(CONCURRENCY, Math.max(1, files.length)) }, async () => {
    while (idx < files.length) {
      const f = files[idx++];
      try {
        const r = await uploadOne(path.join(folder, f), f);
        ok++;
        totalBytes += r.size;
        if (ok % 25 === 0 || ok === files.length) {
          const sec = Math.max(0.1, (Date.now() - t0) / 1000);
          console.log(`[${ok}/${files.length}] ${(totalBytes / 1048576).toFixed(1)} MB (${((totalBytes / 1048576) / sec).toFixed(1)} MB/s)`);
        }
      } catch (e) {
        fail++;
        console.error(`ERR ${f}: ${e.message}`);
      }
    }
  });
  await Promise.all(workers);
  console.log(`HOAN TAT: ok=${ok}, fail=${fail}, total=${(totalBytes / 1048576).toFixed(1)} MB, time=${((Date.now() - t0) / 1000).toFixed(1)}s`);
})();
