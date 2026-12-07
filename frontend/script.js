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
  if (!res.ok) throw new Error(data.error || `Ошибка сервера (${res.status})`);
  return data;
}

const api = {
  list: () => request('/tasks'),
  create: (task) => request('/tasks', { method: 'POST', body: JSON.stringify(task) }),
  update: (id, fields) => request(`/tasks/${id}`, { method: 'PATCH', body: JSON.stringify(fields) }),
  remove: (id) => request(`/tasks/${id}`, { method: 'DELETE' }),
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
    if (filter !== 'all' && t.status !== filter) return false;
    if (priority !== 'all' && t.priority !== priority) return false;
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
  node.querySelector('.task__desc').textContent = task.description;
  // TT-21: пустая строка — CSS прячет абзац через :empty
  node.querySelector('.task__deps').textContent = task.depends_on ? `Зависит от: ${task.depends_on}` : '';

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
  return node;
}

function render() {
  renderProjects();
  renderCategoryFilter(); // до renderStats: может сбросить фильтр категории
  renderStats();
  renderPriorityFilters();
  const items = visibleTasks().sort(byPriority); // TT-17: витрина по важности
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
      const updated = await api.update(editingId, payload);
      tasks = tasks.map((t) => (t.id === updated.id ? updated : t));
      toast('Задача обновлена');
    } else {
      const created = await api.create(payload);
      tasks = [created, ...tasks];
      toast('Задача создана');
    }
    closeDialog();
    render();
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
  desc.textContent = task.description || 'Описания нет';
  desc.classList.toggle('is-empty', !task.description);

  viewDialog.showModal();
}

function closeView() {
  viewDialog.close();
  viewingId = null;
}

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

  if (btn.dataset.action === 'delete') {
    if (!confirm(`Удалить задачу «${task.title}»?`)) return;
    try {
      await api.remove(id);
      tasks = tasks.filter((t) => t.id !== id);
      render();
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
    tasks = tasks.map((t) => (t.id === id ? updated : t));
    render();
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

// ---------- Старт ----------
async function load() {
  try {
    tasks = await api.list();
    render();
  } catch (err) {
    loadingEl.textContent = `Не удалось загрузить задачи: ${err.message}`;
  }
}

load();
