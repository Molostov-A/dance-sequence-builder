import { randomBytes } from 'node:crypto';
import { tokenHash } from './auth.mjs';

export function isAdmin(db, id) {
  return !!db.prepare('SELECT 1 FROM admins WHERE user_id=?').get(id);
}

// Вызывается только локальной командой владельца VPS. Смена роли требует
// нового входа и делает ранее выданные коды для этого аккаунта недействительными.
export function setAdmin(db, id, enabled) {
  db.exec('BEGIN IMMEDIATE');
  try {
    const user = db.prepare('SELECT name FROM users JOIN password_logins ON id=user_id WHERE id=?').get(id);
    if (!user) throw new Error('Аккаунт с таким ID и паролем не найден.');
    if (enabled !== isAdmin(db, id)) {
      db.prepare('DELETE FROM sessions WHERE user_id=?').run(id);
      db.prepare('DELETE FROM password_resets WHERE user_id=?').run(id);
      db.prepare(enabled ? 'INSERT INTO admins(user_id) VALUES(?)' : 'DELETE FROM admins WHERE user_id=?').run(id);
    }
    db.exec('COMMIT');
    return user.name;
  } catch (error) { db.exec('ROLLBACK'); throw error; }
}

export function listUsers(db, query, page) {
  const size = 25;
  const source = `FROM users u LEFT JOIN password_logins p ON p.user_id=u.id
    LEFT JOIN admins a ON a.user_id=u.id
    WHERE instr(coalesce(p.nickname_key, lower(u.email), lower(u.name)), ?) > 0`;
  const key = query.trim().normalize('NFC').toLowerCase();
  const { total } = db.prepare('SELECT count(*) AS total ' + source).get(key);
  const pages = Math.max(1, Math.ceil(total / size));
  page = Math.min(page, pages);
  const users = db.prepare(`SELECT u.id, coalesce(u.email,u.name) AS name, u.created_at AS createdAt,
    CASE WHEN a.user_id IS NOT NULL THEN 'admin' WHEN p.user_id IS NOT NULL THEN 'password'
         ELSE 'external' END AS kind
    ${source} ORDER BY u.created_at DESC,u.id LIMIT ? OFFSET ?`).all(key, size, (page - 1) * size);
  return { users, total, page, pages };
}

export function issuePasswordReset(db, adminId, userId, now) {
  const code = randomBytes(16).toString('base64url');
  const expiresAt = now + 30 * 60000;
  const result = db.prepare(`INSERT INTO password_resets(user_id,issued_by,code_hash,expires_at)
    SELECT user_id,?,?,? FROM password_logins WHERE user_id=? AND user_id NOT IN (SELECT user_id FROM admins)
    ON CONFLICT(user_id) DO UPDATE SET issued_by=excluded.issued_by,
      code_hash=excluded.code_hash, expires_at=excluded.expires_at`).run(adminId, tokenHash(code), expiresAt, userId);
  return result.changes ? { code, expiresAt } : null;
}

export function findPasswordReset(db, key, digest, now) {
  return db.prepare(`SELECT p.user_id FROM password_logins p JOIN password_resets r USING(user_id)
    WHERE p.nickname_key=? AND r.code_hash=? AND r.expires_at>?
      AND p.user_id NOT IN (SELECT user_id FROM admins)`).get(key, digest, now);
}

export function applyPasswordReset(db, key, digest, hash, now) {
  db.exec('BEGIN IMMEDIATE');
  try {
    // Пока считался scrypt, код мог истечь, смениться или использоваться в другой вкладке.
    const target = findPasswordReset(db, key, digest, now);
    if (target) {
      db.prepare('DELETE FROM password_resets WHERE user_id=?').run(target.user_id);
      db.prepare('UPDATE password_logins SET password_hash=? WHERE user_id=?').run(hash, target.user_id);
      db.prepare('DELETE FROM sessions WHERE user_id=?').run(target.user_id);
      db.prepare('DELETE FROM rate_limits WHERE key=?').run('login-name:' + tokenHash(key));
    }
    db.exec('COMMIT');
    return !!target;
  } catch (error) { db.exec('ROLLBACK'); throw error; }
}
