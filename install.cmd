@echo off
setlocal EnableExtensions DisableDelayedExpansion
set "mode="
set "launcher=install.cmd"
if /i "%~1"=="--uninstall" (
  set "mode=-Uninstall"
  set "launcher=uninstall.cmd"
)
echo handoff-skills    /handoff + /pickup
echo.
if not exist "%~dp0bin\handoff-skills.mjs" goto extract
if not exist "%~dp0package.json" goto extract
if not exist "%~dp0src\installer.mjs" goto extract
if not exist "%~dp0src\core.mjs" goto extract
if not exist "%~dp0src\cli-args.mjs" goto extract
if not exist "%~dp0src\recovery.mjs" goto extract
if not exist "%~dp0src\install-windows.ps1" goto extract
if not exist "%~dp0src\install-windows.xaml" goto extract
for %%S in (handoff pickup) do (
  if not exist "%~dp0skills\%%S\SKILL.md" goto extract
  if not exist "%~dp0skills\%%S\scripts\handoff.mjs" goto extract
)
set "nodePath="
for %%N in (node.exe) do set "nodePath=%%~$PATH:N"
if not defined nodePath goto needNode
"%nodePath%" -e "process.exit(Number(process.versions.node.split('.')[0]) >= 18 ? 0 : 1)"
if errorlevel 1 goto needNode
echo Choose your apps in the setup window.
"%SystemRoot%\System32\WindowsPowerShell\v1.0\powershell.exe" -NoLogo -NoProfile -NonInteractive -STA -ExecutionPolicy Bypass -File "%~dp0src\install-windows.ps1" -NodePath "%nodePath%" %mode%
if errorlevel 1 goto failed
exit /b 0

:needNode
echo Install Node.js LTS ^(18+^) and run %launcher% again.
echo https://nodejs.org/
goto finish

:extract
echo Extract the entire ZIP first, then run %launcher% in the extracted folder.
goto finish

:failed
echo.
echo Could not open the installer. See the message above.

:finish
echo.
echo Quick guide / help: open START-HERE.html in the extracted folder.
pause
exit /b 1
