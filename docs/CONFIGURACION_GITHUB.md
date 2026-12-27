# Configuración de colaboración en GitHub

Estas acciones requieren que el propietario o una persona administradora las aplique en GitHub. No se cambiaron permisos, ramas ni reglas remotas durante la preparación de estos archivos.

## Invitar colaboradores

1. Abre **Alexxskz/MeowBot-Homedroid → Settings → Collaborators → Add people**.
2. Busca y confirma personalmente la cuenta de cada desarrollador; envía la invitación.
3. Asigna **Write** a quienes implementen cambios, **Maintain** solo a responsables de mantenimiento y **Admin** únicamente al propietario/administrador principal.
4. Revisa los accesos periódicamente y retira los que ya no se necesiten. No compartas una cuenta propietaria.

## Ramas

- `main`: versión estable y despliegues aprobados.
- `develop`: integración ordinaria. Créala desde `main` en **Code → Branches → New branch** (o usando la opción equivalente de GitHub) antes de invitar al equipo.
- `feature/*`: funcionalidad, desde `develop`, PR hacia `develop`.
- `fix/*`: corrección ordinaria, desde `develop`, PR hacia `develop`.
- `hotfix/*`: corrección urgente, desde `main`, PR hacia `main`; una vez integrada, abre un PR de sincronización `main` → `develop`.

Los colaboradores deben crear ramas de trabajo y no hacer push directo a `main`. Revisa que `main` sea la rama predeterminada en **Settings → General → Default branch**.

## Proteger `main`

En **Settings → Rules → Rulesets → New branch ruleset** (o **Settings → Branches → Add branch protection rule** si esa es la interfaz disponible):

1. Nombra la regla, habilítala y aplica el patrón de rama `main`.
2. Activa **Require a pull request before merging** y exige al menos una aprobación. Mantén la aprobación de un revisor distinto del autor cuando el tamaño del equipo lo permita.
3. Activa **Block force pushes** y **Restrict deletions**. No agregues colaboradores como excepciones de bypass.
4. Puedes exigir que se resuelvan conversaciones de revisión. No marques todavía una comprobación de estado como obligatoria.
5. Después de que `.github/workflows/ci.yml` haya terminado correctamente en GitHub, edita la regla y exige el check llamado **Validate**. Verifica que GitHub muestre ese nombre exacto como comprobación disponible antes de guardarlo.
6. Guarda y prueba el flujo con un PR pequeño; confirma que un push directo a `main` se rechaza y que un PR puede completar las comprobaciones.

La protección de `main` no debe requerir checks inexistentes: hacerlo puede bloquear todas las integraciones. Si se decide proteger `develop`, exigir PR allí también, pero mantener libres las ramas `feature/*`, `fix/*` y `hotfix/*` para su autor.

## Actions y comprobaciones

El workflow **CI** valida los manifiestos JSON, instala las dependencias con `npm ci`, revisa la sintaxis de los archivos JavaScript seguidos por Git, comprueba Node.js/FFmpeg/FFprobe y ejecuta `npm test`. Usa permisos de contenido de solo lectura y no necesita secretos. El resultado requerido propuesto para la regla de `main` es el job **Validate**, una vez que exista.

Si el workflow no aparece o falla en su primera ejecución, revisa **Actions** y resuelve el error antes de marcarlo como requerido. No añadas secretos al workflow para ejecutar pruebas que dependen de una cuenta real de WhatsApp.
