import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { after, test } from 'node:test';
import { DatabaseSync } from 'node:sqlite';
import { rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const databasePath = path.join(os.tmpdir(), `meowbot-antiporno-${process.pid}.db`);
const legacyDatabase = new DatabaseSync(databasePath);
legacyDatabase.exec('CREATE TABLE chats (id TEXT PRIMARY KEY)');
legacyDatabase.close();
process.env.BOT_DB_PATH = databasePath;

const policy = await import('../core/system/antiporno-policy.js');
const classifier = await import('../core/system/antiporno.js');
const database = (await import('../core/system/database.js')).default;
const sharp = (await import('sharp')).default;
const ffmpeg = process.env.FFMPEG_PATH || 'ffmpeg';
const hasFfmpeg = spawnSync(ffmpeg, ['-version'], { stdio: 'ignore' }).status === 0;
database.initDB();

after(async () => {
  await classifier.shutdownAntipornoClassifier();
  database.db.close();
  for (const suffix of ['', '-wal', '-shm']) {
    rmSync(`${databasePath}${suffix}`, { force: true });
  }
});

test('only adult-site hosts and their subdomains are treated as explicit links', () => {
  assert.equal(policy.findAdultDomain('https://www.pornhub.com/video/example'), 'www.pornhub.com');
  assert.equal(policy.findAdultDomain('xnxx.com/watch'), 'xnxx.com');
  assert.equal(policy.findAdultDomain('https://pornhub.com.example.org/path'), null);
  assert.equal(policy.findAdultDomain('https://example.org/path/pornhub.com'), null);
});

test('explicit URLs are actionable while text signals and educational context stay review-only', () => {
  assert.equal(policy.analyzeText('https://xvideos.com/clip').status, 'confirmed');
  const explicitText = policy.analyzeText('Cómo masturbarse y ver genitales');
  assert.equal(explicitText.status, 'review');
  const educational = policy.analyzeText('Recurso de educación médica sobre pornografía y salud');
  assert.ok(educational.score < policy.ANTIPORNO_DEFAULTS.reviewThreshold);
});

test('visual model scores distinguish explicit, review-only, and neutral predictions', () => {
  const config = { threshold: 0.96, reviewThreshold: 0.75 };
  assert.equal(policy.assessPredictions([{ className: 'Porn', probability: 0.98 }], config).status, 'confirmed');
  assert.equal(policy.assessPredictions([{ className: 'Hentai', probability: 0.9 }], config).status, 'review');
  assert.equal(policy.assessPredictions([{ className: 'Sexy', probability: 0.82 }], config).status, 'review');
  assert.equal(policy.assessPredictions([{ className: 'Neutral', probability: 0.99 }], config), null);
});

test('sanctions escalate only on confirmed strikes', () => {
  assert.equal(policy.sanctionForStrike(1, { antipornoKick: 1 }), 'warn');
  assert.equal(policy.sanctionForStrike(2, { antipornoStrike2: 'kick', antipornoKick: 1 }), 'kick');
  assert.equal(policy.sanctionForStrike(3, { antipornoKick: 0 }), 'warn');
  assert.equal(policy.sanctionForStrike(3, { antipornoKick: 1 }), 'kick');
});

test('video documents and animated stickers are routed through frame sampling', () => {
  assert.equal(classifier.shouldSampleFrames({ type: 'documentMessage', msg: { mimetype: 'video/mp4' } }), true);
  assert.equal(classifier.shouldSampleFrames({ type: 'stickerMessage', msg: { mimetype: 'image/webp', isAnimated: true } }), true);
});

test('bounded media reads stop at the configured byte limit', async () => {
  const first = Buffer.from([1, 2]);
  const oversized = Buffer.from([3]);
  async function* chunks() {
    yield first;
    yield oversized;
  }
  await assert.rejects(policy.readBoundedBuffer(chunks(), 2), RangeError);
  assert.deepEqual(first, Buffer.alloc(2));
  assert.deepEqual(oversized, Buffer.alloc(1));
});

test('legacy group schemas migrate and review incidents can be resolved safely', () => {
  const chatId = 'moderation-test@g.us';
  const userId = '1234567890@s.whatsapp.net';
  const chat = database.getChat(chatId);
  assert.equal(chat.antiporno, 0);
  assert.equal(chat.antipornoDelete, 1);
  assert.equal(chat.antipornoReviewThreshold, 0.75);

  const incidentId = database.recordAntipornoIncident({
    chatId,
    userId,
    messageId: 'review-message-id',
    participantId: userId,
    className: 'Sexy',
    score: 0.82,
    status: 'review',
    action: 'pending-review'
  });
  assert.equal(database.getAntipornoStrikeCount(chatId, userId), 0);
  assert.equal(database.getAntipornoReviewQueue(chatId)[0].id, incidentId);

  const review = database.resolveAntipornoReview(chatId, incidentId, 'confirm');
  assert.equal(review.message_id, 'review-message-id');
  assert.equal(database.getAntipornoReviewQueue(chatId).length, 0);
  assert.equal(database.getAntipornoStrikeCount(chatId, userId), 1);
});

test('the bundled local model loads and classifies a generated safe image', { timeout: 120_000 }, async () => {
  const png = await sharp({
    create: {
      width: 64,
      height: 64,
      channels: 3,
      background: { r: 76, g: 128, b: 180 }
    }
  }).png().toBuffer();
  await classifier.warmAntipornoClassifier();
  const [predictions] = await classifier.classifyAntipornoFrames([png]);
  assert.equal(predictions.length, 5);
  assert.ok(predictions.every(item =>
    typeof item.className === 'string' &&
    Number.isFinite(item.probability) &&
    item.probability >= 0 &&
    item.probability <= 1
  ));
});

test('FFmpeg extracts bounded JPEG frames from a generated safe video', { skip: !hasFfmpeg, timeout: 60_000 }, async () => {
  const generated = spawnSync(ffmpeg, [
    '-nostdin', '-hide_banner', '-loglevel', 'error',
    '-f', 'lavfi', '-i', 'color=c=blue:s=64x64:r=1:d=5',
    '-an', '-c:v', 'mpeg4', '-f', 'matroska', 'pipe:1'
  ], { maxBuffer: 2 * 1024 * 1024 });
  assert.equal(generated.status, 0, generated.stderr.toString());
  const video = generated.stdout;
  let frames = [];
  try {
    frames = await classifier.extractVideoFrames(video);
    assert.ok(frames.length > 0 && frames.length <= classifier.antipornoLimits.maxVideoFrames);
    assert.ok(frames.every(frame => frame[0] === 0xff && frame[1] === 0xd8 &&
      frame[frame.length - 2] === 0xff && frame[frame.length - 1] === 0xd9));
  } finally {
    video.fill(0);
    for (const frame of frames) frame.fill(0);
  }
});
