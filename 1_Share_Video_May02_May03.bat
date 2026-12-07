@echo off
chcp 65001 >nul
setlocal DisableDelayedExpansion
title 1. Share Folder Video LAN (Chay tren May02 va May03)

:: ============================================================
:: CAU HINH MAC DINH (Phai khop voi file 2_KetNoi_Video_May01.bat)
:: ============================================================
set "SMB_USER=lanvideo"
set "SMB_PASS=Video@1234"
set "DEFAULT_SHARE=Video"

:: Tu dong xin quyen Administrator
net session >nul 2>&1
if %errorlevel% neq 0 (
    echo [!] Dang yeu cau quyen Administrator...
    powershell -NoProfile -ExecutionPolicy Bypass -Command "Start-Process -FilePath '%~f0' -Verb RunAs"
    exit /b
)

echo ============================================================
echo   THIET LAP SHARE VIDEO QUA MANG LAN (MAY02 / MAY03)
echo ============================================================
echo.

:: 1. Tao hoac cap nhat tai khoan SMB rieng (an khoi man hinh dang nhap Windows)
echo [1/4] Thiet lap tai khoan ket noi LAN (%SMB_USER%)...
powershell -NoProfile -ExecutionPolicy Bypass -Command ^
  "$u = $env:SMB_USER; $p = ConvertTo-SecureString $env:SMB_PASS -AsPlainText -Force; " ^
  "$existing = Get-LocalUser -Name $u -ErrorAction SilentlyContinue; " ^
  "if ($existing) { Set-LocalUser -Name $u -Password $p -PasswordNeverExpires $true -UserMayNotChangePassword $true; Enable-LocalUser -Name $u -ErrorAction SilentlyContinue } " ^
  "else { New-LocalUser -Name $u -Password $p -FullName 'LAN Video Share' -PasswordNeverExpires -UserMayNotChangePassword | Out-Null }; " ^
  "$regPath = 'HKLM:\SOFTWARE\Microsoft\Windows NT\CurrentVersion\Winlogon\SpecialAccounts\UserList'; " ^
  "if (!(Test-Path $regPath)) { New-Item -Path $regPath -Force | Out-Null }; " ^
  "New-ItemProperty -Path $regPath -Name $u -Value 0 -PropertyType DWORD -Force | Out-Null"
if %errorlevel% neq 0 (
    echo [LOI] Khong tao duoc tai khoan %SMB_USER%. Kiem tra lai quyen Admin.
    pause
    exit /b 1
)
echo       OK - Da san sang tai khoan %SMB_USER% ^(da an khoi man hinh login^).

:: 2. Bat SMB Server, mo Firewall cong 445 trong LAN, tat tu ngat ket noi
echo [2/4] Mo SMB Firewall trong LAN va bat Server service...
sc config LanmanServer start= auto >nul 2>&1
net start LanmanServer >nul 2>&1
net config server /autodisconnect:-1 >nul 2>&1
netsh advfirewall firewall set rule group="File and Printer Sharing" new enable=Yes >nul 2>&1
powershell -NoProfile -ExecutionPolicy Bypass -Command ^
  "Remove-NetFirewallRule -DisplayName 'LAN Video SMB 445' -ErrorAction SilentlyContinue; " ^
  "New-NetFirewallRule -DisplayName 'LAN Video SMB 445' -Direction Inbound -Protocol TCP -LocalPort 445 -RemoteAddress LocalSubnet -Profile Any -Action Allow | Out-Null"
echo       OK - Da mo cong 445 trong mang LAN ^(Private ^& Public^).

:: 3. Tat che do ngu / tat o cung khi cam dien de tranh rot ket noi giua chung
echo [3/4] Tat che do Sleep / Hibernate khi cam dien...
powercfg /change standby-timeout-ac 0 >nul 2>&1
powercfg /change hibernate-timeout-ac 0 >nul 2>&1
powercfg /change disk-timeout-ac 0 >nul 2>&1
echo       OK - May se khong tu ngu khi dang post.

:: 4. Chia se folder video
echo.
echo [4/4] Chia se thu muc chua video:
echo       Meo: Co the keo-tha thu muc vao cua so nay hoac dan duong dan ^(vd: F:\Video AI^).
echo.

:SHARE_LOOP
set "TARGET_DIR="
set "SHARE_NAME="
set /p "TARGET_DIR=Nhap duong dan folder muon share: "
if not defined TARGET_DIR (
    echo [!] Ban chua nhap duong dan. Thu lai.
    goto SHARE_LOOP
)

set /p "SHARE_NAME=Nhap ten Share [Enter de dung mac dinh: %DEFAULT_SHARE%]: "
if not defined SHARE_NAME set "SHARE_NAME=%DEFAULT_SHARE%"

powershell -NoProfile -ExecutionPolicy Bypass -Command ^
  "$rawDir = ($env:TARGET_DIR.Trim().Trim([char]34).Trim()) -replace '/', '\'; " ^
  "if ($rawDir.Length -gt 3) { $rawDir = $rawDir.TrimEnd('\') }; " ^
  "if ($rawDir -match '^[A-Za-z]:$') { $rawDir = $rawDir + '\' }; " ^
  "$share = $env:SHARE_NAME.Trim(); " ^
  "$u = $env:SMB_USER; " ^
  "if (!(Test-Path -LiteralPath $rawDir -PathType Container)) { Write-Host ('[LOI] Folder khong ton tai: ' + $rawDir) -ForegroundColor Red; exit 2 }; " ^
  "Remove-SmbShare -Name $share -Force -ErrorAction SilentlyContinue; " ^
  "New-SmbShare -Name $share -Path $rawDir -FullAccess 'Everyone' -ErrorAction Stop | Out-Null; " ^
  "$icaclsTarget = if ($rawDir.EndsWith('\')) { $rawDir + '.' } else { $rawDir }; " ^
  "& icacls $icaclsTarget /grant ($u + ':(OI)(CI)M') /C /Q | Out-Null; " ^
  "$ips = @(Get-NetIPAddress -AddressFamily IPv4 -ErrorAction SilentlyContinue | Where-Object { $_.IPAddress -notlike '127.*' -and $_.IPAddress -notlike '169.254.*' -and $_.IPAddress -notlike '100.*' -and $_.InterfaceAlias -notmatch 'vEthernet|WSL|Loopback|VirtualBox|VMware|Tailscale' }); " ^
  "if ($ips.Count -eq 0) { $ips = @(Get-NetIPAddress -AddressFamily IPv4 -ErrorAction SilentlyContinue | Where-Object { $_.IPAddress -notlike '127.*' -and $_.IPAddress -notlike '169.254.*' }) }; " ^
  "Write-Host ''; " ^
  "Write-Host '[THANH CONG] Da share thanh cong!' -ForegroundColor Green; " ^
  "Write-Host ('  Folder goc : ' + $rawDir); " ^
  "Write-Host ('  Ten Share  : ' + $share); " ^
  "Write-Host ('  Quyen      : Doc / Ghi / Xoa (ho tro tu xoa sau khi post)'); " ^
  "Write-Host '  IP LAN may nay:'; " ^
  "foreach ($item in $ips) { Write-Host ('    -> ' + $item.IPAddress + '  [' + $item.InterfaceAlias + ']   (Duong dan: \\' + $item.IPAddress + '\' + $share + ')') -ForegroundColor Cyan }"

if %errorlevel% equ 2 (
    echo.
    goto SHARE_LOOP
)
if %errorlevel% neq 0 (
    echo [LOI] Co loi khi tao SMB Share. Kiem tra lai ten share hoac duong dan.
    echo.
    goto SHARE_LOOP
)

echo.
set "MORE="
set /p "MORE=Co muon share them folder khac tren may nay khong? (y/n) [n]: "
if /i "%MORE%"=="y" (
    echo.
    goto SHARE_LOOP
)

echo.
echo ============================================================
echo   XONG! Ghi lai IP LAN o tren de nhap vao file
echo   2_KetNoi_Video_May01.bat tren May01.
echo ============================================================
echo.
pause
