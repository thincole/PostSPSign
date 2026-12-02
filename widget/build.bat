@echo off
chcp 65001 >nul
cd /d "%~dp0"
set "FW=C:\Windows\Microsoft.NET\Framework64\v4.0.30319"
set "WPF=%FW%\WPF"
"%FW%\csc.exe" /nologo /target:winexe /optimize+ /out:PhoneSignWidget.exe ^
  /reference:"%WPF%\PresentationFramework.dll" ^
  /reference:"%WPF%\PresentationCore.dll" ^
  /reference:"%WPF%\WindowsBase.dll" ^
  /reference:"%FW%\System.Xaml.dll" ^
  /reference:"%FW%\System.Net.Http.dll" ^
  /reference:"%FW%\System.Web.Extensions.dll" ^
  PhoneSignWidget.cs
if errorlevel 1 (
  echo [LOI] Build that bai!
  exit /b 1
)
echo [OK] Build thanh cong: %~dp0PhoneSignWidget.exe
