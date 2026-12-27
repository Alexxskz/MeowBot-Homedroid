# MeowBot Homedroid

Proyecto Yuki-Bot/MeowBot preparado desde el ZIP proporcionado, conservando sus comandos, plugins, stickers, funciones multimedia, conexión Baileys, grupos, economía, juegos y base SQLite.

## Homedroid

El proyecto incluye un `Dockerfile` para Node.js 26 en Alpine, compatible con ARM64/musl. La imagen instala FFmpeg, FFprobe, `libstdc++` y `yt-dlp`, instala dependencias reproducibles con `npm ci` y arranca en modo QR.

En Homedroid, despliega este repositorio usando su `Dockerfile`. Si configuras el runtime manualmente, usa Node.js 26, instala `ffmpeg`, `libstdc++` y `yt-dlp`, ejecuta `npm ci --omit=dev --no-audit --no-fund` durante la instalación y configura como comando de inicio:

```sh
npm start -- --qr
```

Configura `OWNER_NUMBERS` en el entorno de Homedroid con los números de administración separados por comas y con código de país. Las claves opcionales `YUKI_API_KEY`, `ALYACORE_API_KEY`, `GELBOORU_API_KEY`, `GELBOORU_USER_ID`, `RULE34_API_KEY`, `RULE34_USER_ID`, `OMDB_API_KEY` y `LOLHUMAN_API_KEY`, junto con `CONTACT_EMAIL`, se pueden definir según los comandos que uses. No subas un archivo `.env`, carpetas `Sessions/` ni credenciales de WhatsApp.

Conserva `Sessions/` en almacenamiento persistente para no tener que volver a vincular WhatsApp después de recrear el contenedor. La imagen guarda SQLite en `/data/database.db` (`BOT_DB_PATH`); monta `/data` como almacenamiento persistente para conservar la economía y los datos de grupos.

Para construir y ejecutar fuera de Homedroid:

```sh
docker build -t meowbot-homedroid .
docker run --name meowbot --restart unless-stopped \
  -v meowbot-sessions:/app/Sessions \
  -v meowbot-data:/data \
  meowbot-homedroid
docker logs -f meowbot
```

Escanea el QR que aparece en los registros. Mantén ambos volúmenes al actualizar la imagen.

## Instalación local

Requiere Node.js `>=22.13.0`, npm `>=10.9.4`, FFmpeg y FFprobe. En Windows, ejecuta `INSTALAR_YUKI_WINDOWS.bat` y después `INICIAR_YUKI_WINDOWS.bat`. En Termux, instala Node.js y FFmpeg con el gestor de paquetes del dispositivo, ejecuta `npm ci` y luego `npm start -- --qr`.

`npm run check:runtime` comprueba la versión de Node.js, FFmpeg/FFprobe y los codificadores `libwebp_anim` y `libopus`; `npm start` lo ejecuta antes de iniciar el bot.

## Canvas y stickers con sonido

`canvas` solo se usaba en el generador de la portada por defecto; ese script ahora utiliza `@napi-rs/canvas`, que ya se empleaba en juegos y otros plugins. La dependencia `canvas` que requiere compilación con Python ya no es necesaria. El lockfile de `@napi-rs/canvas` incluye el paquete precompilado `linux-arm64-musl`, evitando compilar Canvas en Alpine.

Los comandos `.sa`, `.stickeraudio`, `.s2` y `.mutesticker` siguen usando `wa-sound-sticker` desde npm, sin Git/SSH. `.sa`/`.stickeraudio` acepta video con pista de audio o una imagen junto con un audio; cada archivo puede pesar hasta 25 MB y el audio se limita a 10 segundos. Baileys RC14 se conserva y su dependencia `libsignal` se fija a la publicación npm compatible `6.0.1`; la instalación no necesita credenciales GitHub.

Los stickers con sonido y otras funciones multimedia necesitan FFmpeg y FFprobe. La comprobación de inicio requiere que FFmpeg incluya `libwebp_anim` y `libopus`.

## Datos y componentes externos

La sesión de WhatsApp se crea localmente al vincular el dispositivo y no forma parte del repositorio. Configura los propietarios y claves API como variables de entorno, no en el código.

El ZIP incluye `lib/hasumiApi.js`, que inicia de forma opcional un servicio externo si existe `$HOME/mi-api/server.js`. Ese servicio no viene incluido en el ZIP. No se encontró un servidor HTTP integrado ni una configuración de puerto en el código fuente; el Dockerfile no expone un puerto ni inventa ese componente.

## Verificación

```sh
npm ci
npm run check:runtime
npm start -- --qr
```

La instalación, sintaxis y comprobaciones de FFmpeg pueden verificarse localmente. La vinculación real de WhatsApp, el envío de stickers a un dispositivo y el despliegue dentro de Homedroid requieren credenciales y acceso al servicio, por lo que deben probarse allí.
