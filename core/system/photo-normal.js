import db from '#db';
import { normalizeJid } from '#serialize';
import { markPhotoNormalEnforced } from './moderation-coordination.js';

const VIEW_ONCE_WRAPPERS = new Set([
  'viewOnceMessage',
  'viewOnceMessageV2',
  'viewOnceMessageV2Extension'
]);
const TRANSPARENT_WRAPPERS = new Set([
  'deviceSentMessage',
  'documentWithCaptionMessage',
  'editedMessage',
  'ephemeralMessage'
]);
const METADATA_KEYS = new Set(['messageContextInfo', 'senderKeyDistributionMessage']);
const DEFAULT_MESSAGES = Object.freeze({
  1: '⚠️ {user} No está permitido enviar fotografías normales en este grupo. Utiliza la función Ver una vez de WhatsApp. Advertencia {count}/3.',
  2: '⚠️ {user} Has recibido tu segunda advertencia por enviar una fotografía normal. Una infracción más provocará tu expulsión de este grupo. Advertencia {count}/3.',
  3: '🚫 {user} Has alcanzado las tres advertencias por incumplir las normas de fotografías de este grupo.'
});
const ADMIN_ALERT_COOLDOWN_MS = 2 * 60 * 1000;
const adminAlertTimes = new Map();

function isRecord(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function containsImageMessage(content, depth = 0) {
  if (!isRecord(content)) return false;
  if (Object.hasOwn(content, 'imageMessage')) return true;
  if (depth >= 8) return Object.values(content).some(value => isRecord(value) && isRecord(value.message));
  return Object.entries(content).some(([key, value]) =>
    key !== 'contextInfo' &&
    isRecord(value) &&
    isRecord(value.message) &&
    containsImageMessage(value.message, depth + 1)
  );
}

function inspectMessageContent(content, depth = 0, viewOnce = false, uncertain = false) {
  if (!isRecord(content)) return null;
  const keys = Object.keys(content);
  if (Object.hasOwn(content, 'imageMessage')) {
    const image = content.imageMessage;
    if (!isRecord(image)) return 'review';
    if (viewOnce || image.viewOnce === true || image.viewOnceV2 === true || image.isViewOnce === true) {
      return 'view-once';
    }
    const competingContent = keys.some(key => key !== 'imageMessage' && !METADATA_KEYS.has(key));
    return uncertain || competingContent ? 'review' : 'normal';
  }
  if (depth >= 8) return containsImageMessage(content) ? 'review' : null;

  const branches = [];
  for (const [key, wrapper] of Object.entries(content)) {
    if (key === 'contextInfo' || !isRecord(wrapper) || !isRecord(wrapper.message)) continue;
    if (VIEW_ONCE_WRAPPERS.has(key)) {
      branches.push(inspectMessageContent(wrapper.message, depth + 1, true, uncertain));
    } else if (TRANSPARENT_WRAPPERS.has(key)) {
      branches.push(inspectMessageContent(wrapper.message, depth + 1, viewOnce, uncertain));
    } else if (containsImageMessage(wrapper.message, depth + 1)) {
      branches.push('review');
    }
  }

  const photoKinds = branches.filter(Boolean);
  if (!photoKinds.length) return null;
  if (photoKinds.includes('review') ||
      (photoKinds.includes('normal') && photoKinds.includes('view-once'))) {
    return 'review';
  }
  return photoKinds[0];
}

export function classifyPhotoMessage(message, messageType = '') {
  const result = inspectMessageContent(message);
  if (result) return result;
  return String(messageType).toLowerCase() === 'imagemessage' ? 'review' : 'not-photo';
}

function mayContainPhoto(msg) {
  const type = String(msg.type || '').toLowerCase();
  return type === 'imagemessage' ||
    VIEW_ONCE_WRAPPERS.has(type) ||
    containsImageMessage(msg.message);
}

function displayUser(userId) {
  return String(userId || '').split('@')[0].split(':')[0];
}

function jidAliases(jids, sock) {
  const aliases = new Set();
  for (const jid of jids) {
    if (typeof jid !== 'string') continue;
    const normalized = normalizeJid(jid);
    if (!normalized) continue;
    aliases.add(normalized);
    if (normalized.endsWith('@lid') && typeof sock?.findJidByLid === 'function') {
      try {
        const resolved = sock.findJidByLid(normalized);
        const resolvedJid = typeof resolved === 'string' ? normalizeJid(resolved) : null;
        if (resolvedJid) aliases.add(resolvedJid);
      } catch {}
    }
  }
  return aliases;
}

function participantJids(participant) {
  return [
    participant?.id,
    participant?.lid,
    participant?.phoneNumber,
    participant?.jid,
    participant?.phoneNumberAlt
  ];
}

function findGroupParticipant(groupMetadata, jids, sock) {
  const identities = jidAliases(jids, sock);
  return groupMetadata.participants.find(participant =>
    [...jidAliases(participantJids(participant), sock)].some(jid => identities.has(jid))
  );
}

function isGroupAdmin(participant) {
  return participant?.admin === 'admin' || participant?.admin === 'superadmin';
}

function isBotMessage(msg, sock) {
  const senderJids = [msg.sender, msg.key?.participant, msg.key?.participantAlt];
  const botJids = [sock?.user?.id, sock?.user?.lid];
  const senderAliases = jidAliases(senderJids, sock);
  return [...jidAliases(botJids, sock)].some(jid => senderAliases.has(jid));
}

async function getCurrentGroupMetadata(sock, groupJid) {
  if (typeof sock?.refreshGroupMetadata !== 'function') {
    console.warn('[FOTONORMAL] No hay una consulta de metadatos sin caché; se omitió la moderación.');
    return null;
  }
  try {
    const groupMetadata = await sock.refreshGroupMetadata(groupJid);
    if (!Array.isArray(groupMetadata?.participants)) {
      throw new TypeError('Baileys no devolvió la lista actual de participantes.');
    }
    return groupMetadata;
  } catch (error) {
    console.warn('[FOTONORMAL] No se pudo verificar el rol actual; se omitió la moderación:', error?.message || error);
    return null;
  }
}

function getAdminJids(groupMetadata, sock) {
  const admins = new Set();
  for (const participant of groupMetadata?.participants || []) {
    if (participant.admin !== 'admin' && participant.admin !== 'superadmin') continue;
    const direct = participant.phoneNumber || participant.id;
    if (typeof direct === 'string' && direct.endsWith('@s.whatsapp.net')) {
      admins.add(direct);
      continue;
    }
    const lid = participant.lid || participant.id;
    if (typeof lid === 'string' && lid.endsWith('@lid') && typeof sock.findJidByLid === 'function') {
      const resolved = sock.findJidByLid(lid);
      if (typeof resolved === 'string' && resolved.endsWith('@s.whatsapp.net')) admins.add(resolved);
    }
  }
  return [...admins];
}

async function notifyAdmins(context, text, kind) {
  const key = `${context.msg.chat}:${kind}`;
  const lastSent = adminAlertTimes.get(key) || 0;
  if (Date.now() - lastSent < ADMIN_ALERT_COOLDOWN_MS) return;
  adminAlertTimes.set(key, Date.now());

  const admins = getAdminJids(context.groupMetadata, context.sock);
  if (!admins.length) {
    console.warn('[FOTONORMAL] No se encontró un JID de administrador para enviar el aviso.');
    return;
  }
  const results = await Promise.allSettled(admins.map(jid => context.sock.sendMessage(jid, { text })));
  if (results.every(result => result.status === 'rejected')) {
    console.warn('[FOTONORMAL] No se pudo entregar el aviso a ningún administrador.');
  }
}

function configMessage(context, warningCount) {
  const configured = context.chat[`antifotonormalMessage${warningCount}`];
  const template = typeof configured === 'string' && configured.trim()
    ? configured.trim()
    : DEFAULT_MESSAGES[warningCount];
  const user = `@${displayUser(context.userId)}`;
  const message = template
    .replace(/\{user\}/g, user)
    .replace(/\{count\}/g, String(warningCount))
    .replace(/\{group\}/g, String(context.groupMetadata?.subject || context.msg.chat));
  return template.includes('{user}') ? message : `${user} ${message}`;
}

async function deletePhoto(context) {
  if (!context.isBotAdmins) {
    await notifyAdmins(
      context,
      `AntiFotoNormal: no se pudo eliminar la fotografía de ${displayUser(context.userId)} en "${context.groupMetadata?.subject || context.msg.chat}" porque el bot no es administrador.`,
      'no-delete-permission'
    );
    return 'delete-no-bot-admin';
  }

  try {
    await context.sock.sendMessage(context.msg.chat, {
      delete: {
        ...context.msg.key,
        remoteJid: context.msg.chat,
        fromMe: false,
        participant: context.msg.key.participant || context.userId
      }
    });
    return 'deleted';
  } catch (error) {
    console.error('[FOTONORMAL] No se pudo eliminar la fotografía:', error?.message || error);
    await notifyAdmins(
      context,
      `AntiFotoNormal: falló la eliminación de una fotografía normal de ${displayUser(context.userId)} en "${context.groupMetadata?.subject || context.msg.chat}".`,
      'delete-failed'
    );
    return 'delete-failed';
  }
}

async function sendWarning(context, warningCount) {
  try {
    await context.sock.sendMessage(context.msg.chat, {
      text: configMessage(context, warningCount),
      mentions: [context.userId]
    });
    return 'warning-sent';
  } catch (error) {
    console.error('[FOTONORMAL] No se pudo enviar la advertencia:', error?.message || error);
    await notifyAdmins(
      context,
      `AntiFotoNormal: no se pudo entregar la advertencia ${warningCount}/3 a ${displayUser(context.userId)}.`,
      'warning-failed'
    );
    return 'warning-failed';
  }
}

async function enforceViolation(context, warningCount) {
  const actions = [await deletePhoto(context), await sendWarning(context, warningCount)];
  if (warningCount >= 3) {
    if (!context.isBotAdmins) {
      actions.push('kick-no-bot-admin');
      await notifyAdmins(
        context,
        `AntiFotoNormal: ${displayUser(context.userId)} alcanzó tres advertencias en "${context.groupMetadata?.subject || context.msg.chat}", pero el bot no tiene permisos para expulsarlo.`,
        'no-kick-permission'
      );
    } else {
      try {
        const result = await context.sock.groupParticipantsUpdate(context.msg.chat, [context.userId], 'remove');
        const failed = !Array.isArray(result) || result.length === 0 || result.some(item =>
          !['200', '201'].includes(String(item?.status))
        );
        if (failed) {
          actions.push('kick-failed');
          await notifyAdmins(
            context,
            `AntiFotoNormal: no se pudo expulsar a ${displayUser(context.userId)} del grupo "${context.groupMetadata?.subject || context.msg.chat}" tras la tercera advertencia.`,
            'kick-failed'
          );
        } else {
          actions.push('kicked');
        }
      } catch (error) {
        actions.push('kick-failed');
        console.error('[FOTONORMAL] No se pudo expulsar al usuario:', error?.message || error);
        await notifyAdmins(
          context,
          `AntiFotoNormal: falló la expulsión de ${displayUser(context.userId)} del grupo "${context.groupMetadata?.subject || context.msg.chat}".`,
          'kick-failed'
        );
      }
    }
  }
  db.updatePhotoNormalEventAction(context.msg.chat, context.msg.key.id, actions.join(','));
  return actions;
}

function createContext(options, chat, groupMetadata, isBotAdmins, userId) {
  return {
    ...options,
    chat,
    groupMetadata,
    userId,
    isBotAdmins
  };
}

export async function moderateIncomingPhoto(options) {
  const { msg, sock } = options || {};
  if (!msg?.isGroup ||
      !msg.chat?.endsWith('@g.us') ||
      msg.isBot ||
      msg.fromMe ||
      msg.key?.fromMe ||
      msg.key?.remoteJid === 'status@broadcast' ||
      !msg.key?.id) {
    return null;
  }

  const userId = msg.sender || msg.key.participant;
  if (typeof userId !== 'string' || !userId) return null;
  if (isBotMessage(msg, sock)) return 'exempt-bot';

  const chat = db.getChat(msg.chat);
  if (Number(chat.antifotonormal) !== 1) return null;
  if (!mayContainPhoto(msg)) return null;

  const groupMetadata = await getCurrentGroupMetadata(sock, msg.chat);
  if (!groupMetadata) return 'role-unverified';
  const senderParticipant = findGroupParticipant(
    groupMetadata,
    [userId, msg.key.participant, msg.key.participantAlt],
    sock
  );
  if (!senderParticipant) {
    console.warn('[FOTONORMAL] El remitente no aparece en los metadatos actuales del grupo; se omitió la moderación.');
    return 'role-unverified';
  }
  if (isGroupAdmin(senderParticipant)) return 'exempt-admin';

  const kind = classifyPhotoMessage(msg.message, msg.type);
  if (kind === 'not-photo' || kind === 'view-once') return kind;

  const botParticipant = findGroupParticipant(
    groupMetadata,
    [sock?.user?.id, sock?.user?.lid],
    sock
  );
  const context = createContext({ ...options, userId }, chat, groupMetadata, isGroupAdmin(botParticipant), userId);

  if (kind === 'review') {
    const reviewId = db.recordPhotoNormalReview(msg.chat, userId, msg.key.id);
    if (reviewId !== null) {
      await notifyAdmins(
        context,
        `AntiFotoNormal: el tipo de fotografía de ${displayUser(userId)} en "${context.groupMetadata?.subject || msg.chat}" no pudo verificarse con seguridad (caso #${reviewId}). No se eliminó ni se sancionó.`,
        'photo-review'
      );
    }
    return reviewId === null ? 'duplicate' : 'review';
  }

  const warningCount = db.recordPhotoNormalViolation(msg.chat, userId, msg.key.id);
  markPhotoNormalEnforced(msg);
  if (warningCount === null) return 'duplicate';
  await enforceViolation(context, warningCount);
  return warningCount;
}

export const photoNormalDefaults = DEFAULT_MESSAGES;
