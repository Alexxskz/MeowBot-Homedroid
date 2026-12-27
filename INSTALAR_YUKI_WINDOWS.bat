@echo off
setlocal
title Instalador de Yuki-Bot para Windows

for %%I in ("%~dp0.") do set "PROJECT_ROOT=%%~fI"
if not exist "%PROJECT_ROOT%\scripts\install-windows.ps1" (
  echo No se encontro scripts\install-windows.ps1 junto al instalador.
  pause
  exit /b 1
)

powershell.exe -NoLogo -NoProfile -ExecutionPolicy Bypass -File "%PROJECT_ROOT%scripts\install-windows.ps1" -ProjectRoot "%PROJECT_ROOT%"
set "INSTALL_RESULT=%ERRORLEVEL%"

if not "%INSTALL_RESULT%"=="0" (
  echo.
  echo La instalacion no termino correctamente. Revisa el error anterior.
  pause
)

exit /b %INSTALL_RESULT%
