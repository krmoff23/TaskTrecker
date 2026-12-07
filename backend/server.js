const express = require('express');
const { Pool } = require('pg');

const PORT = Number(process.env.PORT || 3000);

const pool = new Pool({
  host: process.env.DB_HOST || 'db',
  port: Number(process.env.DB_PORT || 5432),
  user: process.env.DB_USER || 'tasktracker',
  password: process.env.DB_PASSWORD || 'tasktracker',
  database: process.env.DB_NAME || 'tasktracker',
});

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
          ADD COLUMN IF NOT EXISTS depends_on TEXT    NOT NULL DEFAULT ''
      `);
      return;
    } catch (err) {
      if (attempt >= retries) throw err;
      console.log(`База ещё не готова (${err.message}), попытка ${attempt}/${retries}`);
      await new Promise((resolve) => setTimeout(resolve, 2000));
    }
  }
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

const app = express();
app.use(express.json({ limit: '100kb' }));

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
  return { sql: where.length ? `WHERE ${where.join(' AND ')}` : '', params };
}

app.get('/api/tasks', async (req, res, next) => {
  const { sql, params, error } = buildFilters(req.query);
  if (error) return res.status(400).json({ error });
  try {
    const { rows } = await pool.query(`SELECT * FROM tasks ${sql} ORDER BY ${ORDER_BY}`, params);
    res.json(rows.map(toTask));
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
    res.json(toTask(rows[0]));
  } catch (err) {
    next(err);
  }
});

app.post('/api/tasks', async (req, res, next) => {
  const { data, error } = validateTask(req.body, false);
  if (error) return res.status(400).json({ error });
  // Вставляем только присланные поля, для остальных база подставит DEFAULT.
  // Так новые поля не нужно дописывать сюда: достаточно проверки в validateTask.
  const fields = Object.keys(data);
  const placeholders = fields.map((_, i) => `$${i + 1}`);
  try {
    const { rows } = await pool.query(
      `INSERT INTO tasks (${fields.join(', ')}) VALUES (${placeholders.join(', ')}) RETURNING *`,
      fields.map((f) => data[f]),
    );
    res.status(201).json(toTask(rows[0]));
  } catch (err) {
    next(err);
  }
});

app.patch('/api/tasks/:id', async (req, res, next) => {
  const id = parseId(req.params.id);
  if (!id) return res.status(400).json({ error: 'Неверный id' });
  const { data, error } = validateTask(req.body, true);
  if (error) return res.status(400).json({ error });

  // Имена колонок берутся только из проверенного объекта data, значения идут параметрами.
  const fields = Object.keys(data);
  const sets = fields.map((field, i) => `${field} = $${i + 1}`);
  sets.push('updated_at = now()');
  try {
    const { rows } = await pool.query(
      `UPDATE tasks SET ${sets.join(', ')} WHERE id = $${fields.length + 1} RETURNING *`,
      [...fields.map((f) => data[f]), id],
    );
    if (!rows.length) return res.status(404).json({ error: 'Задача не найдена' });
    res.json(toTask(rows[0]));
  } catch (err) {
    next(err);
  }
});

app.delete('/api/tasks/:id', async (req, res, next) => {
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
  .then(() => app.listen(PORT, () => console.log(`Backend слушает порт ${PORT}`)))
  .catch((err) => {
    console.error('Не удалось подключиться к базе:', err);
    process.exit(1);
  });

process.on('SIGTERM', () => pool.end().finally(() => process.exit(0)));
