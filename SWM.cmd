@echo off
title Steam Workshop Manager
set "SWM_DATA_DIR=%~dp0dev-data"
set "NODE="
where node >nul 2>nul && set "NODE=node"
if not defined NODE if exist "C:\Users\MastaGema\Tools\node\node.exe" set "NODE=C:\Users\MastaGema\Tools\node\node.exe"
if defined NODE goto run
echo Node.js was not found - install it from https://nodejs.org and run this again.
pause
exit /b 1
:run
"%NODE%" "%~dp0src\main.ts"
