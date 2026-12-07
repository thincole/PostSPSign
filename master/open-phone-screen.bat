@echo off
chcp 65001 >nul
set "IP=%~1"
if "%IP%"=="" set "IP=192.168.1.43"
set "SPDIR=%~dp0.."
set "ADB=%SPDIR%\bin\platform-tools\adb.exe"
set "SCRCPY=%SPDIR%\bin\scrcpy\scrcpy.exe"
set "ADB_VENDOR_KEYS=%SPDIR%\bin\phonesign-adb\home\.android\adbkey;%USERPROFILE%\.android\adbkey"
"%ADB%" connect %IP%:5555
start "" "%SCRCPY%" -s %IP%:5555 --window-title="R3CNA09EVKE (%IP%)" --stay-awake --max-size=1080
