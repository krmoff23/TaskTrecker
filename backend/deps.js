// Зависимости между задачами (блокеры).
// Ключ задачи берётся из начала названия: «ПМ-43 Схема БД пилота» → ПМ-43.
// Поле «Зависит от» — текст вроде «ПМ-43, ПМ-37» или «TT-12…TT-19».

const LETTERS = 'A-Za-zА-Яа-яЁё';
const TITLE_CODE = new RegExp(`^([${LETTERS}]{1,6})-(\\d{1,5})(?![\\d${LETTERS}])`, 'u');
// Ключ, за которым может идти диапазон: «TT-12…TT-19», «TT-12...19», «TT-12–TT-19».
// Обычный дефис как разделитель диапазона не подходит: он уже есть внутри ключа.
const DEP_CODE = new RegExp(
  `([${LETTERS}]{1,6})-(\\d{1,5})(?:\\s*(?:…|\\.\\.\\.|–|—)\\s*(?:([${LETTERS}]{1,6})-)?(\\d{1,5}))?`,
  'gu',
);
const MAX_RANGE = 50; // защита от опечатки вроде «ПМ-1…ПМ-99999»

const code = (prefix, num) => `${prefix.toUpperCase()}-${Number(num)}`;

function taskCode(title) {
  const m = TITLE_CODE.exec(String(title).trim());
  return m ? code(m[1], m[2]) : null;
}

// Список ключей из поля «Зависит от», без повторов, в порядке записи.
function parseDependsOn(text) {
  const result = [];
  for (const m of String(text || '').matchAll(DEP_CODE)) {
    const [, prefix, from, toPrefix, to] = m;
    const sameSeries = !toPrefix || toPrefix.toUpperCase() === prefix.toUpperCase();
    if (to && sameSeries && Number(to) > Number(from) && Number(to) - Number(from) <= MAX_RANGE) {
      for (let n = Number(from); n <= Number(to); n++) result.push(code(prefix, n));
    } else {
      result.push(code(prefix, from));
      if (to && toPrefix) result.push(code(toPrefix, to));
    }
  }
  return [...new Set(result)];
}

// Добавляет к задачам поля про связи:
//   code         — ключ задачи (ПМ-43) или null;
//   dependencies — от каких задач зависит: { code, id, title, status }; id = null, если ключ не найден;
//   blocked      — true, если хотя бы одна найденная зависимость ещё не «Готово»;
//   blocks       — какие задачи ждут эту.
// rows — задачи для ответа, all — все задачи (нужны, чтобы найти зависимости вне фильтра).
function withDependencies(rows, all) {
  const byCode = new Map();
  const depsOf = new Map();
  for (const t of all) {
    const c = taskCode(t.title);
    if (c && !byCode.has(c)) byCode.set(c, t);
    depsOf.set(t.id, parseDependsOn(t.depends_on));
  }
  const brief = (c) => {
    const t = byCode.get(c);
    return t ? { code: c, id: t.id, title: t.title, status: t.status } : { code: c, id: null, title: null, status: null };
  };

  // Обратные связи: ключ → задачи, которые от него зависят.
  const waiting = new Map();
  for (const t of all) {
    for (const c of depsOf.get(t.id)) {
      if (!waiting.has(c)) waiting.set(c, []);
      waiting.get(c).push({ code: taskCode(t.title), id: t.id, title: t.title, status: t.status });
    }
  }

  return rows.map((row) => {
    const own = taskCode(row.title);
    const dependencies = (depsOf.get(row.id) ?? parseDependsOn(row.depends_on)).filter((c) => c !== own).map(brief);
    return {
      ...row,
      code: own,
      dependencies,
      blocked: dependencies.some((d) => d.id !== null && d.status !== 'done'),
      blocks: own ? (waiting.get(own) || []).filter((t) => t.id !== row.id) : [],
    };
  });
}

module.exports = { taskCode, parseDependsOn, withDependencies };
