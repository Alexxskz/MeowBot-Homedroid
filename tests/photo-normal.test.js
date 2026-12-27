import assert from 'node:assert/strict';
import { after, test } from 'node:test';
import { DatabaseSync } from 'node:sqlite';
import { rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const databasePath = path.join(os.tmpdir(), `meowbot-photo-normal-${process.pid}.db`);
const legacyDatabase = new DatabaseSync(databasePath);
legacyDatabase.exec('CREATE TABLE chats (id TEXT PRIMARY KEY)');
legacyDatabase.close();
process.env.BOT_DB_PATH = databasePath;

const database = (await import('../core/system/database.js')).default;
const photos = await import('../core/system/photo-normal.js');
const coordinator = await import('../core/system/moderation-coordination.js');
const antipornoPlugin = await import('../cmds/antiporno.js');
const photoPlugin = (await import('../cmds/fotonormal.js')).default;
const serializer = await import('../core/serialize.js');
database.initDB();

const groupA = 'photo-normal-a@g.us';
const groupB = 'photo-normal-b@g.us';
const user = '1234567890@s.whatsapp.net';
const admin = '1098765432@s.whatsapp.net';
const normalPhoto = { imageMessage: { mimetype: 'image/jpeg' } };
let messageSequence = 0;

function makeOptions({
  group = groupA,
  userId = user,
  messageId = `photo-${++messageSequence}`,
  message = normalPhoto,
  isAdmins = false,
  isBotAdmins = true,
  groupMetadata: providedGroupMetadata
} = {}) {
  const sent = [];
  const kicks = [];
  const groupMetadata = providedGroupMetadata || {
    subject: group === groupA ? 'Grupo A' : 'Grupo B',
    participants: [
      { id: userId },
      { id: admin, admin: 'admin' },
      { id: '9999999999@s.whatsapp.net', admin: 'admin' }
    ]
  };
  const msg = {
    key: { id: messageId, remoteJid: group, participant: userId, fromMe: false },
    message,
    msg: message.imageMessage || {},
    type: Object.keys(message)[0],
    chat: group,
    sender: userId,
    text: '',
    isGroup: true,
    isBot: false,
    fromMe: false,
    mentionedJid: [],
    reply: async (...args) => sent.push({ jid: group, reply: args })
  };
  const sock = {
    user: { id: '9999999999@s.whatsapp.net' },
    sendMessage: async (jid, content) => sent.push({ jid, content }),
    refreshGroupMetadata: async () => groupMetadata,
    groupParticipantsUpdate: async (chat, participants, action) => {
      kicks.push({ chat, participants, action });
      return participants.map(id => ({ id, status: '200' }));
    }
  };
  return {
    options: {
      msg,
      sock,
      isAdmins,
      isBotAdmins,
      groupMetadata
    },
    sent,
    kicks
  };
}

after(() => {
  database.db.close();
  for (const suffix of ['', '-wal', '-shm']) {
    rmSync(`${databasePath}${suffix}`, { force: true });
  }
});

test('Baileys image structures distinguish normal, view-once, and ambiguous photos', () => {
  assert.equal(photos.classifyPhotoMessage(normalPhoto), 'normal');
  for (const wrapper of ['viewOnceMessage', 'viewOnceMessageV2', 'viewOnceMessageV2Extension']) {
    assert.equal(photos.classifyPhotoMessage({ [wrapper]: { message: normalPhoto } }), 'view-once');
  }
  assert.equal(
    photos.classifyPhotoMessage({ ephemeralMessage: { message: { viewOnceMessageV2: { message: normalPhoto } } } }),
    'view-once'
  );
  assert.equal(photos.classifyPhotoMessage({ imageMessage: { ...normalPhoto.imageMessage, viewOnce: true } }), 'view-once');
  assert.equal(photos.classifyPhotoMessage({ ephemeralMessage: { message: normalPhoto } }), 'normal');
  assert.equal(photos.classifyPhotoMessage({ futureWrapper: { message: normalPhoto } }), 'review');
  for (const message of [
    { documentMessage: { mimetype: 'image/jpeg' } },
    { videoMessage: { mimetype: 'video/mp4' } },
    { stickerMessage: { mimetype: 'image/webp' } },
    { gifMessage: { mimetype: 'image/gif' } }
  ]) {
    assert.equal(photos.classifyPhotoMessage(message), 'not-photo');
  }
});

test('the Baileys metadata refresh bypasses cached group roles', async () => {
  const chatId = 'metadata-refresh-test@g.us';
  const staleMetadata = { participants: [{ id: '1111111111@s.whatsapp.net' }] };
  const freshMetadata = { participants: [{ id: '2222222222@s.whatsapp.net', admin: 'admin' }] };
  let metadataRequests = 0;
  serializer.setCachedMeta(chatId, staleMetadata);
  const sock = {
    groupMetadata: async () => {
      metadataRequests++;
      return structuredClone(freshMetadata);
    }
  };
  serializer.patchGroupMetadata(sock);
  assert.equal(await sock.groupMetadata(chatId), staleMetadata);
  assert.equal(metadataRequests, 0);
  const refreshed = await sock.refreshGroupMetadata(chatId);
  assert.equal(metadataRequests, 1);
  assert.equal(refreshed.participants[0].admin, 'admin');
  assert.equal(serializer.getCachedMeta(chatId), refreshed);
  serializer.deleteCachedMeta(chatId);
});

test('the rule defaults off and ignores photos while disabled', async () => {
  assert.equal(database.getChat(groupA).antifotonormal, 0);
  const { options, sent, kicks } = makeOptions();
  assert.equal(await photos.moderateIncomingPhoto(options), null);
  assert.equal(database.getPhotoNormalWarningCount(groupA, user), 0);
  assert.equal(sent.length, 0);
  assert.equal(kicks.length, 0);
  assert.equal(coordinator.isPhotoNormalEnforced(options.msg), false);
});

test('normal photos are deleted and counted, while view-once photos are untouched', async () => {
  database.setChat(groupA, 'antifotonormal', 1);
  const normal = makeOptions({ messageId: 'normal-one' });
  assert.equal(await photos.moderateIncomingPhoto(normal.options), 1);
  assert.equal(database.getPhotoNormalWarningCount(groupA, user), 1);
  assert.equal(coordinator.isPhotoNormalEnforced(normal.options.msg), true);
  assert.ok(normal.sent.some(item => item.content?.delete));
  const firstWarning = normal.sent.find(item => item.content?.text)?.content;
  assert.match(firstWarning.text, /Advertencia 1\/3/);
  assert.deepEqual(firstWarning.mentions, [user]);

  const once = makeOptions({
    messageId: 'view-once-one',
    message: { viewOnceMessageV2: { message: normalPhoto } }
  });
  assert.equal(await photos.moderateIncomingPhoto(once.options), 'view-once');
  assert.equal(once.sent.length, 0);
  assert.equal(database.getPhotoNormalWarningCount(groupA, user), 1);
});

test('warnings persist per group and the third violation only kicks from its group', async () => {
  const second = makeOptions({ messageId: 'normal-two' });
  assert.equal(await photos.moderateIncomingPhoto(second.options), 2);
  assert.match(second.sent.find(item => item.content?.text).content.text, /Advertencia 2\/3/);

  database.getChat(groupB);
  database.setChat(groupB, 'antifotonormal', 1);
  const otherGroup = makeOptions({ group: groupB, messageId: 'group-b-one' });
  assert.equal(await photos.moderateIncomingPhoto(otherGroup.options), 1);
  assert.equal(database.getPhotoNormalWarningCount(groupB, user), 1);

  const third = makeOptions({ messageId: 'normal-three' });
  assert.equal(await photos.moderateIncomingPhoto(third.options), 3);
  assert.equal(database.getPhotoNormalWarningCount(groupA, user), 3);
  assert.match(third.sent.find(item => item.content?.text).content.text, /Has alcanzado las tres advertencias/);
  assert.deepEqual(third.kicks, [{ chat: groupA, participants: [user], action: 'remove' }]);
  assert.equal(database.getPhotoNormalWarningCount(groupB, user), 1);

  const reopened = new DatabaseSync(databasePath);
  assert.equal(
    reopened.prepare('SELECT warnings FROM photo_normal_warnings WHERE chat_id = ? AND user_id = ?').get(groupA, user).warnings,
    3
  );
  reopened.close();
});

test('same-message deliveries do not duplicate warnings or removals', async () => {
  const duplicateUser = '2222222222@s.whatsapp.net';
  const first = makeOptions({ userId: duplicateUser, messageId: 'duplicate-photo' });
  const repeat = makeOptions({ userId: duplicateUser, messageId: 'duplicate-photo' });
  assert.equal(await photos.moderateIncomingPhoto(first.options), 1);
  assert.equal(await photos.moderateIncomingPhoto(repeat.options), 'duplicate');
  assert.equal(database.getPhotoNormalWarningCount(groupA, duplicateUser), 1);
  assert.equal(repeat.sent.length, 0);
});

test('admins are exempt and ambiguous image wrappers are logged for review only', async () => {
  const adminPhoto = makeOptions({
    messageId: 'admin-photo',
    isAdmins: false,
    groupMetadata: {
      subject: 'Grupo A',
      participants: [
        { id: user, admin: 'admin' },
        { id: '9999999999@s.whatsapp.net', admin: 'admin' }
      ]
    }
  });
  const warningsBeforeAdminPhoto = database.getPhotoNormalWarningCount(groupA, user);
  assert.equal(await photos.moderateIncomingPhoto(adminPhoto.options), 'exempt-admin');
  assert.equal(adminPhoto.sent.length, 0);
  assert.equal(database.getPhotoNormalWarningCount(groupA, user), warningsBeforeAdminPhoto);

  const ambiguous = makeOptions({
    userId: '5555555555@s.whatsapp.net',
    messageId: 'ambiguous-photo',
    message: { futureWrapper: { message: normalPhoto } }
  });
  assert.equal(await photos.moderateIncomingPhoto(ambiguous.options), 'review');
  assert.equal(database.getPhotoNormalWarningCount(groupA, ambiguous.options.msg.sender), 0);
  assert.equal(database.getPhotoNormalReviewCount(groupA), 1);
  assert.equal(ambiguous.sent.some(item => item.content?.delete), false);
  assert.ok(ambiguous.sent.some(item => item.jid === admin));
});

test('without bot permissions, the user is warned and admins are notified without fake deletion or kick', async () => {
  const noAdminUser = '6666666666@s.whatsapp.net';
  let third;
  for (let index = 1; index <= 3; index++) {
    const incident = makeOptions({
      userId: noAdminUser,
      messageId: `missing-permissions-${index}`,
      isBotAdmins: true,
      groupMetadata: {
        subject: 'Grupo A',
        participants: [
          { id: admin, admin: 'admin' },
          { id: noAdminUser }
        ]
      }
    });
    assert.equal(await photos.moderateIncomingPhoto(incident.options), index);
    assert.equal(incident.sent.some(item => item.content?.delete), false);
    assert.equal(incident.kicks.length, 0);
    if (index === 1) assert.ok(incident.sent.some(item => item.jid === admin));
    if (index === 3) third = incident;
  }
  assert.equal(database.getPhotoNormalWarningCount(groupA, noAdminUser), 3);
  assert.ok(third.sent.some(item => item.jid === admin && /no tiene permisos para expulsarlo/.test(item.content?.text || '')));
});

test('current per-group roles override stale role flags, and the bot account is exempt', async () => {
  const roleUser = '5555555557@s.whatsapp.net';
  database.getChat(groupA);
  database.setChat(groupA, 'antifotonormal', 1);
  database.getChat(groupB);
  database.setChat(groupB, 'antifotonormal', 1);

  const demoted = makeOptions({
    group: groupA,
    userId: roleUser,
    messageId: 'current-member',
    isAdmins: true
  });
  demoted.options.sock.refreshGroupMetadata = async () => ({
    subject: 'Grupo A',
    participants: [
      { id: roleUser },
      { id: '9999999999@s.whatsapp.net', admin: 'admin' }
    ]
  });
  assert.equal(await photos.moderateIncomingPhoto(demoted.options), 1);
  assert.equal(database.getPhotoNormalWarningCount(groupA, roleUser), 1);

  const promoted = makeOptions({
    group: groupB,
    userId: roleUser,
    messageId: 'current-superadmin',
    isAdmins: false,
    groupMetadata: {
      subject: 'Grupo B',
      participants: [
        { id: roleUser, admin: 'superadmin' },
        { id: '9999999999@s.whatsapp.net', admin: 'admin' }
      ]
    }
  });
  assert.equal(await photos.moderateIncomingPhoto(promoted.options), 'exempt-admin');
  assert.equal(database.getPhotoNormalWarningCount(groupB, roleUser), 0);
  assert.equal(database.getPhotoNormalWarningCount(groupA, roleUser), 1);

  const botMessage = makeOptions({
    userId: '9999999999@s.whatsapp.net',
    messageId: 'bot-is-exempt',
    groupMetadata: { subject: 'Grupo A', participants: [{ id: admin, admin: 'admin' }] }
  });
  assert.equal(await photos.moderateIncomingPhoto(botMessage.options), 'exempt-bot');
  assert.equal(database.getPhotoNormalWarningCount(groupA, '9999999999@s.whatsapp.net'), 0);
});

test('a current-role lookup failure skips moderation instead of trusting stale role data', async () => {
  const unverifiedUser = '6666666667@s.whatsapp.net';
  const incident = makeOptions({
    userId: unverifiedUser,
    messageId: 'unverified-role',
    isAdmins: false
  });
  incident.options.sock.refreshGroupMetadata = async () => {
    throw new Error('metadata unavailable');
  };
  assert.equal(await photos.moderateIncomingPhoto(incident.options), 'role-unverified');
  assert.equal(database.getPhotoNormalWarningCount(groupA, unverifiedUser), 0);
  assert.equal(incident.sent.length, 0);
});

test('a rejected group removal is recorded as failed and reported to admins', async () => {
  const kickErrorUser = '5555555556@s.whatsapp.net';
  let third;
  for (let index = 1; index <= 3; index++) {
    const incident = makeOptions({
      userId: kickErrorUser,
      messageId: `failed-kick-${index}`
    });
    incident.options.sock.groupParticipantsUpdate = async () => [{ jid: kickErrorUser, status: '403' }];
    assert.equal(await photos.moderateIncomingPhoto(incident.options), index);
    if (index === 3) third = incident;
  }
  assert.ok(third.sent.some(item => item.jid === admin && /no se pudo expulsar/.test(item.content?.text || '')));
  assert.match(
    database.db.prepare('SELECT action FROM photo_normal_events WHERE chat_id = ? AND message_id = ?')
      .get(groupA, 'failed-kick-3').action,
    /kick-failed/
  );
});

test('admin commands scope reset, resetall, custom messages, and enablement to the current group', async () => {
  const replies = [];
  const msg = {
    isGroup: true,
    chat: groupA,
    sender: admin,
    usedPrefix: '.',
    mentionedJid: [user],
    reply: async (...args) => replies.push(args)
  };
  const context = { msg, sock: { sendMessage: async () => {} }, isBotAdmins: true };

  await photoPlugin.run({ ...context, args: ['on'] });
  assert.equal(Number(database.getChat(groupA).antifotonormal), 1);
  await photoPlugin.run({ ...context, args: ['message', '1', 'Aviso {user} {count}/3 en {group}'] });
  assert.equal(database.getChat(groupA).antifotonormalMessage1, 'Aviso {user} {count}/3 en {group}');

  const customUser = '3333333333@s.whatsapp.net';
  const customMessage = makeOptions({ userId: customUser, messageId: 'custom-message' });
  await photos.moderateIncomingPhoto(customMessage.options);
  assert.match(customMessage.sent.find(item => item.content?.text).content.text, /Aviso @3333333333 1\/3 en Grupo A/);

  await photoPlugin.run({ ...context, args: ['warns', `@${user.split('@')[0]}`] });
  assert.ok(replies.some(([text]) => String(text).includes('3/3 advertencias')));
  await photoPlugin.run({ ...context, args: ['reset', `@${user.split('@')[0]}`] });
  assert.equal(database.getPhotoNormalWarningCount(groupA, user), 0);
  assert.equal(database.getPhotoNormalWarningCount(groupB, user), 1);

  database.recordPhotoNormalViolation(groupA, '4444444444@s.whatsapp.net', 'resetall-test');
  await photoPlugin.run({ ...context, args: ['resetall'] });
  assert.equal(database.getPhotoNormalWarningCount(groupA, user), 0);
  assert.equal(database.getPhotoNormalWarningCount(groupA, '4444444444@s.whatsapp.net'), 0);
  assert.equal(database.getPhotoNormalWarningCount(groupB, user), 1);
  await photoPlugin.run({ ...context, args: ['off'] });
  assert.equal(Number(database.getChat(groupA).antifotonormal), 0);
  const disabledPhoto = makeOptions({ userId: '8888888888@s.whatsapp.net', messageId: 'disabled-after-on' });
  assert.equal(await photos.moderateIncomingPhoto(disabledPhoto.options), null);
  assert.equal(disabledPhoto.sent.length, 0);
  assert.equal(database.getPhotoNormalWarningCount(groupA, '8888888888@s.whatsapp.net'), 0);
});

test('photo enforcement is coordinated with antiporno to avoid duplicate actions', async () => {
  database.setChat(groupA, 'antifotonormal', 1);
  database.setChat(groupA, 'antiporno', 1);
  const incident = makeOptions({ messageId: 'shared-moderation-photo' });
  incident.options.isOwner = false;
  await antipornoPlugin.before(incident.options);
  assert.equal(coordinator.isPhotoNormalEnforced(incident.options.msg), true);
  assert.equal((await import('../core/system/antiporno.js')).getAntipornoQueueLength(), 0);
  await new Promise(resolve => setImmediate(resolve));
});

test('message type fallback records an image candidate for review without punishing it', async () => {
  const unknownUser = '7777777777@s.whatsapp.net';
  const unknown = makeOptions({ userId: unknownUser, messageId: 'missing-image-shape', message: {} });
  unknown.options.msg.type = 'imageMessage';
  assert.equal(photos.classifyPhotoMessage({}, 'imageMessage'), 'review');
  assert.equal(await photos.moderateIncomingPhoto(unknown.options), 'review');
  assert.equal(database.getPhotoNormalWarningCount(groupA, unknownUser), 0);
});
