@echo off
setlocal EnableExtensions DisableDelayedExpansion
set "result=1"
echo handoff-skills    /handoff + /pickup
echo.
if not exist "%~dp0bin\handoff-skills.mjs" goto extract
if not exist "%~dp0src\installer.mjs" goto extract
if not exist "%~dp0src\core.mjs" goto extract
for %%N in (node.exe) do set "nodePath=%%~$PATH:N"
if not defined nodePath goto needNode
"%nodePath%" -e "process.exit(Number(process.versions.node.split('.')[0]) >= 18 ? 0 : 1)"
if errorlevel 1 goto needNode
"%nodePath%" "%~dp0bin\handoff-skills.mjs" install --global --no-overwrite
if errorlevel 1 goto failed
set "result=0"
goto finish

:needNode
echo Install Node.js LTS ^(18+^) and run install.cmd again.
echo https://nodejs.org/
goto finish

:extract
echo Extract the entire ZIP first, then run install.cmd in the extracted folder.
goto finish

:failed
echo.
echo Installation stopped. See the message above.

:finish
echo.
echo Quick guide / help: open START-HERE.html in the extracted folder.
pause
exit /b %result%
