import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import os from 'node:os';
import path from 'node:path';
import { backup, DatabaseSync } from 'node:sqlite';
import { openStore, saveDocument } from '../store.mjs';
import { isAdmin, listUsers } from '../admin.mjs';

test('local role management persists in SQLite and the directory paginates without omissions', () => {
  const file = path.join(mkdtempSync(path.join(os.tmpdir(), 'dance-db-admin-')), 'data.sqlite');
  const db = openStore(file);
  const id = 'a708184e-8ee8-4321-9608-8b3912da3019';
  db.prepare('INSERT INTO users(id,name,created_at) VALUES(?,?,?)').run(id, 'Владелец', 0);
  db.prepare('INSERT INTO password_logins VALUES(?,?,?)').run(id, 'владелец', 'test-hash');
  for (let i = 1; i <= 25; i++) {
    db.prepare('INSERT INTO users(id,name,email,created_at) VALUES(?,?,?,?)').run('u' + i, 'Test', i + '@example.org', i);
  }
  const cli = action => execFileSync(process.execPath, [fileURLToPath(new URL('../manage-admin.mjs', import.meta.url)), action, id], {
    env: { ...process.env, PUBLIC_URL: 'http://localhost:8080', FRONTEND_URL: '', SESSION_SECRET: 'test-secret-longer-than-32-characters', DB_PATH: file },
    stdio: 'pipe'
  });
  cli('grant');
  assert.equal(isAdmin(db, id), true);
  const first = listUsers(db, '', 1), last = listUsers(db, '', 2);
  assert.equal(first.pages, 2);
  assert.equal(first.users.length, 25);
  assert.equal(last.users.length, 1);
  assert.equal(last.users[0].kind, 'admin');
  assert.equal(new Set([...first.users, ...last.users].map(user => user.id)).size, 26);
  cli('revoke');
  assert.equal(isAdmin(db, id), false);
  db.close();
});

test('legacy email requirement is removed without losing accounts, sessions, documents or history', () => {
  const file = path.join(mkdtempSync(path.join(os.tmpdir(), 'dance-db-upgrade-')), 'data.sqlite');
  const legacy = new DatabaseSync(file);
  legacy.exec(`CREATE TABLE users (id TEXT PRIMARY KEY, email TEXT NOT NULL UNIQUE,
    name TEXT NOT NULL, google_sub TEXT UNIQUE, created_at INTEGER NOT NULL);
    INSERT INTO users VALUES('u','a@example.org','User','google-1',42);
    CREATE TABLE sessions (token_hash TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      csrf TEXT NOT NULL, expires_at INTEGER NOT NULL);
    INSERT INTO sessions VALUES('token','u','csrf',9999999999999);
    CREATE TABLE documents (user_id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
      body TEXT NOT NULL, revision INTEGER NOT NULL, updated_at TEXT NOT NULL);
    INSERT INTO documents VALUES('u','{}',2,'today');
    CREATE TABLE document_history (user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      revision INTEGER NOT NULL, body TEXT NOT NULL, updated_at TEXT NOT NULL, PRIMARY KEY(user_id, revision));
    INSERT INTO document_history VALUES('u',1,'{}','yesterday');`);
  legacy.close();
  const db = openStore(file);
  assert.equal(db.prepare('PRAGMA foreign_keys').get().foreign_keys, 1);
  db.prepare('INSERT INTO users(id,name,created_at) VALUES(?,?,?)').run('new', 'Ник', 43);
  db.close();
  const reopened = openStore(file);
  assert.equal(reopened.prepare("SELECT google_sub FROM users WHERE email='a@example.org'").get().google_sub, 'google-1');
  assert.equal(reopened.prepare('SELECT count(*) AS n FROM users').get().n, 2);
  for (const table of ['sessions', 'documents', 'document_history']) {
    assert.equal(reopened.prepare('SELECT user_id FROM ' + table).get().user_id, 'u');
  }
  assert.deepEqual(reopened.prepare('PRAGMA foreign_key_check').all(), []);
  reopened.close();
});

test('SQLite persists data, revisions and sessions across restart; online backup includes recent writes', async () => {
  const directory = mkdtempSync(path.join(os.tmpdir(), 'dance-db-test-'));
  const file = path.join(directory, 'data.sqlite'), copy = path.join(directory, 'backup.sqlite');
  let db = openStore(file);
  db.prepare('INSERT INTO users VALUES(?,?,?,?,?)').run('user', 'user@example.com', 'User', null, Date.now());
  db.prepare('INSERT INTO sessions VALUES(?,?,?,?)').run('token-hash', 'user', 'csrf', Date.now() + 60000);
  for (let revision = 0; revision < 15; revision++) {
    assert.equal(saveDocument(db, 'user', revision, JSON.stringify({ name: 'v' + (revision + 1) }), Date.now()).revision, revision + 1);
  }
  assert.equal(saveDocument(db, 'user', 1, '{"name":"stale"}', Date.now()), null);
  assert.equal(db.prepare('SELECT COUNT(*) AS count FROM document_history').get().count, 10);
  await backup(db, copy); db.close(); db = openStore(file);
  assert.equal(db.prepare('SELECT revision FROM documents').get().revision, 15);
  assert.equal(db.prepare('SELECT user_id FROM sessions').get().user_id, 'user'); db.close();
  const restored = openStore(copy);
  assert.equal(JSON.parse(restored.prepare('SELECT body FROM documents').get().body).name, 'v15'); restored.close();
});
