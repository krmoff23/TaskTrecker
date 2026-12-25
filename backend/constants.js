// Справочники трекера: их проверяет API и по ним строится сортировка.
const STATUSES = ['new', 'in_progress', 'review', 'rework', 'done', 'paid'];
const STATUS_LABEL = {
  new: 'Новая',
  in_progress: 'В работе',
  review: 'Ожидает тестирования',
  rework: 'Необходимо исправление',
  done: 'Выполнена',
  paid: 'Оплачена',
};
// Работа закончена: такие задачи не блокируют другие и попадают в сводку.
const CLOSED = ['done', 'paid'];

const PROJECTS = ['PM', 'SB', 'TT']; // PM — blizu, SB — SongBooks, TT — сам TaskTracker
const STAGES = ['Пилот 0.9', 'Этап 2', 'Бэклог', 'Баги и доработки 2026', 'Мобильное', 'Тест-кейсы 2026'];
const STORY_POINTS = [1, 2, 3, 5, 8, 13];
const PRIORITIES = ['critical', 'high', 'normal', 'low']; // от самой важной к наименее
const CURRENCIES = ['USDT'];
// blocks: from блокирует to; duplicates: from дублирует to; relates — связь без направления.
const LINK_TYPES = ['blocks', 'relates', 'duplicates'];

module.exports = { STATUSES, STATUS_LABEL, CLOSED, PROJECTS, STAGES, STORY_POINTS, PRIORITIES, CURRENCIES, LINK_TYPES };
