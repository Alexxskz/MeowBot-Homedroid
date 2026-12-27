import db from '#db';
import {
  getAntipornoClassifierStatus,
  getAntipornoQueueLength,
  moderateIncomingMessage,
  resolveAntipornoIncident,
  warmAntipornoClassifier
} from '#system/antiporno';
import { moderateIncomingPhoto } from '#system/photo-normal';

export async function before(options) {
  try {
    await moderateIncomingPhoto(options);
  } catch (error) {
    console.error('[FOTONORMAL] Error al moderar una fotografía:', error?.message || error);
  }
  moderateIncomingMessage(options);
}

function onOff(value, current) {
  if (!value) return 1;
  if (['on', 'si', 'sí', '1', 'true'].includes(value)) return 1;
  if (['off', 'no', '0', 'false'].includes(value)) return 0;
  return current;
}

function numberSetting(value, min, max) {
  const parsed = Number(value);
  return Number.isFinite(parsed) && parsed >= min && parsed <= max ? parsed : null;
}

function percent(value) {
  return `${(Number(value) * 100).toFixed(0)}%`;
}

function help(prefix) {
  return [
    `Uso: ${prefix}antiporno on|off|status`,
    `${prefix}antiporno warn [on|off]`,
    `${prefix}antiporno delete [on|off]`,
    `${prefix}antiporno kick [on|off]`,
    `${prefix}antiporno sanction2 warn|kick`,
    `${prefix}antiporno warnmode group|private`,
    `${prefix}antiporno threshold 0.85-0.995`,
    `${prefix}antiporno review 0.50-0.90`,
    `${prefix}antiporno queue`,
    `${prefix}antiporno resolve <id> confirm|dismiss`
  ].join('\n');
}

async function sendReviewQueue({ msg, sock }, prefix) {
  const reviews = db.getAntipornoReviewQueue(msg.chat, 10);
  if (!reviews.length) {
    await msg.reply('No hay revisiones antipornografía pendientes en este grupo.');
    return;
  }
  const dateFormat = new Intl.DateTimeFormat('es-CO', {
    timeZone: 'America/Bogota',
    dateStyle: 'short',
    timeStyle: 'short'
  });
  const lines = reviews.map(item =>
    `#${item.id} · @${item.user_id.split('@')[0]} · ${item.class_name} ${percent(item.score)} · ${dateFormat.format(new Date(item.created_at))}`
  );
  const text = [
    'Revisiones pendientes (no se aplicó sanción):',
    ...lines,
    '',
    `Confirma o descarta: ${prefix}antiporno resolve <id> confirm|dismiss`
  ].join('\n');
  try {
    await sock.sendMessage(msg.sender, { text, mentions: reviews.map(item => item.user_id) });
    await msg.reply('Te envié la cola de revisión por privado.');
  } catch (error) {
    console.error('[ANTIPORNO] No se pudo enviar la cola por privado:', error?.message || error);
    await msg.reply('No pude enviarte la cola por privado; revisa la configuración de privacidad de WhatsApp.');
  }
}

export default {
  command: ['antiporno', 'antipornografia'],
  category: 'group',
  description: 'Configura y revisa la moderación automática de contenido sexual explícito.',
  isAdmin: true,
  run: async ({ msg, sock, args, groupMetadata, isBotAdmins }) => {
    if (!msg.isGroup) return msg.reply('Este comando solo se puede usar en grupos.');

    const prefix = msg.usedPrefix ?? '.';
    const action = String(args[0] || 'status').toLowerCase();
    let chat = db.getChat(msg.chat);

    if (action === 'on') {
      if (!isBotAdmins) return msg.reply('El bot debe ser administrador del grupo para activar la moderación.');
      try {
        await warmAntipornoClassifier();
        db.setChat(msg.chat, 'antiporno', 1);
        return msg.reply('Moderación antipornografía activada para este grupo. El análisis usa un modelo local.');
      } catch (error) {
        console.error('[ANTIPORNO] No se pudo iniciar el clasificador local:', error?.message || error);
        return msg.reply(`No se activó la moderación porque el clasificador local no está disponible: ${error.message}`);
      }
    }

    if (action === 'off') {
      db.setChat(msg.chat, 'antiporno', 0);
      return msg.reply('Moderación antipornografía desactivada para este grupo.');
    }

    if (action === 'status') {
      chat = db.getChat(msg.chat);
      const enabled = Number(chat.antiporno) === 1;
      return msg.reply([
        `Moderación antipornografía: ${enabled ? 'activada' : 'desactivada'}`,
        `Clasificador local: ${getAntipornoClassifierStatus()}`,
        `Medios en cola: ${getAntipornoQueueLength()}`,
        `Eliminar contenido explícito: ${Number(chat.antipornoDelete) === 1 ? 'sí' : 'no'}`,
        `Avisos: ${Number(chat.antipornoWarn) === 1 ? chat.antipornoWarnMode : 'desactivados'}`,
        `Sanción en la 2.ª infracción: ${chat.antipornoStrike2}`,
        `Expulsión en la 3.ª infracción: ${Number(chat.antipornoKick) === 1 ? 'activada' : 'desactivada'}`,
        `Umbral automático: ${percent(chat.antipornoThreshold)}`,
        `Umbral de revisión: ${percent(chat.antipornoReviewThreshold)}`
      ].join('\n'));
    }

    if (action === 'warn' || action === 'delete' || action === 'kick') {
      const field = {
        warn: 'antipornoWarn',
        delete: 'antipornoDelete',
        kick: 'antipornoKick'
      }[action];
      const next = onOff(String(args[1] || '').toLowerCase(), Number(chat[field]));
      if (next === Number(chat[field]) && args[1] && !['on', 'si', 'sí', '1', 'true', 'off', 'no', '0', 'false'].includes(String(args[1]).toLowerCase())) {
        return msg.reply(`Valor inválido.\n${help(prefix)}`);
      }
      db.setChat(msg.chat, field, next);
      const labels = { warn: 'avisos', delete: 'eliminación automática', kick: 'expulsión en la tercera infracción' };
      return msg.reply(`${labels[action]} ${next ? 'activados' : 'desactivados'} para este grupo.`);
    }

    if (action === 'sanction2') {
      const value = String(args[1] || '').toLowerCase();
      if (!['warn', 'kick'].includes(value)) return msg.reply(`La sanción de la segunda infracción debe ser warn o kick.\n${help(prefix)}`);
      db.setChat(msg.chat, 'antipornoStrike2', value);
      return msg.reply(`Sanción de la segunda infracción configurada: ${value}.`);
    }

    if (action === 'warnmode') {
      const value = String(args[1] || '').toLowerCase();
      if (!['group', 'private'].includes(value)) return msg.reply(`Usa group o private.\n${help(prefix)}`);
      db.setChat(msg.chat, 'antipornoWarnMode', value);
      return msg.reply(`Los avisos se enviarán por ${value === 'group' ? 'el grupo' : 'mensaje privado'}.`);
    }

    if (action === 'threshold' || action === 'review') {
      const value = numberSetting(args[1], action === 'threshold' ? 0.85 : 0.5, action === 'threshold' ? 0.995 : 0.9);
      if (value === null) return msg.reply(`El umbral indicado está fuera del rango permitido.\n${help(prefix)}`);
      const current = db.getChat(msg.chat);
      if (action === 'threshold' && value <= Number(current.antipornoReviewThreshold)) {
        return msg.reply('El umbral automático debe ser mayor que el umbral de revisión.');
      }
      if (action === 'review' && value >= Number(current.antipornoThreshold)) {
        return msg.reply('El umbral de revisión debe ser menor que el umbral automático.');
      }
      db.setChat(msg.chat, action === 'threshold' ? 'antipornoThreshold' : 'antipornoReviewThreshold', value);
      return msg.reply(`${action === 'threshold' ? 'Umbral automático' : 'Umbral de revisión'} configurado en ${percent(value)}.`);
    }

    if (action === 'queue') {
      return sendReviewQueue({ msg, sock }, prefix);
    }

    if (action === 'resolve') {
      const incidentId = Number(args[1]);
      const decision = String(args[2] || '').toLowerCase();
      if (!Number.isSafeInteger(incidentId) || incidentId < 1 || !['confirm', 'dismiss'].includes(decision)) {
        return msg.reply(`Uso: ${prefix}antiporno resolve <id> confirm|dismiss`);
      }
      try {
        const result = await resolveAntipornoIncident(
          { sock, msg, groupMetadata, isBotAdmins },
          incidentId,
          decision
        );
        if (!result.ok && result.reason === 'disabled') {
          return msg.reply('Activa la moderación antipornografía antes de resolver revisiones.');
        }
        if (!result.ok) return msg.reply('La revisión no existe, ya fue resuelta o expiró.');
        if (decision === 'dismiss') return msg.reply(`Revisión #${incidentId} descartada; no se registró una infracción.`);
        return msg.reply(`Revisión #${incidentId} confirmada como infracción ${result.strike}; se aplicó la sanción configurada.`);
      } catch (error) {
        console.error('[ANTIPORNO] No se pudo resolver la revisión:', error?.message || error);
        return msg.reply(`No se pudo resolver la revisión: ${error.message}`);
      }
    }

    return msg.reply(help(prefix));
  }
};
