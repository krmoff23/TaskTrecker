// Pure helpers: reading a task key and text for the model.
// No network here, so all of it is covered by unit tests.

export const STATUSES = ['new', 'in_progress', 'review', 'rework', 'done', 'paid'];
export const PROJECTS = ['PM', 'SB', 'TT'];
export const STAGES = ['Пилот 0.9', 'Этап 2', 'Бэклог', 'Баги и доработки 2026', 'Мобильное', 'Тест-кейсы 2026'];
export const PRIORITIES = ['critical', 'high', 'normal', 'low'];
export const STORY_POINTS = [1, 2, 3, 5, 8, 13];

// The work is finished: the task blocks nothing and is hidden from lists of open tasks.
export const isClosed = (task) => task.status === 'done' || task.status === 'paid';

// "PM-41", "pm 41", "#PM-41" → "PM-41". The old Cyrillic "ПМ-41" means the same task.
// A plain number is a task id and stays a number.
export function parseRef(ref) {
  const text = String(ref ?? '').trim().replace(/^#/, '');
  if (/^\d+$/.test(text)) return text;
  const m = text.match(/^([A-Za-zА-Яа-яЁё]{1,6})\s*-?\s*(\d{1,6})$/u);
  if (!m) return null;
  const prefix = m[1].toUpperCase();
  return `${prefix === 'ПМ' ? 'PM' : prefix}-${Number(m[2])}`;
}

export const dueDate = (task) => (task.due_date ? String(task.due_date).slice(0, 10) : null);

export function isOverdue(task, today) {
  const due = dueDate(task);
  return Boolean(due && due < today && !isClosed(task));
}


// One line per task: enough for the model to answer "what is open" without a second call.
export function taskLine(task, today) {
  const parts = [
    `${task.code} ${task.title}`,
    `project ${task.project}`,
    task.status,
    task.priority,
    task.assignee ? `assignee ${task.assignee}` : 'no assignee',
  ];
  if (Number(task.price)) parts.push(`${Number(task.price)} ${task.currency}`);
  if (task.complexity) parts.push(`${task.complexity} SP`);
  const due = dueDate(task);
  if (due) parts.push(isOverdue(task, today) ? `OVERDUE since ${due}` : `due ${due}`);
  if (task.blocked) parts.push(`blocked by ${task.dependencies.filter((d) => d.id && !isClosed(d)).map((d) => d.code).join(', ')}`);
  return parts.join(' · ');
}

export function taskDetails(task, events, pulls, today) {
  const lines = [
    taskLine(task, today),
    `id ${task.id} · stage ${task.stage}${task.category ? ` · category ${task.category}` : ''}`,
    `created ${task.created_at} · updated ${task.updated_at}`,
    '',
    task.description ? `Description:\n${task.description}` : 'No description.',
  ];
  if (task.dependencies.length) {
    lines.push('', 'Depends on:');
    for (const d of task.dependencies) lines.push(`- ${d.code}${d.id ? ` ${d.title} (${d.status})` : ' (no such task)'}`);
  }
  if (task.blocks.length) {
    lines.push('', 'Waiting for this task:');
    for (const b of task.blocks) lines.push(`- ${b.code} ${b.title} (${b.status})`);
  }
  const others = task.links.filter((l) => l.type !== 'blocks');
  if (others.length) {
    lines.push('', 'Other links:');
    for (const l of others) lines.push(`- ${linkText(l)} ${l.task.code} ${l.task.title} (${l.task.status})`);
  }
  if (pulls?.length) {
    lines.push('', 'Pull requests:');
    for (const p of pulls) lines.push(`- ${p.url} ${p.title} (${p.state}${p.conflict ? ', has conflicts' : ''}, checks: ${p.checks})`);
  }
  if (events?.length) {
    lines.push('', 'History and comments (oldest first):');
    for (const e of events) lines.push(`- ${String(e.created_at).slice(0, 16).replace('T', ' ')} ${e.author}: ${eventText(e)}`);
  }
  return lines.join('\n');
}

const linkText = (l) => (l.type === 'relates' ? 'relates to' : l.direction === 'out' ? 'duplicates' : 'duplicated by');

function eventText(e) {
  if (e.kind === 'created') return 'created the task';
  if (e.kind === 'comment') return `commented: ${e.body}`;
  return `${e.field}: "${e.old_value ?? ''}" → "${e.new_value ?? ''}"${e.body ? ` (${e.body})` : ''}`;
}

// What needs attention, per project: the answer to "what's burning?".
export function boardSummary(tasks, today, me) {
  const out = [];
  for (const project of PROJECTS) {
    const own = tasks.filter((t) => t.project === project);
    if (!own.length) continue;
    const count = (status) => own.filter((t) => t.status === status).length;
    out.push(`## ${project}: ${own.length} tasks — new ${count('new')}, in progress ${count('in_progress')}, review ${count('review')}, rework ${count('rework')}, done ${count('done')}, paid ${count('paid')}`);

    const open = own.filter((t) => !isClosed(t));
    const groups = [
      ['Overdue', open.filter((t) => isOverdue(t, today))],
      ['Critical and not done', open.filter((t) => t.priority === 'critical')],
      ['Returned for fixing', own.filter((t) => t.status === 'rework')],
      ['Waiting for review', own.filter((t) => t.status === 'review')],
      ['Done, not paid yet', own.filter((t) => t.status === 'done')],
      ['Blocked', open.filter((t) => t.blocked)],
      ['Free and ready to take', own.filter((t) => t.status === 'new' && !t.assignee && !t.blocked)],
    ];
    if (me) groups.unshift([`Assigned to ${me.name}`, open.filter((t) => t.assignee === me.name)]);
    for (const [title, list] of groups) {
      if (!list.length) continue;
      out.push(`${title} (${list.length}):`);
      for (const t of list.slice(0, 10)) out.push(`- ${taskLine(t, today)}`);
      if (list.length > 10) out.push(`- …and ${list.length - 10} more`);
    }
    out.push('');
  }
  return out.length ? out.join('\n').trim() : 'The tracker has no tasks yet.';
}
