#!/data/data/com.termux/files/usr/bin/bash

set -euo pipefail

if [[ "${PREFIX:-}" != "/data/data/com.termux/files/usr" || ! -d "${PREFIX:-/nonexistent}" ]]; then
  printf '%s\n' "Error: ejecuta este script desde Termux." >&2
  exit 1
fi

if ! command -v git >/dev/null 2>&1; then
  printf '%s\n' "Error: Git no está instalado. Ejecuta: pkg install git" >&2
  exit 1
fi

SCRIPT_DIR="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
find_project_root() {
  local start_dir candidate parent
  for start_dir in "$SCRIPT_DIR" "$PWD"; do
    candidate="$(cd -- "$start_dir" && pwd)"
    while :; do
      if [[ -f "$candidate/package.json" && -f "$candidate/package-lock.json" ]]; then
        printf '%s\n' "$candidate"
        return 0
      fi
      parent="$(dirname -- "$candidate")"
      [[ "$parent" == "$candidate" ]] && break
      candidate="$parent"
    done
  done
  return 1
}

if ! PROJECT_ROOT="$(find_project_root)"; then
  printf '%s\n' "Error: no se encontraron package.json y package-lock.json. Ejecuta el script desde el clon completo del repositorio." >&2
  exit 1
fi

if ! git -C "$PROJECT_ROOT" rev-parse --is-inside-work-tree >/dev/null 2>&1; then
  printf '%s\n' "Error: el proyecto no es un clon Git. Clónalo antes de usar el actualizador." >&2
  exit 1
fi

if [[ -n "$(git -C "$PROJECT_ROOT" status --porcelain)" ]]; then
  printf '%s\n' "Error: hay cambios locales. Guárdalos o respáldalos antes de actualizar." >&2
  git -C "$PROJECT_ROOT" status --short >&2
  exit 1
fi

if ! git -C "$PROJECT_ROOT" rev-parse --abbrev-ref --symbolic-full-name '@{upstream}' >/dev/null 2>&1; then
  printf '%s\n' "Error: la rama actual no tiene una rama remota configurada para actualizar." >&2
  exit 1
fi

printf '%s\n' "Descargando los cambios de la rama remota..."
git -C "$PROJECT_ROOT" pull --ff-only

if [[ ! -f "$PROJECT_ROOT/package.json" || ! -f "$PROJECT_ROOT/package-lock.json" ]]; then
  printf '%s\n' "Error: no se encontraron package.json y package-lock.json después de actualizar." >&2
  exit 1
fi

if ! command -v node >/dev/null 2>&1 || ! command -v npm >/dev/null 2>&1; then
  printf '%s\n' "Error: node o npm no están disponibles en PATH." >&2
  exit 1
fi

node -e 'const [major, minor] = process.versions.node.split(".").map(Number); if (major < 22 || (major === 22 && minor < 13)) { console.error(`Se requiere Node.js >=22.13.0; versión detectada: ${process.versions.node}.`); process.exit(1); }'
npm_version="$(npm --version)"
node -e 'const [major, minor, patch] = process.argv[1].split(".").map(Number); if (major < 10 || (major === 10 && (minor < 9 || (minor === 9 && patch < 4)))) { console.error(`Se requiere npm >=10.9.4; versión detectada: ${process.argv[1]}.`); process.exit(1); }' "$npm_version"

cd -- "$PROJECT_ROOT"
printf '%s\n' "Actualizando las dependencias bloqueadas..."
npm ci --no-audit --no-fund

printf '%s\n' "Comprobando los requisitos de runtime..."
npm run check:runtime

printf '\n%s\n' "Actualización completada. El bot no se ha iniciado."
printf '%s\n' "Para vincular con código: configura WHATSAPP_PHONE_NUMBER y ejecuta npm start -- --pairing-code."
printf '%s\n' "También puedes iniciar con QR: npm start -- --qr"
