import { DatabaseSync } from 'node:sqlite';
import { mkdirSync } from 'node:fs';
import path from 'node:path';

const userColumns = `id TEXT PRIMARY KEY, email TEXT UNIQUE, name TEXT NOT NULL,
  google_sub TEXT UNIQUE, created_at INTEGER NOT NULL`;

function prepareUsers(db) {
  db.exec(`CREATE TABLE IF NOT EXISTS users (${userColumns})`);
  if (!db.prepare("PRAGMA table_info(users)").all().some(column => column.name === 'email' && column.notnull)) return;

  // В старой базе email обязателен. DROP при включённых внешних ключах
  // каскадно удалил бы библиотеки, историю и сессии прежних аккаунтов.
  db.exec('PRAGMA foreign_keys=OFF; BEGIN IMMEDIATE;');
  try {
    db.exec(`CREATE TABLE users_new (${userColumns});
      INSERT INTO users_new SELECT id,email,name,google_sub,created_at FROM users;
      DROP TABLE users;
      ALTER TABLE users_new RENAME TO users;`);
    if (db.prepare('PRAGMA foreign_key_check').get()) throw new Error('Нарушена целостность базы аккаунтов.');
    db.exec('COMMIT');
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  } finally { db.exec('PRAGMA foreign_keys=ON'); }
}

export function openStore(filename) {
  if (filename !== ':memory:') mkdirSync(path.dirname(filename), { recursive: true });
  const db = new DatabaseSync(filename);
  db.exec('PRAGMA journal_mode=WAL; PRAGMA foreign_keys=ON; PRAGMA busy_timeout=5000;');
  prepareUsers(db);
  db.exec(`CREATE TABLE IF NOT EXISTS password_logins (
      user_id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
      nickname_key TEXT NOT NULL UNIQUE, password_hash TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS sessions (
      token_hash TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      csrf TEXT NOT NULL, expires_at INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS admins (
      user_id TEXT PRIMARY KEY NOT NULL REFERENCES password_logins(user_id) ON DELETE CASCADE
    );
    CREATE TABLE IF NOT EXISTS password_resets (
      user_id TEXT PRIMARY KEY NOT NULL REFERENCES password_logins(user_id) ON DELETE CASCADE,
      issued_by TEXT NOT NULL REFERENCES admins(user_id) ON DELETE CASCADE,
      code_hash TEXT NOT NULL UNIQUE, expires_at INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS email_codes (
      id TEXT PRIMARY KEY, email TEXT NOT NULL, code_hash TEXT NOT NULL,
      attempts INTEGER NOT NULL DEFAULT 0, expires_at INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS oauth_flows (
      state_hash TEXT PRIMARY KEY, verifier TEXT NOT NULL, nonce TEXT NOT NULL,
      user_id TEXT, expires_at INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS documents (
      user_id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
      body TEXT NOT NULL, revision INTEGER NOT NULL, updated_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS oauth_clients (
      state_hash TEXT PRIMARY KEY REFERENCES oauth_flows(state_hash) ON DELETE CASCADE,
      challenge TEXT NOT NULL, client_state TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS login_tickets (
      code_hash TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      challenge TEXT NOT NULL, expires_at INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS document_history (
      user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE, revision INTEGER NOT NULL,
      body TEXT NOT NULL, updated_at TEXT NOT NULL, PRIMARY KEY(user_id, revision)
    );
    CREATE TABLE IF NOT EXISTS rate_limits (
      key TEXT PRIMARY KEY, count INTEGER NOT NULL, resets_at INTEGER NOT NULL
    );`);
  return db;
}

export function createPasswordUser(db, user, nicknameKey, passwordHash, now) {
  db.exec('BEGIN IMMEDIATE');
  try {
    db.prepare('INSERT INTO users(id,name,created_at) VALUES(?,?,?)').run(user.id, user.name, now);
    // Уникальность проверяет SQLite даже при двух одновременных регистрациях.
    const result = db.prepare(`INSERT INTO password_logins(user_id,nickname_key,password_hash)
      VALUES(?,?,?) ON CONFLICT(nickname_key) DO NOTHING`).run(user.id, nicknameKey, passwordHash);
    db.exec(result.changes ? 'COMMIT' : 'ROLLBACK');
    return !!result.changes;
  } catch (error) { db.exec('ROLLBACK'); throw error; }
}

export function consumeRate(db, key, maximum, windowMs, now) {
  const row = db.prepare('SELECT * FROM rate_limits WHERE key=?').get(key);
  if (row && row.resets_at > now && row.count >= maximum) return false;
  db.prepare(`INSERT INTO rate_limits(key,count,resets_at) VALUES(?,1,?)
    ON CONFLICT(key) DO UPDATE SET count=CASE WHEN resets_at<=? THEN 1 ELSE count+1 END,
    resets_at=CASE WHEN resets_at<=? THEN excluded.resets_at ELSE resets_at END`).run(key, now + windowMs, now, now);
  return true;
}

export function saveDocument(db, userId, expectedRevision, body, now) {
  db.exec('BEGIN IMMEDIATE');
  try {
    const previous = db.prepare('SELECT * FROM documents WHERE user_id=?').get(userId);
    if ((previous?.revision || 0) !== expectedRevision) {
      db.exec('ROLLBACK'); return null;
    }
    const revision = expectedRevision + 1, updatedAt = new Date(now).toISOString();
    if (previous) db.prepare('INSERT OR IGNORE INTO document_history VALUES(?,?,?,?)')
      .run(userId, previous.revision, previous.body, previous.updated_at);
    db.prepare(`INSERT INTO documents VALUES(?,?,?,?) ON CONFLICT(user_id)
      DO UPDATE SET body=excluded.body,revision=excluded.revision,updated_at=excluded.updated_at`)
      .run(userId, body, revision, updatedAt);
    db.prepare('DELETE FROM document_history WHERE user_id=? AND revision<?').run(userId, revision - 10);
    db.exec('COMMIT');
    return { revision, updatedAt };
  } catch (err) { db.exec('ROLLBACK'); throw err; }
}
