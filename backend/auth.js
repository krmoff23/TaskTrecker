// Вход в трекер: пароли, сессии, проверка «кто делает запрос».
// Смотреть задачи можно без входа; менять — только вошедшим (см. requireUser в server.js).
const crypto = require('crypto');
const { promisify } = require('util');

const scrypt = promisify(crypto.scrypt);

const SESSION_COOKIE = 'tt_session';
const SESSION_DAYS = 30;

// Пароль в базе не хранится. Хранится соль и хеш scrypt: по ним пароль не восстановить,
// но можно проверить, что введён тот же самый. Формат строки: scrypt$<соль>$<хеш>.
async function hashPassword(password) {
  const salt = crypto.randomBytes(16);
  const hash = await scrypt(password, salt, 64);
  return `scrypt$${salt.toString('hex')}$${hash.toString('hex')}`;
}

async function verifyPassword(password, stored) {
  const [scheme, saltHex, hashHex] = String(stored).split('$');
  if (scheme !== 'scrypt' || !saltHex || !hashHex) return false;
  const expected = Buffer.from(hashHex, 'hex');
  const actual = await scrypt(password, Buffer.from(saltHex, 'hex'), expected.length);
  // timingSafeEqual сравнивает за одинаковое время — по скорости ответа пароль не подобрать.
  return crypto.timingSafeEqual(actual, expected);
}

// Случайный пароль для новых пользователей: 16 символов из букв и цифр.
const generatePassword = () => crypto.randomBytes(12).toString('base64url');

// В cookie лежит случайный токен, а в базе — только его хеш.
// Если базу украдут, по хешам чужие сессии не открыть.
const sha256 = (text) => crypto.createHash('sha256').update(text).digest('hex');

function readCookie(req, name) {
  for (const part of (req.headers.cookie || '').split(';')) {
    const i = part.indexOf('=');
    if (i > 0 && part.slice(0, i).trim() === name) {
      try {
        return decodeURIComponent(part.slice(i + 1).trim());
      } catch {
        return null;
      }
    }
  }
  return null;
}

// HttpOnly — скрипты страницы не видят cookie. SameSite=Lax — чужой сайт не может
// отправить запрос на изменение от имени вошедшего пользователя.
function sessionCookie(req, token, maxAgeSeconds) {
  const parts = [`${SESSION_COOKIE}=${token}`, 'HttpOnly', 'SameSite=Lax', 'Path=/', `Max-Age=${maxAgeSeconds}`];
  if (req.headers['x-forwarded-proto'] === 'https') parts.push('Secure');
  return parts.join('; ');
}

async function createSession(pool, req, res, userId) {
  const token = crypto.randomBytes(32).toString('base64url');
  await pool.query('DELETE FROM sessions WHERE expires_at < now()'); // заодно чистим просроченные
  await pool.query(
    `INSERT INTO sessions (token_hash, user_id, expires_at) VALUES ($1, $2, now() + interval '${SESSION_DAYS} days')`,
    [sha256(token), userId],
  );
  res.setHeader('Set-Cookie', sessionCookie(req, token, SESSION_DAYS * 24 * 60 * 60));
}

async function destroySession(pool, req, res) {
  const token = readCookie(req, SESSION_COOKIE);
  if (token) await pool.query('DELETE FROM sessions WHERE token_hash = $1', [sha256(token)]);
  res.setHeader('Set-Cookie', sessionCookie(req, '', 0));
}

// Пользователь по cookie или null. Без cookie в базу не ходим.
async function currentUser(pool, req) {
  const token = readCookie(req, SESSION_COOKIE);
  if (!token) return null;
  const { rows } = await pool.query(
    `SELECT u.id, u.login, u.name, u.is_admin
       FROM sessions s JOIN users u ON u.id = s.user_id
      WHERE s.token_hash = $1 AND s.expires_at > now()`,
    [sha256(token)],
  );
  return rows[0] || null;
}

// Защита от подбора пароля: после 10 неудачных попыток с одного адреса — пауза 15 минут.
const MAX_FAILS = 10;
const LOCK_MS = 15 * 60 * 1000;
const fails = new Map(); // ip → { count, since }

function loginLocked(ip) {
  const entry = fails.get(ip);
  if (!entry) return false;
  if (Date.now() - entry.since > LOCK_MS) {
    fails.delete(ip);
    return false;
  }
  return entry.count >= MAX_FAILS;
}

function loginFailed(ip) {
  const entry = fails.get(ip);
  if (!entry || Date.now() - entry.since > LOCK_MS) fails.set(ip, { count: 1, since: Date.now() });
  else entry.count += 1;
}

const loginSucceeded = (ip) => fails.delete(ip);

// После смены пароля закрываем все остальные входы пользователя, текущий оставляем.
async function destroyOtherSessions(pool, req, userId) {
  const token = readCookie(req, SESSION_COOKIE) || '';
  await pool.query('DELETE FROM sessions WHERE user_id = $1 AND token_hash <> $2', [userId, sha256(token)]);
}

module.exports = {
  destroyOtherSessions,
  hashPassword,
  verifyPassword,
  generatePassword,
  createSession,
  destroySession,
  currentUser,
  loginLocked,
  loginFailed,
  loginSucceeded,
};
