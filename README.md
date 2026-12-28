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

Requiere Node.js `>=22.13.0`, npm `>=10.9.4`, FFmpeg y FFprobe. En Windows, ejecuta `INSTALAR_YUKI_WINDOWS.bat` y después `INICIAR_YUKI_WINDOWS.bat`. En Termux, ejecuta `bash setup-termux.sh` desde la carpeta del repositorio. El script instala Node.js LTS y FFmpeg con `pkg`, instala las dependencias bloqueadas con `npm ci` y comprueba el runtime; no inicia el bot. Para el primer enlace mediante código, configura `WHATSAPP_PHONE_NUMBER` con tu número internacional y ejecuta `npm start -- --pairing-code`; también puedes usar `npm start -- --qr`. El número se lee del entorno y no se guarda en el repositorio.

En Termux puedes conservar la variable para nuevas sesiones añadiendo `export WHATSAPP_PHONE_NUMBER="TU_NUMERO_INTERNACIONAL"` a `~/.bashrc` y luego ejecutando `source ~/.bashrc`. En el primer enlace, abre WhatsApp en ese teléfono, ve a **Dispositivos vinculados > Vincular un dispositivo > Vincular con el número de teléfono** e introduce el código que muestra el bot. El enlace requiere esa confirmación en WhatsApp; el script no puede vincular la cuenta por sí solo.

La disponibilidad y compatibilidad de los paquetes nativos de npm en Android/Termux no está validada. Si la instalación o la comprobación del runtime falla, el script muestra el error y se detiene; no cambia el lockfile ni intenta compilar o sustituir módulos nativos.

Para descargar nuevas versiones de este repositorio en Termux, ejecuta `bash update-termux.sh` desde la carpeta del proyecto. Requiere un clon Git con una rama remota configurada; detén el bot primero. El actualizador aplica únicamente avances fast-forward y se detiene si encuentra cambios locales para evitar sobrescribirlos. Después instala las dependencias bloqueadas con `npm ci` y comprueba el runtime; no inicia el bot. Si es el primer enlace, configura `WHATSAPP_PHONE_NUMBER` y ejecuta `npm start -- --pairing-code`; también puedes elegir `npm start -- --qr`. Con una sesión ya vinculada, basta con ejecutar `npm start`.

`npm run check:runtime` comprueba la versión de Node.js, FFmpeg/FFprobe y los codificadores `libwebp_anim` y `libopus`; `npm start` lo ejecuta antes de iniciar el bot.

## Moderación antipornografía por grupo

La moderación está **desactivada por defecto**. Un administrador del grupo debe activar el bot como administrador y ejecutar `.antiporno on`. El comando carga NSFWJS MobileNetV2 localmente; si el modelo o sus dependencias no pueden iniciarse, el grupo permanece sin cambios. La configuración es independiente para cada grupo:

```text
.antiporno on|off|status
.antiporno warn [on|off]
.antiporno delete [on|off]
.antiporno kick [on|off]
.antiporno sanction2 warn|kick
.antiporno warnmode group|private
.antiporno threshold 0.85-0.995
.antiporno review 0.50-0.90
.antiporno queue
.antiporno resolve <id> confirm|dismiss
```

El primer caso confirmado genera una advertencia; en el segundo se aplica la sanción configurada, y en el tercero se expulsa al usuario si la expulsión automática sigue activada. Los administradores pueden cambiar avisos, eliminación, canal de advertencia y sanciones. Los usuarios administradores no se someten a la moderación automática.

Imágenes y stickers se clasifican localmente. Videos, GIF y stickers animados se muestrean en hasta cuatro fotogramas; el límite de descarga es 8 MiB. El análisis se ejecuta en un worker separado y la cola está limitada para no detener el procesamiento ordinario del bot. Los enlaces de una lista acotada de dominios explícitamente adultos se reconocen por el host. Las señales de texto y las imágenes sugestivas o con puntuación intermedia solo generan una revisión privada para los administradores: no se eliminan ni cuentan como infracción hasta que un administrador confirme la revisión. Las clases visuales `Porn`/`Hentai` solo se consideran confirmadas al superar el umbral automático del grupo; `Sexy`, arte ambiguo y fotografías neutrales nunca causan una expulsión automática por sí solos. Ningún puntaje de modelo garantiza que una imagen sea pornográfica; contenido médico, educativo, artístico y memes pueden causar falsos positivos, por lo que se recomienda mantener un umbral alto.

El clasificador no sube contenido a servicios externos ni guarda imágenes, texto o copias de medios. La descarga se limita en memoria; videos se envían a FFmpeg por tuberías, sin archivos temporales. El registro SQLite conserva únicamente grupo, usuario, clase, puntaje, estado, acción y hora durante 90 días. Para una revisión pendiente se conserva también el identificador del mensaje y participante, solo para poder borrarlo si un administrador confirma el caso; esos identificadores se eliminan al resolverla y las revisiones pendientes caducan en 24 horas. `.antiporno queue` envía la lista a quien administra por mensaje privado; si la privacidad de WhatsApp bloquea el DM, el bot no publica la lista en el grupo.

Las dependencias nuevas son `nsfwjs`, `@tensorflow/tfjs` y `buffer`. TensorFlow.js usa el backend CPU JavaScript, sin `tfjs-node`, Python ni compilación nativa; el modelo MobileNetV2 viene incluido en el paquete npm. FFmpeg ya se instala en la imagen Alpine y se utiliza para muestrear videos. El modelo es una herramienta de asistencia, no una garantía de detección; contenido mayor a 8 MiB o análisis que falle se informa a los administradores y no genera sanciones. Ejecuta `npm test` para comprobar las reglas y una clasificación real con una imagen sintética segura.

## Regla de fotografías normales

Cada grupo puede exigir que las fotografías se envíen mediante **Ver una vez**. La regla está desactivada por defecto y solo inspecciona la estructura del mensaje de Baileys: no descarga ni abre fotografías. Permite `viewOnceMessage`, `viewOnceMessageV2`, `viewOnceMessageV2Extension` y las marcas View Once conocidas; las estructuras ambiguas se envían a revisión privada de administradores, sin borrado ni sanción. Documentos, videos, stickers y GIF no se consideran fotografías normales.

Comandos para administradores del grupo:

```text
.antifotonormal on|off|status
.antifotonormal message <1|2|3> <texto|reset>
.fotonormal warns @usuario
.fotonormal reset @usuario
.fotonormal resetall
.fotonormal queue
```

Al activarla, el bot consulta los metadatos actuales de Baileys antes de clasificar cada foto candidata; no confía en roles almacenados en caché. Administradores, superadministradores/creadores y la cuenta del bot están exentos. Si no puede verificar el rol o la pertenencia actual al grupo, omite la moderación para evitar sanciones erróneas. Para los demás miembros, intenta eliminar cada foto normal, publica la advertencia correspondiente y guarda el contador por grupo y usuario en SQLite. La tercera infracción intenta expulsar al usuario solo de ese grupo. Si el bot no tiene permisos o la acción falla, informa a los administradores en lugar de afirmar que eliminó o expulsó al miembro. Los textos pueden usar `{user}`, `{count}` y `{group}`. Los contadores sobreviven reinicios; `reset` y `resetall` no borran los identificadores ya procesados, por lo que repetir la entrega de un mismo mensaje no vuelve a sancionar. Mantén `/data` en almacenamiento persistente para conservar la base de datos.

## Welcome y eventos de participantes

`.welcome on|off` activa o desactiva la bienvenida de forma independiente por grupo; `.setwelcome <texto>` configura el mensaje y `.setwelcome clear` lo elimina. Se conservan las variables existentes `@user`, `@group`, `@desc`, `@members` y `@time`. Baileys emite `group-participants.update` con `action: 'add'` tanto para incorporaciones directas como por invitación; los lotes de participantes se procesan individualmente y las entregas duplicadas se deduplican.

La foto de perfil de WhatsApp es opcional. La consulta de perfil tiene timeout; la descarga se valida y limita a 2 MiB con timeout y un reintento máximo. Si el perfil no existe, la API falla o el envío de la imagen falla, el bot envía el mismo texto sin imagen. El envío usa el buffer ya descargado, no una URL que obligue a Baileys a realizar un `fetch` implícito. El camino del código que podía producir `TypeError: fetch failed` era el envío de `{ image: { url: ... } }`, porque Baileys descarga esa URL internamente; sin el stack trace original no es posible confirmar qué host concreto falló ni excluir otra solicitud HTTP como origen del incidente. Los registros distinguen consulta de perfil, descarga por host y envío de mensaje; no registran la URL completa.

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
npm test
npm run check:runtime
npm start -- --qr
```

La instalación, sintaxis y comprobaciones de FFmpeg pueden verificarse localmente. La vinculación real de WhatsApp, el envío de stickers a un dispositivo y el despliegue dentro de Homedroid requieren credenciales y acceso al servicio, por lo que deben probarse allí.
