@echo off
setlocal DisableDelayedExpansion
powershell.exe -NoProfile -ExecutionPolicy Bypass -File "%~dp0Start-PokeVoiceBot.ps1" -ProjectDir "%~dp0."
if errorlevel 1 pause
