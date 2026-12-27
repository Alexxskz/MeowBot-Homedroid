import assert from 'node:assert/strict';
import { after, test } from 'node:test';
import { rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const databasePath = path.join(os.tmpdir(), `meowbot-photo-normal-fresh-${process.pid}.db`);
process.env.BOT_DB_PATH = databasePath;
const database = (await import('../core/system/database.js')).default;

after(() => {
  database.db.close();
  for (const suffix of ['', '-wal', '-shm']) {
    rmSync(`${databasePath}${suffix}`, { force: true });
  }
});

test('fresh SQLite schema supports the rule and its customizable messages', () => {
  database.initDB();
  const chatId = 'fresh-photo-normal@g.us';
  const defaults = database.getChat(chatId);
  assert.equal(defaults.antifotonormal, 0);
  assert.equal(defaults.antifotonormalMessage1, '');

  database.setChat(chatId, 'antifotonormal', 1);
  database.setChat(chatId, 'antifotonormalMessage1', 'Custom');
  assert.equal(database.getChat(chatId).antifotonormal, 1);
  assert.equal(database.getChat(chatId).antifotonormalMessage1, 'Custom');
});
