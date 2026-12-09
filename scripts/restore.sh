#!/bin/sh
# Восстановление базы из резервной копии. ВНИМАНИЕ: текущие данные заменяются данными из копии.
# Запуск из папки проекта на сервере:   sh scripts/restore.sh backups/tasktracker-2026-12-09_03-00.sql.gz
set -eu

cd "$(dirname "$0")/.."
file="${1:-}"
if [ -z "$file" ] || [ ! -f "$file" ]; then
  echo "Укажите файл копии, например: sh scripts/restore.sh backups/tasktracker-...sql.gz"
  ls -1t backups/tasktracker-*.sql.gz 2>/dev/null | head -5
  exit 1
fi

printf 'Заменить данные трекера копией %s? Напишите yes: ' "$file"
read -r answer
[ "$answer" = "yes" ] || { echo "Отменено"; exit 1; }

docker compose stop backend
gunzip -c "$file" | docker compose exec -T db sh -c 'psql -q -v ON_ERROR_STOP=1 -U "$POSTGRES_USER" -d "$POSTGRES_DB"'
docker compose start backend
echo "Восстановлено из $file"
