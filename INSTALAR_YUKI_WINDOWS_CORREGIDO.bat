@echo off
setlocal
 title Instalador de Yuki-Bot para Windows

for %%I in ("%~dp0.") do set "PROJECT_ROOT=%%~fI"
set "INSTALL_SCRIPT=%PROJECT_ROOT%\scripts\install-windows.ps1"

if not exist "%INSTALL_SCRIPT%" (
    echo [ERROR] No se encontro el script de instalacion:
    echo "%INSTALL_SCRIPT%"
    echo.
    echo Comprueba que la carpeta scripts y el archivo install-windows.ps1
    echo existan junto a este archivo BAT.
    echo.
    pause
    exit /b 1
)

echo Iniciando instalacion de Yuki-Bot...
echo Proyecto: "%PROJECT_ROOT%"
echo Script:   "%INSTALL_SCRIPT%"
echo.

powershell.exe -NoLogo -NoProfile -ExecutionPolicy Bypass -File "%INSTALL_SCRIPT%" -ProjectRoot "%PROJECT_ROOT%"
set "INSTALL_RESULT=%ERRORLEVEL%"

if not "%INSTALL_RESULT%"=="0" (
    echo.
    echo [ERROR] La instalacion no termino correctamente. Codigo: %INSTALL_RESULT%
    echo Revisa el error mostrado por PowerShell.
    echo.
    pause
    exit /b %INSTALL_RESULT%
)

echo.
echo [OK] La instalacion termino correctamente.
pause
exit /b 0
