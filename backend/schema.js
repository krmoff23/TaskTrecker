// Таблицы базы и их обновление. Всё выполняется при каждом старте бэкенда и ничего не ломает,
// если уже выполнено.
const { pool, inTransaction } = require('./db');
const auth = require('./auth');
const { splitTitle, parseList, nextCode } = require('./keys');
const { STAGES } = require('./constants');

// Создаём таблицу при старте. База в соседнем контейнере может подняться
// чуть позже бэкенда, поэтому пробуем несколько раз.
async function initDb(retries = 20) {
  for (let attempt = 1; ; attempt++) {
    try {
      await pool.query(`
        CREATE TABLE IF NOT EXISTS tasks (
          id          SERIAL PRIMARY KEY,
          title       TEXT          NOT NULL,
          description TEXT          NOT NULL DEFAULT '',
          price       NUMERIC(12,2) NOT NULL DEFAULT 0 CHECK (price >= 0),
          assignee    TEXT          NOT NULL DEFAULT '',
          status      TEXT          NOT NULL DEFAULT 'new',
          created_at  TIMESTAMPTZ   NOT NULL DEFAULT now(),
          updated_at  TIMESTAMPTZ   NOT NULL DEFAULT now()
        )
      `);

      // Миграция (TT-12): новые поля добавляются к уже существующей таблице.
      // IF NOT EXISTS — если колонка уже есть, команда ничего не делает,
      // поэтому повторный перезапуск ничего не ломает и задачи не теряются.
      await pool.query(`
        ALTER TABLE tasks
          ADD COLUMN IF NOT EXISTS project    TEXT    NOT NULL DEFAULT 'ПМ'
            CHECK (project IN ('ПМ', 'SB', 'TT')), -- с TT-84 проект называется PM, см. migrateTo84
          ADD COLUMN IF NOT EXISTS stage      TEXT    NOT NULL DEFAULT 'Бэклог'
            CHECK (stage IN ('Пилот 0.9', 'Этап 2', 'Бэклог')), -- полный список ставит syncStages
          ADD COLUMN IF NOT EXISTS category   TEXT    NOT NULL DEFAULT '',
          ADD COLUMN IF NOT EXISTS complexity INTEGER
            CHECK (complexity IN (1, 2, 3, 5, 8, 13)),
          ADD COLUMN IF NOT EXISTS priority   TEXT    NOT NULL DEFAULT 'normal'
            CHECK (priority IN ('critical', 'high', 'normal', 'low')),
          ADD COLUMN IF NOT EXISTS currency   TEXT    NOT NULL DEFAULT 'USDT',
          ADD COLUMN IF NOT EXISTS depends_on TEXT    NOT NULL DEFAULT '',
          ADD COLUMN IF NOT EXISTS due_date   DATE
      `);

      // Вход: пользователи и их сессии. Пароль хранится только как хеш (см. auth.js).
      await pool.query(`
        CREATE TABLE IF NOT EXISTS users (
          id            SERIAL PRIMARY KEY,
          login         TEXT        NOT NULL UNIQUE,
          name          TEXT        NOT NULL,
          password_hash TEXT        NOT NULL,
          is_admin      BOOLEAN     NOT NULL DEFAULT false,
          created_at    TIMESTAMPTZ NOT NULL DEFAULT now()
        );
        CREATE TABLE IF NOT EXISTS sessions (
          token_hash TEXT        PRIMARY KEY,
          user_id    INTEGER     NOT NULL REFERENCES users(id) ON DELETE CASCADE,
          expires_at TIMESTAMPTZ NOT NULL
        );
      `);

      // История задачи: создание, изменение каждого поля и комментарии — в одной ленте.
      // author — имя на момент события: если пользователя удалят, история останется понятной.
      await pool.query(`
        CREATE TABLE IF NOT EXISTS task_events (
          id         SERIAL PRIMARY KEY,
          task_id    INTEGER     NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
          user_id    INTEGER     REFERENCES users(id) ON DELETE SET NULL,
          author     TEXT        NOT NULL,
          kind       TEXT        NOT NULL CHECK (kind IN ('created', 'changed', 'comment')),
          field      TEXT,
          old_value  TEXT,
          new_value  TEXT,
          body       TEXT,
          created_at TIMESTAMPTZ NOT NULL DEFAULT now()
        );
        CREATE INDEX IF NOT EXISTS task_events_task_idx ON task_events (task_id, id);
      `);

      await inTransaction(migrateTo84);
      await inTransaction(syncStages);
      await createFirstAdmin();
      return;
    } catch (err) {
      if (attempt >= retries) throw err;
      console.log(`База ещё не готова (${err.message}), попытка ${attempt}/${retries}`);
      await new Promise((resolve) => setTimeout(resolve, 2000));
    }
  }
}

// Первый администратор берётся из переменных окружения ADMIN_LOGIN, ADMIN_PASSWORD, ADMIN_NAME.
// Создаётся один раз, если такого логина ещё нет. Остальных добавляет команда users.js.
async function createFirstAdmin() {
  const login = (process.env.ADMIN_LOGIN || '').trim().toLowerCase();
  const password = process.env.ADMIN_PASSWORD || '';
  if (!login || !password) {
    console.log('ADMIN_LOGIN и ADMIN_PASSWORD не заданы — администратор не создаётся');
    return;
  }
  if (password.length < 10) {
    console.log('ADMIN_PASSWORD короче 10 символов — администратор не создан');
    return;
  }
  const { rowCount } = await pool.query(
    `INSERT INTO users (login, name, password_hash, is_admin) VALUES ($1, $2, $3, true)
     ON CONFLICT (login) DO NOTHING`,
    [login, (process.env.ADMIN_NAME || login).trim(), await auth.hashPassword(password)],
  );
  if (rowCount) console.log(`Создан администратор ${login}`);
}


// TT-84: ключ задачи в отдельном поле, связи, вложения, PR и полная история статусов.
async function migrateTo84(client) {
  await client.query(`
    ALTER TABLE tasks
      ADD COLUMN IF NOT EXISTS code TEXT,
      ADD COLUMN IF NOT EXISTS old_codes TEXT[] NOT NULL DEFAULT '{}';
    ALTER TABLE tasks DROP CONSTRAINT IF EXISTS tasks_project_check;
    ALTER TABLE tasks ALTER COLUMN project SET DEFAULT 'PM';
    UPDATE tasks SET project = 'PM' WHERE project = 'ПМ';
    ALTER TABLE tasks ADD CONSTRAINT tasks_project_check CHECK (project IN ('PM', 'SB', 'TT'));

    ALTER TABLE task_events ADD COLUMN IF NOT EXISTS assignee TEXT NOT NULL DEFAULT '';
    CREATE INDEX IF NOT EXISTS task_events_status_idx ON task_events (created_at) WHERE field = 'status';

    CREATE TABLE IF NOT EXISTS task_links (
      id      SERIAL PRIMARY KEY,
      from_id INTEGER NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
      to_id   INTEGER NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
      type    TEXT    NOT NULL CHECK (type IN ('blocks', 'relates', 'duplicates')),
      CHECK (from_id <> to_id),
      UNIQUE (from_id, to_id, type)
    );

    -- Сами файлы лежат на диске (том uploads), здесь только сведения о них.
    -- task_id пустой, пока задачу или сообщение с файлом не сохранили.
    CREATE TABLE IF NOT EXISTS files (
      id         UUID        PRIMARY KEY,
      task_id    INTEGER     REFERENCES tasks(id) ON DELETE SET NULL,
      user_id    INTEGER     REFERENCES users(id) ON DELETE SET NULL,
      name       TEXT        NOT NULL,
      type       TEXT        NOT NULL,
      size       INTEGER     NOT NULL,
      created_at TIMESTAMPTZ NOT NULL DEFAULT now()
    );
    CREATE INDEX IF NOT EXISTS files_task_idx ON files (task_id);

    CREATE TABLE IF NOT EXISTS pull_requests (
      id         SERIAL PRIMARY KEY,
      task_id    INTEGER     NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
      repo       TEXT        NOT NULL,
      number     INTEGER     NOT NULL,
      title      TEXT        NOT NULL DEFAULT '',
      author     TEXT        NOT NULL DEFAULT '',
      state      TEXT        NOT NULL CHECK (state IN ('open', 'draft', 'merged', 'closed')),
      conflict   BOOLEAN,
      checks     TEXT        NOT NULL DEFAULT 'none' CHECK (checks IN ('success', 'failure', 'pending', 'none')),
      checked_at TIMESTAMPTZ NOT NULL DEFAULT now(),
      UNIQUE (task_id, repo, number)
    );
  `);

  // Задачи, созданные до появления истории: восстанавливаем создание по дате задачи.
  // Когда менялся статус, точно неизвестно, поэтому берём последнее изменение и пишем об этом.
  await client.query(`
    WITH restored AS (
      INSERT INTO task_events (task_id, author, assignee, kind, body, created_at)
      SELECT id, 'Трекер', assignee, 'created', 'Запись восстановлена по дате создания задачи', created_at
        FROM tasks t
       WHERE NOT EXISTS (SELECT 1 FROM task_events e WHERE e.task_id = t.id AND e.kind = 'created')
      RETURNING task_id
    )
    INSERT INTO task_events (task_id, author, assignee, kind, field, old_value, new_value, body, created_at)
    SELECT id, 'Трекер', assignee, 'changed', 'status', 'new', status,
           'Запись восстановлена, точная дата неизвестна', updated_at
      FROM tasks t JOIN restored r ON r.task_id = t.id
     WHERE status <> 'new'
       AND NOT EXISTS (SELECT 1 FROM task_events e WHERE e.task_id = t.id AND e.field = 'status')
  `);

  // Ключ переезжает из названия в поле code: «ПМ-41 Схема БД» → PM-41 и «Схема БД».
  // Номер сохраняется. Если ключа нет или он занят, задача получает следующий свободный.
  const { rows } = await client.query('SELECT id, title, project FROM tasks WHERE code IS NULL ORDER BY id');
  const taken = new Set((await client.query('SELECT code FROM tasks WHERE code IS NOT NULL')).rows.map((t) => t.code));
  const withoutKey = [];
  for (const task of rows) {
    const key = splitTitle(task.title);
    if (key && key.prefix === task.project && !taken.has(key.code)) {
      taken.add(key.code);
      await client.query('UPDATE tasks SET code = $1, title = $2 WHERE id = $3', [key.code, key.title || task.title, task.id]);
    } else {
      withoutKey.push(task);
    }
  }
  for (const task of withoutKey) {
    await client.query('UPDATE tasks SET code = $1 WHERE id = $2', [await nextCode(client, task.project), task.id]);
  }
  await client.query(`
    ALTER TABLE tasks ALTER COLUMN code SET NOT NULL;
    CREATE UNIQUE INDEX IF NOT EXISTS tasks_code_idx ON tasks (code);
  `);

  // «Зависит от» из текста превращается в связи «блокирует». В тексте остаются только ключи,
  // которых в трекере нет: карточка показывает их как ненайденные.
  const { rows: all } = await client.query('SELECT id, code, depends_on FROM tasks');
  const byCode = new Map(all.map((t) => [t.code, t.id]));
  for (const task of all.filter((t) => t.depends_on)) {
    const keys = parseList(task.depends_on).filter((code) => code !== task.code);
    for (const code of keys.filter((c) => byCode.has(c))) {
      await client.query(
        `INSERT INTO task_links (from_id, to_id, type) VALUES ($1, $2, 'blocks') ON CONFLICT DO NOTHING`,
        [byCode.get(code), task.id],
      );
    }
    await client.query('UPDATE tasks SET depends_on = $1 WHERE id = $2', [keys.filter((c) => !byCode.has(c)).join(', '), task.id]);
  }
}

// База принимает те же этапы, что и API: новый этап достаточно добавить в STAGES.
async function syncStages(client) {
  const allowed = STAGES.map((stage) => client.escapeLiteral(stage)).join(', ');
  await client.query(`
    ALTER TABLE tasks DROP CONSTRAINT IF EXISTS tasks_stage_check;
    ALTER TABLE tasks ADD CONSTRAINT tasks_stage_check CHECK (stage IN (${allowed}));
  `);
}

module.exports = { initDb };
