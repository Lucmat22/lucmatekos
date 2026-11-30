@echo off
REM LucmatekOS - Puesta en marcha (Windows)
REM Instala dependencias, sincroniza la base de datos, completa el .env
REM y arranca el servidor en el puerto configurado (4000 por defecto).

setlocal EnableDelayedExpansion

cd /d "%~dp0"

echo [START] Instalando dependencias...
call npm install
if errorlevel 1 (
  echo [START] Error instalando dependencias. Verifica que Node.js este instalado.
  pause
  exit /b 1
)

echo [START] Generando el cliente de Prisma...
call npx prisma generate
if errorlevel 1 (
  echo [START] Error generando Prisma.
  pause
  exit /b 1
)

echo [START] Sincronizando la base de datos...
call npx prisma db push --skip-generate
if errorlevel 1 (
  echo [START] Advertencia: db push fallo. Puedes reintarlo con: npx prisma db push
)

echo [START] Verificando el .env y completando SETUP_TOKEN...
call node scripts/fix-env.js
if errorlevel 1 (
  echo [START] Copia .env.example a .env y vuelve a intentarlo: Copy-Item .env.example .env
  pause
  exit /b 1
)

echo [START] Arrancando LucmatekOS...
call node src/server.js
