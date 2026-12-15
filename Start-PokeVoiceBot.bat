@echo off
setlocal DisableDelayedExpansion

pushd "%~dp0"
if errorlevel 1 (
    echo Could not open the bot folder.
    pause
    exit /b 1
)

call npm.cmd start
set "BOT_EXIT_CODE=%ERRORLEVEL%"
popd

if not "%BOT_EXIT_CODE%"=="0" pause
exit /b %BOT_EXIT_CODE%
