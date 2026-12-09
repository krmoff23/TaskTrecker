#!/bin/sh
# Резервная копия базы трекера: задачи, пользователи, история, комментарии.
# Запуск из папки проекта на сервере:   sh scripts/backup.sh
# Раз в сутки через cron — см. README, раздел «Резервные копии».
# Копии лежат в папке backups/ (в git не попадают), старше KEEP_DAYS дней удаляются.
set -eu

cd "$(dirname "$0")/.."
KEEP_DAYS="${KEEP_DAYS:-14}"
mkdir -p backups

file="backups/tasktracker-$(date +%Y-%m-%d_%H-%M).sql.gz"
# pg_dump выполняется внутри контейнера db, его пароль и имя базы берутся оттуда же.
# Пишем во временный файл: если копия оборвётся, неполный файл не будет выглядеть готовым.
docker compose exec -T db sh -c 'pg_dump -U "$POSTGRES_USER" -d "$POSTGRES_DB" --clean --if-exists' \
  | gzip > "$file.part"
mv "$file.part" "$file"
chmod 600 "$file" # внутри хеши паролей — читать может только владелец

find backups -name 'tasktracker-*.sql.gz' -mtime +"$KEEP_DAYS" -delete
echo "$(date -Is) готово: $file ($(du -h "$file" | cut -f1))"
