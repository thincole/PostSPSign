#!/usr/bin/env node
'use strict';

/**
 * Daily automated backup for PhoneSign Master (192.168.1.81) -> Local PC (D:\Backups\PhoneMaster)
 *
 * Features:
 * - Uses isolated ADB server port (-P 5041) so active scrcpy / port 5037 / 5049 sessions are untouched.
 * - Zero temporary dump files on phone flash: streams PostgreSQL 18.7 pg_dump (-Fc) & tar.gz
 *   directly over binary-clean `adb exec-out` to PC disk.
 * - Dynamically discovers all non-template PostgreSQL databases (shopee_db, museai_hub, autoreels_db, ...).
 * - Runs remote pg_dump / tar under `nice -n 15` so live signing/API traffic is not impacted.
 * - Verifies every dump (PGDMP magic header, zero remote stderr, non-zero size) and tests
 *   master-configs.tar.gz with `tar -tzf`, plus writes SHA-256 manifest.json.
 * - Atomic snapshot swap + 7-day rolling retention (only prunes old backups after today succeeds).
 */

const { execFile, spawn } = require('child_process');
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');

// Parse CLI flags: --dest=... --ip=... --keep=7 --skip-shopee
const args = process.argv.slice(2);
function getArg(name, fallback) {
  const prefix = `--${name}=`;
  const hit = args.find((a) => a.startsWith(prefix));
  return hit ? hit.slice(prefix.length) : fallback;
}

const MASTER_IP = getArg('ip', process.env.MASTER_IP || '192.168.1.81');
const MASTER_PORT = 5555;
const ADB_SERVER_PORT = getArg('adb-port', '5041');
const BACKUP_ROOT = getArg('dest', process.env.MASTER_BACKUP_DIR || 'D:\\Backups\\PhoneMaster');
const KEEP_DAYS = Math.max(1, parseInt(getArg('keep', process.env.MASTER_BACKUP_KEEP_DAYS || '7'), 10) || 7);
const ZLIB_LEVEL = Math.min(9, Math.max(1, parseInt(getArg('zlevel', '3'), 10) || 3));
const SKIP_SHOPEE = args.includes('--skip-shopee');

const SP_DIR = path.resolve(__dirname, '..');
const ADB_BIN = fs.existsSync(path.join(SP_DIR, 'bin', 'platform-tools', 'adb.exe'))
  ? path.join(SP_DIR, 'bin', 'platform-tools', 'adb.exe')
  : path.join(SP_DIR, 'bin', 'phonesign-adb', 'psign_adbd.exe');

const ADB_ENV = {
  ...process.env,
  ADB_VENDOR_KEYS: [
    path.join(SP_DIR, 'bin', 'phonesign-adb', 'home', '.android', 'adbkey'),
    path.join(process.env.USERPROFILE || '', '.android', 'adbkey'),
  ].join(';'),
};

const TARGET = `${MASTER_IP}:${MASTER_PORT}`;
const REMOTE_ERR_FILE = '/data/local/tmp/psign_master_bk.err';
const REMOTE_RC_FILE = '/data/local/tmp/psign_master_bk.rc';
const LOG_FILE = path.join(BACKUP_ROOT, 'backup.log');

function nowLocalStamp() {
  const d = new Date();
  const pad = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
}

function todayFolderName() {
  const d = new Date();
  const pad = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

function fmtBytes(n) {
  if (n >= 1024 ** 3) return `${(n / 1024 ** 3).toFixed(2)} GB`;
  if (n >= 1024 ** 2) return `${(n / 1024 ** 2).toFixed(2)} MB`;
  if (n >= 1024) return `${(n / 1024).toFixed(1)} KB`;
  return `${n} B`;
}

function log(msg) {
  const line = `[${nowLocalStamp()}] ${msg}`;
  console.log(line);
  try {
    fs.mkdirSync(BACKUP_ROOT, { recursive: true });
    fs.appendFileSync(LOG_FILE, line + '\n', 'utf8');
  } catch (_) {}
}

function runAdb(adbArgs, timeout = 20000) {
  return new Promise((resolve, reject) => {
    execFile(ADB_BIN, ['-P', String(ADB_SERVER_PORT), ...adbArgs], { env: ADB_ENV, timeout, maxBuffer: 10 * 1024 * 1024 }, (err, stdout, stderr) => {
      const out = ((stdout || '') + '\n' + (stderr || '')).trim();
      if (err) {
        const e = new Error(out || err.message);
        e.code = err.code;
        return reject(e);
      }
      resolve(out);
    });
  });
}

function runShell(remoteCmd, timeout = 20000) {
  return runAdb(['-s', TARGET, 'shell', remoteCmd], timeout);
}

/**
 * Stream binary stdout of `adb exec-out <remoteCmd>` directly to localFile while computing SHA-256.
 */
function streamExecOutToFile(remoteCmd, localFile, timeoutMs = 45 * 60 * 1000) {
  return new Promise((resolve, reject) => {
    const t0 = Date.now();
    const hash = crypto.createHash('sha256');
    let bytes = 0;
    let firstBytes = Buffer.alloc(0);
    let localStderr = '';
    let settled = false;

    const ws = fs.createWriteStream(localFile);
    const cp = spawn(ADB_BIN, ['-P', String(ADB_SERVER_PORT), '-s', TARGET, 'exec-out', remoteCmd], { env: ADB_ENV });

    const timer = setTimeout(() => {
      if (!settled) {
        settled = true;
        try { cp.kill('SIGKILL'); } catch (_) {}
        ws.destroy();
        reject(new Error(`Stream timeout after ${Math.round(timeoutMs / 1000)}s`));
      }
    }, timeoutMs);

    cp.stdout.on('data', (chunk) => {
      bytes += chunk.length;
      hash.update(chunk);
      if (firstBytes.length < 16) {
        firstBytes = Buffer.concat([firstBytes, chunk.subarray(0, 16 - firstBytes.length)]);
      }
    });
    cp.stdout.pipe(ws);

    cp.stderr.on('data', (d) => {
      localStderr += d.toString('utf8');
    });

    const fail = (err) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      try { ws.destroy(); } catch (_) {}
      reject(err);
    };

    cp.on('error', fail);
    ws.on('error', fail);

    let exitCode = null;
    let cpClosed = false;
    let wsFinished = false;

    const tryFinish = () => {
      if (settled || !cpClosed || !wsFinished) return;
      settled = true;
      clearTimeout(timer);
      if (exitCode !== 0) {
        return reject(new Error(`adb exec-out exited with code ${exitCode}: ${localStderr.trim()}`));
      }
      resolve({
        bytes,
        ms: Date.now() - t0,
        sha256: hash.digest('hex'),
        magic: firstBytes,
        localStderr: localStderr.trim(),
      });
    };

    cp.on('close', (code) => {
      exitCode = code;
      cpClosed = true;
      tryFinish();
    });

    ws.on('finish', () => {
      wsFinished = true;
      tryFinish();
    });
  });
}

async function readAndClearRemoteStatus() {
  try {
    const out = await runShell(
      `echo "RC=$(cat ${REMOTE_RC_FILE} 2>/dev/null)"; cat ${REMOTE_ERR_FILE} 2>/dev/null; rm -f ${REMOTE_ERR_FILE} ${REMOTE_RC_FILE}`,
      8000
    );
    const lines = out.split(/\r?\n/);
    const rcLine = lines.find((l) => l.startsWith('RC='));
    const rc = rcLine ? parseInt(rcLine.slice(3).trim(), 10) : -1;
    const err = lines.filter((l) => l !== rcLine).join('\n').trim();
    return { rc, err };
  } catch (e) {
    return { rc: -1, err: e.message };
  }
}

function testTarGz(filePath) {
  return new Promise((resolve, reject) => {
    execFile('tar.exe', ['-tzf', filePath], { timeout: 60000, maxBuffer: 20 * 1024 * 1024 }, (err, stdout, stderr) => {
      if (err) return reject(new Error(`tar verify failed: ${(stderr || err.message).trim()}`));
      const count = stdout.split(/\r?\n/).filter(Boolean).length;
      resolve(count);
    });
  });
}

function writeRestoreGuide() {
  const guidePath = path.join(BACKUP_ROOT, 'RESTORE_GUIDE.txt');
  const content = [
    '=== HUONG DAN KHOI PHUC MAY PHONESIGN MASTER (192.168.1.81) ===',
    '',
    'Cau truc moi thu muc backup (VD: D:\\Backups\\PhoneMaster\\2026-12-11\\):',
    '  - master-configs.tar.gz : Code & config (phonesign-master, shopee-db-server,',
    '                            autoreels-master, museai-hub, cf_tunnel_token.txt,',
    '                            .android/adbkey, pg_hba.conf, postgresql.conf,',
    '                            /data/adb/service.d/99-phonesign-master.sh, adb_keys)',
    '  - pg_globals.sql        : Danh sach user/role/mat khau PostgreSQL',
    '  - <db>.dump             : Ban dump chuan PostgreSQL 18.7 custom format (-Fc)',
    '                            (shopee_db.dump, museai_hub.dump, autoreels_db.dump)',
    '  - manifest.json         : Danh sach file, dung luong va SHA-256 de doi chieu',
    '',
    '1) Khoi phuc code, config & boot script len may Master moi (da cai Termux + Magisk):',
    '   adb -s <IP>:5555 push master-configs.tar.gz /data/local/tmp/',
    '   adb -s <IP>:5555 shell "su -c \'tar -xzf /data/local/tmp/master-configs.tar.gz -C / && rm -f /data/local/tmp/master-configs.tar.gz\'"',
    '   (Cap nhat lai quyen so huu UID Termux cho /data/data/com.termux/files/home)',
    '',
    '2) Khoi phuc PostgreSQL 18.7 (chay trong Termux sau khi initdb + start postgres):',
    '   psql -h 127.0.0.1 -p 5432 -U postgres -f pg_globals.sql',
    '   createdb -h 127.0.0.1 -p 5432 -U postgres autoreels_db',
    '   pg_restore -h 127.0.0.1 -p 5432 -U postgres -d autoreels_db --no-owner autoreels_db.dump',
    '   createdb -h 127.0.0.1 -p 5432 -U postgres museai_hub',
    '   pg_restore -h 127.0.0.1 -p 5432 -U postgres -d museai_hub --no-owner museai_hub.dump',
    '   createdb -h 127.0.0.1 -p 5432 -U postgres shopee_db',
    '   pg_restore -h 127.0.0.1 -p 5432 -U postgres -d shopee_db --no-owner -j 4 shopee_db.dump',
    '',
    '3) Chay backup thu cong bat cu luc nao:',
    '   Click dup: e:\\Tool-Upload-Local-VideoShopee-MLS-V13.3 - SPsign\\master\\run-backup-master.bat',
    '',
  ].join('\r\n');
  fs.writeFileSync(guidePath, content, 'utf8');
}

function pruneOldSnapshots(todayDirName) {
  const entries = fs
    .readdirSync(BACKUP_ROOT, { withFileTypes: true })
    .filter((d) => d.isDirectory() && /^\d{4}-\d{2}-\d{2}$/.test(d.name))
    .map((d) => d.name)
    .sort()
    .reverse(); // newest first

  const removed = [];
  for (let i = KEEP_DAYS; i < entries.length; i++) {
    const name = entries[i];
    if (name === todayDirName) continue;
    const full = path.join(BACKUP_ROOT, name);
    fs.rmSync(full, { recursive: true, force: true });
    removed.push(name);
  }
  return { kept: entries.slice(0, KEEP_DAYS), removed };
}

async function main() {
  const startAll = Date.now();
  fs.mkdirSync(BACKUP_ROOT, { recursive: true });
  writeRestoreGuide();

  const dayName = todayFolderName();
  const finalDir = path.join(BACKUP_ROOT, dayName);
  const tmpDir = path.join(BACKUP_ROOT, `${dayName}.in-progress-${process.pid}`);
  fs.mkdirSync(tmpDir, { recursive: true });

  log(`=== START MASTER BACKUP (${MASTER_IP} -> ${finalDir}, keep=${KEEP_DAYS}d, z=${ZLIB_LEVEL}) ===`);

  const manifest = {
    date: dayName,
    startedAt: new Date().toISOString(),
    masterIp: MASTER_IP,
    zlibLevel: ZLIB_LEVEL,
    files: [],
  };

  try {
    // 1. Start isolated ADB server & connect Master (up to 3 attempts)
    await runAdb(['start-server'], 10000);
    let connected = false;
    for (let attempt = 1; attempt <= 3; attempt++) {
      try {
        const out = await runAdb(['connect', TARGET], 8000);
        if (/connected to|already connected/i.test(out)) {
          const check = await runShell('echo ADB_OK', 6000);
          if (check.includes('ADB_OK')) {
            connected = true;
            break;
          }
        }
      } catch (e) {
        log(`ADB connect attempt ${attempt}/3 failed: ${e.message}`);
      }
      await runAdb(['disconnect', TARGET], 3000).catch(() => {});
      await new Promise((r) => setTimeout(r, 2000));
    }
    if (!connected) {
      throw new Error(`Khong ket noi duoc toi Master ADB ${TARGET} sau 3 lan thu.`);
    }

    // 2. Read PostgreSQL password dynamically & list non-template databases (smallest first)
    const metaRaw = await runShell(
      `su -c '
        export LD_LIBRARY_PATH=/data/data/com.termux/files/usr/lib
        export PATH=/data/data/com.termux/files/usr/bin:$PATH
        PW=$(grep -m1 "^DB_PASSWORD=" /data/data/com.termux/files/home/shopee-db-server/.env 2>/dev/null | cut -d= -f2- | tr -d "\\r\\n")
        [ -z "$PW" ] && PW=postgres123
        export PGPASSWORD="$PW"
        echo "PGVER=$(pg_dump --version 2>/dev/null)"
        psql -h 127.0.0.1 -p 5432 -U postgres -d postgres -t -A -F "|" -c "SELECT datname, pg_database_size(datname) FROM pg_database WHERE NOT datistemplate ORDER BY pg_database_size(datname) ASC;"
      '`,
      15000
    );

    const lines = metaRaw.split(/\r?\n/).map((s) => s.trim()).filter(Boolean);
    const pgVerLine = lines.find((l) => l.startsWith('PGVER='));
    manifest.pgVersion = pgVerLine ? pgVerLine.slice(6) : 'unknown';

    const dbs = lines
      .filter((l) => l.includes('|') && !l.startsWith('PGVER='))
      .map((l) => {
        const [name, sizeStr] = l.split('|');
        return { name: name.trim(), rawBytes: parseInt(sizeStr, 10) || 0 };
      })
      .filter((d) => /^[a-zA-Z0-9_]+$/.test(d.name) && d.name !== 'postgres');

    if (dbs.length === 0) {
      throw new Error(`Khong doc duoc danh sach database tu PostgreSQL Master! Output: ${metaRaw.slice(0, 200)}`);
    }
    log(`Master ${manifest.pgVersion} | DBs: ${dbs.map((d) => `${d.name}(${fmtBytes(d.rawBytes)})`).join(', ')}`);

    // 3. Stream master-configs.tar.gz (all code, .env, tokens, ADB keys, pg configs, Magisk boot script)
    // NOTE: Trailing `| cat` prevents Magisk `su` from allocating a PTY (which would corrupt binary with \r\n).
    const cfgTarPath = path.join(tmpDir, 'master-configs.tar.gz');
    const tarCmd =
      `su -c 'rm -f ${REMOTE_ERR_FILE} ${REMOTE_RC_FILE}; ` +
      `export PATH=/data/data/com.termux/files/usr/bin:$PATH; ` +
      `export LD_LIBRARY_PATH=/data/data/com.termux/files/usr/lib; ` +
      `H=data/data/com.termux/files/home; ` +
      `ITEMS=""; ` +
      `for p in "$H/phonesign-master" "$H/shopee-db-server" "$H/autoreels-master" "$H/museai-hub" "$H/museai-hub-2" "$H/museai-hub-3" "$H/post-master" "$H/cf_tunnel_token.txt" "$H/.android" "$H/backups" "$H/pgdata/postgresql.conf" "$H/pgdata/pg_hba.conf" "data/adb/service.d" "data/misc/adb/adb_keys"; do ` +
      `  [ -e "/$p" ] && ITEMS="$ITEMS $p"; ` +
      `done; ` +
      `nice -n 15 tar -C / --exclude="*.log" --exclude="*.tmp" -czf - $ITEMS 2>${REMOTE_ERR_FILE}; echo $? > ${REMOTE_RC_FILE}' | cat`;

    const tarRes = await streamExecOutToFile(tarCmd, cfgTarPath, 5 * 60 * 1000);
    const tarSt = await readAndClearRemoteStatus();
    if (tarSt.err && !/Removing leading/i.test(tarSt.err)) {
      log(`WARN tar stderr: ${tarSt.err}`);
    }
    if (tarSt.rc !== 0 && tarSt.rc !== 1) {
      throw new Error(`tar exited with rc=${tarSt.rc}. Remote err: ${tarSt.err}`);
    }
    if (tarRes.bytes < 1024) {
      throw new Error(`master-configs.tar.gz qua nho (${tarRes.bytes} bytes). Remote err: ${tarSt.err}`);
    }
    const tarEntries = await testTarGz(cfgTarPath);
    log(`OK master-configs.tar.gz | ${fmtBytes(tarRes.bytes)} | ${tarEntries} entries | ${(tarRes.ms / 1000).toFixed(1)}s`);
    manifest.files.push({
      name: 'master-configs.tar.gz',
      bytes: tarRes.bytes,
      entries: tarEntries,
      ms: tarRes.ms,
      sha256: tarRes.sha256,
    });

    // 4. Stream PostgreSQL globals (roles / passwords / grants)
    const globalsPath = path.join(tmpDir, 'pg_globals.sql');
    const globalsCmd =
      `su -c 'rm -f ${REMOTE_ERR_FILE} ${REMOTE_RC_FILE}; ` +
      `export LD_LIBRARY_PATH=/data/data/com.termux/files/usr/lib; ` +
      `export PATH=/data/data/com.termux/files/usr/bin:$PATH; ` +
      `PW=$(grep -m1 "^DB_PASSWORD=" /data/data/com.termux/files/home/shopee-db-server/.env 2>/dev/null | cut -d= -f2- | tr -d "\\r\\n"); ` +
      `[ -z "$PW" ] && PW=postgres123; export PGPASSWORD="$PW"; ` +
      `nice -n 15 pg_dumpall -h 127.0.0.1 -p 5432 -U postgres --globals-only 2>${REMOTE_ERR_FILE}; echo $? > ${REMOTE_RC_FILE}' | cat`;

    const glRes = await streamExecOutToFile(globalsCmd, globalsPath, 60 * 1000);
    const glSt = await readAndClearRemoteStatus();
    if (glSt.rc !== 0 || glSt.err) throw new Error(`pg_dumpall globals error (rc=${glSt.rc}): ${glSt.err}`);
    const glText = fs.readFileSync(globalsPath, 'utf8');
    if (glRes.bytes < 50 || !/ROLE/i.test(glText)) {
      throw new Error(`pg_globals.sql khong hop le (${glRes.bytes} bytes)`);
    }
    log(`OK pg_globals.sql | ${fmtBytes(glRes.bytes)} | ${(glRes.ms / 1000).toFixed(1)}s`);
    manifest.files.push({ name: 'pg_globals.sql', bytes: glRes.bytes, ms: glRes.ms, sha256: glRes.sha256 });

    // 5. Stream each PostgreSQL database via pg_dump -Fc -Z <level>
    for (const db of dbs) {
      if (SKIP_SHOPEE && db.name === 'shopee_db') {
        log(`SKIP ${db.name} (--skip-shopee)`);
        continue;
      }
      const dumpName = `${db.name}.dump`;
      const dumpPath = path.join(tmpDir, dumpName);
      log(`Streaming ${db.name} (raw ${fmtBytes(db.rawBytes)})...`);

      const dumpCmd =
        `su -c 'rm -f ${REMOTE_ERR_FILE} ${REMOTE_RC_FILE}; ` +
        `export LD_LIBRARY_PATH=/data/data/com.termux/files/usr/lib; ` +
        `export PATH=/data/data/com.termux/files/usr/bin:$PATH; ` +
        `PW=$(grep -m1 "^DB_PASSWORD=" /data/data/com.termux/files/home/shopee-db-server/.env 2>/dev/null | cut -d= -f2- | tr -d "\\r\\n"); ` +
        `[ -z "$PW" ] && PW=postgres123; export PGPASSWORD="$PW"; ` +
        `nice -n 15 pg_dump -h 127.0.0.1 -p 5432 -U postgres -Fc -Z ${ZLIB_LEVEL} ${db.name} 2>${REMOTE_ERR_FILE}; echo $? > ${REMOTE_RC_FILE}' | cat`;

      const res = await streamExecOutToFile(dumpCmd, dumpPath, 60 * 60 * 1000);
      const dSt = await readAndClearRemoteStatus();
      const magicStr = res.magic.subarray(0, 5).toString('ascii');

      if (dSt.rc !== 0 || dSt.err) {
        throw new Error(`pg_dump ${db.name} failed (rc=${dSt.rc}): ${dSt.err}`);
      }
      if (magicStr !== 'PGDMP' || res.bytes < 1024) {
        throw new Error(`pg_dump ${db.name} verify failed: magic=${JSON.stringify(magicStr)} bytes=${res.bytes}`);
      }

      const mbps = res.ms > 0 ? ((res.bytes / 1024 / 1024) / (res.ms / 1000)).toFixed(1) : '?';
      log(`OK ${dumpName} | ${fmtBytes(res.bytes)} (raw ${fmtBytes(db.rawBytes)}) | ${(res.ms / 1000).toFixed(1)}s (${mbps} MB/s) | magic=PGDMP`);
      manifest.files.push({
        name: dumpName,
        db: db.name,
        rawBytes: db.rawBytes,
        bytes: res.bytes,
        ms: res.ms,
        sha256: res.sha256,
      });
    }

    // 6. Write manifest & atomically commit snapshot folder
    manifest.finishedAt = new Date().toISOString();
    manifest.totalBytes = manifest.files.reduce((a, f) => a + f.bytes, 0);
    manifest.totalSeconds = Number(((Date.now() - startAll) / 1000).toFixed(1));
    fs.writeFileSync(path.join(tmpDir, 'manifest.json'), JSON.stringify(manifest, null, 2), 'utf8');

    // If re-running on the same date, replace today's folder safely
    const prevSameDay = path.join(BACKUP_ROOT, `${dayName}.prev-${process.pid}`);
    if (fs.existsSync(finalDir)) {
      fs.renameSync(finalDir, prevSameDay);
    }
    fs.renameSync(tmpDir, finalDir);
    if (fs.existsSync(prevSameDay)) {
      fs.rmSync(prevSameDay, { recursive: true, force: true });
    }

    // 7. Rolling retention cleanup (only after verified commit!)
    const retention = pruneOldSnapshots(dayName);
    log(
      `=== BACKUP DONE: ${finalDir} | total=${fmtBytes(manifest.totalBytes)} in ${manifest.totalSeconds}s | kept=${retention.kept.length}/${KEEP_DAYS}${retention.removed.length ? ' removed=' + retention.removed.join(',') : ''} ===`
    );
  } catch (err) {
    log(`!!! BACKUP FAILED: ${err.message}`);
    try { fs.rmSync(tmpDir, { recursive: true, force: true }); } catch (_) {}
    process.exitCode = 1;
  } finally {
    await runAdb(['kill-server'], 4000).catch(() => {});
  }
}

main();
