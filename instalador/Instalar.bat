@echo off
setlocal
title Texmates - Asistente de instalacion
"%~dp0node.exe" "%~dp0texmates.mjs" instalar
if errorlevel 1 (
  pause
  exit /b 1
)
pause
