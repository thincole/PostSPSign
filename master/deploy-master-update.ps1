# Deploy updated PhoneSign Master Fleet Manager (toggle ON/OFF per phone + /manage Web UI)
# Works over Wi-Fi (192.168.1.81:5555) OR 5-second USB connection to R5CRC3DKRFD.
param(
  [string]$MasterIp = '192.168.1.81',
  [string]$MasterSerial = 'R5CRC3DKRFD'
)
$ErrorActionPreference = 'Stop'
$spDir = Split-Path -Parent $PSScriptRoot
$masterDir = $PSScriptRoot
$adb = "$spDir\bin\platform-tools\adb.exe"
if (-not (Test-Path $adb)) { $adb = "$spDir\bin\phonesign-adb\psign_adbd.exe" }
$env:ADB_VENDOR_KEYS = "$spDir\bin\phonesign-adb\home\.android\adbkey;$env:USERPROFILE\.android\adbkey"
$pubKey = (Get-Content "$spDir\bin\phonesign-adb\home\.android\adbkey.pub" -Raw).Trim()

# Syntax check before pushing
& node -c "$masterDir\adb-lan.service.js"
& node -c "$masterDir\gateway-master.js"

# Pick target transport (LAN :5555 first, fallback USB)
$target = $null
$t = New-Object Net.Sockets.TcpClient
$iar = $t.BeginConnect($MasterIp, 5555, $null, $null)
$lanOpen = $iar.AsyncWaitHandle.WaitOne(800, $false) -and $t.Connected
$t.Close()
if ($lanOpen) {
  & $adb connect "${MasterIp}:5555" 2>&1 | Out-Null
  $target = "${MasterIp}:5555"
} else {
  $usb = (& $adb devices 2>&1) -join "`n"
  if ($usb -match "$MasterSerial\s+device") {
    $target = $MasterSerial
  }
}

if (-not $target) {
  Write-Host "Chua ket noi duoc toi Master $MasterSerial (LAN ${MasterIp}:5555 dong va chua cam USB)."
  Write-Host "Hay cam cap USB con Master $MasterSerial vao PC 5 giay roi chay lai script nay (sau lan nay se tu mo 5555 qua Wi-Fi vinh vien)."
  exit 1
}

Write-Host "=== Deploying Fleet Manager to Master ($target) ==="
& $adb -s $target push "$masterDir\adb-lan.service.js" /data/local/tmp/adb-lan.service.js
& $adb -s $target push "$masterDir\gateway-master.js" /data/local/tmp/gateway-master.js
& $adb -s $target push "$masterDir\manage-ui.html" /data/local/tmp/manage-ui.html

$updSh = @'
#!/system/bin/sh
set -e
TDIR=/data/data/com.termux
HOME_DIR=$TDIR/files/home
UID_NUM=$(stat -c %u $TDIR)
DEST=$HOME_DIR/phonesign-master

cp /data/local/tmp/adb-lan.service.js "$DEST/adb-lan.service.js"
cp /data/local/tmp/gateway-master.js "$DEST/gateway-master.js"
cp /data/local/tmp/manage-ui.html "$DEST/manage-ui.html"
rm -f /data/local/tmp/adb-lan.service.js /data/local/tmp/gateway-master.js /data/local/tmp/manage-ui.html
chown $UID_NUM:$UID_NUM "$DEST/adb-lan.service.js" "$DEST/gateway-master.js" "$DEST/manage-ui.html"

# Ensure Master adb_keys + boot script always keep :5555 open over Wi-Fi for future updates
mkdir -p /data/misc/adb
grep -qF '__PUBKEY__' /data/misc/adb/adb_keys 2>/dev/null || echo '__PUBKEY__' >> /data/misc/adb/adb_keys
chmod 640 /data/misc/adb/adb_keys
chown system:shell /data/misc/adb/adb_keys 2>/dev/null || true
if [ -f /data/adb/service.d/99-phonesign-master.sh ]; then
  if ! grep -q "stop adbd; start adbd" /data/adb/service.d/99-phonesign-master.sh; then
    sed -i 's/setprop service.adb.tcp.port 5555/setprop service.adb.tcp.port 5555; stop adbd; start adbd/' /data/adb/service.d/99-phonesign-master.sh
  fi
fi

# Restart gateway-master.js cleanly (99-phonesign-master.sh supervisor brings it back within 10s, or restart immediately)
pkill -f "phonesign-master/gateway-master.js" 2>/dev/null || true
echo MASTER_UPDATE_OK
'@
$updSh = $updSh.Replace('__PUBKEY__', $pubKey)
$tmpSh = Join-Path $env:TEMP 'upd_master.sh'
[System.IO.File]::WriteAllText($tmpSh, ($updSh -replace "`r`n", "`n"), [System.Text.UTF8Encoding]::new($false))
& $adb -s $target push $tmpSh /data/local/tmp/upd_master.sh
& $adb -s $target shell "su -c 'sh /data/local/tmp/upd_master.sh && rm -f /data/local/tmp/upd_master.sh'"
Remove-Item -Force $tmpSh -ErrorAction SilentlyContinue

if ($target -eq $MasterSerial) {
  & $adb -s $MasterSerial tcpip 5555
}
# Do NOT run adb kill-server (would drop active user scrcpy sessions on port 5037)

Write-Host "Waiting 12s for supervisor to relaunch gateway-master.js..."
Start-Sleep -Seconds 12
$h = Invoke-WebRequest -Uri "http://${MasterIp}:18080/manage" -UseBasicParsing -TimeoutSec 8
Write-Host "Manage UI http://${MasterIp}:18080/manage -> HTTP $($h.StatusCode) ($($h.Content.Length) bytes)"
$devs = Invoke-RestMethod -Uri "http://${MasterIp}:18080/api/config/adb/devices" -TimeoutSec 12
Write-Host "Devices: $($devs.devices.Count) total, $($devs.selectedSerials.Count) enabled"
Write-Host "DEPLOY_MASTER_UPDATE_DONE"
