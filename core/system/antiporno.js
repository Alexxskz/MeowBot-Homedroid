import { spawn } from 'node:child_process';
import { Worker } from 'node:worker_threads';
import { downloadContentFromMessage } from 'baileys';
import db from '#db';
import { isPhotoNormalEnforced } from './moderation-coordination.js';
import {
  analyzeText,
  assessPredictions,
  mergeFramePredictions,
  readBoundedBuffer,
  sanctionForStrike,
  splitJpegFrames
} from './antiporno-policy.js';

const MAX_MEDIA_BYTES = 8 * 1024 * 1024;
const MAX_FRAME_OUTPUT_BYTES = 4 * 1024 * 1024;
const MAX_VIDEO_FRAMES = 4;
const MAX_QUEUED_MEDIA = 12;
const INCIDENT_RETENTION_MS = 90 * 24 * 60 * 60 * 1000;
const REVIEW_ALERT_COOLDOWN_MS = 2 * 60 * 1000;

let classifierWorker;
let classifierState = 'not-loaded';
let classifierRequestId = 0;
let mediaQueueRunning = false;
const classifierRequests = new Map();
const mediaQueue = [];
const seenMessages = new Map();
const alertTimes = new Map();

function onWorkerFailure(worker, error) {
  if (classifierWorker === worker) {
    classifierWorker = null;
    classifierState = 'error';
  }
  for (const [id, request] of classifierRequests) {
    if (request.worker !== worker) continue;
    clearTimeout(request.timeout);
    classifierRequests.delete(id);
    request.reject(error);
  }
}

function getClassifierWorker() {
  if (classifierWorker) return classifierWorker;
  classifierState = 'loading';
  const worker = new Worker(new URL('../../scripts/nsfw-classifier-worker.js', import.meta.url), { type: 'module' });
  classifierWorker = worker;
  worker.unref();
  worker.on('message', response => {
    const request = classifierRequests.get(response?.id);
    if (!request) return;
    classifierRequests.delete(response.id);
    clearTimeout(request.timeout);
    if (response.ok) {
      classifierState = 'ready';
      request.resolve(response.result);
    } else {
      if (request.action === 'warm') classifierState = 'error';
      request.reject(new Error(response.error || 'Falló el clasificador local.'));
    }
  });
  worker.on('error', error => onWorkerFailure(worker, error));
  worker.on('exit', code => {
    if (classifierWorker !== worker) return;
    if (code !== 0) {
      onWorkerFailure(worker, new Error(`El trabajador del clasificador terminó con código ${code}.`));
      return;
    }
    classifierWorker = null;
    if (classifierState === 'loading') classifierState = 'error';
  });
  return worker;
}

function classifierRequest(action, frames = []) {
  const worker = getClassifierWorker();
  const id = ++classifierRequestId;
  return new Promise((resolve, reject) => {
    const timeoutMs = action === 'warm' ? 120_000 : 60_000;
    const timeout = setTimeout(() => {
      classifierRequests.delete(id);
      const error = new Error('El análisis local excedió el tiempo límite.');
      if (classifierWorker === worker) {
        classifierWorker = null;
        classifierState = 'error';
      }
      worker.terminate().catch(() => {});
      reject(error);
    }, timeoutMs);
    classifierRequests.set(id, { resolve, reject, timeout, worker, action });
    try {
      const transferableFrames = frames.map(frame => Uint8Array.from(frame));
      worker.postMessage({ id, action, frames: transferableFrames }, transferableFrames.map(frame => frame.buffer));
    } catch (error) {
      clearTimeout(timeout);
      classifierRequests.delete(id);
      reject(error);
    }
  });
}

export async function warmAntipornoClassifier() {
  await classifierRequest('warm');
  return classifierState;
}

export async function classifyAntipornoFrames(frames) {
  if (!Array.isArray(frames) || frames.length < 1 || frames.length > MAX_VIDEO_FRAMES) {
    throw new RangeError(`El clasificador acepta entre 1 y ${MAX_VIDEO_FRAMES} fotogramas.`);
  }
  return classifierRequest('classify', frames);
}

export async function shutdownAntipornoClassifier() {
  const worker = classifierWorker;
  if (!worker) return;
  classifierWorker = null;
  classifierState = 'not-loaded';
  onWorkerFailure(worker, new Error('El clasificador fue cerrado.'));
  await worker.terminate();
}

export function getAntipornoClassifierStatus() {
  return classifierState;
}

export function getAntipornoQueueLength() {
  return mediaQueue.length + (mediaQueueRunning ? 1 : 0);
}

function groupConfig(chat) {
  const threshold = Number(chat?.antipornoThreshold);
  const reviewThreshold = Number(chat?.antipornoReviewThreshold);
  return {
    antiporno: Number(chat?.antiporno) === 1 || chat?.antiporno === true,
    antipornoDelete: Number(chat?.antipornoDelete) !== 0,
    antipornoWarn: Number(chat?.antipornoWarn) !== 0,
    antipornoWarnMode: chat?.antipornoWarnMode === 'private' ? 'private' : 'group',
    antipornoStrike2: chat?.antipornoStrike2 === 'kick' ? 'kick' : 'warn',
    antipornoKick: Number(chat?.antipornoKick) !== 0,
    threshold: Number.isFinite(threshold) ? threshold : 0.96,
    reviewThreshold: Number.isFinite(reviewThreshold) ? reviewThreshold : 0.75
  };
}

function isVisualMessage(msg) {
  const type = String(msg?.type || '').toLowerCase();
  const mime = String(msg?.msg?.mimetype || msg?.mime || '').toLowerCase();
  return /^(image|video)\//.test(mime)
    || ['imagemessage', 'videomessage', 'stickermessage', 'gifmessage'].includes(type)
    || (type === 'documentmessage' && /^(image|video)\//.test(mime));
}

export function shouldSampleFrames(msg) {
  const type = String(msg?.type || '').toLowerCase();
  const mime = String(msg?.msg?.mimetype || msg?.mime || '').toLowerCase();
  return type === 'videomessage'
    || type === 'gifmessage'
    || type === 'stickermessage'
    || mime.startsWith('video/')
    || mime === 'image/gif'
    || Boolean(msg?.msg?.gifPlayback || msg?.msg?.isAnimated || msg?.isAnimated);
}

function downloadType(msg) {
  const type = String(msg?.type || '').toLowerCase();
  const mime = String(msg?.msg?.mimetype || msg?.mime || '').toLowerCase();
  if (type === 'stickermessage') return 'sticker';
  if (type === 'documentmessage') return 'document';
  if (type === 'videomessage' || type === 'gifmessage' || mime.startsWith('video/')) return 'video';
  return 'image';
}

function reportedFileSize(msg) {
  const raw = msg?.msg?.fileLength ?? msg?.size;
  if (raw == null) return null;
  const size = Number(raw?.toString?.() ?? raw);
  return Number.isFinite(size) && size > 0 ? size : null;
}

function markMessageSeen(msg) {
  const id = msg?.key?.id;
  if (!id) return false;
  const key = `${msg.chat}:${id}`;
  const now = Date.now();
  for (const [seenKey, seenAt] of seenMessages) {
    if (now - seenAt > 10 * 60 * 1000) seenMessages.delete(seenKey);
  }
  if (seenMessages.has(key)) return true;
  seenMessages.set(key, now);
  if (seenMessages.size > 5000) seenMessages.delete(seenMessages.keys().next().value);
  return false;
}

async function notifyAdmins(context, text, kind = 'review') {
  const key = `${context.msg.chat}:${kind}`;
  const lastSent = alertTimes.get(key) || 0;
  if (Date.now() - lastSent < REVIEW_ALERT_COOLDOWN_MS) return;
  alertTimes.set(key, Date.now());

  const admins = (context.groupMetadata?.participants || [])
    .filter(participant => participant.admin === 'admin' || participant.admin === 'superadmin')
    .map(participant => participant.phoneNumber || participant.id)
    .filter(jid => typeof jid === 'string' && jid.endsWith('@s.whatsapp.net'));
  if (!admins.length) {
    console.warn('[ANTIPORNO] No se pudo avisar a los administradores: no hay JID de administrador disponible.');
    return;
  }

  const results = await Promise.allSettled(admins.map(jid => context.sock.sendMessage(jid, { text })));
  if (results.every(result => result.status === 'rejected')) {
    console.warn('[ANTIPORNO] No se pudo entregar el aviso privado a ningún administrador.');
  }
}

function displayUser(userId) {
  return String(userId || '').split('@')[0].split(':')[0];
}

async function sendWarning(context, userId, strike, className) {
  const message = `Se detectó contenido no permitido por la regla antipornografía (${className}). Esta es la infracción ${strike}; revisa las reglas del grupo.`;
  if (context.config.antipornoWarnMode === 'private') {
    await context.sock.sendMessage(userId, { text: message });
    return 'warn-private';
  }
  await context.sock.sendMessage(context.msg.chat, {
    text: `@${displayUser(userId)} ${message}`,
    mentions: [userId]
  });
  return 'warn-group';
}

async function deleteMessage(context, key) {
  if (!context.config.antipornoDelete) return 'delete-disabled';
  if (!context.isBotAdmins) return 'delete-no-bot-admin';
  try {
    await context.sock.sendMessage(context.msg.chat, { delete: key });
    return 'deleted';
  } catch (error) {
    console.error('[ANTIPORNO] No se pudo eliminar el mensaje:', error?.message || error);
    return 'delete-failed';
  }
}

async function enforceConfirmed(context, finding, strike, incidentId, messageKey = context.msg.key) {
  const actions = [await deleteMessage(context, {
    remoteJid: context.msg.chat,
    fromMe: false,
    id: messageKey?.id,
    participant: messageKey?.participant || context.userId
  })];
  const sanction = sanctionForStrike(strike, context.config);

  if (sanction === 'kick') {
    if (!context.isBotAdmins) {
      actions.push('kick-no-bot-admin');
      if (context.config.antipornoWarn) {
        try { actions.push(await sendWarning(context, context.userId, strike, finding.className)); }
        catch (error) {
          actions.push('warn-failed');
          console.error('[ANTIPORNO] No se pudo enviar la advertencia:', error?.message || error);
        }
      }
    } else {
      try {
        await context.sock.groupParticipantsUpdate(context.msg.chat, [context.userId], 'remove');
        actions.push('kicked');
        await context.sock.sendMessage(context.msg.chat, {
          text: `Se expulsó a @${displayUser(context.userId)} tras acumular ${strike} infracciones confirmadas de la regla antipornografía.`,
          mentions: [context.userId]
        });
      } catch (error) {
        actions.push('kick-failed');
        console.error('[ANTIPORNO] No se pudo aplicar la expulsión:', error?.message || error);
        if (context.config.antipornoWarn) {
          try { actions.push(await sendWarning(context, context.userId, strike, finding.className)); }
          catch (warningError) {
            actions.push('warn-failed');
            console.error('[ANTIPORNO] No se pudo enviar la advertencia alternativa:', warningError?.message || warningError);
          }
        }
      }
    }
  } else if (context.config.antipornoWarn) {
    try {
      actions.push(await sendWarning(context, context.userId, strike, finding.className));
    } catch (error) {
      actions.push('warn-failed');
      console.error('[ANTIPORNO] No se pudo enviar la advertencia:', error?.message || error);
      await notifyAdmins(context, `AntiPorn: no se pudo entregar una advertencia a ${displayUser(context.userId)}.`, 'delivery');
    }
  } else {
    actions.push('warning-disabled');
  }

  db.updateAntipornoIncidentAction(incidentId, `strike-${strike}:${actions.join(',')}`);
  return actions;
}

async function handleFinding(context, finding) {
  if (isPhotoNormalEnforced(context.msg)) return;
  const latestChat = db.getChat(context.msg.chat);
  context.config = groupConfig(latestChat);
  if (!context.config.antiporno) return;

  if (finding.status === 'review') {
    const incidentId = db.recordAntipornoIncident({
      chatId: context.msg.chat,
      userId: context.userId,
      messageId: context.msg.key?.id,
      participantId: context.msg.key?.participant || context.userId,
      className: finding.className,
      score: finding.score,
      status: 'review',
      action: 'pending-review'
    });
    const groupName = context.groupMetadata?.subject || context.msg.chat;
    await notifyAdmins(
      context,
      `Revisión antipornografía pendiente (#${incidentId}) en "${groupName}". Usuario: ${displayUser(context.userId)}; clase: ${finding.className}; puntaje: ${(finding.score * 100).toFixed(1)}. No se borró ni se sancionó. Usa el comando antiporno queue para revisar.`,
      'review'
    );
    return;
  }

  const strike = db.getAntipornoStrikeCount(context.msg.chat, context.userId, Date.now() - INCIDENT_RETENTION_MS) + 1;
  const incidentId = db.recordAntipornoIncident({
    chatId: context.msg.chat,
    userId: context.userId,
    className: finding.className,
    score: finding.score,
    status: 'confirmed',
    action: 'processing'
  });
  await enforceConfirmed(context, finding, strike, incidentId);
}

async function readMedia(msg) {
  const size = reportedFileSize(msg);
  if (size !== null && size > MAX_MEDIA_BYTES) {
    throw new RangeError('El archivo supera el límite de análisis de 8 MiB.');
  }
  const stream = await downloadContentFromMessage(msg.msg, downloadType(msg));
  return readBoundedBuffer(stream, MAX_MEDIA_BYTES);
}

export function extractVideoFrames(buffer) {
  return new Promise((resolve, reject) => {
    const executable = process.env.FFMPEG_PATH || 'ffmpeg';
    const args = [
      '-nostdin', '-hide_banner', '-loglevel', 'error', '-threads', '1',
      '-i', 'pipe:0', '-map', '0:v:0',
      '-vf', 'fps=1/2,scale=224:224:force_original_aspect_ratio=decrease:force_divisible_by=2',
      '-frames:v', String(MAX_VIDEO_FRAMES),
      '-f', 'image2pipe', '-c:v', 'mjpeg', '-q:v', '5', 'pipe:1'
    ];
    const child = spawn(executable, args, { stdio: ['pipe', 'pipe', 'ignore'] });
    const chunks = [];
    let outputSize = 0;
    let settled = false;
    const finish = (error, frames) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (error) {
        for (const chunk of chunks) chunk.fill(0);
        reject(error);
      }
      else resolve(frames);
    };
    const timer = setTimeout(() => {
      child.kill();
      finish(new Error('FFmpeg excedió el tiempo límite al muestrear el video.'));
    }, 30_000);

    child.on('error', error => finish(new Error(`No se pudo ejecutar ${executable}: ${error.message}`)));
    child.stdout.on('data', chunk => {
      outputSize += chunk.length;
      if (outputSize > MAX_FRAME_OUTPUT_BYTES) {
        child.kill();
        chunk.fill(0);
        finish(new RangeError('La salida de fotogramas supera el límite de análisis.'));
        return;
      }
      chunks.push(chunk);
    });
    child.on('close', code => {
      if (settled) return;
      if (code !== 0) {
        finish(new Error(`FFmpeg no pudo decodificar el video (código ${code}).`));
        return;
      }
      const output = Buffer.concat(chunks, outputSize);
      for (const chunk of chunks) chunk.fill(0);
      const frames = splitJpegFrames(output, MAX_VIDEO_FRAMES).map(frame => Buffer.from(frame));
      output.fill(0);
      if (!frames.length) {
        finish(new Error('FFmpeg no extrajo fotogramas analizables.'));
        return;
      }
      finish(null, frames);
    });
    child.stdin.on('error', () => {});
    child.stdin.end(buffer);
  });
}

function mergeFindings(...findings) {
  const usable = findings.filter(Boolean);
  usable.sort((a, b) => {
    if (a.status !== b.status) return a.status === 'confirmed' ? -1 : 1;
    return b.score - a.score;
  });
  return usable[0] || null;
}

async function analyzeMedia(context) {
  if (isPhotoNormalEnforced(context.msg)) return;
  if (!groupConfig(db.getChat(context.msg.chat)).antiporno) return;
  const downloaded = await readMedia(context.msg);
  let frames = [];
  try {
    if (isPhotoNormalEnforced(context.msg)) return;
    frames = shouldSampleFrames(context.msg) ? await extractVideoFrames(downloaded) : [Buffer.from(downloaded)];
    const framePredictions = await classifierRequest('classify', frames);
    const visualFinding = assessPredictions(
      mergeFramePredictions(framePredictions),
      groupConfig(db.getChat(context.msg.chat))
    );
    const textFinding = context.textFinding?.score >= groupConfig(db.getChat(context.msg.chat)).reviewThreshold
      ? context.textFinding
      : null;
    const finding = mergeFindings(visualFinding, textFinding);
    if (finding) await handleFinding(context, finding);
  } finally {
    downloaded.fill(0);
    for (const frame of frames) frame.fill(0);
  }
}

function createContext(options) {
  return {
    ...options,
    userId: options.msg.sender,
    config: groupConfig(db.getChat(options.msg.chat))
  };
}

function enqueueMedia(context) {
  if (mediaQueue.length >= MAX_QUEUED_MEDIA) return false;
  mediaQueue.push(context);
  if (!mediaQueueRunning) {
    mediaQueueRunning = true;
    void (async () => {
      while (mediaQueue.length) {
        const next = mediaQueue.shift();
        try {
          await analyzeMedia(next);
        } catch (error) {
          const kind = error instanceof RangeError ? 'media-limit' : 'analysis-error';
          console.error(`[ANTIPORNO] ${error?.message || error}`);
          await notifyAdmins(
            next,
            `AntiPorn no pudo analizar un medio de ${displayUser(next.userId)}: ${error?.message || 'error desconocido'}. No se eliminó ni se sancionó.`,
            kind
          );
        }
      }
      mediaQueueRunning = false;
    })().catch(error => {
      mediaQueueRunning = false;
      console.error('[ANTIPORNO] Error en la cola de análisis:', error?.message || error);
    });
  }
  return true;
}

export function moderateIncomingMessage(options) {
  const { msg, sock, isAdmins, isOwner } = options;
  if (!msg?.isGroup || msg.isBot || msg.fromMe || !msg.key?.id || isAdmins || isOwner || isPhotoNormalEnforced(msg)) return;

  const context = createContext(options);
  if (!context.config.antiporno) return;
  const botId = sock.user?.id?.split(':')[0] + '@s.whatsapp.net';
  const settings = db.getSettings(botId) || {};
  if (settings.self || db.getChat(msg.chat)?.isMute) return;
  const primaryBot = db.getChat(msg.chat)?.primaryBot;
  if (primaryBot && primaryBot !== botId) return;
  if (markMessageSeen(msg)) return;

  const textFinding = analyzeText(msg.text);
  if (textFinding?.status === 'confirmed') {
    void handleFinding(context, textFinding).catch(error => {
      console.error('[ANTIPORNO] Error al moderar enlace explícito:', error?.message || error);
    });
    return;
  }
  context.textFinding = textFinding;

  if (isVisualMessage(msg)) {
    if (!enqueueMedia(context)) {
      void notifyAdmins(
        context,
        `AntiPorn alcanzó su límite temporal de análisis; no se revisó el medio de ${displayUser(context.userId)} y no se aplicó sanción.`,
        'queue-full'
      );
    }
    return;
  }
  if (textFinding && textFinding.score >= context.config.reviewThreshold) {
    void handleFinding(context, textFinding).catch(error => {
      console.error('[ANTIPORNO] Error al registrar texto para revisión:', error?.message || error);
    });
  }
}

export async function resolveAntipornoIncident({ sock, msg, groupMetadata, isBotAdmins }, incidentId, decision) {
  const config = groupConfig(db.getChat(msg.chat));
  if (!config.antiporno) return { ok: false, reason: 'disabled' };
  const incident = db.resolveAntipornoReview(msg.chat, incidentId, decision);
  if (!incident) return { ok: false, reason: 'missing' };
  if (decision === 'dismiss') return { ok: true, decision };

  const context = {
    sock,
    msg: {
      chat: msg.chat,
      key: {
        remoteJid: msg.chat,
        fromMe: false,
        id: incident.message_id,
        participant: incident.participant_id || incident.user_id
      }
    },
    groupMetadata,
    isBotAdmins,
    userId: incident.user_id,
    config
  };
  const strike = db.getAntipornoStrikeCount(msg.chat, incident.user_id, Date.now() - INCIDENT_RETENTION_MS);
  const finding = { className: incident.class_name, score: incident.score, status: 'confirmed' };
  await enforceConfirmed(context, finding, strike, incident.id, context.msg.key);
  return { ok: true, decision, strike };
}

export const antipornoLimits = Object.freeze({
  maxMediaBytes: MAX_MEDIA_BYTES,
  maxVideoFrames: MAX_VIDEO_FRAMES,
  maxQueuedMedia: MAX_QUEUED_MEDIA
});
