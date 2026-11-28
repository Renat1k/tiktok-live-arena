@echo off
setlocal
pushd "%~dp0" || exit /b 1

node -e "process.exit(Number(process.versions.node.split('.')[0]) >= 22 ? 0 : 1)" >nul 2>&1
if errorlevel 1 (
    echo Node.js 22 or newer is required. Make sure node.exe is on PATH.
    pause
    popd
    exit /b 1
)

node server/server.js %*
set "arena_exit=%errorlevel%"
if not "%arena_exit%"=="0" pause
popd
exit /b %arena_exit%
