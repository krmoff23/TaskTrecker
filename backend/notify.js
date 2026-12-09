// Уведомления в Telegram: бот пишет в чат команды о важных событиях в задачах.
// Включаются переменными окружения (см. README, раздел «Уведомления в Telegram»):
//   TELEGRAM_BOT_TOKEN — токен бота от @BotFather;
//   TELEGRAM_CHAT_ID   — id чата или группы;
//   TELEGRAM_THREAD_ID — id темы, если в группе включены темы (необязательно);
//   PUBLIC_URL         — адрес трекера, чтобы в сообщении была ссылка на задачу.
// Без токена и чата уведомления просто выключены. Ошибка Telegram не ломает сохранение задачи.
const { taskCode } = require('./deps');

const TOKEN = process.env.TELEGRAM_BOT_TOKEN || '';
const CHAT_ID = process.env.TELEGRAM_CHAT_ID || '';
const THREAD_ID = Number(process.env.TELEGRAM_THREAD_ID) || undefined;
const PUBLIC_URL = (process.env.PUBLIC_URL || '').replace(/\/+$/, '');
const enabled = Boolean(TOKEN && CHAT_ID);

const STATUS_LABEL = { new: 'Новая', in_progress: 'В работе', review: 'На проверке', done: 'Готово' };
// О каких новых статусах сообщать. «В работе» не шлём: об этом сообщает «взял(а) задачу».
const ANNOUNCED_STATUSES = ['review', 'done'];

// Сообщение уходит с parse_mode HTML, поэтому всё, что ввели люди, экранируем.
const esc = (text) => String(text).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

// Название задачи ссылкой на её окно в трекере: …/#ПМ-99 или …/#49.
function taskLink(task) {
  if (!PUBLIC_URL) return `<b>${esc(task.title)}</b>`;
  const anchor = encodeURIComponent(taskCode(task.title) || String(task.id));
  return `<a href="${esc(`${PUBLIC_URL}/#${anchor}`)}">${esc(task.title)}</a>`;
}

async function send(text) {
  if (!enabled) return;
  try {
    const res = await fetch(`https://api.telegram.org/bot${TOKEN}/sendMessage`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        chat_id: CHAT_ID,
        message_thread_id: THREAD_ID,
        text,
        parse_mode: 'HTML',
        disable_web_page_preview: true,
      }),
      signal: AbortSignal.timeout(5000),
    });
    // В лог пишем только ответ Telegram: в адресе запроса токен, его не печатаем.
    if (!res.ok) console.error(`Telegram: ${res.status} ${await res.text()}`);
  } catch (err) {
    console.error(`Telegram: ${err.name}`);
  }
}

// Функции ниже вызываются после сохранения и не ждут ответа Telegram: пользователь не ждёт бота.
function created(task, user) {
  send(`🆕 ${esc(user.name)} создал(а) задачу\n${taskLink(task)}`);
}

function changes(old, task, user) {
  if (!old.assignee && task.assignee) {
    const self = task.assignee === user.name;
    send(self
      ? `🙋 ${esc(user.name)} взял(а) задачу\n${taskLink(task)}`
      : `👤 ${esc(user.name)} назначил(а) ${esc(task.assignee)}\n${taskLink(task)}`);
  }
  if (old.status !== task.status && ANNOUNCED_STATUSES.includes(task.status)) {
    const icon = task.status === 'done' ? '✅' : '👀';
    send(`${icon} ${taskLink(task)}\n${esc(STATUS_LABEL[old.status])} → <b>${esc(STATUS_LABEL[task.status])}</b> · ${esc(user.name)}`);
  }
}

function comment(task, body, user) {
  const short = body.length > 300 ? `${body.slice(0, 300)}…` : body;
  send(`💬 ${esc(user.name)} в ${taskLink(task)}:\n${esc(short)}`);
}

module.exports = { enabled, created, changes, comment };
