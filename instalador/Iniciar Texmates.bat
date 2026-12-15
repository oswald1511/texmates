@echo off
setlocal
title Texmates - Servidor colaborativo
"%~dp0node.exe" "%~dp0texmates.mjs" iniciar
if errorlevel 1 (
  pause
  exit /b 1
)
