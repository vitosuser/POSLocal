@echo off
setlocal
cd /d "%~dp0"

where git >nul 2>&1
if errorlevel 1 (
  echo No se encontro Git. Instalalo desde https://git-scm.com/download/win
  pause
  exit /b 1
)

echo Actualizando VitPos...
echo.
git pull --ff-only
if errorlevel 1 (
  echo.
  echo No se pudo actualizar. Revisa el mensaje de arriba.
  pause
  exit /b 1
)

rem Se reinstalan las dependencias si el package-lock.json no coincide con el de la
rem ultima instalacion (node_modules\.vitpos-lock). Asi no depende de cuantos pulls hubo.
set "REINSTALAR="
if not exist "node_modules\.vitpos-lock" set "REINSTALAR=1"
if not defined REINSTALAR (
  fc /b "package-lock.json" "node_modules\.vitpos-lock" >nul 2>&1
  if errorlevel 1 set "REINSTALAR=1"
)
if defined REINSTALAR (
  where npm >nul 2>&1
  if errorlevel 1 (
    echo.
    echo Hay dependencias nuevas pero no se encontro npm. Instala Node.js LTS.
    pause
    exit /b 1
  )
  echo.
  echo Instalando dependencias nuevas, con VitPos cerrado...
  call npm ci
  if errorlevel 1 (
    echo.
    echo npm ci fallo. Cerra VitPos, revisa la conexion a internet y volve a intentar.
    pause
    exit /b 1
  )
  copy /y "package-lock.json" "node_modules\.vitpos-lock" >nul
)

echo.
echo Listo. Abri VitPos desde el icono anclado.
pause
