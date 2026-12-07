@echo off
chcp 65001 >nul
setlocal DisableDelayedExpansion
title 2. Ket Noi O Video May02 va May03 (Chay tren May01)
cd /d "%~dp0"

:: ============================================================
:: CAU HINH (Phai khop voi file 1_Share_Video_May02_May03.bat)
:: Co the de trong Ten Share -> script se tu do tim share tren may do
:: ============================================================
set "SMB_USER=lanvideo"
set "SMB_PASS=Video@1234"

set "DRIVE_MAY02=Y:"
set "SHARE_MAY02="
set "IP_MAY02="

set "DRIVE_MAY03=Z:"
set "SHARE_MAY03="
set "IP_MAY03="

set "CFG_FILE=%~dp0lan_video_config.ini"

:: Chi canh bao Admin neu UAC dang bat (EnableLUA=1) va chua bat EnableLinkedConnections
net session >nul 2>&1
if %errorlevel% equ 0 (
    powershell -NoProfile -ExecutionPolicy Bypass -Command ^
      "$p = Get-ItemProperty 'HKLM:\SOFTWARE\Microsoft\Windows\CurrentVersion\Policies\System' -ErrorAction SilentlyContinue; " ^
      "if ($p.EnableLUA -eq 1 -and $p.EnableLinkedConnections -ne 1) { exit 9 } else { exit 0 }"
    if errorlevel 9 (
        echo [CANH BAO] Ban dang chay bang quyen Administrator khi UAC dang bat.
        echo            O mang map trong Admin co the khong hien trong tool/Explorer thuong.
        echo            Khuyen nghi: Dong cua so nay va double-click chay binh thuong.
        echo.
    )
)

:: Nap cau hinh da luu
if exist "%CFG_FILE%" (
    for /f "usebackq tokens=1,* delims==" %%A in ("%CFG_FILE%") do (
        if /i "%%A"=="IP_MAY02" if not defined IP_MAY02 set "IP_MAY02=%%B"
        if /i "%%A"=="SHARE_MAY02" if not defined SHARE_MAY02 set "SHARE_MAY02=%%B"
        if /i "%%A"=="IP_MAY03" if not defined IP_MAY03 set "IP_MAY03=%%B"
        if /i "%%A"=="SHARE_MAY03" if not defined SHARE_MAY03 set "SHARE_MAY03=%%B"
    )
)

echo ============================================================
echo   KET NOI FOLDER VIDEO TU MAY02 ^& MAY03 VAO MAY01
echo ============================================================
echo.

if not defined IP_MAY02 if not defined IP_MAY03 goto ASK_CONFIG

if defined IP_MAY02 echo   Da luu May02 : \\%IP_MAY02%\%SHARE_MAY02%  -^>  %DRIVE_MAY02%
if defined IP_MAY03 echo   Da luu May03 : \\%IP_MAY03%\%SHARE_MAY03%  -^>  %DRIVE_MAY03%
echo.
set "EDIT_CFG="
set /p "EDIT_CFG=Nhan Enter de ket noi luon, hoac go 's' roi Enter de sua IP/Share: "
if /i "%EDIT_CFG%"=="s" goto ASK_CONFIG
goto DO_CONNECT

:ASK_CONFIG
echo.
echo --- Cau hinh May02 ^(bo trong IP neu chua dung, go '-' de xoa IP cu^) ---
set "NEW_IP="
set /p "NEW_IP=IP LAN May02 [%IP_MAY02%]: "
if "%NEW_IP%"=="-" set "IP_MAY02="
if not "%NEW_IP%"=="" if not "%NEW_IP%"=="-" set "IP_MAY02=%NEW_IP%"
if not defined IP_MAY02 goto ASK_MAY03
set "NEW_SH="
set /p "NEW_SH=Ten Share May02 [%SHARE_MAY02%] (de trong = tu dong tim): "
if "%NEW_SH%"=="-" set "SHARE_MAY02="
if not "%NEW_SH%"=="" if not "%NEW_SH%"=="-" set "SHARE_MAY02=%NEW_SH%"

:ASK_MAY03
echo.
echo --- Cau hinh May03 ^(bo trong IP neu chua dung, go '-' de xoa IP cu^) ---
set "NEW_IP="
set /p "NEW_IP=IP LAN May03 [%IP_MAY03%]: "
if "%NEW_IP%"=="-" set "IP_MAY03="
if not "%NEW_IP%"=="" if not "%NEW_IP%"=="-" set "IP_MAY03=%NEW_IP%"
if not defined IP_MAY03 goto DO_CONNECT
set "NEW_SH="
set /p "NEW_SH=Ten Share May03 [%SHARE_MAY03%] (de trong = tu dong tim): "
if "%NEW_SH%"=="-" set "SHARE_MAY03="
if not "%NEW_SH%"=="" if not "%NEW_SH%"=="-" set "SHARE_MAY03=%NEW_SH%"

:DO_CONNECT
set "OK_MAY02=0"
set "OK_MAY03=0"
echo.
if defined IP_MAY02 (
    call :MOUNT_ONE "May02" "%IP_MAY02%" "%SHARE_MAY02%" "%DRIVE_MAY02%" "SHARE_MAY02" "OK_MAY02"
)
if defined IP_MAY03 (
    call :MOUNT_ONE "May03" "%IP_MAY03%" "%SHARE_MAY03%" "%DRIVE_MAY03%" "SHARE_MAY03" "OK_MAY03"
)

:: Luu lai cau hinh (kem ten share da tu dong tim duoc)
(
    echo IP_MAY02=%IP_MAY02%
    echo SHARE_MAY02=%SHARE_MAY02%
    echo IP_MAY03=%IP_MAY03%
    echo SHARE_MAY03=%SHARE_MAY03%
) > "%CFG_FILE%"

if not defined IP_MAY02 if not defined IP_MAY03 (
    echo [!] Chua nhap IP nao ca.
)

echo.
echo ============================================================
if "%OK_MAY02%"=="1" echo   [OK] May02 san sang: dien %DRIVE_MAY02%\TenFolderCon vao tool ^(vd: %DRIVE_MAY02%\VN^)
if "%OK_MAY03%"=="1" echo   [OK] May03 san sang: dien %DRIVE_MAY03%\TenFolderCon vao tool ^(vd: %DRIVE_MAY03%\VN^)
if "%OK_MAY02%"=="0" if "%OK_MAY03%"=="0" echo   [LOI] Chua ket noi duoc may nao. Kiem tra lai loi o tren.
echo ============================================================
echo.
pause
exit /b 0

:MOUNT_ONE
set "M_NAME=%~1"
set "M_IP=%~2"
set "M_SHARE=%~3"
set "M_DRIVE=%~4"
set "M_SHARE_VAR=%~5"
set "M_OK_VAR=%~6"

echo ------------------------------------------------------------
echo [%M_NAME%] Kiem tra ket noi toi %M_IP% ...

:: 1. Kiem tra cong SMB 445 truc tiep (khong dung ping vi Firewall Windows hay chan ICMP)
powershell -NoProfile -ExecutionPolicy Bypass -Command ^
  "$t = New-Object System.Net.Sockets.TcpClient; " ^
  "$ar = $t.BeginConnect($env:M_IP, 445, $null, $null); " ^
  "$ok = $ar.AsyncWaitHandle.WaitOne(2500, $false); " ^
  "if ($ok -and $t.Connected) { try { $t.EndConnect($ar) } catch {}; $t.Close(); exit 0 } else { try { $t.Close() } catch {}; exit 1 }"
if %errorlevel% neq 0 (
    echo [LOI] Khong ket noi duoc cong SMB 445 toi %M_IP%.
    echo       Kiem tra day mang, IP, va da chay file 1_Share_Video_May02_May03.bat tren %M_NAME% chua.
    exit /b 1
)

:: 2. Xoa ket noi cu / phien SMB trung lap (tranh loi 1219)
net use %M_DRIVE% /delete /y >nul 2>&1
if defined M_SHARE net use "\\%M_IP%\%M_SHARE%" /delete /y >nul 2>&1
net use "\\%M_IP%\IPC$" /delete /y >nul 2>&1

:: 3. Luu mat khau vao Windows Credential Manager
cmdkey /delete:%M_IP% >nul 2>&1
cmdkey /add:%M_IP% /user:"%M_IP%\%SMB_USER%" /pass:"%SMB_PASS%" >nul 2>&1

:: 4. Ket noi IPC$ truoc de xac thuc & lay danh sach share that
net use "\\%M_IP%\IPC$" "%SMB_PASS%" /user:"%M_IP%\%SMB_USER%" >nul 2>&1
if %errorlevel% neq 0 (
    echo [LOI] Khong dang nhap SMB duoc vao %M_IP% bang tai khoan %SMB_USER%.
    echo       Kiem tra da chay file 1_Share_Video_May02_May03.bat tren %M_NAME% chua.
    exit /b 1
)

:: Lay danh sach Disk share dang mo tren may dich (ghi ra file tam de tranh loi escape ky tu trong cmd)
set "SHARES_TMP=%TEMP%\lan_shares_%RANDOM%.tmp"
powershell -NoProfile -ExecutionPolicy Bypass -Command ^
  "$lines = net view ('\\' + $env:M_IP) 2>$null; " ^
  "$out = @(); " ^
  "foreach ($l in $lines) { if ($l -match '^(.+?)\s+Disk(\s|$)') { $n = $Matches[1].Trim(); if ($n -and $n -notmatch '\$$') { $out += $n } } }; " ^
  "[System.IO.File]::WriteAllLines($env:SHARES_TMP, [string[]]$out, (New-Object System.Text.UTF8Encoding($false)))"

set "DETECTED_SHARES="
set "FIRST_SHARE="
set "SHARE_COUNT=0"
set "SHARE_MATCH=0"
if exist "%SHARES_TMP%" (
    for /f "usebackq delims=" %%S in ("%SHARES_TMP%") do (
        call :COLLECT_SHARE "%%S"
    )
    del /q "%SHARES_TMP%" >nul 2>&1
)

if %SHARE_COUNT% equ 0 (
    echo [LOI] May %M_IP% chua co thu muc Share nao. Chay file 1_Share_Video_May02_May03.bat tren %M_NAME%.
    exit /b 1
)

if "%SHARE_MATCH%"=="1" goto DO_MOUNT_SHARE
if %SHARE_COUNT% equ 1 goto AUTO_SINGLE_SHARE

echo [!] Cac share dang co tren %M_IP%: %DETECTED_SHARES%
if defined M_SHARE echo     ^(Ten share "%M_SHARE%" khong khop danh sach tren^)
set "PICK_SH="
set /p "PICK_SH=Nhap dung ten Share muon ket noi [%FIRST_SHARE%]: "
if defined PICK_SH set "M_SHARE=%PICK_SH%"
if not defined PICK_SH set "M_SHARE=%FIRST_SHARE%"
goto DO_MOUNT_SHARE

:AUTO_SINGLE_SHARE
if defined M_SHARE (
    echo [!] Khong thay ten share "%M_SHARE%" tren %M_IP%. Tu dong chuyen sang share co san: "%FIRST_SHARE%"
) else (
    echo [i] Tu dong phat hien share tren %M_IP%: "%FIRST_SHARE%"
)
set "M_SHARE=%FIRST_SHARE%"

:DO_MOUNT_SHARE
:: Cap nhat bien ten share o pham vi ngoai de luu vao .ini
set "%M_SHARE_VAR%=%M_SHARE%"

echo [%M_NAME%] Dang gan \\%M_IP%\%M_SHARE% vao o %M_DRIVE% ...
net use "\\%M_IP%\IPC$" /delete /y >nul 2>&1
net use %M_DRIVE% "\\%M_IP%\%M_SHARE%" "%SMB_PASS%" /user:"%M_IP%\%SMB_USER%" /persistent:yes
if %errorlevel% neq 0 (
    echo [LOI] Khong gan duoc o %M_DRIVE% toi \\%M_IP%\%M_SHARE%.
    exit /b 1
)

set "%M_OK_VAR%=1"

:: Thong bao File Explorer (This PC / My Computer) hien ngay o dia moi va test doc + ghi/xoa thuc te
powershell -NoProfile -ExecutionPolicy Bypass -Command ^
  "$d = $env:M_DRIVE + '\'; " ^
  "try { Add-Type -TypeDefinition 'using System; using System.Runtime.InteropServices; public class ShN { [DllImport(\"shell32.dll\", CharSet=CharSet.Unicode)] public static extern void SHChangeNotify(uint e, uint f, string a, string b); }'; [ShN]::SHChangeNotify(0x100, 0x5, $d, $null); [ShN]::SHChangeNotify(0x8000, 0, $null, $null) } catch {}; " ^
  "$vids = @(Get-ChildItem -LiteralPath $d -File -ErrorAction SilentlyContinue | Where-Object { $_.Extension -match '^\.(mp4|mov|avi|mkv|webm|flv|m4v)$' }).Count; " ^
  "$dirs = @(Get-ChildItem -LiteralPath $d -Directory -ErrorAction SilentlyContinue | Select-Object -First 8 -ExpandProperty Name); " ^
  "$testFile = Join-Path $d '.__lan_write_test.tmp'; " ^
  "$canDel = $false; " ^
  "try { Set-Content -LiteralPath $testFile -Value 'ok' -ErrorAction Stop; Remove-Item -LiteralPath $testFile -Force -ErrorAction Stop; $canDel = $true } catch {}; " ^
  "Write-Host ('[OK] Da gan ' + $env:M_DRIVE + ' -> \\' + $env:M_IP + '\' + $env:M_SHARE) -ForegroundColor Green; " ^
  "Write-Host ('     Video truc tiep o goc: ' + $vids + ' file'); " ^
  "if ($dirs.Count -gt 0) { Write-Host ('     Folder con: ' + ($dirs -join ', ')) }; " ^
  "if ($canDel) { Write-Host '     Quyen ghi/xoa: OK (tu xoa sau khi post hoat dong)' -ForegroundColor Green } " ^
  "else { Write-Host '     [CANH BAO] Chi doc, khong xoa duoc file! Chay lai file 1 tren may share.' -ForegroundColor Yellow }"
exit /b 0

:COLLECT_SHARE
set /a SHARE_COUNT+=1
if not defined FIRST_SHARE set "FIRST_SHARE=%~1"
if defined DETECTED_SHARES (
    set "DETECTED_SHARES=%DETECTED_SHARES%, %~1"
) else (
    set "DETECTED_SHARES=%~1"
)
if /i "%~1"=="%M_SHARE%" set "SHARE_MATCH=1"
exit /b 0
