@echo off
rem Double-click this file to set up AATA (first time) or start it (every other time).
rem "Bypass" below is for this one window only. It does not change the computer's PowerShell policy.
setlocal DisableDelayedExpansion
title AATA
if not exist "%~dp0AATA_V3\Setup\setup_windows.ps1" goto :notunzipped
"%SystemRoot%\System32\WindowsPowerShell\v1.0\powershell.exe" -NoLogo -NoProfile -ExecutionPolicy Bypass -File "%~dp0AATA_V3\Setup\setup_windows.ps1"
rem Any code but 0 is a problem to read, also the negative ones of a crash. -1073741510 is Control+C.
set "AATA_EXIT=%errorlevel%"
if not "%AATA_EXIT%"=="0" if not "%AATA_EXIT%"=="-1073741510" pause
exit /b

:notunzipped
echo The rest of AATA was not found next to this file.
echo Right-click the downloaded ZIP file, choose "Extract All", then open this file in the new folder.
pause
exit /b 1
