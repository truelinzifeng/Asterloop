@echo off
setlocal
if not defined ASTERLOOP_CAPTURE_DIR exit /b 2
cd /d "%ASTERLOOP_CAPTURE_DIR%" || exit /b 3
"%SystemRoot%\System32\WindowsPowerShell\v1.0\powershell.exe" -NoProfile -STA -File "%~dp0collect.ps1"
exit /b %errorlevel%
