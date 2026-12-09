// Подключение к базе. Отдельный файл, чтобы им пользовались и сервер (server.js),
// и команда управления пользователями (users.js).
const { Pool } = require('pg');

const pool = new Pool({
  host: process.env.DB_HOST || 'db',
  port: Number(process.env.DB_PORT || 5432),
  user: process.env.DB_USER || 'tasktracker',
  password: process.env.DB_PASSWORD || 'tasktracker',
  database: process.env.DB_NAME || 'tasktracker',
});

module.exports = { pool };
