#!/usr/bin/env bash
# LucmatekOS - Puesta en marcha (Linux / macOS)
# Instala dependencias, sincroniza la base de datos, completa el .env
# y arranca el servidor en el puerto configurado (4000 por defecto).

set -e
cd "$(dirname "$0")"

echo "[START] Instalando dependencias..."
npm install

echo "[START] Generando el cliente de Prisma..."
npx prisma generate

echo "[START] Sincronizando la base de datos..."
npx prisma db push --skip-generate || echo "[START] Advertencia: db push fallo. Reintentar con: npx prisma db push"

echo "[START] Verificando el .env y completando SETUP_TOKEN..."
node scripts/fix-env.js

echo "[START] Arrancando LucmatekOS..."
exec node src/server.js
