@echo off
setlocal
pushd "%~dp0" || exit /b 1

node -e "require('node:sqlite')" >nul 2>&1
if errorlevel 1 (
    echo Node.js 22.13 or newer is required. Make sure node.exe is on PATH.
    pause
    popd
    exit /b 1
)

node server/server.js %*
set "arena_exit=%errorlevel%"
if not "%arena_exit%"=="0" pause
popd
exit /b %arena_exit%
