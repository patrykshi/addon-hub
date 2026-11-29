#!/usr/bin/env bash
set -euo pipefail

echo "=================================================="
echo "  StreamHub Lite - Inicializador Linux / macOS"
echo "=================================================="

if ! command -v node >/dev/null 2>&1; then
  echo "[ERRO] Node.js nao encontrado. Instale o Node.js 22+ em https://nodejs.org/"
  exit 1
fi

NODE_MAJOR=$(node -p "process.versions.node.split('.')[0]")
if [ "$NODE_MAJOR" -lt 22 ]; then
  echo "[ERRO] Node.js 22 ou superior e necessario (atual: $(node -v))."
  exit 1
fi

if [ ! -d "node_modules" ]; then
  echo "[1/3] Instalando dependencias..."
  npm install --no-audit --no-fund
fi

if [ ! -f "dist/index.html" ]; then
  echo "[2/3] Compilando interface web..."
  npm run build
fi

echo "[3/3] Iniciando StreamHub Lite..."
exec npm start
