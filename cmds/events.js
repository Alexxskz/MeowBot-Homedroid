import { normalizeJid, resolveParticipantJid, resolveJidSync, deleteCachedMeta, setCachedMeta } from '#serialize';
import moment from 'moment-timezone';
import db from '#db';

const PARTICIPANT_EVENTS = new Set(['add', 'remove', 'leave', 'promote', 'demote']);
const RECENT_EVENT_TTL_MS = 60_000;
const MAX_RECENT_EVENTS = 5000;
const AVATAR_TIMEOUT_MS = 8000;
const AVATAR_MAX_BYTES = 2 * 1024 * 1024;
const attachedSockets = new WeakSet();
const recentMemberEvents = new Map();

const wait = ms => new Promise(resolve => setTimeout(resolve, ms));

function resolveEventParticipant(participant, sock) {
  if (typeof participant === 'string') return resolveJidSync(participant, sock) || participant;
  if (!participant || typeof participant !== 'object') return '';
  return resolveParticipantJid(participant, sock) ||
    normalizeJid(participant.id || participant.phoneNumber || participant.jid || participant.lid || '') ||
    '';
}

function claimMemberEvent(groupJid, action, participantJid) {
  const normalizedAction = action === 'add' ? 'join' : 'leave';
  const normalizedJid = normalizeJid(participantJid) || participantJid;
  const key = `${groupJid}\u0000${normalizedJid}`;
  const now = Date.now();
  const previous = recentMemberEvents.get(key);
  if (previous?.action === normalizedAction && now - previous.at < RECENT_EVENT_TTL_MS) {
    return false;
  }

  recentMemberEvents.set(key, { action: normalizedAction, at: now });
  if (recentMemberEvents.size > MAX_RECENT_EVENTS) {
    for (const [eventKey, event] of recentMemberEvents) {
      if (now - event.at >= RECENT_EVENT_TTL_MS) recentMemberEvents.delete(eventKey);
    }
    while (recentMemberEvents.size > MAX_RECENT_EVENTS) {
      recentMemberEvents.delete(recentMemberEvents.keys().next().value);
    }
  }
  return true;
}

async function getCurrentGroupMetadata(sock, groupJid) {
  let lastError = new Error('Baileys devolvió metadatos sin participantes.');
  for (let attempt = 1; attempt <= 3; attempt++) {
    try {
      const metadata = typeof sock.refreshGroupMetadata === 'function'
        ? await sock.refreshGroupMetadata(groupJid)
        : await sock.groupMetadata(groupJid);
      if (Array.isArray(metadata?.participants) && metadata.participants.length > 0) {
        setCachedMeta(groupJid, metadata);
        return metadata;
      }
      lastError = new Error('Baileys devolvió metadatos sin participantes.');
    } catch (error) {
      lastError = error;
    }
    if (attempt < 3) await wait(500);
  }

  console.warn(`[WELCOME] No se pudo obtener metadata actual del grupo: ${lastError?.message || lastError}`);
  return null;
}

async function readAvatarResponse(response) {
  const contentType = response.headers?.get('content-type') || '';
  if (!/^image\//i.test(contentType)) {
    throw new Error(`Tipo de contenido de avatar no válido: ${contentType || 'desconocido'}`);
  }

  const contentLength = Number(response.headers?.get('content-length'));
  if (Number.isFinite(contentLength) && contentLength > AVATAR_MAX_BYTES) {
    throw new Error(`El avatar excede el límite de ${AVATAR_MAX_BYTES} bytes.`);
  }

  if (!response.body?.getReader) {
    const buffer = Buffer.from(await response.arrayBuffer());
    if (buffer.length > AVATAR_MAX_BYTES) throw new Error('El avatar excede el límite permitido.');
    if (!buffer.length) throw new Error('La respuesta del avatar está vacía.');
    return buffer;
  }

  const reader = response.body.getReader();
  const chunks = [];
  let totalBytes = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      totalBytes += value.byteLength;
      if (totalBytes > AVATAR_MAX_BYTES) {
        try { await reader.cancel(); } catch {}
        throw new Error('El avatar excede el límite permitido.');
      }
      chunks.push(Buffer.from(value));
    }
  } finally {
    reader.releaseLock();
  }

  if (!totalBytes) throw new Error('La respuesta del avatar está vacía.');
  return Buffer.concat(chunks, totalBytes);
}

function shouldRetryAvatarFetch(error) {
  return error?.name === 'TypeError' ||
    error?.name === 'AbortError' ||
    error?.name === 'TimeoutError' ||
    error?.retryable === true;
}

async function getWelcomeAvatar(sock, jid) {
  if (typeof sock.profilePictureUrl !== 'function') {
    console.warn('[WELCOME] Baileys no ofrece profilePictureUrl; se enviará solo texto.');
    return null;
  }

  let avatarUrl;
  try {
    avatarUrl = await sock.profilePictureUrl(jid, 'image', AVATAR_TIMEOUT_MS);
  } catch (error) {
    console.warn(`[WELCOME] Falló la consulta de avatar de WhatsApp: ${error?.message || error}`);
    return null;
  }
  if (!avatarUrl) return null;

  let parsedUrl;
  try {
    parsedUrl = new URL(avatarUrl);
    if (!['http:', 'https:'].includes(parsedUrl.protocol)) {
      throw new Error('El perfil devolvió un esquema de URL no permitido.');
    }
  } catch (error) {
    console.warn(`[WELCOME] Baileys devolvió una URL de avatar no válida: ${error?.message || error}`);
    return null;
  }

  for (let attempt = 1; attempt <= 2; attempt++) {
    try {
      const response = await fetch(parsedUrl, { signal: AbortSignal.timeout(AVATAR_TIMEOUT_MS) });
      if (!response.ok) {
        const error = new Error(`HTTP ${response.status}`);
        error.retryable = response.status === 429 || response.status >= 500;
        try { await response.body?.cancel(); } catch {}
        throw error;
      }
      return await readAvatarResponse(response);
    } catch (error) {
      if (attempt < 2 && shouldRetryAvatarFetch(error)) {
        await wait(250);
        continue;
      }
      console.warn(`[WELCOME] Falló la descarga del avatar desde ${parsedUrl.host}: ${error?.message || error}`);
      return null;
    }
  }
  return null;
}

function getTimeLabel() {
  const now = new Date();
  const colombianTime = new Date(now.toLocaleString('en-US', { timeZone: 'America/Bogota' }));
  const date = colombianTime
    .toLocaleDateString('en-GB', { day: '2-digit', month: 'short', year: 'numeric' })
    .replace(/,/g, '');
  const time = moment.tz('America/Bogota').format('hh:mm A');
  return `${date} ${time}`;
}

function getMemberMessage(action, customMessage, phone, metadata, memberCount) {
  const groupName = metadata?.subject || 'este grupo';
  const description = metadata?.desc || 'Sin descripción';
  const values = {
    '@user': `@${phone}`,
    '@group': groupName,
    '@desc': description,
    '@members': String(memberCount),
    '@time': getTimeLabel()
  };

  if (customMessage?.trim()) {
    return customMessage.replace(/@user|@group|@desc|@members|@time/g, token => values[token]);
  }
  if (action === 'add') {
    return `ㅤ    ꒰  ㅤ ✿ ㅤ \`W𝖾𝗅𝖼𝗈𝗆𝖾\` ㅤ ⫏⫏  ꒱
ㅤ    ⿻ ㅤ 性 ㅤ \`B𝗂𝖾𝗇𝗏𝖾𝗇𝗂𝖽𝗈\` ㅤ ✿

> ₊· ⫏⫏ ㅤ N𝗈𝗆𝖻𝗋𝖾 › @${phone}
> ₊· ⫏⫏ ㅤ G𝗋𝗎𝗉𝗈 › ${groupName}

ㅤ    ꒰  ㅤ ✿ ㅤ \`I𝗇𝖿𝗈\` ㅤ ⫏⫏  ꒱
ㅤ    ⿻ ㅤ 性 ㅤ Usa /menu para ver los comandos ㅤ ✿

> ₊· ⫏⫏ ㅤ A𝗁𝗈𝗋𝖺 𝗌𝗈𝗆𝗈𝗌 › ${memberCount} miembros`;
  }
  return `ㅤ    ꒰  ㅤ ✿ ㅤ \`G𝗈𝗈𝖽𝖻𝗒𝖾\` ㅤ ⫏⫏  ꒱
ㅤ    ⿻ ㅤ 性 ㅤ \`H𝖺𝗌𝗍𝖺 𝗉𝗋𝗈𝗇𝗍𝗈\` ㅤ ✿

> ₊· ⫏⫏ ㅤ N𝗈𝗆𝖻𝗋𝖾 › @${phone}
> ₊· ⫏⫏ ㅤ G𝗋𝗎𝗉𝗈 › ${groupName}

> ₊· ⫏⫏ ㅤ Ojalá que vuelva pronto
> ₊· ⫏⫏ ㅤ A𝗁𝗈𝗋𝖺 𝗌𝗈𝗆𝗈𝗌 › ${memberCount} miembros`;
}

async function sendMemberMessage(sock, groupJid, participantJid, caption) {
  const mentions = [participantJid];
  const avatar = await getWelcomeAvatar(sock, participantJid);
  if (avatar) {
    try {
      await sock.sendMessage(groupJid, { image: avatar, caption, mentions });
      return;
    } catch (error) {
      console.warn(`[WELCOME] Falló el envío con avatar; se intentará solo texto: ${error?.message || error}`);
    }
  }
  await sock.sendMessage(groupJid, { text: caption, mentions });
}

function isPrimaryBot(chat, botId) {
  if (!chat?.primaryBot) return true;
  return normalizeJid(String(chat.primaryBot)) === botId;
}

export async function handleGroupParticipantsUpdate(sock, event) {
  if (!sock || !event || typeof event.id !== 'string' || !PARTICIPANT_EVENTS.has(event.action)) return;
  deleteCachedMeta(event.id);

  const botId = normalizeJid(sock.user?.id || '');
  if (!botId) {
    console.warn('[WELCOME] No se pudo determinar el JID del bot para procesar el evento.');
    return;
  }

  const chat = db.getChat(event.id) || {};
  const settings = db.getSettings(botId) || {};
  if ((settings.self ?? false) || (chat.isMute ?? false)) return;
  const handlesMemberMessages = isPrimaryBot(chat, botId);

  const participants = Array.isArray(event.participants) ? event.participants : [];
  const shouldWelcome = handlesMemberMessages && event.action === 'add' && Boolean(chat.welcome);
  const shouldGoodbye = handlesMemberMessages && ['remove', 'leave'].includes(event.action) && Boolean(chat.goodbye);
  const metadata = shouldWelcome || shouldGoodbye
    ? await getCurrentGroupMetadata(sock, event.id)
    : null;
  const memberCount = metadata?.participants?.length ?? 0;

  const processParticipant = async participant => {
    const jid = resolveEventParticipant(participant, sock);
    if (!jid) {
      console.warn(`[WELCOME] Baileys envió un participante sin JID válido en ${event.id}.`);
      return;
    }
    const phone = jid.split('@')[0].split(':')[0];

    if (['remove', 'leave'].includes(event.action)) {
      try {
        const user = db.getChatUser(event.id, jid);
        if (user && typeof user.afk === 'number' && user.afk > -1) {
          db.setChatUser(event.id, jid, 'afk', -1);
          db.setChatUser(event.id, jid, 'afkReason', '');
        }
      } catch (error) {
        console.error(`[EVENT] No se pudo limpiar el estado AFK de ${jid}: ${error?.message || error}`);
      }
    }

    if (!shouldWelcome && !shouldGoodbye) return;
    if (!claimMemberEvent(event.id, event.action, jid)) return;

    const action = shouldWelcome ? 'add' : 'remove';
    const message = getMemberMessage(
      action,
      action === 'add' ? chat.sWelcome : chat.sGoodbye,
      phone,
      metadata,
      memberCount
    );
    try {
      await sendMemberMessage(sock, event.id, jid, message);
    } catch (error) {
      console.error(`[WELCOME] No se pudo enviar el mensaje ${action === 'add' ? 'de bienvenida' : 'de despedida'}: ${error?.message || error}`);
    }
  };

  let nextParticipant = 0;
  const concurrency = Math.min(4, participants.length);
  await Promise.all(Array.from({ length: concurrency }, async () => {
    while (nextParticipant < participants.length) {
      const participant = participants[nextParticipant++];
      try {
        await processParticipant(participant);
      } catch (error) {
        console.error(`[EVENT] No se pudo procesar un participante de ${event.id}: ${error?.message || error}`);
      }
    }
  }));
}

export default async function events(sock) {
  if (!sock?.ev?.on || attachedSockets.has(sock)) return;
  attachedSockets.add(sock);
  sock.ev.on('group-participants.update', async event => {
    try {
      await handleGroupParticipantsUpdate(sock, event);
    } catch (error) {
      console.error(`[EVENT] Falló group-participants.update en ${event?.id || 'grupo desconocido'}: ${error?.message || error}`);
    }
  });
}
