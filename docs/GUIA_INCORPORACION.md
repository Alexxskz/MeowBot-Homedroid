# Incorporación de colaboradores

## 1. Aceptar la invitación

El propietario enviará la invitación desde **GitHub → Alexxskz/MeowBot-Homedroid → Settings → Collaborators → Add people**. Acepta la invitación con tu cuenta de GitHub. Quienes desarrollan reciben **Write**; **Maintain** se reserva para responsables de mantenimiento y **Admin** para el propietario o administrador principal.

## 2. Clonar el repositorio

```sh
git clone https://github.com/Alexxskz/MeowBot-Homedroid.git
cd MeowBot-Homedroid
git fetch origin
```

No clones ni compartas carpetas de sesión o credenciales.

## 3. Configurar el entorno

Instala Node.js `>=22.13.0`, npm `>=10.9.4`, FFmpeg y FFprobe, incluidos los codificadores `libwebp_anim` y `libopus`. Instala dependencias desde el lockfile:

```sh
npm ci
npm run check:runtime
```

Para configuración local, usa `.env.example` como referencia y mantén los valores privados fuera de Git. No inicies el bot con una cuenta o grupo real sin autorización.

## 4. Crear una rama

Para funcionalidad o corrección ordinaria, parte de `develop`:

```sh
git switch develop
git pull --ff-only origin develop
git switch -c feature/descripcion-corta
```

Usa `fix/descripcion-corta` para una corrección normal. Para un incidente urgente, crea `hotfix/descripcion-corta` desde `main` y abre el PR contra `main`.

## 5. Realizar cambios

Limita el cambio al motivo del PR, conserva la arquitectura existente y añade pruebas cuando cambie el comportamiento. No cambies identificadores, arquitectura ARM64, bootstrap o paquetes sin necesidad demostrada y revisión. No añadas claves, tokens, contraseñas, archivos `.env`, sesiones ni bases locales.

## 6. Ejecutar pruebas

```sh
npm test
npm run check:runtime
```

Anota los comandos que ejecutaste y sus resultados reales. Indica claramente cualquier prueba que no se pudo ejecutar y por qué.

## 7. Subir los cambios

```sh
git status --short
git diff --check
git add <archivos-del-cambio>
git commit -m "Describe el cambio"
git push -u origin feature/descripcion-corta
```

Antes de `git add`, inspecciona que no se incluyan credenciales, sesiones, archivos generados o cambios ajenos.

## 8. Crear el Pull Request

En GitHub, crea un PR de `feature/*` o `fix/*` hacia `develop`; `hotfix/*` se dirige a `main`. Elige la plantilla correspondiente (funcionalidad, corrección, rendimiento, Android o Termux) y completa la descripción, archivos, motivo, pruebas, compatibilidad y evidencia aplicable. Atiende las revisiones y las comprobaciones automáticas antes de integrar. No hagas push directo a `main`.
