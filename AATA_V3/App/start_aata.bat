@echo off
rem For people changing AATA's code: the same start as "Start AATA (Windows).bat" at the top of the
rem project, but it shows the logs and restarts the backend when a file changes.
setlocal DisableDelayedExpansion
title AATA
"%SystemRoot%\System32\WindowsPowerShell\v1.0\powershell.exe" -NoLogo -NoProfile -ExecutionPolicy Bypass -File "%~dp0..\Setup\setup_windows.ps1" --reload
rem Any code but 0 is a problem to read, also the negative ones of a crash. -1073741510 is Control+C.
set "AATA_EXIT=%errorlevel%"
if not "%AATA_EXIT%"=="0" if not "%AATA_EXIT%"=="-1073741510" pause
