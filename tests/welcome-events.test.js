import assert from 'node:assert/strict';
import { after, test } from 'node:test';
import { DatabaseSync } from 'node:sqlite';
import { rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const databasePath = path.join(os.tmpdir(), `meowbot-welcome-events-${process.pid}.db`);
process.env.BOT_DB_PATH = databasePath;
const database = (await import('../core/system/database.js')).default;
const { default: registerEvents, handleGroupParticipantsUpdate } = await import('../cmds/events.js');
const setWelcomePlugin = (await import('../cmds/group/setwelcome.js')).default;
const groupOptionsPlugin = (await import('../cmds/group/options.js')).default;
database.initDB();

const botJid = '9999999999@s.whatsapp.net';
let groupSequence = 0;
const originalFetch = globalThis.fetch;
const originalWarn = console.warn;

function newGroupId() {
  return `welcome-${process.pid}-${++groupSequence}@g.us`;
}

function configureGroup(groupId, values = {}) {
  database.getChat(groupId);
  for (const [field, value] of Object.entries(values)) database.setChat(groupId, field, value);
}

function createSocket(groupId, {
  participants = [{ id: botJid, admin: 'admin' }],
  profileUrl = null,
  profileError = null,
  metadataError = null,
  onSend = null
} = {}) {
  const sent = [];
  const avatarRequests = [];
  const listeners = new Map();
  const metadata = { subject: 'Grupo de prueba', desc: 'Descripción del grupo', participants };
  const sock = {
    user: { id: botJid },
    ev: {
      on(eventName, listener) {
        const group = listeners.get(eventName) || [];
        group.push(listener);
        listeners.set(eventName, group);
      },
      async emit(eventName, event) {
        await Promise.all((listeners.get(eventName) || []).map(listener => listener(event)));
      }
    },
    refreshGroupMetadata: async () => {
      if (metadataError) throw metadataError;
      return metadata;
    },
    groupMetadata: async () => metadata,
    profilePictureUrl: async (...args) => {
      avatarRequests.push(args);
      if (profileError) throw profileError;
      return typeof profileUrl === 'function' ? profileUrl(...args) : profileUrl;
    },
    sendMessage: async (jid, content) => {
      if (onSend) await onSend(jid, content);
      sent.push({ jid, content });
      return { key: { id: `sent-${sent.length}` } };
    }
  };
  return { sock, sent, avatarRequests, listeners, metadata };
}

async function captureWarnings(callback) {
  const messages = [];
  console.warn = (...args) => messages.push(args.map(String).join(' '));
  try {
    await callback();
  } finally {
    console.warn = originalWarn;
  }
  return messages;
}

function addEvent(groupId, participants) {
  return { id: groupId, action: 'add', participants };
}

after(() => {
  globalThis.fetch = originalFetch;
  console.warn = originalWarn;
  database.db.close();
  for (const suffix of ['', '-wal', '-shm']) {
    rmSync(`${databasePath}${suffix}`, { force: true });
  }
});

test('welcome off sends nothing and makes no avatar or metadata requests', async () => {
  const groupId = newGroupId();
  configureGroup(groupId, { welcome: 0 });
  const optionReplies = [];
  const optionContext = {
    msg: {
      chat: groupId,
      sender: '1000000000@s.whatsapp.net',
      reply: async text => optionReplies.push(text)
    },
    sock: { user: { id: botJid } },
    args: ['on'],
    usedPrefix: '.',
    command: 'welcome'
  };
  await groupOptionsPlugin.run(optionContext);
  assert.equal(database.getChat(groupId).welcome, 1);
  await groupOptionsPlugin.run({ ...optionContext, args: ['off'] });
  assert.equal(database.getChat(groupId).welcome, 0);
  assert.equal(optionReplies.length, 2);

  const userJid = '1000000001@s.whatsapp.net';
  const { sock, sent, avatarRequests } = createSocket(groupId, {
    participants: [{ id: userJid }, { id: botJid, admin: 'admin' }]
  });

  await handleGroupParticipantsUpdate(sock, addEvent(groupId, [userJid]));
  assert.equal(sent.length, 0);
  assert.equal(avatarRequests.length, 0);
});

test('configured welcome command persists and substitutes existing variables after reconnect', async () => {
  const groupId = newGroupId();
  configureGroup(groupId);
  const configuredText = 'Hola @user; bienvenido a @group. @desc. Somos @members. @time';
  const replies = [];
  const optionReplies = [];
  await groupOptionsPlugin.run({
    msg: {
      chat: groupId,
      sender: '1000000000@s.whatsapp.net',
      reply: async text => optionReplies.push(text)
    },
    sock: { user: { id: botJid } },
    args: ['on'],
    usedPrefix: '.',
    command: 'welcome'
  });
  await setWelcomePlugin.run({
    msg: { chat: groupId, reply: async text => replies.push(text) },
    args: configuredText.split(' '),
    usedPrefix: '.',
    command: 'setwelcome'
  });
  const persistedDatabase = new DatabaseSync(databasePath);
  const saved = persistedDatabase.prepare('SELECT welcome, sWelcome FROM chats WHERE id = ?').get(groupId);
  persistedDatabase.close();
  assert.equal(saved.welcome, 1);
  assert.equal(saved.sWelcome, configuredText);
  assert.equal(replies.length, 1);
  assert.equal(optionReplies.length, 1);

  const userJid = '1000000002@s.whatsapp.net';
  const { sock, sent, avatarRequests, listeners } = createSocket(groupId, {
    participants: [
      { id: userJid },
      { id: '1000000003@s.whatsapp.net' },
      { id: botJid, admin: 'admin' }
    ]
  });
  await registerEvents(sock);
  await registerEvents(sock);
  assert.equal(listeners.get('group-participants.update').length, 1);
  await sock.ev.emit('group-participants.update', addEvent(groupId, [userJid]));

  assert.equal(sent.length, 1);
  assert.equal(typeof sent[0].content.text, 'string');
  assert.match(sent[0].content.text, /Hola @1000000002; bienvenido a Grupo de prueba/);
  assert.match(sent[0].content.text, /Descripción del grupo/);
  assert.match(sent[0].content.text, /Somos 3/);
  assert.doesNotMatch(sent[0].content.text, /@(user|group|desc|members|time)/);
  assert.deepEqual(sent[0].content.mentions, [userJid]);
  assert.equal(avatarRequests.length, 1);
  assert.equal(avatarRequests[0][2], 8000);
});

test('multiple invited participants are welcomed once each, including duplicate event deliveries', async () => {
  const groupId = newGroupId();
  configureGroup(groupId, { welcome: 1, sWelcome: 'Hola @user en @group' });
  const firstUser = '1000000011@s.whatsapp.net';
  const secondUser = '1000000012@s.whatsapp.net';
  const event = addEvent(groupId, [
    { id: firstUser },
    { id: secondUser, phoneNumber: secondUser }
  ]);
  const { sock, sent, listeners } = createSocket(groupId, {
    participants: [
      { id: firstUser },
      { id: secondUser },
      { id: botJid, admin: 'admin' }
    ]
  });

  await registerEvents(sock);
  await sock.ev.emit('group-participants.update', event);
  await sock.ev.emit('group-participants.update', event);

  assert.equal(listeners.get('group-participants.update').length, 1);
  assert.equal(sent.length, 2);
  assert.deepEqual(new Set(sent.map(message => message.content.mentions[0])), new Set([firstUser, secondUser]));
  assert.ok(sent.every(message => message.content.text && !message.content.image));
});

test('a profile-picture lookup failure does not stop the text welcome', async () => {
  const groupId = newGroupId();
  configureGroup(groupId, { welcome: 1, sWelcome: 'Bienvenido @user' });
  const userJid = '1000000021@s.whatsapp.net';
  const { sock, sent } = createSocket(groupId, {
    participants: [{ id: userJid }, { id: botJid, admin: 'admin' }],
    profileError: new Error('WhatsApp profile query timed out')
  });

  const warnings = await captureWarnings(() =>
    handleGroupParticipantsUpdate(sock, addEvent(groupId, [userJid]))
  );
  assert.equal(sent.length, 1);
  assert.equal(sent[0].content.text, 'Bienvenido @1000000021');
  assert.ok(warnings.some(message => message.includes('consulta de avatar de WhatsApp')));
});

test('an avatar CDN fetch failure retries once and falls back to text', async () => {
  const groupId = newGroupId();
  configureGroup(groupId, { welcome: 1, sWelcome: 'Hola @user' });
  const userJid = '1000000031@s.whatsapp.net';
  const { sock, sent } = createSocket(groupId, {
    participants: [{ id: userJid }, { id: botJid, admin: 'admin' }],
    profileUrl: 'https://avatars.example.test/picture.jpg'
  });
  let fetchCalls = 0;
  globalThis.fetch = async () => {
    fetchCalls++;
    throw new TypeError('fetch failed');
  };

  const warnings = await captureWarnings(() =>
    handleGroupParticipantsUpdate(sock, addEvent(groupId, [userJid]))
  );
  globalThis.fetch = originalFetch;
  assert.equal(fetchCalls, 2);
  assert.equal(sent.length, 1);
  assert.equal(sent[0].content.text, 'Hola @1000000031');
  assert.ok(warnings.some(message => message.includes('avatars.example.test')));
});

test('a user without a profile picture receives text without an unnecessary fetch', async () => {
  const groupId = newGroupId();
  configureGroup(groupId, { welcome: 1, sWelcome: 'Hola @user' });
  const userJid = '1000000041@s.whatsapp.net';
  const { sock, sent, avatarRequests } = createSocket(groupId, {
    participants: [{ id: userJid }, { id: botJid, admin: 'admin' }],
    profileUrl: null
  });
  let fetchCalls = 0;
  globalThis.fetch = async () => {
    fetchCalls++;
    throw new Error('fetch should not be called');
  };

  await handleGroupParticipantsUpdate(sock, addEvent(groupId, [userJid]));
  globalThis.fetch = originalFetch;
  assert.equal(avatarRequests.length, 1);
  assert.equal(fetchCalls, 0);
  assert.equal(sent.length, 1);
  assert.equal(sent[0].content.text, 'Hola @1000000041');
});

test('a successful avatar download is sent from a bounded image buffer', async () => {
  const groupId = newGroupId();
  configureGroup(groupId, { welcome: 1, sWelcome: 'Hola @user' });
  const userJid = '1000000045@s.whatsapp.net';
  const { sock, sent } = createSocket(groupId, {
    participants: [{ id: userJid }, { id: botJid, admin: 'admin' }],
    profileUrl: 'https://avatars.example.test/picture.jpg'
  });
  globalThis.fetch = async (url, options) => {
    assert.equal(new URL(url).host, 'avatars.example.test');
    assert.ok(options.signal);
    return new Response(Buffer.from([1, 2, 3]), {
      status: 200,
      headers: { 'content-type': 'image/jpeg', 'content-length': '3' }
    });
  };

  await handleGroupParticipantsUpdate(sock, addEvent(groupId, [userJid]));
  globalThis.fetch = originalFetch;
  assert.equal(sent.length, 1);
  assert.ok(Buffer.isBuffer(sent[0].content.image));
  assert.equal(sent[0].content.caption, 'Hola @1000000045');
  assert.deepEqual(sent[0].content.mentions, [userJid]);
});

test('image send errors fall back to a text welcome', async () => {
  const groupId = newGroupId();
  configureGroup(groupId, { welcome: 1, sWelcome: 'Hola @user' });
  const userJid = '1000000051@s.whatsapp.net';
  const { sock, sent } = createSocket(groupId, {
    participants: [{ id: userJid }, { id: botJid, admin: 'admin' }],
    profileUrl: 'https://avatars.example.test/picture.jpg',
    onSend: async (_jid, content) => {
      if (content.image) throw new Error('image upload failed');
    }
  });
  globalThis.fetch = async () => new Response(Buffer.from([1, 2, 3]), {
    status: 200,
    headers: { 'content-type': 'image/jpeg', 'content-length': '3' }
  });

  const warnings = await captureWarnings(() =>
    handleGroupParticipantsUpdate(sock, addEvent(groupId, [userJid]))
  );
  globalThis.fetch = originalFetch;
  assert.equal(sent.length, 1);
  assert.equal(sent[0].content.text, 'Hola @1000000051');
  assert.ok(warnings.some(message => message.includes('se intentará solo texto')));
});

test('goodbye remains configurable and group metadata failure still permits a text fallback', async () => {
  const groupId = newGroupId();
  configureGroup(groupId, { goodbye: 1, sGoodbye: 'Hasta pronto @user en @group' });
  const userJid = '1000000061@s.whatsapp.net';
  const { sock, sent } = createSocket(groupId, {
    metadataError: new Error('group metadata temporarily unavailable')
  });

  const warnings = await captureWarnings(() => handleGroupParticipantsUpdate(sock, {
    id: groupId,
    action: 'remove',
    participants: [userJid]
  }));
  assert.equal(sent.length, 1);
  assert.equal(sent[0].content.text, 'Hasta pronto @1000000061 en este grupo');
  assert.ok(warnings.some(message => message.includes('No se pudo obtener metadata actual')));
});
