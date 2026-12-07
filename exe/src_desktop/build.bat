@echo off
chcp 65001 >nul
cd /d "%~dp0"
set "FW=C:\Windows\Microsoft.NET\Framework64\v4.0.30319"
set "OUT=..\ShopeeVideoUploader.exe"
"%FW%\csc.exe" /nologo /platform:x64 /target:winexe /optimize+ /out:"%OUT%" ^
  /reference:"%FW%\System.dll" ^
  /reference:"%FW%\System.Core.dll" ^
  /reference:"%FW%\System.Drawing.dll" ^
  /reference:"%FW%\System.Windows.Forms.dll" ^
  /reference:"%FW%\System.Net.Http.dll" ^
  /reference:"%FW%\System.Web.Extensions.dll" ^
  /reference:"..\Microsoft.Web.WebView2.Core.dll" ^
  /reference:"..\Microsoft.Web.WebView2.WinForms.dll" ^
  ShopeeVideoUploader.cs
if errorlevel 1 (
  echo [ERR] Compile failed!
  exit /b 1
)
echo [OK] Built %OUT%
