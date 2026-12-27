import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import * as baileys from 'baileys';
import { sendSoundSticker } from 'wa-sound-sticker';

const MAX_MEDIA_BYTES = 25 * 1024 * 1024;
const MAX_CONCURRENT_JOBS = 2;
const waiters = [];
let activeJobs = 0;

const MIME_EXTENSIONS = new Map([
  ['image/jpeg', 'jpg'], ['image/png', 'png'], ['image/webp', 'webp'], ['image/gif', 'gif'],
  ['video/mp4', 'mp4'], ['video/quicktime', 'mov'], ['video/webm', 'webm'],
  ['video/x-matroska', 'mkv'], ['video/x-msvideo', 'avi'], ['video/3gpp', '3gp'],
  ['audio/ogg', 'ogg'], ['audio/opus', 'opus'], ['audio/mpeg', 'mp3'],
  ['audio/mp4', 'm4a'], ['audio/aac', 'aac'], ['audio/wav', 'wav'],
  ['audio/x-wav', 'wav'], ['audio/flac', 'flac'], ['audio/amr', 'amr'],
  ['audio/webm', 'webm'],
]);

const getMedia = (item) => {
  if (!item) return null;
  const mime = String(item.msg?.mimetype || item.mimetype || item.mime || '').split(';')[0].toLowerCase();
  if (!mime) return null;
  const kind = mime.startsWith('image/') ? 'image'
    : mime.startsWith('video/') ? 'video'
      : mime.startsWith('audio/') ? 'audio' : null;
  if (!kind) return null;
  return { item, mime, kind };
};

async function acquireJob() {
  if (activeJobs < MAX_CONCURRENT_JOBS) {
    activeJobs++;
    return;
  }
  await new Promise((resolve) => waiters.push(resolve));
  activeJobs++;
}

function releaseJob() {
  activeJobs--;
  waiters.shift()?.();
}

function videoHasAudio(filePath) {
  const result = execFileSync('ffprobe', [
    '-v', 'error', '-select_streams', 'a:0', '-show_entries', 'stream=codec_type',
    '-of', 'csv=p=0', filePath,
  ], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], timeout: 15000 });
  return result.trim().length > 0;
}

async function downloadMedia(media) {
  const buffer = await media.item.download();
  if (!Buffer.isBuffer(buffer) || buffer.length === 0) {
    throw new Error('No se pudo descargar el archivo multimedia.');
  }
  if (buffer.length > MAX_MEDIA_BYTES) {
    throw new Error('Cada archivo debe pesar como máximo 25 MB.');
  }
  const ext = MIME_EXTENSIONS.get(media.mime);
  if (!ext) throw new Error(`Formato no admitido: ${media.mime}.`);
  return { buffer, ext };
}

export default {
  command: ['sa', 'stickeraudio'],
  category: 'stickers',
  description: 'Crear un sticker animado con audio nativo de WhatsApp.',
  run: async ({ msg, sock }) => {
    const currentMedia = getMedia(msg);
    const quotedMedia = getMedia(msg.quoted);
    const media = [currentMedia, quotedMedia].filter(Boolean);
    const visual = media.find((entry) => entry.kind === 'video')
      || media.find((entry) => entry.kind === 'image');
    const separateAudio = media.find((entry) => entry.kind === 'audio');

    if (!visual) {
      return msg.reply('Envía o cita una imagen o un video junto con el comando. Para imagen + audio, responde al audio con la imagen y el comando, o responde a la imagen con el audio y el comando.');
    }
    if (visual.kind === 'image' && !separateAudio) {
      return msg.reply('Para crear un sticker con sonido desde una imagen, adjunta también un audio (nota de voz o archivo) y ejecuta *.sa*.');
    }

    await acquireJob();
    let tempDir;
    try {
      tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'yuki-sound-sticker-'));
      const visualFile = await downloadMedia(visual);
      const visualPath = path.join(tempDir, `visual.${visualFile.ext}`);
      await fs.writeFile(visualPath, visualFile.buffer);

      let audioPath = null;
      if (separateAudio) {
        const audioFile = await downloadMedia(separateAudio);
        audioPath = path.join(tempDir, `audio.${audioFile.ext}`);
        await fs.writeFile(audioPath, audioFile.buffer);
      }

      const hasVideoAudio = visual.kind === 'video' && !separateAudio
        ? videoHasAudio(visualPath)
        : false;
      if (visual.kind === 'video' && !separateAudio && !hasVideoAudio) {
        return msg.reply('Ese video no contiene una pista de audio; no se creó ningún sticker con sonido.');
      }

      const result = await sendSoundSticker(sock, msg.chat, {
        filePath: visualPath,
        ...(audioPath ? { audioPath } : hasVideoAudio ? { useVideoAudio: true } : {}),
        packName: 'Yuki-Bot',
        publisher: 'Yuki-Bot',
        emojis: ['🔊'],
        maxDurationSec: 10,
        quoted: msg,
        baileys,
        logger: sock.logger,
      });

      if (!result.hasAudio) {
        return msg.reply('Se envió el sticker animado, pero la fuente no tenía audio; no es un sticker con sonido.');
      }
    } catch (error) {
      console.error('[stickeraudio] Error:', error);
      const detail = error.message?.includes('ffmpeg') || error.message?.includes('ffprobe')
        ? 'Instala FFmpeg y FFprobe y asegúrate de que estén disponibles en PATH.'
        : 'Revisa que el archivo sea válido y que FFmpeg pueda procesarlo.';
      return msg.reply(`No se pudo crear el sticker con sonido. ${detail}\n> ${error.message}`);
    } finally {
      if (tempDir) await fs.rm(tempDir, { recursive: true, force: true }).catch(() => {});
      releaseJob();
    }
  },
};
