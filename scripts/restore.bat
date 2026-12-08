@echo off
title StudioFlow V2 - Database Restore
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0restore.ps1"
echo.
pause
