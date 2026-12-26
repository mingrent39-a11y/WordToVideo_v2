@echo off
setlocal EnableExtensions DisableDelayedExpansion
if /i "%~1"=="--no-browser" set "WTV_NO_BROWSER=1"
call "%~dp0start_windows.bat" --demo
exit /b %errorlevel%
