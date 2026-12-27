@echo off
chcp 65001 >nul
setlocal EnableDelayedExpansion
title Cap Nhat Phan Mem Tu GitHub - Shopee Video Manager SPsign
cd /d "%~dp0"

set "REPO_URL=https://github.com/thincole/PostSPSign.git"
set "ZIP_URL=https://github.com/thincole/PostSPSign/archive/refs/heads/main.zip"
set "API_ZIP_URL=https://api.github.com/repos/thincole/PostSPSign/zipball/main"
set "NO_PAUSE=0"
if /i "%~1"=="--no-pause" set "NO_PAUSE=1"

echo ============================================================
echo        CAP NHAT PHAN MEM TU GITHUB
echo        Nguon: https://github.com/thincole/PostSPSign
echo ============================================================
echo.

set "OLD_VER=Chua xac dinh (Ban cu)"
if exist "VERSION" (
    set /p OLD_VER=<VERSION
)
echo [INFO] Phien ban hien tai tren may: !OLD_VER!
echo.

:: 1. Sao luu cau hinh ca nhan (.env, .gh_token, .machine_id, adb_selected_devices.json, day-code-github.bat)
set "BACKUP_DIR=%TEMP%\postspsign_backup_%RANDOM%"
mkdir "%BACKUP_DIR%" >nul 2>&1
if exist ".env" copy /y ".env" "%BACKUP_DIR%\.env" >nul
if exist ".gh_token" copy /y ".gh_token" "%BACKUP_DIR%\.gh_token" >nul
if exist ".machine_id" copy /y ".machine_id" "%BACKUP_DIR%\.machine_id" >nul
if exist "src\database\adb_selected_devices.json" copy /y "src\database\adb_selected_devices.json" "%BACKUP_DIR%\adb_selected_devices.json" >nul
if exist "day-code-github.bat" copy /y "day-code-github.bat" "%BACKUP_DIR%\day-code-github.bat" >nul

:: 2. Kiem tra Git de cap nhat (neu khong co Git hoac loi thi dung PowerShell tai ZIP)
git --version >nul 2>&1
if errorlevel 1 goto :fallback_zip

echo [1/3] Dang ket noi GitHub qua Git...
if not exist ".git" (
    git init >nul
    git branch -M main >nul 2>&1
    git remote add origin "%REPO_URL%" >nul 2>&1
) else (
    git remote get-url origin >nul 2>&1
    if errorlevel 1 (
        git remote add origin "%REPO_URL%" >nul 2>&1
    ) else (
        git remote set-url origin "%REPO_URL%" >nul 2>&1
    )
)

echo [2/3] Dang tai ban cap nhat moi nhat tu GitHub...
powershell -NoProfile -ExecutionPolicy Bypass -Command "$t=$env:GH_READ_TOKEN; if(-not $t){$t=$env:GITHUB_TOKEN}; $f=Join-Path $env:USERPROFILE '.github_read_token'; if(-not $t -and (Test-Path -LiteralPath $f)){$t=Get-Content -LiteralPath $f -Raw}; if(-not $t -and (Test-Path -LiteralPath '.gh_token')){$t=Get-Content -LiteralPath '.gh_token' -Raw}; if(-not $t){exit 2}; $t=($t -split '\r?\n' | ForEach-Object {$_.Trim().Trim([char]0xFEFF)} | Where-Object {$_ -and -not $_.StartsWith('#')} | Select-Object -First 1); if(-not $t){exit 2}; $b=[Convert]::ToBase64String([Text.Encoding]::ASCII.GetBytes('x-access-token:'+$t)); $env:GIT_TERMINAL_PROMPT='0'; $env:GCM_INTERACTIVE='never'; & git -c 'credential.helper=' -c ('http.https://github.com/.extraheader=AUTHORIZATION: basic ' + $b) fetch origin main; exit $LASTEXITCODE"
if not errorlevel 1 goto :git_reset

git fetch origin main
if errorlevel 1 (
    echo [CANH BAO] Git fetch that bai, chuyen sang tai ZIP qua PowerShell...
    goto :fallback_zip
)

:git_reset
git reset --hard origin/main
if errorlevel 1 (
    echo [CANH BAO] Git reset that bai, chuyen sang tai ZIP qua PowerShell...
    goto :fallback_zip
)
goto :after_download

:fallback_zip
echo [1/3] Dang tai ban cap nhat truc tiep qua PowerShell...
echo [2/3] Dang giai nen va cap nhat ma nguon ^(Giu nguyen Database ^& Luong^)...
if exist "%~dp0update_online.ps1" (
    if "!NO_PAUSE!"=="1" (
        powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0update_online.ps1" -NonInteractive
    ) else (
        powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0update_online.ps1"
    )
    if errorlevel 1 (
        echo [LOI] Tai ban cap nhat tu GitHub that bai!
        goto :restore_and_fail
    )
    goto :after_download
)
powershell -NoProfile -ExecutionPolicy Bypass -Command ^
    "[Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12; " ^
    "$ProgressPreference = 'SilentlyContinue'; " ^
    "$ErrorActionPreference = 'Stop'; " ^
    "$zip = Join-Path $env:TEMP 'postspsign_update.zip'; " ^
    "$ext = Join-Path $env:TEMP 'postspsign_extract'; " ^
    "if (Test-Path $zip) { Remove-Item $zip -Force }; " ^
    "if (Test-Path $ext) { Remove-Item $ext -Recurse -Force }; " ^
    "$t=$env:GH_READ_TOKEN; if(-not $t){$t=$env:GITHUB_TOKEN}; $f=Join-Path $env:USERPROFILE '.github_read_token'; if(-not $t -and (Test-Path -LiteralPath $f)){$t=Get-Content -LiteralPath $f -Raw}; if(-not $t -and (Test-Path -LiteralPath '.gh_token')){$t=Get-Content -LiteralPath '.gh_token' -Raw}; if($t){$t=$t.Trim().Trim([char]0xFEFF)}; " ^
    "if($t){ Invoke-WebRequest -Uri '%API_ZIP_URL%' -Headers @{ Authorization='Bearer '+$t; Accept='application/vnd.github+json'; 'X-GitHub-Api-Version'='2022-11-28'; 'User-Agent'='PostSPSign-Updater/1.0' } -OutFile $zip -UseBasicParsing } else { Invoke-WebRequest -Uri '%ZIP_URL%' -OutFile $zip -UseBasicParsing }; " ^
    "Expand-Archive -LiteralPath $zip -DestinationPath $ext -Force; " ^
    "$inner = Get-ChildItem -Path $ext -Directory | Select-Object -First 1; " ^
    "$exclude = @('node.exe','bin','day-code-github.bat','.env','.gh_token','.machine_id','database.sqlite','database.sqlite-shm','database.sqlite-wal','uploads','node_modules','.git'); " ^
    "Get-ChildItem -Path $inner.FullName -Force | ForEach-Object { if ($exclude -notcontains $_.Name) { Copy-Item -Path $_.FullName -Destination (Get-Location) -Recurse -Force } }; " ^
    "Remove-Item $zip -Force -ErrorAction SilentlyContinue; " ^
    "Remove-Item $ext -Recurse -Force -ErrorAction SilentlyContinue"
if errorlevel 1 (
    echo [LOI] Tai ban cap nhat tu GitHub that bai! Vui long kiem tra mang Internet hoac token tai %%USERPROFILE%%\.github_read_token.
    goto :restore_and_fail
)

:after_download
echo [3/3] Dang khoi phuc cau hinh va kiem tra thu vien ^(node_modules^)...
if exist "%BACKUP_DIR%\.env" copy /y "%BACKUP_DIR%\.env" ".env" >nul
if exist "%BACKUP_DIR%\.gh_token" copy /y "%BACKUP_DIR%\.gh_token" ".gh_token" >nul
if exist "%BACKUP_DIR%\.machine_id" copy /y "%BACKUP_DIR%\.machine_id" ".machine_id" >nul
if exist "%BACKUP_DIR%\adb_selected_devices.json" copy /y "%BACKUP_DIR%\adb_selected_devices.json" "src\database\adb_selected_devices.json" >nul
if exist "%BACKUP_DIR%\day-code-github.bat" copy /y "%BACKUP_DIR%\day-code-github.bat" "day-code-github.bat" >nul
rmdir /s /q "%BACKUP_DIR%" >nul 2>&1

if not exist "node_modules\dotenv" (
    echo [INFO] May moi chua co thu vien node_modules. Dang tu dong cai dat npm install...
    call npm install --no-audit --no-fund
    if errorlevel 1 (
        call npm install --legacy-peer-deps --no-audit --no-fund
    )
)

set "NEW_VER=Chua xac dinh"
if exist "VERSION" (
    set /p NEW_VER=<VERSION
)

echo.
echo ============================================================
echo   CAP NHAT HOAN TAT THANH CONG!
echo   Phien ban truoc : !OLD_VER!
echo   Phien ban moi   : !NEW_VER!
echo   ^(Vui long tat va bat lai start.bat de ap dung code moi^)
echo ============================================================
if "!NO_PAUSE!"=="0" pause
exit /b 0

:restore_and_fail
if exist "%BACKUP_DIR%\.env" copy /y "%BACKUP_DIR%\.env" ".env" >nul
if exist "%BACKUP_DIR%\.gh_token" copy /y "%BACKUP_DIR%\.gh_token" ".gh_token" >nul
if exist "%BACKUP_DIR%\.machine_id" copy /y "%BACKUP_DIR%\.machine_id" ".machine_id" >nul
if exist "%BACKUP_DIR%\adb_selected_devices.json" copy /y "%BACKUP_DIR%\adb_selected_devices.json" "src\database\adb_selected_devices.json" >nul
if exist "%BACKUP_DIR%\day-code-github.bat" copy /y "%BACKUP_DIR%\day-code-github.bat" "day-code-github.bat" >nul
rmdir /s /q "%BACKUP_DIR%" >nul 2>&1
if "!NO_PAUSE!"=="0" pause
exit /b 1
