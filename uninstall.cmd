@echo off
setlocal EnableExtensions DisableDelayedExpansion
if exist "%~dp0install.cmd" "%~dp0install.cmd" --uninstall
echo Extract the entire ZIP first, then run uninstall.cmd in the extracted folder.
pause
exit /b 1
