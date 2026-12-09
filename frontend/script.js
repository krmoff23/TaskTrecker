const STATUSES = [
  { value: 'new', label: 'Новая' },
  { value: 'in_progress', label: 'В работе' },
  { value: 'review', label: 'На проверке' },
  { value: 'done', label: 'Готово' },
];
const STATUS_LABEL = Object.fromEntries(STATUSES.map((s) => [s.value, s.label]));

// TT-13: проекты. value хранится в базе, label показывается в интерфейсе.
const PROJECTS = [
  { value: 'ПМ', label: 'ПМ · blizu' },
  { value: 'SB', label: 'SB · SongBooks' },
  { value: 'TT', label: 'TT · TaskTracker' },
];

// TT-14: этапы. Здесь value и подпись совпадают, поэтому достаточно строк.
const STAGES = ['Пилот 0.9', 'Этап 2', 'Бэклог'];

// TT-16: сложность в story points. null — «не оценено».
const STORY_POINTS = [1, 2, 3, 5, 8, 13];
const formatSp = (sp) => (sp == null ? '—' : `${sp} SP`);

// TT-17: важность, от самой важной к наименее. Порядок в массиве = порядок на витрине.
const PRIORITIES = [
  { value: 'critical', label: 'Критично' },
  { value: 'high', label: 'Высокая' },
  { value: 'normal', label: 'Обычная' },
  { value: 'low', label: 'Низкая' },
];
const PRIORITY_LABEL = Object.fromEntries(PRIORITIES.map((p) => [p.value, p.label]));
const PRIORITY_RANK = Object.fromEntries(PRIORITIES.map((p, i) => [p.value, i])); // critical → 0, low → 3

// Сортировка витрины: важность, потом цена (дороже выше), потом новее. Как ORDER BY в API.
function byPriority(a, b) {
  return (PRIORITY_RANK[a.priority] - PRIORITY_RANK[b.priority])
    || (b.price - a.price)
    || (b.id - a.id);
}

// TT-18: платим в USDT. Intl.NumberFormat знает только валюты ISO 4217 (EUR, USD…),
// а USDT туда не входит: currency: 'USDT' дал бы RangeError. Поэтому Intl форматирует
// только число (пробелы между тысячами, запятая), а код валюты дописываем сами.
const DEFAULT_CURRENCY = 'USDT';
const number = new Intl.NumberFormat('ru-RU', { maximumFractionDigits: 2 });
const formatMoney = (amount, currency = DEFAULT_CURRENCY) => `${number.format(amount)} ${currency}`;

// ---------- API ----------
async function request(path, options = {}) {
  const res = await fetch(`/api${path}`, {
    ...options,
    headers: { 'Content-Type': 'application/json', ...(options.headers || {}) },
  });
  if (res.status === 204) return null;
  const data = await res.json().catch(() => ({}));
  // 401 — сессия закончилась или вход не выполнен: показываем окно входа.
  if (res.status === 401 && !path.startsWith('/login')) onUnauthorized();
  if (!res.ok) throw new Error(data.error || `Ошибка сервера (${res.status})`);
  return data;
}

const api = {
  list: () => request('/tasks'),
  create: (task) => request('/tasks', { method: 'POST', body: JSON.stringify(task) }),
  update: (id, fields) => request(`/tasks/${id}`, { method: 'PATCH', body: JSON.stringify(fields) }),
  remove: (id) => request(`/tasks/${id}`, { method: 'DELETE' }),
  // Вход
  me: () => request('/me'),
  login: (login, password) => request('/login', { method: 'POST', body: JSON.stringify({ login, password }) }),
  logout: () => request('/logout', { method: 'POST' }),
  // История и комментарии
  events: (id) => request(`/tasks/${id}/events`),
  comment: (id, body) => request(`/tasks/${id}/comments`, { method: 'POST', body: JSON.stringify({ body }) }),
  take: (id) => request(`/tasks/${id}/take`, { method: 'POST' }),
  changePassword: (current, password) =>
    request('/me/password', { method: 'POST', body: JSON.stringify({ current, password }) }),
};

// ---------- Состояние ----------
let tasks = [];
let filter = 'all';
let project = 'all'; // выбранная вкладка проекта
let stage = 'all';   // фильтр этапа (в TT-21 поставим 'Пилот 0.9' — текущий этап)
let category = 'all'; // фильтр категории (TT-15)
let priority = 'all'; // фильтр важности (TT-17)
let query = '';
let editingId = null;
let me = null; // вошедший пользователь или null (тогда только просмотр)
let mine = false; // «Мои задачи»: исполнитель — вошедший пользователь
let sort = 'priority'; // 'priority' — по важности, 'due' — по сроку

// ---------- Срок ----------
// Даты срока — строки «ГГГГ-ММ-ДД». Сравниваем их как строки: для такого формата это верно.
const pad = (n) => String(n).padStart(2, '0');
const todayStr = () => {
  const d = new Date();
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
};
// new Date(год, месяц, день) — полночь по местному времени, без сдвига часового пояса.
const parseDay = (s) => {
  const [y, m, d] = s.split('-').map(Number);
  return new Date(y, m - 1, d);
};
const shortDate = new Intl.DateTimeFormat('ru-RU', { day: 'numeric', month: 'short' });
const fullDate = new Intl.DateTimeFormat('ru-RU', { dateStyle: 'medium' });

// Текст и состояние метки срока: overdue — просрочено, soon — 2 дня и меньше.
function dueInfo(task) {
  if (!task.due_date) return null;
  const days = Math.round((parseDay(task.due_date) - parseDay(todayStr())) / 86400000);
  const date = shortDate.format(parseDay(task.due_date));
  if (task.status === 'done') return { state: 'done', text: `срок ${date}` };
  if (days < 0) return { state: 'overdue', text: `просрочено · ${date}` };
  if (days === 0) return { state: 'soon', text: 'срок сегодня' };
  if (days === 1) return { state: 'soon', text: 'срок завтра' };
  return { state: days <= 2 ? 'soon' : 'ok', text: `до ${date}` };
}

// Сортировка «По сроку»: ближайшие сроки сверху, задачи без срока — в конце.
function byDue(a, b) {
  const ad = a.due_date || '9999-12-31';
  const bd = b.due_date || '9999-12-31';
  return ad < bd ? -1 : ad > bd ? 1 : byPriority(a, b);
}

// «Мои»: имя исполнителя совпадает с именем вошедшего (без учёта регистра).
const isMine = (t) => Boolean(me) && t.assignee.trim().toLowerCase() === me.name.trim().toLowerCase();

// ---------- Элементы ----------
const $ = (sel) => document.querySelector(sel);
const listEl = $('#taskList');
const emptyEl = $('#empty');
const loadingEl = $('#loading');
const statsEl = $('#stats');
const filtersEl = $('#filters');
const projectTabsEl = $('#projectTabs');
const stageFilterEl = $('#stageFilter');
const categoryFilterEl = $('#categoryFilter');
const priorityFiltersEl = $('#priorityFilters');
const template = $('#taskTemplate');
const dialog = $('#taskDialog');
const form = $('#taskForm');
const formError = $('#formError');
const saveBtn = $('#saveBtn');
const toastEl = $('#toast');

function fillStatusOptions(select) {
  for (const s of STATUSES) select.add(new Option(s.label, s.value));
}
fillStatusOptions(form.elements.status);
for (const p of PROJECTS) form.elements.project.add(new Option(p.label, p.value));
for (const s of STAGES) form.elements.stage.add(new Option(s, s));
form.elements.complexity.add(new Option('Не оценено', ''));
for (const sp of STORY_POINTS) form.elements.complexity.add(new Option(formatSp(sp), sp));
for (const p of PRIORITIES) form.elements.priority.add(new Option(p.label, p.value));
stageFilterEl.add(new Option('Все этапы', 'all'));
for (const s of STAGES) stageFilterEl.add(new Option(s, s));
stageFilterEl.value = stage;

// ---------- Отрисовка ----------
// Задачи выбранного проекта и этапа: от них считаются сводка, чипсы и список.
function projectTasks() {
  return tasks.filter((t) =>
    (project === 'all' || t.project === project) &&
    (stage === 'all' || t.stage === stage) &&
    (category === 'all' || t.category === category));
}

// Уникальные непустые значения поля из всех задач, по алфавиту.
// Нужна для подсказок исполнителей и категорий.
function uniqueValues(field) {
  return [...new Set(tasks.map((t) => t[field]).filter(Boolean))].sort((a, b) => a.localeCompare(b, 'ru'));
}

// TT-15: список категорий в фильтре строится из задач, поэтому обновляется при каждой отрисовке.
function renderCategoryFilter() {
  const names = uniqueValues('category');
  categoryFilterEl.replaceChildren(
    new Option('Все категории', 'all'),
    ...names.map((n) => new Option(n, n)),
  );
  // Если выбранной категории больше нет ни у одной задачи — сбрасываем фильтр.
  if (category !== 'all' && !names.includes(category)) category = 'all';
  categoryFilterEl.value = category;
  categoryFilterEl.disabled = names.length === 0;
}

function visibleTasks() {
  const q = query.trim().toLowerCase();
  return projectTasks().filter((t) => {
    if (filter === 'ready') {
      if (!isReady(t)) return false;
    } else if (filter !== 'all' && t.status !== filter) return false;
    if (priority !== 'all' && t.priority !== priority) return false;
    if (mine && me && !isMine(t)) return false;
    if (!q) return true;
    return t.title.toLowerCase().includes(q) || t.assignee.toLowerCase().includes(q);
  });
}

function renderProjects() {
  const tabs = [{ value: 'all', label: 'Все проекты' }, ...PROJECTS].map((p) => {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'project-tab';
    btn.dataset.project = p.value;
    btn.setAttribute('aria-pressed', String(project === p.value));
    const count = p.value === 'all' ? tasks.length : tasks.filter((t) => t.project === p.value).length;
    const countEl = document.createElement('span');
    countEl.className = 'chip__count';
    countEl.textContent = count;
    btn.append(p.label, ' ', countEl);
    return btn;
  });
  projectTabsEl.replaceChildren(...tabs);
}

function renderStats() {
  const list = projectTasks();
  const counts = Object.fromEntries(STATUSES.map((s) => [s.value, 0]));
  let openSum = 0;
  for (const t of list) {
    counts[t.status] = (counts[t.status] || 0) + 1;
    if (t.status !== 'done') openSum += t.price;
  }

  statsEl.replaceChildren(
    ...STATUSES.map((s) => statCard(s.label, counts[s.value], s.value)),
    statCard('Бюджет открытых задач', formatMoney(openSum), null, 'stat--sum'),
  );

  filtersEl.replaceChildren(
    chip('all', 'Все', list.length),
    ...STATUSES.map((s) => chip(s.value, s.label, counts[s.value])),
    chip('ready', 'Можно брать', list.filter(isReady).length),
  );
}

// TT-17: чипсы важности со счётчиками — по задачам выбранного проекта, этапа и категории.
function renderPriorityFilters() {
  const list = projectTasks();
  const count = (value) => list.filter((t) => t.priority === value).length;
  priorityFiltersEl.replaceChildren(
    chip('all', 'Любая важность', list.length, priority === 'all'),
    ...PRIORITIES.map((p) => {
      const btn = chip(p.value, p.label, count(p.value), priority === p.value);
      btn.dataset.priority = p.value; // по нему CSS рисует цветную точку
      return btn;
    }),
  );
}

function statCard(label, value, status, extraClass) {
  const el = document.createElement('div');
  el.className = `stat ${extraClass || ''}`;
  const labelEl = document.createElement('div');
  labelEl.className = 'stat__label';
  if (status) {
    const dot = document.createElement('span');
    dot.className = `dot dot--${status}`;
    labelEl.append(dot);
  }
  labelEl.append(label);
  const valueEl = document.createElement('div');
  valueEl.className = 'stat__value';
  valueEl.textContent = value;
  el.append(labelEl, valueEl);
  return el;
}

// selected — выбрана ли кнопка. По умолчанию сравниваем со статусом,
// для чипсов важности (TT-17) передаём своё условие.
function chip(value, label, count, selected = filter === value) {
  const btn = document.createElement('button');
  btn.type = 'button';
  btn.className = 'chip';
  btn.setAttribute('role', 'tab');
  btn.setAttribute('aria-selected', String(selected));
  btn.dataset.filter = value;
  const countEl = document.createElement('span');
  countEl.className = 'chip__count';
  countEl.textContent = count;
  btn.append(label, ' ', countEl);
  return btn;
}

function renderTask(task) {
  const node = template.content.firstElementChild.cloneNode(true);
  node.dataset.id = task.id;
  node.dataset.status = task.status;
  node.tabIndex = 0; // до карточки можно дойти клавишей Tab и открыть по Enter
  const priorityEl = node.querySelector('.task__priority');
  priorityEl.textContent = PRIORITY_LABEL[task.priority];
  priorityEl.dataset.priority = task.priority; // по нему CSS выбирает цвет метки
  node.querySelector('.task__project').textContent = task.project;
  const stageEl = node.querySelector('.task__stage');
  stageEl.textContent = task.stage;
  stageEl.dataset.stage = task.stage; // по нему CSS красит метку
  node.querySelector('.task__category').textContent = task.category; // пустая — скрыта через CSS
  node.querySelector('.task__id').textContent = `#${task.id}`;
  node.querySelector('.task__title').textContent = task.title;
  node.querySelector('.task__desc').textContent = markdownToPlain(task.description);

  const due = dueInfo(task);
  const dueEl = node.querySelector('.task__due');
  dueEl.hidden = !due;
  if (due) {
    dueEl.textContent = due.text;
    dueEl.dataset.state = due.state; // по нему CSS выбирает цвет
  }
  // Блокеры: «Ждёт: …» — незавершённые зависимости, иначе «Зависимости готовы». Пустая строка — CSS прячет абзац.
  const depsEl = node.querySelector('.task__deps');
  depsEl.textContent = depsText(task);
  depsEl.classList.toggle('is-blocked', task.blocked);
  node.querySelector('.task__blocked').hidden = !task.blocked;
  node.dataset.blocked = String(task.blocked);

  const assignee = node.querySelector('.task__assignee');
  assignee.textContent = task.assignee || 'Не назначен';
  assignee.classList.toggle('is-empty', !task.assignee);
  assignee.title = task.assignee;

  node.querySelector('.task__price').textContent = formatMoney(task.price, task.currency);

  const spEl = node.querySelector('.task__sp');
  spEl.textContent = formatSp(task.complexity);
  spEl.classList.toggle('is-empty', task.complexity == null);

  const select = node.querySelector('.status-select');
  fillStatusOptions(select);
  select.value = task.status;
  select.dataset.status = task.status;
  // Без входа — только просмотр: статус не меняется, кнопок правки нет. Удаляет только администратор.
  select.disabled = !me;
  node.querySelector('[data-action="edit"]').hidden = !me;
  node.querySelector('[data-action="delete"]').hidden = !me?.is_admin;
  node.querySelector('[data-action="take"]').hidden = !canTake(task);
  return node;
}

// «Взять» можно задачу без исполнителя, которая ещё не готова.
const canTake = (t) => Boolean(me) && !t.assignee && t.status !== 'done';

async function takeTask(task) {
  try {
    await api.take(task.id);
    await refresh();
    toast(`Задача ваша: ${task.title}`);
    const updated = tasks.find((t) => t.id === task.id);
    if (viewingId === task.id && updated) openView(updated);
  } catch (err) {
    toast(err.message, true);
    await refresh().catch(() => {});
  }
}

// Текст строки про зависимости на карточке.
function depsText(task) {
  const deps = task.dependencies || [];
  if (!deps.length) return task.depends_on ? `Зависит от: ${task.depends_on}` : '';
  const waiting = deps.filter((d) => d.id !== null && d.status !== 'done').map((d) => d.code);
  const unknown = deps.filter((d) => d.id === null).map((d) => `${d.code} (не найдена)`);
  if (waiting.length) return `Ждёт: ${[...waiting, ...unknown].join(', ')}`;
  return `Зависимости готовы: ${[...deps.filter((d) => d.id !== null).map((d) => d.code), ...unknown].join(', ')}`;
}

// «Можно брать»: новая задача, у которой все зависимости готовы.
const isReady = (t) => t.status === 'new' && !t.blocked;

function render() {
  renderProjects();
  renderCategoryFilter(); // до renderStats: может сбросить фильтр категории
  renderStats();
  renderPriorityFilters();
  const items = visibleTasks().sort(sort === 'due' ? byDue : byPriority); // TT-17: по умолчанию — по важности
  $('#mineBtn').hidden = !me;
  $('#mineBtn').setAttribute('aria-pressed', String(mine && Boolean(me)));
  writeUrl();
  listEl.replaceChildren(...items.map(renderTask));
  loadingEl.hidden = true;

  emptyEl.hidden = items.length > 0;
  if (!items.length) {
    const hasAny = tasks.length > 0;
    $('#emptyTitle').textContent = hasAny ? 'Ничего не нашлось' : 'Задач пока нет';
    $('#emptyText').textContent = hasAny
      ? 'Попробуйте изменить фильтр или поисковый запрос.'
      : 'Создайте первую задачу — она сохранится в базе данных.';
  }

  // Подсказки исполнителей в форме — из уже существующих задач.
  $('#assignees').replaceChildren(...uniqueValues('assignee').map((n) => new Option(n)));
  // TT-15: так же — подсказки категорий.
  $('#categories').replaceChildren(...uniqueValues('category').map((n) => new Option(n)));
}

// ---------- Уведомления ----------
let toastTimer;
function toast(message, isError = false) {
  toastEl.textContent = message;
  toastEl.classList.toggle('is-error', isError);
  toastEl.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { toastEl.hidden = true; }, isError ? 5000 : 2500);
}

// ---------- Форма ----------
function openDialog(task) {
  editingId = task ? task.id : null;
  $('#dialogTitle').textContent = task ? `Задача #${task.id}` : 'Новая задача';
  saveBtn.textContent = task ? 'Сохранить' : 'Создать';
  form.reset();
  form.elements.title.removeAttribute('aria-invalid');
  formError.hidden = true;

  // Новая задача создаётся в проекте открытой вкладки (на «Все проекты» — в ПМ).
  form.elements.project.value = task?.project ?? (project === 'all' ? 'ПМ' : project);
  // Этап новой задачи — из фильтра, если он выбран, иначе «Бэклог».
  form.elements.stage.value = task?.stage ?? (stage === 'all' ? 'Бэклог' : stage);
  // Категория новой задачи — из фильтра, если он выбран.
  form.elements.category.value = task?.category ?? (category === 'all' ? '' : category);
  form.elements.depends_on.value = task?.depends_on ?? '';
  form.elements.title.value = task?.title ?? '';
  form.elements.description.value = task?.description ?? '';
  form.elements.assignee.value = task?.assignee ?? '';
  form.elements.price.value = task ? task.price : '';
  form.elements.complexity.value = task?.complexity ?? ''; // '' — «Не оценено»
  // Важность новой задачи — из фильтра, если он выбран, иначе «Обычная».
  form.elements.priority.value = task?.priority ?? (priority === 'all' ? 'normal' : priority);
  form.elements.status.value = task?.status ?? 'new';
  form.elements.due_date.value = task?.due_date ?? '';

  dialog.showModal();
  form.elements.title.focus();
}

function closeDialog() {
  dialog.close();
  editingId = null;
}

function showFormError(message) {
  formError.textContent = message;
  formError.hidden = false;
}

form.addEventListener('submit', async (e) => {
  e.preventDefault();
  const title = form.elements.title.value.trim();
  if (!title) {
    form.elements.title.setAttribute('aria-invalid', 'true');
    form.elements.title.focus();
    return showFormError('Введите название задачи');
  }
  form.elements.title.removeAttribute('aria-invalid');

  const priceRaw = form.elements.price.value.trim();
  const price = priceRaw === '' ? 0 : Number(priceRaw.replace(',', '.'));
  if (!Number.isFinite(price) || price < 0) return showFormError('Цена должна быть неотрицательным числом');

  const payload = {
    project: form.elements.project.value,
    stage: form.elements.stage.value,
    category: form.elements.category.value,
    depends_on: form.elements.depends_on.value,
    due_date: form.elements.due_date.value, // '' — без срока
    title,
    description: form.elements.description.value,
    assignee: form.elements.assignee.value,
    price,
    complexity: form.elements.complexity.value, // строка "5" или "" — сервер превратит в число или null
    priority: form.elements.priority.value,
    status: form.elements.status.value,
  };

  saveBtn.disabled = true;
  try {
    if (editingId) {
      await api.update(editingId, payload);
      toast('Задача обновлена');
    } else {
      await api.create(payload);
      toast('Задача создана');
    }
    closeDialog();
    await refresh(); // заново со связями: изменение могло разблокировать другие задачи
  } catch (err) {
    showFormError(err.message);
  } finally {
    saveBtn.disabled = false;
  }
});

// ---------- Просмотр задачи ----------
// Окно только для чтения: все поля и описание целиком. Открывается кликом по карточке.
const viewDialog = $('#viewDialog');
const dateTime = new Intl.DateTimeFormat('ru-RU', { dateStyle: 'medium', timeStyle: 'short' });
let viewingId = null;

// Метка как на карточке: тот же класс и data-атрибут, поэтому цвета берутся из тех же стилей.
function badge(className, text, dataKey, dataValue) {
  const el = document.createElement('span');
  el.className = className;
  el.textContent = text;
  if (dataKey) el.dataset[dataKey] = dataValue;
  return el;
}

function openView(task) {
  viewingId = task.id;
  $('#viewBadges').replaceChildren(
    badge('task__priority', PRIORITY_LABEL[task.priority], 'priority', task.priority),
    badge('task__project', task.project),
    badge('task__stage', task.stage, 'stage', task.stage),
    badge('task__id', `#${task.id}`),
  );
  $('#viewTitle').textContent = task.title;

  // Пары «название поля — значение». Пустые значения показываем прочерком.
  const fields = [
    ['Исполнитель', task.assignee || 'Не назначен'],
    ['Статус', STATUS_LABEL[task.status]],
    ['Цена', formatMoney(task.price, task.currency)],
    ['Сложность', formatSp(task.complexity)],
    ['Категория', task.category || '—'],
    ['Срок', task.due_date ? `${fullDate.format(parseDay(task.due_date))}${dueInfo(task).state === 'overdue' ? ' · просрочено' : ''}` : '—'],
    ['Зависит от', task.depends_on || '—'],
    ['Создана', dateTime.format(new Date(task.created_at))],
    ['Изменена', dateTime.format(new Date(task.updated_at))],
  ];
  // Каждая пара dt + dd в своём <div> — так сетка ставит пару в одну ячейку.
  $('#viewFields').replaceChildren(...fields.map(([label, value]) => {
    const dt = document.createElement('dt');
    dt.textContent = label;
    const dd = document.createElement('dd');
    dd.textContent = value;
    const pair = document.createElement('div');
    pair.append(dt, dd);
    return pair;
  }));

  const desc = $('#viewDesc');
  if (task.description) desc.replaceChildren(renderMarkdown(task.description));
  else desc.textContent = 'Описания нет';
  desc.classList.toggle('is-empty', !task.description);
  desc.classList.add('md');

  renderLinks(task);
  $('#viewEditBtn').hidden = !me;
  $('#viewTakeBtn').hidden = !canTake(task);
  // Адрес страницы указывает на задачу: его можно скопировать и отправить
  history.replaceState(null, '', `${location.pathname}${location.search}#${encodeURIComponent(taskAnchor(task))}`);
  $('#commentForm').hidden = !me;
  $('#commentHint').hidden = Boolean(me);
  $('#commentForm').elements.body.value = '';
  loadEvents(task.id);

  if (!viewDialog.open) viewDialog.showModal();
}

function closeView() {
  viewDialog.close();
}

// Закрытие любым способом (крестик, Esc, клик мимо) — убираем задачу из адреса.
viewDialog.addEventListener('close', () => {
  viewingId = null;
  if (location.hash) history.replaceState(null, '', `${location.pathname}${location.search}`);
});

// ---------- Ссылки на задачи и фильтры в адресе ----------
// Задача в адресе: #ПМ-99 (ключ из названия) или #49 (номер), если ключа нет.
const taskAnchor = (task) => task.code || String(task.id);

function findByAnchor(hash) {
  let anchor;
  try {
    anchor = decodeURIComponent(hash.replace(/^#/, '')).trim();
  } catch {
    return null;
  }
  if (!anchor) return null;
  if (/^\d+$/.test(anchor)) return tasks.find((t) => t.id === Number(anchor)) || null;
  return tasks.find((t) => t.code === anchor.toUpperCase()) || null;
}

function openFromHash() {
  const task = findByAnchor(location.hash);
  if (task) openView(task);
  else if (viewDialog.open && !location.hash) closeView();
}
window.addEventListener('hashchange', openFromHash);

// Фильтры хранятся в адресе (?project=ПМ&status=ready…): ссылкой можно поделиться,
// а после обновления страницы фильтры остаются. Значения по умолчанию в адрес не пишем.
function writeUrl() {
  const params = new URLSearchParams();
  if (project !== 'all') params.set('project', project);
  if (stage !== 'all') params.set('stage', stage);
  if (category !== 'all') params.set('category', category);
  if (priority !== 'all') params.set('priority', priority);
  if (filter !== 'all') params.set('status', filter);
  if (query.trim()) params.set('q', query.trim());
  if (mine) params.set('mine', '1');
  if (sort !== 'priority') params.set('sort', sort);
  const search = params.toString() ? `?${params}` : '';
  if (search !== location.search) history.replaceState(null, '', `${location.pathname}${search}${location.hash}`);
}

function readUrl() {
  const params = new URLSearchParams(location.search);
  const pick = (name, allowed) => (allowed.includes(params.get(name)) ? params.get(name) : 'all');
  project = pick('project', PROJECTS.map((p) => p.value));
  stage = pick('stage', STAGES);
  priority = pick('priority', PRIORITIES.map((p) => p.value));
  filter = pick('status', [...STATUSES.map((st) => st.value), 'ready']);
  category = params.get('category') || 'all'; // несуществующую категорию сбросит renderCategoryFilter
  query = params.get('q') || '';
  mine = params.get('mine') === '1';
  sort = params.get('sort') === 'due' ? 'due' : 'priority';
  $('#search').value = query;
  stageFilterEl.value = stage;
  $('#sortSelect').value = sort;
}

$('#viewLinkBtn').addEventListener('click', async () => {
  const url = location.href;
  try {
    await navigator.clipboard.writeText(url);
    toast('Ссылка скопирована');
  } catch {
    prompt('Скопируйте ссылку на задачу', url); // буфер обмена недоступен (например, без HTTPS)
  }
});

$('#viewTakeBtn').addEventListener('click', () => {
  const task = tasks.find((t) => t.id === viewingId);
  if (task) takeTask(task);
});

// ---------- Связи (блокеры) в окне задачи ----------
function linkItem(link) {
  const el = document.createElement(link.id ? 'button' : 'span');
  el.className = 'link';
  if (link.id) {
    el.type = 'button';
    el.dataset.openTask = link.id; // клик открывает эту задачу
    el.title = link.title;
  }
  const dot = document.createElement('span');
  dot.className = `dot dot--${link.status || 'unknown'}`;
  const codeEl = document.createElement('b');
  codeEl.textContent = link.code || `#${link.id}`;
  const text = document.createElement('span');
  text.textContent = link.id
    ? `${STATUS_LABEL[link.status]} · ${link.title.replace(/^\S+\s*/, '')}`
    : 'не найдена в трекере';
  el.append(dot, codeEl, text);
  return el;
}

function linkGroup(title, links) {
  const group = document.createElement('div');
  group.className = 'links__group';
  const head = document.createElement('p');
  head.className = 'links__title';
  head.textContent = title;
  group.append(head, ...links.map(linkItem));
  return group;
}

function renderLinks(task) {
  const groups = [];
  if (task.dependencies?.length) {
    groups.push(linkGroup(task.blocked ? 'Заблокирована, ждёт:' : 'Зависит от (всё готово):', task.dependencies));
  }
  if (task.blocks?.length) groups.push(linkGroup('Эту задачу ждут:', task.blocks));
  $('#viewLinksList').replaceChildren(...groups);
  $('#viewLinks').hidden = groups.length === 0;
}

$('#viewLinksList').addEventListener('click', (e) => {
  const btn = e.target.closest('[data-open-task]');
  if (!btn) return;
  const task = tasks.find((t) => t.id === Number(btn.dataset.openTask));
  if (task) openView(task);
});

// ---------- История и комментарии ----------
const FIELD_LABEL = {
  title: 'Название', description: 'Описание', price: 'Цена', assignee: 'Исполнитель',
  status: 'Статус', project: 'Проект', stage: 'Этап', category: 'Категория',
  complexity: 'Сложность', priority: 'Важность', depends_on: 'Зависит от', currency: 'Валюта',
  due_date: 'Срок',
};

// Значение поля так, как его показывает интерфейс: «review» → «На проверке».
function fieldValue(field, value) {
  if (value === '' || value == null) return '—';
  if (field === 'status') return STATUS_LABEL[value] || value;
  if (field === 'priority') return PRIORITY_LABEL[value] || value;
  if (field === 'complexity') return formatSp(Number(value));
  if (field === 'price') return formatMoney(Number(value));
  if (field === 'due_date') return fullDate.format(parseDay(value));
  return value;
}

function eventText(ev) {
  if (ev.kind === 'created') return 'создал(а) задачу';
  if (ev.kind === 'comment') return ev.body;
  const label = FIELD_LABEL[ev.field] || ev.field;
  // Описание бывает длинным — показываем только факт изменения.
  if (ev.field === 'description') return `${label}: изменено`;
  return `${label}: ${fieldValue(ev.field, ev.old_value)} → ${fieldValue(ev.field, ev.new_value)}`;
}

function renderEvent(ev) {
  const li = document.createElement('li');
  li.className = `event event--${ev.kind}`;
  const meta = document.createElement('div');
  meta.className = 'event__meta';
  const author = document.createElement('b');
  author.textContent = ev.author;
  meta.append(author, ` · ${dateTime.format(new Date(ev.created_at))}`);
  const body = document.createElement('div');
  body.className = 'event__body';
  // Комментарии — с Markdown, изменения полей — простым текстом.
  if (ev.kind === 'comment') {
    body.classList.add('md');
    body.append(renderMarkdown(ev.body));
  } else {
    body.textContent = eventText(ev);
  }
  li.append(meta, body);
  return li;
}

async function loadEvents(id) {
  const list = $('#viewEvents');
  list.replaceChildren(Object.assign(document.createElement('li'), { className: 'event event--note', textContent: 'Загружаем историю…' }));
  try {
    const events = await api.events(id);
    if (viewingId !== id) return; // пока грузили, открыли другую задачу
    list.replaceChildren(...(events.length
      ? events.map(renderEvent)
      : [Object.assign(document.createElement('li'), { className: 'event event--note', textContent: 'Изменений пока нет. История пишется с момента входа в трекер.' })]));
  } catch (err) {
    list.replaceChildren(Object.assign(document.createElement('li'), { className: 'event event--note', textContent: err.message }));
  }
}

$('#commentForm').addEventListener('submit', async (e) => {
  e.preventDefault();
  const field = e.currentTarget.elements.body;
  const body = field.value.trim();
  if (!body || !viewingId) return field.focus();
  const btn = $('#commentBtn');
  btn.disabled = true;
  try {
    const ev = await api.comment(viewingId, body);
    const list = $('#viewEvents');
    list.querySelector('.event--note')?.remove();
    list.append(renderEvent(ev));
    field.value = '';
  } catch (err) {
    toast(err.message, true);
  } finally {
    btn.disabled = false;
  }
});

$('#closeView').addEventListener('click', closeView);
$('#viewCloseBtn').addEventListener('click', closeView);
viewDialog.addEventListener('click', (e) => { if (e.target === viewDialog) closeView(); });
$('#viewEditBtn').addEventListener('click', () => {
  const task = tasks.find((t) => t.id === viewingId);
  closeView();
  if (task) openDialog(task);
});

$('#addBtn').addEventListener('click', () => openDialog(null));
$('#closeDialog').addEventListener('click', closeDialog);
$('#cancelBtn').addEventListener('click', closeDialog);
dialog.addEventListener('click', (e) => { if (e.target === dialog) closeDialog(); });

// ---------- Действия в списке ----------
listEl.addEventListener('click', async (e) => {
  const btn = e.target.closest('button[data-action]');
  if (!btn) {
    // Клик по самой карточке открывает просмотр. Кроме выбора статуса: он меняет статус прямо в списке.
    const card = e.target.closest('.task');
    if (card && !e.target.closest('select')) {
      const task = tasks.find((t) => t.id === Number(card.dataset.id));
      if (task) openView(task);
    }
    return;
  }
  const id = Number(btn.closest('.task').dataset.id);
  const task = tasks.find((t) => t.id === id);
  if (!task) return;

  if (btn.dataset.action === 'edit') return openDialog(task);
  if (btn.dataset.action === 'take') return takeTask(task);

  if (btn.dataset.action === 'delete') {
    if (!confirm(`Удалить задачу «${task.title}»?`)) return;
    try {
      await api.remove(id);
      await refresh();
      toast('Задача удалена');
    } catch (err) {
      toast(err.message, true);
    }
  }
});

// С клавиатуры: Tab до карточки и Enter — тоже открывает просмотр.
listEl.addEventListener('keydown', (e) => {
  if (e.key !== 'Enter' || !e.target.classList.contains('task')) return;
  const task = tasks.find((t) => t.id === Number(e.target.dataset.id));
  if (task) openView(task);
});

listEl.addEventListener('change', async (e) => {
  const select = e.target.closest('.status-select');
  if (!select) return;
  const id = Number(select.closest('.task').dataset.id);
  const prev = tasks.find((t) => t.id === id)?.status;
  select.disabled = true;
  try {
    const updated = await api.update(id, { status: select.value });
    await refresh(); // смена статуса могла разблокировать другие задачи
    toast(`Статус: ${STATUS_LABEL[updated.status]}`);
  } catch (err) {
    select.value = prev;
    select.disabled = false;
    toast(err.message, true);
  }
});

projectTabsEl.addEventListener('click', (e) => {
  const btn = e.target.closest('.project-tab');
  if (!btn) return;
  project = btn.dataset.project;
  render();
});

stageFilterEl.addEventListener('change', () => {
  stage = stageFilterEl.value;
  render();
});

categoryFilterEl.addEventListener('change', () => {
  category = categoryFilterEl.value;
  render();
});

priorityFiltersEl.addEventListener('click', (e) => {
  const btn = e.target.closest('.chip');
  if (!btn) return;
  priority = btn.dataset.filter;
  render();
});

filtersEl.addEventListener('click', (e) => {
  const btn = e.target.closest('.chip');
  if (!btn) return;
  filter = btn.dataset.filter;
  render();
});

$('#search').addEventListener('input', (e) => {
  query = e.target.value;
  render();
});

$('#mineBtn').addEventListener('click', () => {
  mine = !mine;
  render();
});

$('#sortSelect').addEventListener('change', (e) => {
  sort = e.target.value;
  render();
});

// ---------- Тема ----------
// Выбор хранится в браузере. Пока человек не выбрал сам, тема как в системе (ставится в <head>).
function renderThemeBtn() {
  const dark = document.documentElement.dataset.theme === 'dark';
  const label = dark ? 'Светлая тема' : 'Тёмная тема';
  $('#themeBtn').title = label;
  $('#themeBtn').setAttribute('aria-label', label);
  $('#themeBtn').setAttribute('aria-pressed', String(dark));
}

$('#themeBtn').addEventListener('click', () => {
  const next = document.documentElement.dataset.theme === 'dark' ? 'light' : 'dark';
  document.documentElement.dataset.theme = next;
  try {
    localStorage.setItem('tt-theme', next);
  } catch { /* приватный режим — тема просто не запомнится */ }
  renderThemeBtn();
});
renderThemeBtn();

// ---------- Вход ----------
const loginDialog = $('#loginDialog');
const loginForm = $('#loginForm');
const loginError = $('#loginError');

// Шапка: имя и «Выйти» или «Войти». «Новая задача» — только вошедшим.
function renderAuth() {
  $('#userName').hidden = !me;
  $('#userName').textContent = me ? me.name : '';
  $('#logoutBtn').hidden = !me;
  $('#loginBtn').hidden = Boolean(me);
  $('#addBtn').hidden = !me;
}

function openLogin() {
  loginForm.reset();
  loginError.hidden = true;
  if (!loginDialog.open) loginDialog.showModal();
  loginForm.elements.login.focus();
}

function closeLogin() {
  loginDialog.close();
}

function onUnauthorized() {
  me = null;
  renderAuth();
  render();
  openLogin();
}

loginForm.addEventListener('submit', async (e) => {
  e.preventDefault();
  const login = loginForm.elements.login.value.trim();
  const password = loginForm.elements.password.value;
  if (!login || !password) {
    loginError.textContent = 'Введите логин и пароль';
    loginError.hidden = false;
    return;
  }
  $('#loginSubmit').disabled = true;
  try {
    ({ user: me } = await api.login(login, password));
    closeLogin();
    renderAuth();
    render();
    if (viewingId) openView(tasks.find((t) => t.id === viewingId)); // обновить кнопки в открытом окне
    toast(`Вы вошли как ${me.name}`);
  } catch (err) {
    loginError.textContent = err.message;
    loginError.hidden = false;
  } finally {
    $('#loginSubmit').disabled = false;
  }
});

$('#loginBtn').addEventListener('click', openLogin);
$('#closeLogin').addEventListener('click', closeLogin);
$('#cancelLogin').addEventListener('click', closeLogin);
loginDialog.addEventListener('click', (e) => { if (e.target === loginDialog) closeLogin(); });
$('#commentHint').addEventListener('click', (e) => { if (e.target.closest('[data-action="login"]')) openLogin(); });

$('#logoutBtn').addEventListener('click', async () => {
  try {
    await api.logout();
  } finally {
    me = null;
    renderAuth();
    render();
    toast('Вы вышли');
  }
});

// ---------- Аккаунт: смена пароля ----------
const accountDialog = $('#accountDialog');
const passwordForm = $('#passwordForm');
const passwordError = $('#passwordError');

function showPasswordError(message) {
  passwordError.textContent = message;
  passwordError.hidden = false;
}

$('#userName').addEventListener('click', () => {
  if (!me) return;
  passwordForm.reset();
  passwordError.hidden = true;
  passwordForm.elements.username.value = me.login; // подсказка менеджеру паролей
  $('#accountInfo').textContent = `${me.name} · логин ${me.login}${me.is_admin ? ' · администратор' : ''}`;
  accountDialog.showModal();
  passwordForm.elements.current.focus();
});

const closeAccount = () => accountDialog.close();
$('#closeAccount').addEventListener('click', closeAccount);
$('#cancelAccount').addEventListener('click', closeAccount);
accountDialog.addEventListener('click', (e) => { if (e.target === accountDialog) closeAccount(); });

passwordForm.addEventListener('submit', async (e) => {
  e.preventDefault();
  const { current, password, repeat } = passwordForm.elements;
  if (!current.value) return showPasswordError('Введите текущий пароль');
  if (password.value.length < 10) return showPasswordError('Новый пароль — не короче 10 символов');
  if (password.value !== repeat.value) return showPasswordError('Новые пароли не совпадают');
  $('#passwordSubmit').disabled = true;
  try {
    await api.changePassword(current.value, password.value);
    closeAccount();
    toast('Пароль изменён. На других устройствах нужно войти заново');
  } catch (err) {
    showPasswordError(err.message);
  } finally {
    $('#passwordSubmit').disabled = false;
  }
});

// ---------- Старт ----------
// Перезагрузить задачи со связями после изменений.
async function refresh() {
  tasks = await api.list();
  render();
}

async function load() {
  try {
    const [session, list] = await Promise.all([api.me(), api.list()]);
    me = session.user;
    tasks = list;
    readUrl();
    renderAuth();
    render();
    openFromHash(); // ссылка вида …/#ПМ-99 сразу открывает задачу
  } catch (err) {
    loadingEl.textContent = `Не удалось загрузить задачи: ${err.message}`;
  }
}

load();
