# Guía de contribución

Gracias por contribuir a MeowBot-Homedroid. Los cambios se integran mediante Pull Requests; no trabajes ni hagas commits directamente en `main`.

## Acceso y ramas

El propietario invita a cada persona desde **GitHub → MeowBot-Homedroid → Settings → Collaborators → Add people**. Usa **Write** para quien implementa cambios, **Maintain** solo para responsables de mantenimiento y **Admin** únicamente para el propietario o administrador principal.

La rama estable es `main`. Las funcionalidades y correcciones ordinarias se integran en `develop`:

- `feature/<tema>`: funcionalidad nueva; crear desde `develop`; PR hacia `develop`.
- `fix/<tema>`: corrección ordinaria; crear desde `develop`; PR hacia `develop`.
- `hotfix/<tema>`: corrección urgente; crear desde `main`; PR hacia `main`. Después de integrarla, sincroniza `main` hacia `develop` mediante otro PR.

El propietario debe crear `develop` inicialmente desde `main` y proteger `main` antes de aceptar colaboradores. No crees ramas estables alternativas ni cambies la arquitectura, el identificador de la app o el soporte ARM64 sin una solicitud y revisión explícitas.

## Entorno y pruebas

Requisitos actuales: Node.js `>=22.13.0`, npm `>=10.9.4`, FFmpeg y FFprobe con codificadores `libwebp_anim` y `libopus`.

```sh
git clone https://github.com/Alexxskz/MeowBot-Homedroid.git
cd MeowBot-Homedroid
npm ci
npm test
npm run check:runtime
```

`npm test` ejecuta las pruebas con el runner integrado de Node. `npm run check:runtime` valida Node.js, dependencias del clasificador y requisitos multimedia. La vinculación de WhatsApp y las pruebas en Homedroid requieren acceso y configuración propios; no afirmes que se probaron si no se ejecutaron.

## Cambios y Pull Requests

Mantén cada rama enfocada y con cambios pequeños. No incluyas credenciales, sesiones, bases de datos locales, dependencias instaladas ni compilaciones. No reformatees el repositorio entero para un cambio funcional. Añade o actualiza pruebas cuando cambie el comportamiento.

Antes de abrir el PR:

1. Ejecuta `npm test` y `npm run check:runtime` si el cambio lo permite, e indica exactamente qué comandos corriste y sus resultados.
2. Revisa `git diff` y `git status`; confirma que no hayas agregado archivos locales o secretos.
3. Abre el PR contra `develop`, excepto un `hotfix`, que va contra `main`.
4. Completa la plantilla aplicable: describe el motivo, archivos afectados, pruebas, compatibilidad y evidencia visual o de ejecución cuando corresponda.
5. Atiende los comentarios y espera las comprobaciones requeridas antes de integrar.

Los cambios de Android solo aplican si se agrega de forma explícita un módulo Android a este repositorio. Los cambios del bootstrap/paquetes Termux deben limitarse a la necesidad descrita, evitar cambios amplios y probarse en Termux cuando sea posible. En ambos casos explica el alcance y la compatibilidad; no declares que ese entorno se validó si no fue así.

## Secretos y datos

Nunca subas claves GPG privadas, tokens, contraseñas, archivos `.env`, sesiones o credenciales de WhatsApp, ni datos personales. Usa el entorno local o el gestor de secretos del despliegue. `.gitignore` ayuda a evitar inclusiones accidentales, pero no reemplaza revisar los cambios preparados para commit.

Si un secreto llega a un commit, eliminarlo en otro commit no lo revoca: revoca o rota el secreto de inmediato y avisa al propietario en privado.
