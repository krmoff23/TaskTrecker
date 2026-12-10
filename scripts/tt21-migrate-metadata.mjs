// TT-21: перенос метаданных из первых строк описания в поля задачи.
//
// Было в начале описания:
//   Проект: ПМ · Этап: Бэклог · Категория: Инфраструктура
//   Сложность: 8 SP · Важность: Низкая · Роль: Dev
//   Зависит от: нет
//
// Станет: project, stage, category, complexity, priority, depends_on — в полях,
// а в описании остаются только «Роль: …» (для неё нет поля) и сам текст задачи.
//
// Запуск (нужен Node.js 18+):
//   node scripts/tt21-migrate-metadata.mjs https://tasktracker.blizu.club           — пробный, ничего не меняет
//   node scripts/tt21-migrate-metadata.mjs https://tasktracker.blizu.club --apply   — записать изменения
//
// Повторный запуск безопасен: у уже перенесённых задач в начале описания нет «Проект:»,
// и скрипт их пропускает.

const base = process.argv[2];
const apply = process.argv.includes('--apply');
if (!base) {
  console.error('Укажите адрес трекера, например: node scripts/tt21-migrate-metadata.mjs http://localhost:8080');
  process.exit(1);
}

// Подпись в описании → поле API и разбор значения.
const PRIORITY = { 'Критично': 'critical', 'Высокая': 'high', 'Обычная': 'normal', 'Низкая': 'low' };
const FIELDS = {
  'Проект': ['project', (v) => v],
  'Этап': ['stage', (v) => v],
  'Категория': ['category', (v) => v],
  'Сложность': ['complexity', (v) => Number.parseInt(v, 10)], // «8 SP» → 8
  'Важность': ['priority', (v) => PRIORITY[v]],
  'Зависит от': ['depends_on', (v) => (v === 'нет' ? '' : v)],
};

// Строка метаданных — это пары «Ключ: значение», разделённые « · », и хотя бы один ключ известен.
function parseMetaLine(line) {
  const pairs = line.split(' · ').map((part) => {
    const i = part.indexOf(': ');
    return i > 0 ? [part.slice(0, i).trim(), part.slice(i + 2).trim()] : null;
  });
  if (pairs.some((p) => p === null)) return null;
  if (!pairs.some(([key]) => key in FIELDS)) return null;
  return pairs;
}

function migrate(description) {
  const lines = description.split('\n');
  const fields = {};
  const kept = []; // пары без своего поля, например «Роль: Dev»
  let i = 0;
  for (; i < lines.length; i++) {
    const pairs = parseMetaLine(lines[i]);
    if (!pairs) break;
    for (const [key, value] of pairs) {
      if (key in FIELDS) {
        const [field, parse] = FIELDS[key];
        fields[field] = parse(value);
      } else {
        kept.push(`${key}: ${value}`);
      }
    }
  }
  if (i === 0) return null; // метаданных нет — задача уже перенесена или создана вручную
  const rest = lines.slice(i).join('\n').trim();
  fields.description = [kept.join(' · '), rest].filter(Boolean).join('\n\n');
  return fields;
}

const res = await fetch(`${base}/api/tasks`);
if (!res.ok) throw new Error(`GET /api/tasks: ${res.status}`);
const tasks = await res.json();

let changed = 0;
let failed = 0;
for (const task of tasks.sort((a, b) => a.id - b.id)) {
  const fields = migrate(task.description);
  if (!fields) continue;

  // Не отправляем того, что уже совпадает: короче лог и меньше запросов.
  for (const key of Object.keys(fields)) if (fields[key] === task[key]) delete fields[key];
  const summary = ['project', 'stage', 'category', 'complexity', 'priority', 'depends_on']
    .filter((k) => k in fields).map((k) => `${k}=${JSON.stringify(fields[k])}`).join(' ');
  console.log(`#${task.id} ${task.title.slice(0, 50)}\n    ${summary}`);

  if (!apply) { changed++; continue; }
  const r = await fetch(`${base}/api/tasks/${task.id}`, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(fields),
  });
  if (r.ok) {
    changed++;
  } else {
    failed++;
    console.log(`    ОШИБКА ${r.status}: ${(await r.json().catch(() => ({}))).error}`);
  }
}

console.log(`\n${apply ? 'Изменено' : 'Будет изменено'}: ${changed}${failed ? `, ошибок: ${failed}` : ''} из ${tasks.length} задач.`);
if (!apply) console.log('Это пробный запуск. Чтобы записать изменения, добавьте --apply.');
