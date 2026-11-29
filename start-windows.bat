@echo off
setlocal
title StreamHub Lite

echo ==================================================
echo   StreamHub Lite - Inicializador para Windows
echo ==================================================
echo.

where node >nul 2>nul
if errorlevel 1 (
  echo [ERRO] Node.js nao encontrado.
  echo Instale o Node.js 22 LTS em: https://nodejs.org/
  pause
  exit /b 1
)

for /f "tokens=1 delims=." %%v in ('node -p "process.versions.node"') do set NODE_MAJOR=%%v
if %NODE_MAJOR% LSS 22 (
  echo [ERRO] Node.js 22 ou superior e necessario. Versao atual:
  node -v
  echo Baixe a versao LTS em: https://nodejs.org/
  pause
  exit /b 1
)

if not exist "node_modules" (
  echo [1/3] Instalando dependencias...
  call npm install --no-audit --no-fund
  if errorlevel 1 (
    echo [ERRO] Falha ao instalar dependencias.
    pause
    exit /b 1
  )
)

if not exist "dist\index.html" (
  echo [2/3] Compilando interface web...
  call npm run build
  if errorlevel 1 (
    echo [ERRO] Falha ao compilar a interface.
    pause
    exit /b 1
  )
)

echo [3/3] Iniciando StreamHub Lite...
echo Acesse no navegador: http://localhost:3000/configure
echo Pressione CTRL+C para encerrar.
echo.
call npm start
pause
