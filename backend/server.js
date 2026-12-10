const express = require('express');
const { pool } = require('./db');
const auth = require('./auth');
const { withDependencies } = require('./deps');
const notify = require('./notify');

const PORT = Number(process.env.PORT || 3000);

const STATUSES = ['new', 'in_progress', 'review', 'done'];
const PROJECTS = ['ПМ', 'SB', 'TT']; // TT-13: ПМ — blizu, SB — SongBooks, TT — сам TaskTracker
const STAGES = ['Пилот 0.9', 'Этап 2', 'Бэклог']; // TT-14
const STORY_POINTS = [1, 2, 3, 5, 8, 13]; // TT-16: числа Фибоначчи
const PRIORITIES = ['critical', 'high', 'normal', 'low']; // TT-17: от самой важной к наименее
const CURRENCIES = ['USDT']; // TT-18: понадобится другая валюта — допишите её сюда

// TT-17: витрина — сначала критичные, внутри одной важности дороже выше, потом новее.
// array_position даёт номер важности в списке PRIORITIES (1 — critical), по нему и сортируем.
// Список в SQL собирается из констант кода (не из запроса пользователя), поэтому подстановка безопасна.
const ORDER_BY = `array_position(ARRAY[${PRIORITIES.map((p) => `'${p}'`).join(', ')}], priority), price DESC, id DESC`;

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
            CHECK (project IN ('ПМ', 'SB', 'TT')),
          ADD COLUMN IF NOT EXISTS stage      TEXT    NOT NULL DEFAULT 'Бэклог'
            CHECK (stage IN ('Пилот 0.9', 'Этап 2', 'Бэклог')),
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

// Проверяет поля задачи. partial = true — для изменения (можно прислать
// только часть полей), false — для создания (название обязательно).
function validateTask(body, partial) {
  if (!body || typeof body !== 'object') return { error: 'Ожидается JSON с полями задачи' };
  const data = {};

  if ('title' in body || !partial) {
    if (typeof body.title !== 'string' || !body.title.trim()) return { error: 'Название обязательно' };
    if (body.title.length > 200) return { error: 'Название длиннее 200 символов' };
    data.title = body.title.trim();
  }
  if ('description' in body) {
    if (typeof body.description !== 'string') return { error: 'Описание должно быть строкой' };
    if (body.description.length > 5000) return { error: 'Описание длиннее 5000 символов' };
    data.description = body.description.trim();
  }
  if ('price' in body) {
    const price = Number(body.price);
    if (body.price === '' || body.price === null || !Number.isFinite(price) || price < 0) {
      return { error: 'Цена должна быть неотрицательным числом' };
    }
    if (price > 9999999999) return { error: 'Слишком большая цена' };
    data.price = Math.round(price * 100) / 100;
  }
  if ('assignee' in body) {
    if (typeof body.assignee !== 'string') return { error: 'Исполнитель должен быть строкой' };
    if (body.assignee.length > 100) return { error: 'Имя исполнителя длиннее 100 символов' };
    data.assignee = body.assignee.trim();
  }
  if ('status' in body) {
    if (!STATUSES.includes(body.status)) return { error: `Статус должен быть одним из: ${STATUSES.join(', ')}` };
    data.status = body.status;
  }
  if ('project' in body) {
    if (!PROJECTS.includes(body.project)) return { error: `Проект должен быть одним из: ${PROJECTS.join(', ')}` };
    data.project = body.project;
  }
  if ('stage' in body) {
    if (!STAGES.includes(body.stage)) return { error: `Этап должен быть одним из: ${STAGES.join(', ')}` };
    data.stage = body.stage;
  }
  // TT-15: категорий много и появляются новые, поэтому без жёсткого списка — как у assignee.
  if ('category' in body) {
    if (typeof body.category !== 'string') return { error: 'Категория должна быть строкой' };
    if (body.category.length > 100) return { error: 'Категория длиннее 100 символов' };
    data.category = body.category.trim();
  }
  // TT-16: null или '' — «не оценено», иначе число из STORY_POINTS. Форма присылает строку "5".
  if ('complexity' in body) {
    if (body.complexity === null || body.complexity === '') {
      data.complexity = null;
    } else {
      const sp = Number(body.complexity);
      if (!STORY_POINTS.includes(sp)) return { error: `Сложность должна быть одной из: ${STORY_POINTS.join(', ')}` };
      data.complexity = sp;
    }
  }
  if ('priority' in body) {
    if (!PRIORITIES.includes(body.priority)) return { error: `Важность должна быть одной из: ${PRIORITIES.join(', ')}` };
    data.priority = body.priority;
  }
  // «Зависит от»: ключи других задач через запятую, например «ПМ-45, ПМ-116» (нужно для TT-21).
  if ('depends_on' in body) {
    if (typeof body.depends_on !== 'string') return { error: '«Зависит от» должно быть строкой' };
    if (body.depends_on.length > 500) return { error: '«Зависит от» длиннее 500 символов' };
    data.depends_on = body.depends_on.trim();
  }
  // Срок: null или '' — без срока, иначе дата «ГГГГ-ММ-ДД» (так её присылает <input type="date">).
  if ('due_date' in body) {
    if (body.due_date === null || body.due_date === '') {
      data.due_date = null;
    } else {
      // Сверяем дату с самой собой после разбора: так отсекаются «2026-02-30» и «2026-13-01».
      const parsed = typeof body.due_date === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(body.due_date)
        && new Date(`${body.due_date}T00:00:00Z`);
      const ok = parsed && !Number.isNaN(parsed.getTime()) && parsed.toISOString().startsWith(body.due_date);
      if (!ok) return { error: 'Срок должен быть датой в формате ГГГГ-ММ-ДД' };
      data.due_date = body.due_date;
    }
  }
  if ('currency' in body) {
    if (!CURRENCIES.includes(body.currency)) return { error: `Валюта должна быть одной из: ${CURRENCIES.join(', ')}` };
    data.currency = body.currency;
  }

  if (partial && Object.keys(data).length === 0) return { error: 'Нет полей для изменения' };
  return { data };
}

function parseId(raw) {
  const id = Number(raw);
  return Number.isInteger(id) && id > 0 && id <= 2147483647 ? id : null;
}

// NUMERIC приходит из pg строкой — превращаем в число для фронтенда.
const toTask = (row) => ({ ...row, price: Number(row.price) });

// Задачи вместе со связями (deps.js). Для связей нужны все задачи, а не только отфильтрованные.
async function decorate(rows) {
  const { rows: all } = await pool.query('SELECT id, title, status, depends_on FROM tasks');
  return withDependencies(rows.map(toTask), all);
}

// ---------- История ----------
// Поля, изменения которых записываются в историю.
const TRACKED = ['title', 'description', 'price', 'assignee', 'status', 'project', 'stage',
  'category', 'complexity', 'priority', 'depends_on', 'currency', 'due_date'];
const asText = (value) => (value == null ? '' : String(value));
// Цена из базы приходит строкой «40.00», из формы — числом 40: сравниваем как числа.
const sameValue = (field, a, b) => (field === 'price' ? Number(a) === Number(b) : asText(a) === asText(b));
const priceText = (value) => String(Number(value));

const publicUser = (u) => ({ id: u.id, login: u.login, name: u.name, is_admin: u.is_admin });

const app = express();
app.use(express.json({ limit: '100kb' }));

// Кто делает запрос: req.user — пользователь или null.
app.use(async (req, res, next) => {
  try {
    req.user = await auth.currentUser(pool, req);
    next();
  } catch (err) {
    next(err);
  }
});

// Менять задачи могут только вошедшие, удалять — только администратор.
const requireUser = (req, res, next) =>
  (req.user ? next() : res.status(401).json({ error: 'Войдите, чтобы изменять задачи' }));
const requireAdmin = (req, res, next) =>
  (req.user?.is_admin ? next() : res.status(403).json({ error: 'Это может сделать только администратор' }));

// ---------- Вход ----------
// Настоящий адрес клиента приходит в X-Real-IP: его ставит общий прокси lessons-proxy
// на сервере или локальный прокси из docker-compose.local.yml. Порт 3000 наружу
// не публикуется: из интернета до бэкенда доходят только через прокси,
// а он записывает этот заголовок сам, поверх присланного клиентом.
const clientIp = (req) => req.headers['x-real-ip'] || req.socket.remoteAddress || '';

app.post('/api/login', async (req, res, next) => {
  const ip = clientIp(req);
  if (auth.loginLocked(ip)) {
    return res.status(429).json({ error: 'Слишком много попыток. Попробуйте через 15 минут' });
  }
  const login = typeof req.body?.login === 'string' ? req.body.login.trim().toLowerCase() : '';
  const password = typeof req.body?.password === 'string' ? req.body.password : '';
  if (!login || !password) return res.status(400).json({ error: 'Введите логин и пароль' });
  try {
    const { rows } = await pool.query('SELECT * FROM users WHERE login = $1', [login]);
    const user = rows[0];
    if (!user || !(await auth.verifyPassword(password, user.password_hash))) {
      auth.loginFailed(ip);
      return res.status(401).json({ error: 'Неверный логин или пароль' });
    }
    auth.loginSucceeded(ip);
    await auth.createSession(pool, req, res, user.id);
    res.json({ user: publicUser(user) });
  } catch (err) {
    next(err);
  }
});

app.post('/api/logout', async (req, res, next) => {
  try {
    await auth.destroySession(pool, req, res);
    res.status(204).end();
  } catch (err) {
    next(err);
  }
});

app.get('/api/me', (req, res) => res.json({ user: req.user ? publicUser(req.user) : null }));

// Смена своего пароля. Нужен текущий пароль: так чужой человек за открытым ноутбуком его не сменит.
app.post('/api/me/password', requireUser, async (req, res, next) => {
  const ip = clientIp(req);
  if (auth.loginLocked(ip)) {
    return res.status(429).json({ error: 'Слишком много попыток. Попробуйте через 15 минут' });
  }
  const current = typeof req.body?.current === 'string' ? req.body.current : '';
  const password = typeof req.body?.password === 'string' ? req.body.password : '';
  if (password.length < 10) return res.status(400).json({ error: 'Новый пароль — не короче 10 символов' });
  if (password.length > 200) return res.status(400).json({ error: 'Новый пароль слишком длинный' });
  try {
    const { rows } = await pool.query('SELECT password_hash FROM users WHERE id = $1', [req.user.id]);
    if (!rows.length || !(await auth.verifyPassword(current, rows[0].password_hash))) {
      auth.loginFailed(ip);
      return res.status(400).json({ error: 'Текущий пароль неверный' });
    }
    await pool.query('UPDATE users SET password_hash = $1 WHERE id = $2', [await auth.hashPassword(password), req.user.id]);
    await auth.destroyOtherSessions(pool, req, req.user.id);
    res.status(204).end();
  } catch (err) {
    next(err);
  }
});

app.get('/api/health', async (req, res, next) => {
  try {
    await pool.query('SELECT 1');
    res.json({ ok: true });
  } catch (err) {
    next(err);
  }
});

// TT-19: фильтры для GET /api/tasks. Для каждого — список допустимых значений.
const LIST_FILTERS = { project: PROJECTS, stage: STAGES, priority: PRIORITIES, status: STATUSES };

// Собирает WHERE из параметров запроса, например ?project=ПМ&stage=Пилот 0.9&free=1.
// Имена колонок берутся только из кода, значения идут параметрами $1, $2… — SQL-инъекции нет.
function buildFilters(query) {
  const where = [];
  const params = [];
  for (const [field, allowed] of Object.entries(LIST_FILTERS)) {
    if (!(field in query)) continue;
    if (!allowed.includes(query[field])) {
      return { error: `Фильтр ${field} должен быть одним из: ${allowed.join(', ')}` };
    }
    params.push(query[field]);
    where.push(`${field} = $${params.length}`);
  }
  if ('category' in query) {
    if (typeof query.category !== 'string') return { error: 'Фильтр category должен быть строкой' };
    params.push(query.category);
    where.push(`category = $${params.length}`);
  }
  // free=1 — свободные задачи: без исполнителя и в статусе «Новая».
  if ('free' in query) {
    if (query.free !== '1' && query.free !== '0') return { error: 'Фильтр free должен быть 1 или 0' };
    if (query.free === '1') where.push(`assignee = '' AND status = 'new'`);
  }
  // ready=1 — «можно брать»: «Новая» и все зависимости готовы. Блокеры считаются после запроса.
  if ('ready' in query) {
    if (query.ready !== '1' && query.ready !== '0') return { error: 'Фильтр ready должен быть 1 или 0' };
    if (query.ready === '1') where.push(`status = 'new'`);
  }
  return { sql: where.length ? `WHERE ${where.join(' AND ')}` : '', params, ready: query.ready === '1' };
}

app.get('/api/tasks', async (req, res, next) => {
  const { sql, params, ready, error } = buildFilters(req.query);
  if (error) return res.status(400).json({ error });
  try {
    const { rows } = await pool.query(`SELECT * FROM tasks ${sql} ORDER BY ${ORDER_BY}`, params);
    const tasks = await decorate(rows);
    res.json(ready ? tasks.filter((t) => !t.blocked) : tasks);
  } catch (err) {
    next(err);
  }
});

app.get('/api/tasks/:id', async (req, res, next) => {
  const id = parseId(req.params.id);
  if (!id) return res.status(400).json({ error: 'Неверный id' });
  try {
    const { rows } = await pool.query('SELECT * FROM tasks WHERE id = $1', [id]);
    if (!rows.length) return res.status(404).json({ error: 'Задача не найдена' });
    res.json((await decorate(rows))[0]);
  } catch (err) {
    next(err);
  }
});

// Запись в историю. client — соединение внутри транзакции, чтобы задача и история
// сохранялись вместе: либо оба изменения, либо ни одного.
function addEvent(client, taskId, user, event) {
  return client.query(
    `INSERT INTO task_events (task_id, user_id, author, kind, field, old_value, new_value, body)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8) RETURNING *`,
    [taskId, user.id, user.name, event.kind, event.field ?? null, event.old ?? null, event.new ?? null, event.body ?? null],
  );
}

// Читает задачу и блокирует её до конца транзакции (FOR UPDATE):
// пока мы сравниваем и сохраняем, никто другой эту задачу не изменит.
async function lockTask(client, id) {
  const { rows } = await client.query('SELECT * FROM tasks WHERE id = $1 FOR UPDATE', [id]);
  return rows[0] || null;
}

// Сохраняет изменённые поля и пишет каждое изменение в историю. Возвращает задачу после изменения.
async function applyChanges(client, old, data, user) {
  // Сохраняем и пишем в историю только то, что действительно поменялось.
  const fields = Object.keys(data).filter((f) => !sameValue(f, old[f], data[f]));
  if (!fields.length) return old;

  // Имена колонок берутся только из проверенного объекта data, значения идут параметрами.
  const sets = fields.map((field, i) => `${field} = $${i + 1}`);
  sets.push('updated_at = now()');
  const { rows } = await client.query(
    `UPDATE tasks SET ${sets.join(', ')} WHERE id = $${fields.length + 1} RETURNING *`,
    [...fields.map((f) => data[f]), old.id],
  );
  for (const field of fields) {
    if (!TRACKED.includes(field)) continue;
    const [before, after] = field === 'price'
      ? [priceText(old[field]), priceText(data[field])]
      : [asText(old[field]), asText(data[field])];
    await addEvent(client, old.id, user, { kind: 'changed', field, old: before, new: after });
  }
  return rows[0];
}

// Выполняет work(client) в транзакции: BEGIN … COMMIT, при ошибке — ROLLBACK.
async function inTransaction(work) {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const result = await work(client);
    await client.query('COMMIT');
    return result;
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
  }
}

app.post('/api/tasks', requireUser, async (req, res, next) => {
  const { data, error } = validateTask(req.body, false);
  if (error) return res.status(400).json({ error });
  // Вставляем только присланные поля, для остальных база подставит DEFAULT.
  // Так новые поля не нужно дописывать сюда: достаточно проверки в validateTask.
  const fields = Object.keys(data);
  const placeholders = fields.map((_, i) => `$${i + 1}`);
  try {
    const task = await inTransaction(async (client) => {
      const { rows } = await client.query(
        `INSERT INTO tasks (${fields.join(', ')}) VALUES (${placeholders.join(', ')}) RETURNING *`,
        fields.map((f) => data[f]),
      );
      await addEvent(client, rows[0].id, req.user, { kind: 'created' });
      return rows[0];
    });
    notify.created(task, req.user);
    res.status(201).json((await decorate([task]))[0]);
  } catch (err) {
    next(err);
  }
});

app.patch('/api/tasks/:id', requireUser, async (req, res, next) => {
  const id = parseId(req.params.id);
  if (!id) return res.status(400).json({ error: 'Неверный id' });
  const { data, error } = validateTask(req.body, true);
  if (error) return res.status(400).json({ error });

  try {
    const result = await inTransaction(async (client) => {
      const old = await lockTask(client, id);
      return old && { old, task: await applyChanges(client, old, data, req.user) };
    });
    if (!result) return res.status(404).json({ error: 'Задача не найдена' });
    notify.changes(result.old, result.task, req.user);
    res.json((await decorate([result.task]))[0]);
  } catch (err) {
    next(err);
  }
});

// «Взять задачу»: исполнителем становится вошедший, «Новая» переходит в «В работе».
// Отдельный запрос, а не PATCH: если двое нажмут одновременно, задачу получит один, второй увидит ошибку.
app.post('/api/tasks/:id/take', requireUser, async (req, res, next) => {
  const id = parseId(req.params.id);
  if (!id) return res.status(400).json({ error: 'Неверный id' });
  try {
    const result = await inTransaction(async (client) => {
      const old = await lockTask(client, id);
      if (!old) return { status: 404, error: 'Задача не найдена' };
      if (old.assignee && old.assignee !== req.user.name) {
        return { status: 409, error: `Задачу уже взял(а) ${old.assignee}` };
      }
      const data = { assignee: req.user.name };
      if (old.status === 'new') data.status = 'in_progress';
      return { old, task: await applyChanges(client, old, data, req.user) };
    });
    if (result.error) return res.status(result.status).json({ error: result.error });
    notify.changes(result.old, result.task, req.user);
    res.json((await decorate([result.task]))[0]);
  } catch (err) {
    next(err);
  }
});

// История задачи и комментарии, от старых к новым. Смотреть можно без входа, как и задачи.
app.get('/api/tasks/:id/events', async (req, res, next) => {
  const id = parseId(req.params.id);
  if (!id) return res.status(400).json({ error: 'Неверный id' });
  try {
    const task = await pool.query('SELECT 1 FROM tasks WHERE id = $1', [id]);
    if (!task.rowCount) return res.status(404).json({ error: 'Задача не найдена' });
    const { rows } = await pool.query(
      `SELECT id, kind, field, old_value, new_value, body, author, created_at
         FROM task_events WHERE task_id = $1 ORDER BY id`,
      [id],
    );
    res.json(rows);
  } catch (err) {
    next(err);
  }
});

app.post('/api/tasks/:id/comments', requireUser, async (req, res, next) => {
  const id = parseId(req.params.id);
  if (!id) return res.status(400).json({ error: 'Неверный id' });
  const body = typeof req.body?.body === 'string' ? req.body.body.trim() : '';
  if (!body) return res.status(400).json({ error: 'Комментарий пустой' });
  if (body.length > 2000) return res.status(400).json({ error: 'Комментарий длиннее 2000 символов' });
  try {
    const task = await pool.query('SELECT id, title FROM tasks WHERE id = $1', [id]);
    if (!task.rowCount) return res.status(404).json({ error: 'Задача не найдена' });
    const { rows } = await addEvent(pool, id, req.user, { kind: 'comment', body });
    notify.comment(task.rows[0], body, req.user);
    const { id: eventId, kind, field, old_value, new_value, author, created_at } = rows[0];
    res.status(201).json({ id: eventId, kind, field, old_value, new_value, body: rows[0].body, author, created_at });
  } catch (err) {
    next(err);
  }
});

app.delete('/api/tasks/:id', requireUser, requireAdmin, async (req, res, next) => {
  const id = parseId(req.params.id);
  if (!id) return res.status(400).json({ error: 'Неверный id' });
  try {
    const { rowCount } = await pool.query('DELETE FROM tasks WHERE id = $1', [id]);
    if (!rowCount) return res.status(404).json({ error: 'Задача не найдена' });
    res.status(204).end();
  } catch (err) {
    next(err);
  }
});

app.use('/api', (req, res) => res.status(404).json({ error: 'Не найдено' }));

// eslint-disable-next-line no-unused-vars
app.use((err, req, res, next) => {
  if (err.type === 'entity.parse.failed') return res.status(400).json({ error: 'Некорректный JSON' });
  console.error(err);
  res.status(500).json({ error: 'Внутренняя ошибка сервера' });
});

initDb()
  .then(() => app.listen(PORT, () => {
    console.log(`Backend слушает порт ${PORT}`);
    console.log(notify.enabled ? 'Уведомления в Telegram включены' : 'Уведомления в Telegram выключены');
  }))
  .catch((err) => {
    console.error('Не удалось подключиться к базе:', err);
    process.exit(1);
  });

process.on('SIGTERM', () => pool.end().finally(() => process.exit(0)));
