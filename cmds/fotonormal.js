import db from '#db';

function targetUser(msg, args) {
  const mentioned = msg.mentionedJid?.find(jid =>
    typeof jid === 'string' && (jid.endsWith('@s.whatsapp.net') || jid.endsWith('@lid'))
  );
  if (mentioned) return mentioned;

  const raw = String(args[1] || '').trim();
  if (/^\d{7,15}@s\.whatsapp\.net$/.test(raw) || /^\d{7,15}@lid$/.test(raw)) return raw;
  const digits = raw.replace(/\D/g, '');
  return /^\d{7,15}$/.test(digits) ? `${digits}@s.whatsapp.net` : null;
}

function displayUser(userId) {
  return String(userId || '').split('@')[0].split(':')[0];
}

async function sendReviewQueue({ msg, sock }, prefix) {
  const reviews = db.getPhotoNormalReviewQueue(msg.chat, 10);
  if (!reviews.length) {
    await msg.reply('No hay casos de tipo de fotografía pendientes de revisión en este grupo.');
    return;
  }

  const lines = reviews.map(item =>
    `#${item.id} · @${displayUser(item.user_id)} · mensaje ${item.message_id}`
  );
  const text = [
    'Casos de fotografía que requieren revisión (no se eliminó ni sancionó):',
    ...lines,
    '',
    `Revisa el mensaje original en el grupo. Configuración: ${prefix}antifotonormal status`
  ].join('\n');
  try {
    await sock.sendMessage(msg.sender, { text, mentions: reviews.map(item => item.user_id) });
    await msg.reply('Te envié la cola de revisión por privado.');
  } catch (error) {
    console.error('[FOTONORMAL] No se pudo enviar la cola por privado:', error?.message || error);
    await msg.reply('No pude enviarte la cola por privado; revisa la configuración de privacidad de WhatsApp.');
  }
}

function help(prefix) {
  return [
    `Uso: ${prefix}antifotonormal on|off|status`,
    `${prefix}antifotonormal message <1|2|3> <texto|reset>`,
    `${prefix}fotonormal warns @usuario`,
    `${prefix}fotonormal reset @usuario`,
    `${prefix}fotonormal resetall`,
    `${prefix}fotonormal queue`
  ].join('\n');
}

export default {
  command: ['antifotonormal', 'fotonormal'],
  category: 'group',
  description: 'Configura la regla de fotos normales y consulta o reinicia advertencias del grupo.',
  isAdmin: true,
  run: async ({ msg, sock, args, isBotAdmins }) => {
    if (!msg.isGroup) return msg.reply('Este comando solo se puede usar en grupos.');

    const prefix = msg.usedPrefix ?? '.';
    const action = String(args[0] || 'status').toLowerCase();
    const chat = db.getChat(msg.chat);

    if (action === 'on') {
      db.setChat(msg.chat, 'antifotonormal', 1);
      return msg.reply(
        isBotAdmins
          ? 'Regla de fotografías normales activada para este grupo. Las fotos normales se eliminarán; Ver una vez está permitido.'
          : 'Regla activada para este grupo. El bot no es administrador: no podrá eliminar ni expulsar, y avisará a los administradores si ocurre una infracción.'
      );
    }

    if (action === 'off') {
      db.setChat(msg.chat, 'antifotonormal', 0);
      return msg.reply('Regla de fotografías normales desactivada para este grupo. No se analizarán ni acumularán infracciones.');
    }

    if (action === 'status') {
      const current = db.getChat(msg.chat);
      return msg.reply([
        `Regla de fotografías normales: ${Number(current.antifotonormal) === 1 ? 'activada' : 'desactivada'}`,
        `Casos pendientes de revisión: ${db.getPhotoNormalReviewCount(msg.chat)}`,
        'Ver una vez: permitido',
        `Mensajes personalizables: ${prefix}antifotonormal message <1|2|3> <texto|reset>`
      ].join('\n'));
    }

    if (action === 'message') {
      const number = Number(args[1]);
      if (![1, 2, 3].includes(number)) return msg.reply(`Indica el número de advertencia 1, 2 o 3.\n${help(prefix)}`);
      const value = args.slice(2).join(' ').trim();
      const field = `antifotonormalMessage${number}`;
      if (value.toLowerCase() === 'reset') {
        db.setChat(msg.chat, field, '');
        return msg.reply(`Mensaje de advertencia ${number} restaurado al texto predeterminado.`);
      }
      if (!value || value.length > 500) {
        return msg.reply(`El texto debe tener entre 1 y 500 caracteres. Puedes usar {user}, {count} y {group}.\n${help(prefix)}`);
      }
      db.setChat(msg.chat, field, value);
      return msg.reply(`Mensaje de advertencia ${number} guardado para este grupo. Variables: {user}, {count}, {group}.`);
    }

    if (action === 'warns') {
      const userId = targetUser(msg, args);
      if (!userId) return msg.reply(`Menciona a un usuario.\n${help(prefix)}`);
      const warnings = db.getPhotoNormalWarningCount(msg.chat, userId);
      return msg.reply(`@${displayUser(userId)} tiene ${warnings}/3 advertencias de fotografías normales en este grupo.`, {
        mentions: [userId]
      });
    }

    if (action === 'reset') {
      const userId = targetUser(msg, args);
      if (!userId) return msg.reply(`Menciona a un usuario.\n${help(prefix)}`);
      const removed = db.resetPhotoNormalWarnings(msg.chat, userId);
      return msg.reply(
        removed
          ? `Se reiniciaron las advertencias de @${displayUser(userId)} únicamente en este grupo.`
          : `@${displayUser(userId)} no tenía advertencias en este grupo.`,
        { mentions: [userId] }
      );
    }

    if (action === 'resetall') {
      const removed = db.resetAllPhotoNormalWarnings(msg.chat);
      return msg.reply(`Se reiniciaron las advertencias de ${removed} usuario(s) únicamente en este grupo.`);
    }

    if (action === 'queue') return sendReviewQueue({ msg, sock }, prefix);
    return msg.reply(help(prefix));
  }
};
