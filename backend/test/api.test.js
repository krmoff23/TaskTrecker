// Проверки API на настоящей базе PostgreSQL. Запуск: npm test (нужны DB_HOST, DB_PORT и пустая
// база, см. README). GitHub заменён локальным сервером, поэтому интернет не нужен.
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { pool } = require('../db');
const { STAGES } = require('../constants');

const PORT = 3999;
const BASE = `http://127.0.0.1:${PORT}/api`;
const uploads = fs.mkdtempSync(path.join(os.tmpdir(), 'tt-files-'));
const pr = { title: 'Fix login', user: { login: 'dev' }, merged: false, state: 'open', draft: false, mergeable: true, head: { sha: 'abc' } };
let runs = [{ status: 'completed', conclusion: 'success' }];
let githubStatus = 200;
let github;
let server;
let cookie;

const call = async (method, url, body, { auth = true, raw = false } = {}) => {
  const res = await fetch(BASE + url, {
    method,
    headers: { ...(raw ? {} : { 'Content-Type': 'application/json' }), ...(auth ? { Cookie: cookie } : {}) },
    body: body === undefined ? undefined : raw ? body : JSON.stringify(body),
  });
  const text = await res.text();
  return { status: res.status, body: text ? JSON.parse(text) : null, headers: res.headers };
};
const create = async (fields) => {
  const res = await call('POST', '/tasks', { project: 'TT', ...fields });
  assert.equal(res.status, 201, JSON.stringify(res.body));
  return res.body;
};
const history = async (code) => (await call('GET', `/tasks/${code}/events`)).body;

async function start() {
  server = spawn(process.execPath, ['server.js'], {
    cwd: path.join(__dirname, '..'),
    env: {
      ...process.env, PORT, UPLOADS_DIR: uploads, TELEGRAM_BOT_TOKEN: '', GITHUB_TOKEN: '',
      GITHUB_API: `http://127.0.0.1:${github.address().port}`,
      ADMIN_LOGIN: 'admin', ADMIN_PASSWORD: 'test-password-1', ADMIN_NAME: 'Миша',
    },
    stdio: ['ignore', 'ignore', 'inherit'],
  });
  for (let i = 0; i < 80; i++) {
    try {
      if ((await fetch(`${BASE}/health`)).ok) return;
    } catch { /* ещё запускается */ }
    await new Promise((r) => setTimeout(r, 100));
  }
  throw new Error('Сервер не запустился');
}
const stop = () => new Promise((resolve) => {
  server.once('exit', resolve);
  server.kill();
});

before(async () => {
  github = http.createServer((req, res) => {
    res.writeHead(githubStatus, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify(req.url.includes('check-runs') ? { check_runs: runs } : req.url.endsWith('/status') ? { statuses: [] } : pr));
  }).listen(0);
  await new Promise((r) => github.once('listening', r));

  // База в том виде, в каком она была до TT-84.
  const { rows } = await pool.query(`SELECT to_regclass('tasks') AS t`);
  assert.equal(rows[0].t, null, 'Тестам нужна пустая база');
  await pool.query(`
    CREATE TABLE tasks (
      id SERIAL PRIMARY KEY, title TEXT NOT NULL, description TEXT NOT NULL DEFAULT '',
      price NUMERIC(12,2) NOT NULL DEFAULT 0, assignee TEXT NOT NULL DEFAULT '', status TEXT NOT NULL DEFAULT 'new',
      created_at TIMESTAMPTZ NOT NULL DEFAULT now(), updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
      project TEXT NOT NULL DEFAULT 'ПМ' CHECK (project IN ('ПМ', 'SB', 'TT')),
      depends_on TEXT NOT NULL DEFAULT ''
    );
    INSERT INTO tasks (title, project, depends_on, status, created_at, updated_at) VALUES
      ('ПМ-41 Схема БД', 'ПМ', '', 'review', '2026-12-01', '2026-12-10'),
      ('ПМ-43 Вход', 'ПМ', 'ПМ-41, ПМ-99', 'new', '2026-12-02', '2026-12-02'),
      ('ПМ-41 Повтор ключа', 'ПМ', '', 'new', '2026-12-03', '2026-12-03'),
      ('Без ключа', 'TT', '', 'new', '2026-12-04', '2026-12-04');
  `);
  await start();
  const res = await fetch(`${BASE}/login`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ login: 'admin', password: 'test-password-1' }),
  });
  cookie = res.headers.get('set-cookie').split(';')[0];
});
after(async () => {
  await stop();
  github.close();
  await pool.end();
  fs.rmSync(uploads, { recursive: true, force: true });
});

test('старые задачи: латинский ключ, прежний номер, связи и история', async () => {
  const { body: tasks } = await call('GET', '/tasks');
  const byTitle = Object.fromEntries(tasks.map((t) => [t.title, t]));
  assert.equal(byTitle['Схема БД'].code, 'PM-41');
  assert.equal(byTitle['Схема БД'].project, 'PM');
  assert.equal(byTitle['ПМ-41 Повтор ключа'].code, 'PM-44'); // ключ занят, поэтому следующий свободный
  assert.equal(new Set(tasks.map((t) => t.code)).size, 4);
  assert.match(byTitle['Без ключа'].code, /^TT-1$/);
  assert.deepEqual(byTitle['Вход'].dependencies.map((d) => [d.code, d.id !== null]), [['PM-41', true], ['PM-99', false]]);
  assert.equal(byTitle['Вход'].blocked, true);

  for (const ref of ['pm-41', 'PM-41', encodeURIComponent('ПМ-41'), String(byTitle['Схема БД'].id)]) {
    assert.equal((await call('GET', `/tasks/${ref}`)).body.title, 'Схема БД');
  }
  const events = await history('pm-41');
  assert.deepEqual(events.map((e) => [e.kind, e.new_value]), [['created', null], ['changed', 'review']]);
  assert.ok(new Date(events[0].created_at) < new Date('2026-12-02T12:00:00Z'));

  // Повторный запуск ничего не дублирует.
  await stop();
  await start();
  assert.equal((await history('pm-41')).length, 2);
  assert.equal((await call('GET', '/tasks/pm-43')).body.links.length, 1);
});

test('без входа менять нельзя, смотреть можно', async () => {
  for (const [method, url] of [['POST', '/tasks'], ['PATCH', '/tasks/pm-41'], ['POST', '/tasks/pm-41/comments'],
    ['POST', '/tasks/pm-41/links'], ['POST', '/tasks/pm-41/pulls'], ['POST', '/files'], ['DELETE', '/tasks/pm-41']]) {
    assert.equal((await call(method, url, {}, { auth: false })).status, 401, `${method} ${url}`);
  }
  assert.equal((await call('GET', '/tasks/pm-41/events', undefined, { auth: false })).status, 200);
});

test('задача проходит все статусы, история хранит исполнителя, комментарий и время', async () => {
  const task = await create({ title: 'Все статусы', price: 40, assignee: 'Миша' });
  for (const status of ['in_progress', 'review', 'rework', 'review', 'done', 'paid']) {
    const res = await call('PATCH', `/tasks/${task.code}`, { status, ...(status === 'rework' ? { comment: 'Кнопка не работает' } : {}) });
    assert.equal(res.body.status, status);
  }
  const steps = (await history(task.code)).filter((e) => e.field === 'status');
  assert.deepEqual(steps.map((e) => `${e.old_value}>${e.new_value}`),
    ['new>in_progress', 'in_progress>review', 'review>rework', 'rework>review', 'review>done', 'done>paid']);
  assert.equal(steps[2].body, 'Кнопка не работает');
  assert.ok(steps.every((e) => e.assignee === 'Миша' && e.author === 'Миша' && e.created_at));
  assert.equal((await call('DELETE', `/tasks/${task.code}`)).status, 409);
});

test('каждый этап из справочника сохраняется и работает в фильтре, чужой отклоняется', async () => {
  for (const stage of STAGES) {
    const task = await create({ title: `Этап ${stage}`, stage });
    const found = (await call('GET', `/tasks?stage=${encodeURIComponent(stage)}`)).body;
    assert.ok(found.some((t) => t.code === task.code), stage);
    assert.ok(found.every((t) => t.stage === stage), stage);
  }
  assert.equal((await call('POST', '/tasks', { project: 'TT', title: 'Нет такого', stage: 'Этап 99' })).status, 400);
});

test('ключ выдаёт трекер, при смене проекта старый продолжает работать', async () => {
  const [a, b] = await Promise.all([create({ title: 'Один' }), create({ title: 'Два' })]);
  assert.notEqual(a.code, b.code);
  assert.equal((await create({ title: 'TT-500 Свой ключ' })).code, 'TT-500');
  assert.equal((await create({ title: 'Следом' })).code, 'TT-501');
  assert.notEqual((await create({ title: 'TT-500 Занятый' })).code, 'TT-500');
  const moved = (await call('PATCH', `/tasks/${a.code}`, { project: 'SB' })).body;
  assert.equal(moved.code, 'SB-1');
  assert.equal((await call('GET', `/tasks/${a.code}`)).body.code, 'SB-1');
});

test('связь видна с обеих сторон, повтор и обратная не проходят', async () => {
  const a = await create({ title: 'Первая' });
  const b = await create({ title: 'Вторая' });
  const link = await call('POST', `/tasks/${a.code}/links`, { type: 'blocks', task: b.code.toLowerCase() });
  assert.equal(link.status, 201);
  const other = (await call('GET', `/tasks/${b.code}`)).body;
  assert.equal(other.links[0].direction, 'in');
  assert.equal(other.blocked, true);
  assert.equal((await call('POST', `/tasks/${a.code}/links`, { type: 'blocks', task: b.code })).status, 409);
  assert.equal((await call('POST', `/tasks/${b.code}/links`, { type: 'blocks', task: a.code })).status, 409);
  assert.equal((await call('POST', `/tasks/${a.code}/links`, { type: 'relates', task: a.code })).status, 400);
  assert.equal((await call('POST', `/tasks/${a.code}/links`, { type: 'relates', task: 'TT-9999' })).status, 404);

  await call('PATCH', `/tasks/${a.code}`, { status: 'done' });
  assert.equal((await call('GET', `/tasks/${b.code}`)).body.blocked, false);
  assert.equal((await call('DELETE', `/tasks/${b.code}/links/${other.links[0].id}`)).body.links.length, 0);
  assert.ok((await history(a.code)).some((e) => e.field === 'link_blocks_out' && e.new_value === b.code));
  // Так зависимости задаёт MCP-сервер.
  assert.deepEqual((await call('PATCH', `/tasks/${b.code}`, { depends_on: a.code })).body.dependencies.map((d) => d.code), [a.code]);
  assert.equal((await call('PATCH', `/tasks/${b.code}`, { depends_on: 'TT-9999' })).status, 400);
  assert.equal((await call('PATCH', `/tasks/${b.code}`, { depends_on: '' })).body.dependencies.length, 0);
});

test('вложения: больше 1 МБ, русское имя, поддельная картинка, привязка к сообщению', async () => {
  const png = Buffer.concat([Buffer.from('\x89PNG\r\n\x1a\n', 'latin1'), Buffer.alloc(3 * 1024 * 1024, 1)]);
  const task = await create({ title: 'С файлами' });
  const file = await call('POST', `/files?name=${encodeURIComponent('снимок (1).png')}`, png, { raw: true });
  assert.equal(file.status, 201);
  assert.equal(file.body.type, 'image/png');
  assert.equal((await call('GET', `/tasks/${task.code}/files`)).body.length, 0);
  await call('POST', `/tasks/${task.code}/comments`, { body: `Вот ![](${file.body.url})` });
  assert.equal((await call('GET', `/tasks/${task.code}/files`)).body[0].name, 'снимок (1).png');
  const got = await fetch(`${BASE}/files/${file.body.id}`);
  assert.deepEqual(Buffer.from(await got.arrayBuffer()), png);

  const fake = await call('POST', `/files?name=a.png&task=${task.code}`, Buffer.from('<script>alert(1)</script>'), { raw: true });
  assert.equal(fake.body.type, 'application/octet-stream');
  assert.match((await fetch(`${BASE}/files/${fake.body.id}`)).headers.get('content-disposition'), /^attachment/);

  const big = await call('POST', '/files?name=big', Buffer.alloc(11 * 1024 * 1024), { raw: true });
  assert.equal(big.status, 413);
  assert.match(big.body.error, /10 МБ/);
  assert.equal((await call('DELETE', `/files/${fake.body.id}`)).status, 204);
  assert.equal((await fetch(`${BASE}/files/${fake.body.id}`)).status, 404);
  assert.equal((await fetch(`${BASE}/files/..%2f..%2fserver.js`)).status, 404);
});

test('PR: состояние, конфликт, тесты и переход во «влит»', async () => {
  const task = await create({ title: 'С PR' });
  assert.equal((await call('POST', `/tasks/${task.code}/pulls`, { url: 'https://example.com/pull/1' })).status, 400);
  const url = 'https://github.com/krmoff23/TaskTrecker/pull/2/files';
  const added = await call('POST', `/tasks/${task.code}/pulls`, { url });
  assert.deepEqual([added.body.state, added.body.conflict, added.body.checks], ['open', false, 'success']);
  assert.equal((await call('POST', `/tasks/${task.code}/pulls`, { url })).status, 400);
  assert.equal((await call('POST', `/tasks/${task.code}/pulls`, { url: 'github.com/krmoff23/TaskTrecker/pull/3' })).status, 201);

  const old = () => pool.query(`UPDATE pull_requests SET checked_at = now() - interval '1 hour'`);
  const list = async () => (await call('GET', `/tasks/${task.code}/pulls`)).body;
  await old();
  Object.assign(pr, { mergeable: false });
  runs = [{ status: 'completed', conclusion: 'failure' }, { status: 'in_progress' }];
  assert.deepEqual((await list()).map((p) => [p.conflict, p.checks]), [[true, 'failure'], [true, 'failure']]);
  await old();
  Object.assign(pr, { state: 'closed', merged: true });
  assert.deepEqual((await list()).map((p) => p.state), ['merged', 'merged']);
  assert.ok((await history(task.code)).some((e) => e.field === 'pull_state' && e.new_value === 'merged' && e.author === 'Трекер'));

  await pool.query(`UPDATE pull_requests SET state = 'open', checked_at = now() - interval '1 hour'`);
  githubStatus = 403;
  const offline = await list();
  assert.equal(offline[0].state, 'open');
  assert.match(offline[0].error, /ограничил/);
  githubStatus = 200;
});

test('сводка сходится с задачами, оплаченная уходит из списка к оплате', async () => {
  const from = new Date();
  await new Promise((r) => setTimeout(r, 20));
  const a = await create({ title: 'А', price: 15.5, assignee: 'Андрей' });
  const b = await create({ title: 'Б', price: 20, assignee: 'андрей ' });
  const c = await create({ title: 'В', price: 10, assignee: 'Миша' });
  await call('PATCH', `/tasks/${c.code}`, { status: 'review' });
  await call('PATCH', `/tasks/${c.code}`, { status: 'rework' });
  for (const t of [a, b, c]) await call('PATCH', `/tasks/${t.code}`, { status: 'done' });
  const report = async (to = new Date(Date.now() + 1000)) =>
    (await call('GET', `/report?from=${from.toISOString()}&to=${to.toISOString()}`)).body;

  let r = await report();
  assert.deepEqual(r.tasks.map((t) => t.code), [a.code, b.code, c.code]);
  assert.deepEqual(r.people.map((p) => [p.name, p.count, p.to_pay, p.paid]), [['Андрей', 2, 35.5, 0], ['Миша', 1, 10, 0]]);
  assert.deepEqual(r.counts, { created: 3, submitted: 1, returned: 1, closed: 3 });

  await call('PATCH', `/tasks/${a.code}`, { status: 'paid' });
  r = await report();
  assert.deepEqual(r.people[0], { name: 'Андрей', count: 2, total: 35.5, to_pay: 20, paid: 15.5 });
  assert.deepEqual([r.totals.to_pay.sum, r.totals.paid.sum], [30, 15.5]);

  // Вернули в работу: из сводки задача уходит.
  await call('PATCH', `/tasks/${b.code}`, { status: 'rework' });
  assert.equal((await report()).tasks.length, 2);

  // Закрыто раньше периода, а оплачено сейчас и не оплачено совсем.
  await pool.query(`UPDATE task_events SET created_at = created_at - interval '10 days' WHERE new_value = 'done' AND task_id IN ($1, $2)`, [a.id, c.id]);
  r = await report();
  assert.equal(r.tasks.length, 0);
  assert.equal(r.earlier.paid_now.sum >= 15.5, true);
  assert.equal(r.earlier.to_pay.sum >= 10, true);
  assert.equal((await call('GET', '/report?from=2026-12-10&to=2026-12-01')).status, 400);
});
