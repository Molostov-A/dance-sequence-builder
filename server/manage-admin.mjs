import { existsSync } from 'node:fs';
import { readConfig } from './config.mjs';
import { openStore } from './store.mjs';
import { setAdmin } from './admin.mjs';

const [action, id] = process.argv.slice(2);
if (!['grant', 'revoke'].includes(action) || !id || process.argv.length !== 4) {
  console.error('Использование: node manage-admin.mjs grant|revoke ID_АККАУНТА');
  process.exitCode = 1;
} else {
  let db;
  try {
    const { database } = readConfig();
    if (!existsSync(database)) throw new Error('База не найдена. Проверьте DB_PATH.');
    db = openStore(database);
    const name = setAdmin(db, id, action === 'grant');
    console.log(name, action === 'grant' ? '— администратор.' : '— обычный пользователь.');
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  } finally { db?.close(); }
}
