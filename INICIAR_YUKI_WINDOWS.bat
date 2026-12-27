@echo off
setlocal
title Yuki-Bot

for %%I in ("%~dp0.") do set "PROJECT_ROOT=%%~fI"
set "YUKI_TOOLS=%LOCALAPPDATA%\YukiBot\tools"

if not exist "%YUKI_TOOLS%\ffmpeg\bin\ffmpeg.exe" (
  echo FFmpeg no esta instalado. Ejecuta INSTALAR_YUKI_WINDOWS.bat primero.
  pause
  exit /b 1
)

set "PATH=%YUKI_TOOLS%\ffmpeg\bin;%YUKI_TOOLS%\node;%YUKI_TOOLS%\git\cmd;%YUKI_TOOLS%\git\mingw64\bin;%YUKI_TOOLS%\git\usr\bin;%PATH%"
cd /d "%PROJECT_ROOT%"

if exist "%YUKI_TOOLS%\node\node.exe" (
  call "%YUKI_TOOLS%\node\npm.cmd" start
) else (
  call npm.cmd start
)

if errorlevel 1 (
  echo.
  echo Yuki-Bot termino con un error.
  pause
)
