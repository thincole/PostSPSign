@echo off
chcp 65001 >nul
setlocal
echo === PhoneSign Master Daily Backup (192.168.1.81 -^> D:\Backups\PhoneMaster) ===
node "%~dp0backup-master-daily.js" %*
set EXITCODE=%ERRORLEVEL%
if %EXITCODE% NEQ 0 (
  echo [LOI] Backup that bai (exit code %EXITCODE%). Xem log: D:\Backups\PhoneMaster\backup.log
) else (
  echo [OK] Backup hoan tat. Xem thu muc: D:\Backups\PhoneMaster
)
exit /b %EXITCODE%
