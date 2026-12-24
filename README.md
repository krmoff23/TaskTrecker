# Team Task Tracker

**Live:** https://taskmanager.blizu.club

A task board for a small team working on several projects at once. Each task has a key
(`PM-41`, `TT-7`), project, stage, priority, story points, price, assignee, dependencies,
comments and a change history. Free tasks are shown first, so a developer can pick one and
take it with one click.

**Stack:** Node.js + Express REST API, PostgreSQL, plain HTML/CSS/JavaScript frontend,
Telegram notifications, Docker Compose, deployed to a Linux VPS behind an Nginx reverse proxy
with HTTPS.

**What I built:**
- REST API with filters, partial updates (`PATCH`), input validation and a safe "take task"
  endpoint that returns `409` if someone else took it first;
- database migrations that add new columns to a live database without losing data;
- login, roles (admin can delete), comments and an audit log of every change;
- Telegram notifications to the team chat when a task is created, changed or commented on;
- Docker Compose setup for the server and a separate one for local development;
- an MCP server ([mcp/](mcp/README.md)) so Claude can read the board, create and take tasks
  and comment on them from a chat, through the same API and history as the website.

Run locally with Docker Desktop: `docker network create proxy`, copy `.env.example` to `.env`,
set `ADMIN_PASSWORD`, then `docker compose up -d --build` and open http://localhost:8080
(full instructions below, in Russian).

---

## Таск-трекер команды (по-русски)

Веб-приложение для задач нескольких проектов: **ПМ** (площадка [blizu](https://blizu.drillcloud.ru/)),
**SB** (SongBooks) и **TT** (сам TaskTracker).

У каждой задачи есть:

| Поле | Значения |
|---|---|
| название, описание, исполнитель | свободный текст |
| проект | ПМ, SB, TT |
| этап | Пилот 0.9, Этап 2, Бэклог |
| категория | свободный текст (Инфраструктура, Вход и Хартия, …) |
| сложность | story points: 1, 2, 3, 5, 8, 13 или «не оценено» |
| важность | Критично, Высокая, Обычная, Низкая |
| цена | число в USDT |
| статус | Новая, В работе, На проверке, Готово |
| зависит от | ключи других задач, например `ПМ-45, ПМ-116` |

В интерфейсе можно:
- переключаться между проектами, фильтровать задачи по этапу, категории, важности и статусу,
  искать по названию или исполнителю;
- видеть витрину, отсортированную по важности (критичные сверху), внутри — по цене;
- добавить новую задачу;
- изменить любое поле существующей задачи (статус можно поменять прямо в списке);
- удалить задачу.

Данные хранятся в PostgreSQL. База запускается отдельным контейнером
и сохраняет данные в Docker-томе, поэтому они не пропадают после перезапуска контейнеров.

## Как это устроено

```
браузер ──► lessons-proxy ──┬── /      ──► frontend (nginx, только отдаёт страницу)
            (HTTPS)         └── /api/  ──► backend (Node.js + Express) ──► db (PostgreSQL)
```

На сервере запросы принимает общий прокси учебного сервера lessons-proxy (см. раздел
«Общий прокси и HTTPS»). На своём компьютере его заменяет `local-proxy` из
`docker-compose.local.yml` с теми же правилами.

| Папка / файл         | Что внутри                                                    |
|----------------------|---------------------------------------------------------------|
| `frontend/`          | Страница (HTML, CSS, JS) и настройки nginx, который её отдаёт |
| `backend/server.js`  | REST API для задач, при запуске сам создаёт таблицу в базе и добавляет новые колонки (миграция) |
| `docker-compose.yml` | Три контейнера: `frontend`, `backend`, `db` и том `pgdata`. Так проект работает на сервере |
| `docker-compose.local.yml`, `deploy/local-proxy.conf` | Локальный прокси для запуска на своём компьютере |

### API

| Метод    | Адрес             | Что делает                                      |
|----------|-------------------|-------------------------------------------------|
| `GET`    | `/api/tasks`      | Список задач (по важности, затем по цене), можно с фильтрами |
| `GET`    | `/api/tasks/:id`  | Одна задача                                     |
| `POST`   | `/api/tasks`      | Создать задачу                                  |
| `PATCH`  | `/api/tasks/:id`  | Изменить любые поля задачи                      |
| `DELETE` | `/api/tasks/:id`  | Удалить задачу (только администратор)           |
| `GET`    | `/api/tasks/:id/events`   | История изменений и комментарии задачи  |
| `POST`   | `/api/tasks/:id/comments` | Добавить комментарий `{"body": "…"}`    |
| `POST`   | `/api/tasks/:id/take`     | Взять задачу: исполнитель — вошедший, «Новая» → «В работе»; `409`, если её уже взяли |
| `POST`   | `/api/me/password` | Сменить свой пароль `{"current": "…", "password": "…"}` |
| `POST`   | `/api/login`      | Вход `{"login": "…", "password": "…"}`, ставит cookie |
| `POST`   | `/api/logout`     | Выход                                           |
| `GET`    | `/api/me`         | Кто вошёл (`user: null` — гость)                |

**Вход.** Смотреть задачи, историю и связи можно без входа. Создавать, менять и комментировать —
только после входа (иначе ответ `401`), удалять — только администратору (`403`).
Каждое изменение поля записывается в историю: кто, когда, что было и что стало.

**Связи.** Ключ задачи — начало названия (`ПМ-43 Схема БД` → `ПМ-43`). Поле `depends_on` —
ключи через запятую или диапазон (`ПМ-43, ПМ-37`, `TT-12…TT-19`). В ответе у задачи есть
`code`, `dependencies` (от чего зависит, со статусами), `blocks` (кто ждёт её) и `blocked`
(`true`, если хоть одна найденная зависимость ещё не `done`).

Фильтры `GET /api/tasks` (можно сочетать, неверное значение — ответ `400`):

| Параметр   | Пример                  | Что оставляет                                  |
|------------|-------------------------|------------------------------------------------|
| `project`  | `?project=ПМ`           | задачи проекта: `ПМ`, `SB`, `TT`               |
| `stage`    | `?stage=Пилот 0.9`      | задачи этапа: `Пилот 0.9`, `Этап 2`, `Бэклог`  |
| `priority` | `?priority=critical`    | `critical`, `high`, `normal`, `low`            |
| `status`   | `?status=new`           | `new`, `in_progress`, `review`, `done`         |
| `category` | `?category=Сделки`      | задачи категории                               |
| `free`     | `?free=1`               | свободные: без исполнителя и в статусе `new`   |
| `ready`    | `?ready=1`              | можно брать: `new` и все зависимости готовы    |

Например, свободные критичные задачи пилота ПМ:
`/api/tasks?project=ПМ&stage=Пилот 0.9&priority=critical&free=1`

Пример тела запроса `POST` / `PATCH` (обязательно только `title`, остальные поля получат значения по умолчанию):

```json
{
  "project": "ПМ",
  "stage": "Пилот 0.9",
  "category": "Лента и карточки",
  "title": "ПМ-12 Сверстать карточку услуги",
  "description": "Карточка с фото, ценой и кнопкой «Заказать»",
  "complexity": 3,
  "priority": "high",
  "price": 25,
  "currency": "USDT",
  "assignee": "Михаил",
  "status": "in_progress",
  "depends_on": "ПМ-41"
}
```

## Запуск на своём компьютере

Нужен только [Docker Desktop](https://www.docker.com/products/docker-desktop/) (он должен быть запущен).

1. Скачайте проект:
   ```bash
   git clone https://github.com/krmoff23/TaskTrecker.git
   cd TaskTrecker
   ```
2. Один раз создайте docker-сеть `proxy`. На сервере в ней работает общий прокси,
   и `docker-compose.yml` ждёт, что она уже есть:
   ```bash
   docker network create proxy
   ```
3. Скопируйте `.env.example` в `.env` и впишите пароль администратора `ADMIN_PASSWORD`
   (не короче 10 символов):
   ```bash
   cp .env.example .env
   ```
   Строки `COMPOSE_FILE` и `APP_PORT` в `.env` подключают локальный прокси
   `docker-compose.local.yml`. Без них порт не откроется: поднимется серверный вариант,
   который ждёт запросов от общего прокси.
4. Запустите контейнеры:
   ```bash
   docker compose up -d --build
   ```
5. Откройте в браузере http://localhost:8080 и войдите логином `admin`.

Чтобы приложение открывалось на другом порту, поменяйте `APP_PORT` в `.env`.
Локально трекер работает по http, поэтому cookie входа ставится без флага `Secure`.

Полезные команды:

```bash
docker compose ps          # какие контейнеры запущены
docker compose logs -f     # логи всех контейнеров
docker compose restart     # перезапуск (задачи сохранятся)
docker compose down        # остановить (задачи сохранятся)
docker compose down -v     # остановить и УДАЛИТЬ все данные
```

## Пользователи

Первый администратор создаётся при старте из `.env` (`ADMIN_LOGIN`, `ADMIN_PASSWORD` не короче
10 символов, `ADMIN_NAME`). Остальных добавляет администратор на сервере:

```sh
docker compose exec backend node users.js add artem "Артём"      # напечатает пароль
docker compose exec backend node users.js add nikita "Никита" --admin
docker compose exec backend node users.js password artem         # новый пароль, старые входы сбросятся
docker compose exec backend node users.js remove artem
docker compose exec backend node users.js list
docker compose exec backend node users.js rename artem "Артём"   # имя, как он записан исполнителем
docker compose exec backend node users.js admin artem            # unadmin — снять права
```

Имя пользователя должно совпадать с тем, как он записан исполнителем в задачах: по нему
работают фильтр «Мои задачи» и кнопка «Взять». Свой пароль каждый меняет сам: клик по имени в шапке.

## Удобства

- **Ссылка на задачу:** `…/#ПМ-99` (или `…/#49`, если у задачи нет ключа) сразу открывает её окно.
  Кнопка «Ссылка» в окне задачи копирует адрес.
- **Фильтры в адресе:** `?project=ПМ&status=ready&sort=due` — ссылкой можно поделиться.
- **Срок** (`due_date`, `ГГГГ-ММ-ДД`): на карточке «до 12 дек.», «срок завтра», «просрочено».
- **Markdown** в описании и комментариях: `**жирный**`, `*курсив*`, `` `код` ``, ссылки, списки `- `.
- **Тёмная тема:** кнопка с луной в шапке, выбор запоминается в браузере.

## Уведомления в Telegram

Бот пишет в чат команды: новая задача, кто-то взял задачу, статус «На проверке» или «Готово»,
новый комментарий. Как включить:

1. В Telegram напишите [@BotFather](https://t.me/BotFather) → `/newbot` → получите токен.
2. Добавьте бота в группу команды и отправьте в группу любое сообщение.
3. Узнайте id группы: откройте `https://api.telegram.org/bot<токен>/getUpdates`,
   найдите `"chat":{"id":-100…`. Если в группе включены темы — там же `message_thread_id`.
4. Допишите в `.env` на сервере `TELEGRAM_BOT_TOKEN`, `TELEGRAM_CHAT_ID`
   (и `TELEGRAM_THREAD_ID`, если нужна тема) и `PUBLIC_URL`, затем `docker compose up -d backend`.
   В логе бэкенда появится «Уведомления в Telegram включены».

Токен — как пароль: только в `.env` на сервере, не в git и не в чатах.

Пароль печатается один раз — передайте его человеку лично. В базе хранится только хеш.

## Общий прокси и HTTPS

На сервере `89.125.58.64` порты 80 и 443 занимает общий прокси
[lessons-proxy](https://github.com/6er6avi-spec/lessons-proxy) (контейнер `proxy-nginx`).
Он принимает HTTPS на `*.blizu.club` с общим wildcard-сертификатом и по имени поддомена
отправляет запросы в контейнеры проектов через docker-сеть `proxy`:

| Адрес                                   | Куда                                  |
|-----------------------------------------|---------------------------------------|
| `https://taskmanager.blizu.club/`       | `krmoff23-tasktracker-frontend:80`    |
| `https://taskmanager.blizu.club/api/`   | `krmoff23-tasktracker-backend:3000`   |

Путь передаётся как есть: `/api/tasks` приходит в бэкенд как `/api/tasks`. Прокси ставит
заголовки `X-Real-IP` (по нему работает защита от подбора пароля) и `X-Forwarded-Proto: https`
(cookie входа получает флаг `Secure`). Сертификат и его продление тоже на стороне lessons-proxy.

Поэтому в проекте нет своего прокси: ни отдельного прокси-контейнера перед приложением, ни передачи
`/api/` из nginx фронта в бэкенд. Фронт только отдаёт страницу, маршруты живут в общем прокси.
Контейнеры не публикуют порты наружу, база в сеть `proxy` не подключена.
Прокси находит контейнеры по `container_name` из `docker-compose.yml`: если их переименовать,
нужно поправить и маршрут.

Маршрут трекера - блок `server` для `taskmanager.blizu.club` в `nginx.conf` репозитория
lessons-proxy. Как его добавить или изменить, написано в README того репозитория.
Прежний адрес `tasktracker.blizu.club` переадресует на новый.

## Резервные копии

`scripts/backup.sh` сохраняет всю базу (задачи, пользователи, история) в `backups/` и удаляет
копии старше 14 дней. Включить раз в сутки, в 03:00 (на сервере, путь — к папке трекера):

```sh
echo '0 3 * * * root sh /root/TaskTrecker/scripts/backup.sh >> /var/log/tasktracker-backup.log 2>&1' > /etc/cron.d/tasktracker-backup
```

Сделать копию вручную: `sh scripts/backup.sh`.
Восстановить (текущие данные заменятся копией): `sh scripts/restore.sh backups/tasktracker-<дата>.sql.gz`.

Копии лежат на том же сервере: они спасают от ошибки или сломанного тома Docker, но не от
потери сервера. Время от времени скачивайте свежую копию к себе:
`scp root@89.125.58.64:TaskTrecker/backups/<файл> .`

## Деплой на сервер

Трекер открывается по адресу https://taskmanager.blizu.club. Общий прокси и сеть `proxy`
на сервере уже есть (см. «Общий прокси и HTTPS»).

1. Подключитесь к серверу и скачайте проект:
   ```bash
   ssh user@89.125.58.64
   git clone https://github.com/krmoff23/TaskTrecker.git
   cd TaskTrecker
   ```
2. Создайте `.env`:
   ```bash
   cp .env.example .env
   nano .env
   ```
   Удалите строки `COMPOSE_FILE`, `COMPOSE_PATH_SEPARATOR` и `APP_PORT`: они только для
   запуска на своём компьютере. Задайте `DB_PASSWORD` (надёжный пароль), `ADMIN_PASSWORD`
   и `PUBLIC_URL=https://taskmanager.blizu.club`.
3. Запустите:
   ```bash
   docker compose up -d --build
   ```
4. Проверьте, что контейнеры подключены к сети `proxy`:
   ```bash
   docker network inspect proxy --format '{{range .Containers}}{{.Name}} {{end}}'
   ```
   В списке должны быть `krmoff23-tasktracker-frontend` и `krmoff23-tasktracker-backend`.
5. Откройте https://taskmanager.blizu.club. Если маршрута в lessons-proxy ещё нет,
   его нужно добавить там (см. «Общий прокси и HTTPS»).

Обновить приложение после изменений в репозитории:

```bash
git pull
docker compose up -d --build
```
