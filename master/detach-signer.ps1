# Cleanly detach a signing phone from Samsung PhoneSign Master over Wi-Fi LAN
# Closes ADB tcpip :5555, disables boot auto-enable (90-phonesign-lan.sh), stops Shopee,
# and rebalances Master sticky routing onto remaining phones in the same model group.
param(
  [Parameter(Mandatory = $true)]
  [string]$Serial,
  [string]$MasterUrl = 'http://192.168.1.81:18080'
)
$ErrorActionPreference = 'Continue'
$spDir = Split-Path -Parent $PSScriptRoot
$adb = "$spDir\bin\platform-tools\adb.exe"
if (-not (Test-Path $adb)) { $adb = "$spDir\bin\phonesign-adb\psign_adbd.exe" }
$env:ADB_VENDOR_KEYS = "$spDir\bin\phonesign-adb\home\.android\adbkey"

$devs = (Invoke-RestMethod -Uri "$MasterUrl/api/config/adb/devices" -TimeoutSec 12).devices
$target = $devs | Where-Object { $_.serial -eq $Serial } | Select-Object -First 1
if (-not $target -or -not $target.ip) {
  Write-Host "Khong tim thay $Serial tren Master ($MasterUrl)."
  exit 1
}

$ip = $target.ip
Write-Host "=== Detaching $Serial ($ip) from PhoneSign ==="
& $adb connect "${ip}:5555" 2>&1 | Out-Null

# Disable boot script, close Shopee, and shut down ADB TCP :5555
& $adb -s "${ip}:5555" shell "su -c 'if [ -f /data/adb/service.d/90-phonesign-lan.sh ]; then mv /data/adb/service.d/90-phonesign-lan.sh /data/adb/service.d/90-phonesign-lan.sh.disabled; fi; am force-stop com.shopee.vn; setprop service.adb.tcp.port -1; (sleep 1; stop adbd; start adbd) >/dev/null 2>&1 </dev/null &'" 2>&1 | Out-Null
Start-Sleep -Seconds 3
& $adb kill-server 2>&1 | Out-Null

Write-Host "Waiting 12s for Master to mark $Serial offline, then rebalancing sticky users..."
Start-Sleep -Seconds 12
try {
  $rb = Invoke-RestMethod -Method Post -Uri "$MasterUrl/api/rebalance_sticky" -ContentType 'application/json' -Body '{"force":true}' -TimeoutSec 15
  Write-Host "Rebalance OK: $($rb | ConvertTo-Json -Compress)"
} catch {
  Write-Host "Note: rebalance error ($($_.Exception.Message))"
}
Write-Host "DONE: $Serial da ngat khoi PhoneSign. Khi nao muon nap lai: cam USB 5s chay master\add-signer-usb.ps1"
