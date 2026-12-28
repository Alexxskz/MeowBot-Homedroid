#!/data/data/com.termux/files/usr/bin/bash

set -euo pipefail

if [[ "${PREFIX:-}" != "/data/data/com.termux/files/usr" || ! -d "${PREFIX:-/nonexistent}" ]]; then
  printf '%s\n' "Error: ejecuta este script desde Termux." >&2
  exit 1
fi

if ! command -v pkg >/dev/null 2>&1; then
  printf '%s\n' "Error: no se encontró pkg; comprueba la instalación de Termux." >&2
  exit 1
fi

SCRIPT_DIR="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
PROJECT_ROOT="$(cd -- "$SCRIPT_DIR/.." && pwd)"

if [[ ! -f "$PROJECT_ROOT/package.json" || ! -f "$PROJECT_ROOT/package-lock.json" ]]; then
  printf '%s\n' "Error: no se encontraron package.json y package-lock.json en la raíz del proyecto." >&2
  exit 1
fi

printf '%s\n' "Instalando Node.js LTS y FFmpeg con pkg..."
pkg install -y nodejs-lts ffmpeg

if ! command -v node >/dev/null 2>&1 || ! command -v npm >/dev/null 2>&1; then
  printf '%s\n' "Error: pkg terminó, pero node o npm no están disponibles en PATH." >&2
  exit 1
fi

node -e 'const [major, minor] = process.versions.node.split(".").map(Number); if (major < 22 || (major === 22 && minor < 13)) { console.error(`Se requiere Node.js >=22.13.0; versión detectada: ${process.versions.node}.`); process.exit(1); }'
npm_version="$(npm --version)"
node -e 'const [major, minor, patch] = process.argv[1].split(".").map(Number); if (major < 10 || (major === 10 && (minor < 9 || (minor === 9 && patch < 4)))) { console.error(`Se requiere npm >=10.9.4; versión detectada: ${process.argv[1]}.`); process.exit(1); }' "$npm_version"

cd -- "$PROJECT_ROOT"
printf '%s\n' "Instalando las dependencias bloqueadas con npm ci..."
npm ci --no-audit --no-fund

printf '%s\n' "Comprobando los requisitos de runtime..."
npm run check:runtime

printf '\n%s\n' "Preparación completada. El bot no se ha iniciado."
printf '%s\n' "Cuando quieras iniciarlo, ejecuta: npm start -- --qr"
printf '%s\n' "Aviso: la compatibilidad de las dependencias nativas de npm con Android/Termux no está validada."
