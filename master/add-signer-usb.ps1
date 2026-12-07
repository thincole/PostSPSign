# One-shot helper: run after plugging any unconfigured signing phone (e.g. R3CNA09EVKE) into USB for 5s.
# Installs permanent Magisk LAN ADB (tcpip 5555), pushes Master adbkey.pub, and triggers Master sweep.
param(
  [string]$MasterUrl = 'http://192.168.1.81:18080'
)
$ErrorActionPreference = 'Stop'
$spDir = Split-Path -Parent $PSScriptRoot
$adb = "$spDir\bin\phonesign-adb\psign_adbd.exe"
if (-not (Test-Path $adb)) { $adb = "$spDir\bin\platform-tools\adb.exe" }
$pubKeyPath = "$spDir\bin\phonesign-adb\home\.android\adbkey.pub"
if (-not (Test-Path $pubKeyPath)) { throw "Missing $pubKeyPath" }
$pubKey = (Get-Content $pubKeyPath -Raw).Trim()

$lines = (& $adb devices -l 2>&1) | Where-Object { $_ -match '\sdevice(\s|$)' }
if (-not $lines) {
  Write-Host "Khong thay may nao tren USB. Hay cam cap USB va bat USB Debugging roi chay lai."
  exit 1
}

$tmpSh = Join-Path $env:TEMP 'psign_setup_signer.sh'
$sh = @"
#!/system/bin/sh
mkdir -p /data/misc/adb /data/adb/service.d
grep -qF '$pubKey' /data/misc/adb/adb_keys 2>/dev/null || echo '$pubKey' >> /data/misc/adb/adb_keys
chmod 640 /data/misc/adb/adb_keys
chown system:shell /data/misc/adb/adb_keys 2>/dev/null || true
cat > /data/adb/service.d/90-phonesign-lan.sh <<'EOF'
#!/system/bin/sh
(
  while [ "\$(getprop sys.boot_completed)" != "1" ]; do sleep 2; done
  sleep 5
  setprop service.adb.tcp.port 5555
  stop adbd; start adbd
  cmd wifi force-low-latency-mode enabled 2>/dev/null || true
  settings put global stay_on_while_plugged_in 3 2>/dev/null || true
  settings put global wifi_sleep_policy 2 2>/dev/null || true
) >/dev/null 2>&1 &
EOF
chmod 755 /data/adb/service.d/90-phonesign-lan.sh
cmd wifi force-low-latency-mode enabled 2>/dev/null || true
settings put global stay_on_while_plugged_in 3 2>/dev/null || true
settings put global wifi_sleep_policy 2 2>/dev/null || true
echo SIGNER_SETUP_OK
"@
[System.IO.File]::WriteAllText($tmpSh, ($sh -replace "`r`n", "`n"), [System.Text.UTF8Encoding]::new($false))

foreach ($l in $lines) {
  $serial = ($l -split '\s+')[0]
  if ($serial -eq 'R5CRC3DKRFD' -or $serial -match ':5555$') { continue }
  Write-Host "=== Configuring $serial ==="
  & $adb -s $serial push $tmpSh /data/local/tmp/setup-signer.sh
  & $adb -s $serial shell "su -c 'sh /data/local/tmp/setup-signer.sh && rm -f /data/local/tmp/setup-signer.sh'"
  & $adb -s $serial tcpip 5555
  $ip = (& $adb -s $serial shell "ip -4 addr show wlan0 | grep 'inet ' | awk '{print `$2}' | cut -d/ -f1").Trim()
  Write-Host "OK: $serial -> ${ip}:5555 (rut cap USB duoc roi)"
}

try {
  $res = Invoke-RestMethod -Method Post -Uri "$MasterUrl/api/config/adb/sweep" -TimeoutSec 20
  Write-Host "Master sweep result: $($res | ConvertTo-Json -Compress)"
} catch {
  Write-Host "Note: sweep failed ($($_.Exception.Message)), master se tu quet trong chu ky tiep theo."
}
