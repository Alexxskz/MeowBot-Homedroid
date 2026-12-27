export const ANTIPORNO_DEFAULTS = Object.freeze({
  enabled: 0,
  delete: 1,
  warn: 1,
  warnMode: 'group',
  strike2: 'warn',
  kick: 1,
  threshold: 0.96,
  reviewThreshold: 0.75
});

const ADULT_HOSTS = [
  '4tube.com',
  'eporner.com',
  'hentaihaven.xxx',
  'nhentai.net',
  'porn.com',
  'pornhub.com',
  'redtube.com',
  'rule34.xxx',
  'spankbang.com',
  'xhamster.com',
  'xnxx.com',
  'xvideos.com',
  'youporn.com'
];

const EXPLICIT_TERMS = /\b(?:porn|porno|pornografia|xxx|hentai|nude|nudes|desnudo|desnuda|desnudos|desnudas|onlyfans)\b/;
const SEXUAL_ACTS = /\b(?:masturb(?:ar|arse|acion|ando)|sexo oral|penetracion|eyacular|orgasmo)\b/;
const EXPLICIT_ANATOMY = /\b(?:genital(?:es)?|pene|vagina|vulva|testiculos|ano)\b/;
const EDUCATIONAL_CONTEXT = /\b(?:educacion|educativo|educativa|medico|medica|salud|anatomia|clinica|investigacion|prevencion|consentimiento|educational|medical|health|anatomy|research)\b/;

function normalizeText(text) {
  return String(text || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase();
}

export function isAdultHost(hostname) {
  const host = String(hostname || '').toLowerCase().replace(/\.$/, '');
  return ADULT_HOSTS.some(domain => host === domain || host.endsWith(`.${domain}`));
}

export function findAdultDomain(text) {
  const tokens = String(text || '').match(/(?:https?:\/\/|www\.)?(?:[a-z0-9-]+\.)+[a-z]{2,}(?::\d+)?(?:\/[^\s<>"']*)?/giu) || [];
  for (const raw of tokens) {
    const token = raw.replace(/[),.;!?]+$/, '');
    try {
      const url = new URL(/^https?:\/\//i.test(token) ? token : `https://${token}`);
      if (isAdultHost(url.hostname)) return url.hostname.toLowerCase();
    } catch {}
  }
  return null;
}

export function analyzeText(text) {
  const domain = findAdultDomain(text);
  if (domain) {
    return {
      status: 'confirmed',
      className: 'adult-domain',
      score: 1,
      reason: 'adult-domain'
    };
  }

  const normalized = normalizeText(text);
  const hasTerm = EXPLICIT_TERMS.test(normalized);
  const hasAct = SEXUAL_ACTS.test(normalized);
  if (!hasTerm && !hasAct) return null;

  const hasEducationalContext = EDUCATIONAL_CONTEXT.test(normalized);
  let score = hasAct && EXPLICIT_ANATOMY.test(normalized) ? 0.87 : 0.72;
  if (hasEducationalContext) score = Math.max(0.5, score - 0.18);
  return {
    status: 'review',
    className: 'text-signal',
    score,
    reason: 'text-signal'
  };
}

export function assessPredictions(predictions, {
  threshold = ANTIPORNO_DEFAULTS.threshold,
  reviewThreshold = ANTIPORNO_DEFAULTS.reviewThreshold
} = {}) {
  const scores = new Map();
  for (const item of predictions || []) {
    const className = String(item?.className || '');
    const probability = Number(item?.probability);
    if (className && Number.isFinite(probability) && probability >= 0 && probability <= 1) {
      scores.set(className, Math.max(scores.get(className) || 0, probability));
    }
  }

  const explicit = [
    { className: 'Porn', score: scores.get('Porn') || 0 },
    { className: 'Hentai', score: scores.get('Hentai') || 0 }
  ].sort((a, b) => b.score - a.score)[0];
  if (explicit.score >= threshold) {
    return { status: 'confirmed', className: explicit.className, score: explicit.score, reason: 'visual-explicit' };
  }

  const review = [
    explicit,
    { className: 'Sexy', score: scores.get('Sexy') || 0 }
  ].sort((a, b) => b.score - a.score)[0];
  if (review.score >= reviewThreshold) {
    return { status: 'review', className: review.className, score: review.score, reason: 'visual-review' };
  }
  return null;
}

export function mergeFramePredictions(framePredictions) {
  const merged = new Map();
  for (const frame of framePredictions || []) {
    for (const prediction of frame || []) {
      const className = String(prediction?.className || '');
      const probability = Number(prediction?.probability);
      if (className && Number.isFinite(probability)) {
        merged.set(className, Math.max(merged.get(className) || 0, probability));
      }
    }
  }
  return Array.from(merged, ([className, probability]) => ({ className, probability }));
}

export function sanctionForStrike(strikes, config = {}) {
  if (strikes <= 1) return 'warn';
  if (strikes === 2) return config.antipornoStrike2 === 'kick' ? 'kick' : 'warn';
  return Number(config.antipornoKick) === 1 || config.antipornoKick === true ? 'kick' : 'warn';
}

export async function readBoundedBuffer(source, maxBytes) {
  if (!Number.isInteger(maxBytes) || maxBytes < 1) {
    throw new RangeError('El límite de descarga debe ser un entero positivo.');
  }
  const chunks = [];
  let total = 0;
  try {
    for await (const part of source) {
      const chunk = Buffer.isBuffer(part) ? part : Buffer.from(part);
      total += chunk.length;
      if (total > maxBytes) {
        chunk.fill(0);
        throw new RangeError('El archivo supera el límite de análisis.');
      }
      chunks.push(chunk);
    }
  } catch (error) {
    for (const chunk of chunks) chunk.fill(0);
    throw error;
  }
  const result = Buffer.concat(chunks, total);
  for (const chunk of chunks) chunk.fill(0);
  return result;
}

export function splitJpegFrames(buffer, maxFrames = 4) {
  const frames = [];
  let cursor = 0;
  while (frames.length < maxFrames) {
    const start = buffer.indexOf(Buffer.from([0xff, 0xd8]), cursor);
    if (start < 0) break;
    const end = buffer.indexOf(Buffer.from([0xff, 0xd9]), start + 2);
    if (end < 0) break;
    frames.push(buffer.subarray(start, end + 2));
    cursor = end + 2;
  }
  return frames;
}
