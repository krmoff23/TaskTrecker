// Справочники и вид значений на странице. Те же справочники проверяет сервер (backend/constants.js).
export const STATUSES = [
  { value: 'new', label: 'Новая' },
  { value: 'in_progress', label: 'В работе' },
  { value: 'review', label: 'Ожидает тестирования' },
  { value: 'rework', label: 'Необходимо исправление' },
  { value: 'done', label: 'Выполнена' },
  { value: 'paid', label: 'Оплачена' },
];
export const STATUS_LABEL = Object.fromEntries(STATUSES.map((s) => [s.value, s.label]));
export const isClosed = (task) => task.status === 'done' || task.status === 'paid';

export const PROJECTS = [
  { value: 'PM', label: 'PM · blizu' },
  { value: 'SB', label: 'SB · SongBooks' },
  { value: 'TT', label: 'TT · TaskTracker' },
];
export const STAGES = ['Пилот 0.9', 'Этап 2', 'Бэклог', 'Баги и доработки 2026', 'Мобильное', 'Тест-кейсы 2026'];
export const STORY_POINTS = [1, 2, 3, 5, 8, 13];
export const PRIORITIES = [
  { value: 'critical', label: 'Критично' },
  { value: 'high', label: 'Высокая' },
  { value: 'normal', label: 'Обычная' },
  { value: 'low', label: 'Низкая' },
];
export const PRIORITY_LABEL = Object.fromEntries(PRIORITIES.map((p) => [p.value, p.label]));
const PRIORITY_RANK = Object.fromEntries(PRIORITIES.map((p, i) => [p.value, i]));

export const taskUrl = (code) => `/tickets/${code.toLowerCase()}`;

// ---------- Числа и даты ----------
const number = new Intl.NumberFormat('ru-RU', { maximumFractionDigits: 2 });
export const formatNumber = (n) => number.format(n);
// Intl знает только валюты ISO 4217, USDT туда не входит: код дописываем сами.
export const formatMoney = (amount, currency = 'USDT') => `${number.format(amount)} ${currency}`;
export const formatSp = (sp) => (sp == null || sp === '' ? '—' : `${sp} SP`);
// plural(3, 'задача', 'задачи', 'задач') → «3 задачи»
const pluralRule = new Intl.PluralRules('ru-RU');
export const plural = (n, one, few, many) => `${n} ${{ one, few }[pluralRule.select(n)] ?? many}`;

const dateTime = new Intl.DateTimeFormat('ru-RU', { dateStyle: 'medium', timeStyle: 'short' });
const time = new Intl.DateTimeFormat('ru-RU', { timeStyle: 'short' });
const day = new Intl.DateTimeFormat('ru-RU', { dateStyle: 'medium' });
const shortDay = new Intl.DateTimeFormat('ru-RU', { day: 'numeric', month: 'short' });
const numericDay = new Intl.DateTimeFormat('ru-RU', { day: '2-digit', month: '2-digit', year: 'numeric' });
export const formatDateTime = (iso) => dateTime.format(new Date(iso));
export const formatTime = (iso) => time.format(new Date(iso));
export const formatDay = (date) => day.format(date);
export const formatNumericDay = (date) => numericDay.format(new Date(date));

// Дни в формах и в сроке — строки «ГГГГ-ММ-ДД» по местному времени.
const pad = (n) => String(n).padStart(2, '0');
export const dayString = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
export const parseDay = (s) => {
  const [y, m, d] = s.split('-').map(Number);
  return new Date(y, m - 1, d);
};

// Метка срока: overdue — просрочено, soon — осталось два дня или меньше.
export function dueInfo(task) {
  if (!task.due_date) return null;
  const date = parseDay(task.due_date);
  const days = Math.round((date - parseDay(dayString(new Date()))) / 86400000);
  if (isClosed(task)) return { state: 'ok', text: `срок ${shortDay.format(date)}` };
  if (days < 0) return { state: 'overdue', text: `просрочено · ${shortDay.format(date)}` };
  if (days === 0) return { state: 'soon', text: 'срок сегодня' };
  if (days === 1) return { state: 'soon', text: 'срок завтра' };
  return { state: days <= 2 ? 'soon' : 'ok', text: `до ${shortDay.format(date)}` };
}

// ---------- Порядок задач ----------
// Законченные всегда внизу, дальше важность, цена, новизна.
export const byPriority = (a, b) => (isClosed(a) - isClosed(b))
  || (PRIORITY_RANK[a.priority] - PRIORITY_RANK[b.priority])
  || (b.price - a.price)
  || (b.id - a.id);
export const byDue = (a, b) => (isClosed(a) - isClosed(b))
  || (a.due_date || '9999').localeCompare(b.due_date || '9999')
  || byPriority(a, b);

export const isReady = (task) => task.status === 'new' && !task.blocked;
export const sameName = (a, b) => a.trim().toLowerCase() === b.trim().toLowerCase();

// ---------- Состояние PR ----------
export const PULL_STATE = { open: 'Открыт', draft: 'Черновик', merged: 'Влит', closed: 'Закрыт' };
export const PULL_CHECKS = { success: 'Тесты прошли', failure: 'Тесты упали', pending: 'Тесты идут', none: 'Тестов нет' };

// ---------- История словами ----------
const FIELD_LABEL = {
  title: 'Название', description: 'Описание', price: 'Цена', assignee: 'Исполнитель',
  status: 'Статус', project: 'Проект', stage: 'Этап', category: 'Категория', code: 'Ключ',
  complexity: 'Сложность', priority: 'Важность', depends_on: 'Зависит от', currency: 'Валюта', due_date: 'Срок',
};
const LINK_LABEL = {
  link_blocks_out: 'блокирует', link_blocks_in: 'заблокирована задачей',
  link_relates_out: 'связана с', link_relates_in: 'связана с',
  link_duplicates_out: 'дублирует', link_duplicates_in: 'дублируется задачей',
};

function fieldValue(field, value) {
  if (value === '' || value == null) return '—';
  if (field === 'status') return STATUS_LABEL[value] || value;
  if (field === 'priority') return PRIORITY_LABEL[value] || value;
  if (field === 'complexity') return formatSp(value);
  if (field === 'price') return formatMoney(Number(value));
  if (field === 'due_date') return formatDay(parseDay(value));
  return value;
}

export function eventText(ev) {
  const { field, old_value: before, new_value: after } = ev;
  if (ev.kind === 'created') return 'Задача создана';
  if (ev.kind === 'comment') return 'Сообщение в чате';
  if (field === 'description') return 'Описание изменено';
  if (LINK_LABEL[field]) return after ? `Связь добавлена: ${LINK_LABEL[field]} ${after}` : `Связь удалена: ${LINK_LABEL[field]} ${before}`;
  if (field === 'pull') return after ? `Прикреплён PR ${after}` : `Откреплён PR ${before}`;
  if (field === 'pull_state') return `PR ${ev.body}: ${PULL_STATE[before]} → ${PULL_STATE[after]}`;
  if (field === 'file') return after ? `Добавлен файл ${after}` : `Удалён файл ${before}`;
  return `${FIELD_LABEL[field] || field}: ${fieldValue(field, before)} → ${fieldValue(field, after)}`;
}
