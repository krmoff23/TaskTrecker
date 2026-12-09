// Управление пользователями трекера. Запускается на сервере внутри контейнера backend:
//
//   docker compose exec backend node users.js list
//   docker compose exec backend node users.js add <логин> <Имя> [--admin]
//   docker compose exec backend node users.js password <логин>
//   docker compose exec backend node users.js remove <логин>
//   docker compose exec backend node users.js rename <логин> <Новое имя>
//   docker compose exec backend node users.js admin <логин>     (unadmin — снять права)
//
// add и password придумывают случайный пароль и печатают его один раз —
// передайте его человеку лично, в базе он хранится только как хеш.
const { pool } = require('./db');
const auth = require('./auth');

const LOGIN_RE = /^[a-z0-9._-]{2,32}$/;

async function main(command, args) {
  switch (command) {
    case 'list': {
      const { rows } = await pool.query('SELECT login, name, is_admin, created_at FROM users ORDER BY id');
      if (!rows.length) return console.log('Пользователей пока нет');
      for (const u of rows) {
        console.log(`${u.login.padEnd(20)} ${u.name}${u.is_admin ? '  (администратор)' : ''}`);
      }
      return;
    }
    case 'add': {
      const admin = args.includes('--admin');
      const [login, ...nameParts] = args.filter((a) => a !== '--admin');
      const name = nameParts.join(' ').trim();
      if (!login || !name) throw new Error('Нужно: add <логин> <Имя> [--admin]');
      const normalized = login.toLowerCase();
      if (!LOGIN_RE.test(normalized)) throw new Error('Логин: 2–32 символа, латиница, цифры, точка, дефис, подчёркивание');
      const password = auth.generatePassword();
      const { rowCount } = await pool.query(
        `INSERT INTO users (login, name, password_hash, is_admin) VALUES ($1, $2, $3, $4)
         ON CONFLICT (login) DO NOTHING`,
        [normalized, name, await auth.hashPassword(password), admin],
      );
      if (!rowCount) throw new Error(`Логин ${normalized} уже занят`);
      console.log(`Добавлен ${normalized} (${name})${admin ? ', администратор' : ''}`);
      console.log(`Пароль: ${password}`);
      return;
    }
    case 'password': {
      const [login] = args;
      if (!login) throw new Error('Нужно: password <логин>');
      const password = auth.generatePassword();
      const { rows } = await pool.query(
        'UPDATE users SET password_hash = $1 WHERE login = $2 RETURNING id',
        [await auth.hashPassword(password), login.toLowerCase()],
      );
      if (!rows.length) throw new Error(`Нет пользователя ${login}`);
      // Старые сессии закрываем: с прежним паролем больше никто не останется внутри.
      await pool.query('DELETE FROM sessions WHERE user_id = $1', [rows[0].id]);
      console.log(`Новый пароль для ${login.toLowerCase()}: ${password}`);
      return;
    }
    case 'remove': {
      const [login] = args;
      if (!login) throw new Error('Нужно: remove <логин>');
      const { rowCount } = await pool.query('DELETE FROM users WHERE login = $1', [login.toLowerCase()]);
      if (!rowCount) throw new Error(`Нет пользователя ${login}`);
      console.log(`Удалён ${login.toLowerCase()}. Его записи в истории задач остались.`);
      return;
    }
    // Имя должно совпадать с тем, как человек записан исполнителем в задачах:
    // по нему работают фильтр «Мои» и кнопка «Взять».
    case 'rename': {
      const [login, ...nameParts] = args;
      const name = nameParts.join(' ').trim();
      if (!login || !name) throw new Error('Нужно: rename <логин> <Новое имя>');
      const { rowCount } = await pool.query('UPDATE users SET name = $1 WHERE login = $2', [name, login.toLowerCase()]);
      if (!rowCount) throw new Error(`Нет пользователя ${login}`);
      console.log(`${login.toLowerCase()} теперь «${name}»`);
      return;
    }
    case 'admin':
    case 'unadmin': {
      const [login] = args;
      if (!login) throw new Error(`Нужно: ${command} <логин>`);
      const { rowCount } = await pool.query('UPDATE users SET is_admin = $1 WHERE login = $2', [command === 'admin', login.toLowerCase()]);
      if (!rowCount) throw new Error(`Нет пользователя ${login}`);
      console.log(`${login.toLowerCase()}: ${command === 'admin' ? 'теперь администратор' : 'больше не администратор'}`);
      return;
    }
    default:
      console.log('Команды: list | add <логин> <Имя> [--admin] | password <логин> | remove <логин> | rename <логин> <Имя> | admin <логин> | unadmin <логин>');
  }
}

main(process.argv[2], process.argv.slice(3))
  .catch((err) => {
    console.error(err.message);
    process.exitCode = 1;
  })
  .finally(() => pool.end());
