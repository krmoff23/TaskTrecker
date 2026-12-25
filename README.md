# Team Task Tracker

**Live:** https://tasktracker.blizu.club

A task board for a small team working on several projects at once. Each task has a key
(`PM-41`, `TT-7`) and its own page with a chat, pasted screenshots, linked tasks, GitHub pull
requests and a full change history. A report for any period shows which tasks were closed, how
much each person is owed and how much is already paid.

**Stack:** Node.js + Express REST API, PostgreSQL, React + Vite frontend,
Telegram notifications, Docker Compose, deployed to a Linux VPS behind an Nginx reverse proxy
with HTTPS.

**What I built:**
- REST API with filters, partial updates (`PATCH`), input validation and a safe "take task"
  endpoint that returns `409` if someone else took it first;
- database migrations that add new columns to a live database without losing data;
- login, roles (admin can delete), a chat per task and an audit log of every change;
- file uploads with type detection by content, and a text editor where a screenshot is pasted
  straight from the clipboard;
- GitHub pull request state on the task page: open, merged, conflicts, test results;
- Telegram notifications to the team chat when a task is created, changed or commented on;
- Docker Compose setup for the server and a separate one for local development;
- an MCP server ([mcp/](mcp/README.md)) so Claude can read the board, create and take tasks
  and comment on them from a chat, through the same API and history as the website.

Run locally with Docker Desktop: `docker network create proxy`, copy `.env.example` to `.env`,
set `ADMIN_PASSWORD`, then `docker compose up -d --build` and open http://localhost:8080
(full instructions below, in Russian).

---

## Таск-трекер команды (по-русски)

Веб-приложение для задач нескольких проектов: **PM** (площадка [blizu](https://blizu.drillcloud.ru/)),
**SB** (SongBooks) и **TT** (сам TaskTracker).

У каждой задачи есть:

| Поле | Значения |
|---|---|
| название, описание, исполнитель | свободный текст |
| проект | PM, SB, TT |
| этап | Пилот 0.9, Этап 2, Бэклог, Баги и доработки 2026, Мобильное, Тест-кейсы 2026 |
| категория | свободный текст (Инфраструктура, Вход и Хартия, …) |
| сложность | story points: 1, 2, 3, 5, 8, 13 или «не оценено» |
| важность | Критично, Высокая, Обычная, Низкая |
| цена | число в USDT |
| статус | Новая, В работе, Ожидает тестирования, Необходимо исправление, Выполнена, Оплачена |
| срок | дата |

Ключ (`PM-41`) выдаёт сам трекер. При смене проекта задача получает новый ключ, старый продолжает её открывать.

## Как пользоваться

Смотреть можно без входа. Чтобы менять, нажмите «Войти».

- **Провести задачу.** Откройте её, поменяйте статус справа вверху или прямо в чате: рядом с
  «Отправить» выберите новый статус, и сообщение сохранится вместе с ним. Порядок статусов не ограничен.
- **Прочитать историю.** Вкладка «История» рядом с чатом: что изменилось, кто, когда и на ком была задача.
- **Вставить картинку.** Ctrl+V в описании или в чате, можно перетащить файл или нажать скрепку.
  До 10 МБ. Нажмите на картинку, чтобы открыть её целиком, Esc возвращает к задаче.
- **Связать задачи.** Блок «Связанные задачи»: ждёт, блокирует, связана, дублирует. Связь видна в обеих.
- **Прикрепить PR.** Вставьте ссылку на pull request. Трекер покажет, открыт он или влит, есть ли
  конфликт и прошли ли тесты. Можно прикрепить несколько.
- **Посчитать оплату.** Страница «Сводка»: выберите даты «с» и «по», нажмите «Скопировать для чата».
  Оплатили задачу — поставьте ей «Оплачена» прямо в таблице, сумма перейдёт из «к оплате» в «оплачено».

В сводку попадают задачи, которые сейчас в статусе «Выполнена» или «Оплачена», а в «Выполнена» их
последний раз перевели внутри периода. Долги и оплаты за прошлые периоды показаны отдельной строкой.

Данные хранятся в PostgreSQL. База запускается отдельным контейнером
и сохраняет данные в Docker-томе, вложения лежат в отдельном томе: после перезапуска контейнеров всё на месте.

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
| `frontend/src/tasks/` | Список с фильтрами, страница задачи, форма, чат, история, связи, PR, вложения |
| `frontend/src/ui/`   | Общие части: редактор текста с картинками, окна, просмотр картинки |
| `frontend/src/auth/`, `frontend/src/report/` | Вход и смена пароля; сводка             |
| `backend/server.js`  | REST API                                                      |
| `backend/schema.js`  | Таблицы базы. При запуске сам создаёт их и переносит старые данные (миграция) |
| `backend/files.js`, `pulls.js`, `links.js`, `report.js`, `notify.js` | Вложения, PR с GitHub, связи, сводка, Telegram |
| `docker-compose.yml` | Три контейнера: `frontend`, `backend`, `db` и тома `pgdata`, `uploads`. Так проект работает на сервере |
| `docker-compose.local.yml`, `deploy/local-proxy.conf` | Локальный прокси для запуска на своём компьютере |

### API

| Метод    | Адрес             | Что делает                                      |
|----------|-------------------|-------------------------------------------------|
| `GET`    | `/api/tasks`      | Список задач (по важности, затем по цене), можно с фильтрами |
| `GET`    | `/api/tasks/:ref`  | Одна задача                                     |
| `POST`   | `/api/tasks`      | Создать задачу                                  |
| `PATCH`  | `/api/tasks/:ref`  | Изменить любые поля задачи                      |
| `DELETE` | `/api/tasks/:ref`  | Удалить задачу (только администратор)           |
| `GET`    | `/api/tasks/:ref/events`   | История изменений и комментарии задачи  |
| `POST`   | `/api/tasks/:ref/comments` | Добавить комментарий `{"body": "…"}`    |
| `POST`   | `/api/tasks/:ref/take`     | Взять задачу: исполнитель — вошедший, «Новая» → «В работе»; `409`, если её уже взяли |
| `GET`, `POST` | `/api/tasks/:ref/pulls`  | PR задачи; прикрепить `{"url": "https://github.com/…/pull/12"}` |
| `POST`   | `/api/tasks/:ref/links`   | Связать `{"type": "blocks", "direction": "out", "task": "PM-43"}` |
| `DELETE` | `/api/tasks/:ref/pulls/:id`, `/api/tasks/:ref/links/:id` | Убрать PR или связь |
| `GET`    | `/api/tasks/:ref/files`   | Вложения задачи                         |
| `POST`   | `/api/files?name=…&task=PM-41` | Загрузить файл, тело запроса — сам файл |
| `GET`, `DELETE` | `/api/files/:id`   | Скачать или удалить файл                |
| `GET`    | `/api/report?from=…&to=…` | Сводка за период, границы — время в ISO 8601, `to` не входит |
| `GET`    | `/api/users`      | Имена пользователей для подсказок               |
| `POST`   | `/api/me/password` | Сменить свой пароль `{"current": "…", "password": "…"}` |
| `POST`   | `/api/login`      | Вход `{"login": "…", "password": "…"}`, ставит cookie |
| `POST`   | `/api/logout`     | Выход                                           |
| `GET`    | `/api/me`         | Кто вошёл (`user: null` — гость)                |

`:ref` — ключ (`PM-41`) или номер из базы. К смене статуса в `PATCH` можно добавить `comment`.

**Вход.** Смотреть задачи, историю и связи можно без входа. Создавать, менять и комментировать —
только после входа (иначе ответ `401`), удалять — только администратору (`403`).
Выполненные и оплаченные задачи не удаляются (`409`): по ним считается сводка.
Каждое изменение поля записывается в историю: кто, когда, что было и что стало.

**Связи.** Виды: `blocks` (блокирует), `relates` (связана), `duplicates` (дублирует). В ответе у задачи
есть `links`, `dependencies` (от чего зависит, со статусами), `blocks` (кто ждёт её) и `blocked`
(`true`, если хоть одна зависимость ещё не закончена). Поле `depends_on` — короткая запись
зависимостей ключами через запятую или диапазоном (`PM-43, PM-37`, `TT-12…TT-19`).

Фильтры `GET /api/tasks` (можно сочетать, неверное значение — ответ `400`):

| Параметр   | Пример                  | Что оставляет                                  |
|------------|-------------------------|------------------------------------------------|
| `project`  | `?project=PM`           | задачи проекта: `PM`, `SB`, `TT`               |
| `stage`    | `?stage=Пилот 0.9`      | задачи этапа, значения - в таблице полей выше  |
| `priority` | `?priority=critical`    | `critical`, `high`, `normal`, `low`            |
| `status`   | `?status=new`           | `new`, `in_progress`, `review`, `rework`, `done`, `paid` |
| `category` | `?category=Сделки`      | задачи категории                               |
| `free`     | `?free=1`               | свободные: без исполнителя и в статусе `new`   |
| `ready`    | `?ready=1`              | можно брать: `new` и все зависимости готовы    |

Например, свободные критичные задачи пилота PM:
`/api/tasks?project=PM&stage=Пилот 0.9&priority=critical&free=1`

Пример тела запроса `POST` / `PATCH` (обязательно только `title`, остальные поля получат значения по умолчанию):

```json
{
  "project": "PM",
  "stage": "Пилот 0.9",
  "category": "Лента и карточки",
  "title": "Сверстать карточку услуги",
  "description": "Карточка с фото, ценой и кнопкой «Заказать»",
  "complexity": 3,
  "priority": "high",
  "price": 25,
  "currency": "USDT",
  "assignee": "Михаил",
  "status": "in_progress",
  "depends_on": "PM-41"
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

- **Ссылка на задачу:** `…/tickets/pm-99`. Старые ссылки вида `…/#ПМ-99` тоже открываются.
  Ключ в тексте (`PM-99` или `ПМ-99`) сам становится ссылкой.
- **Фильтры в адресе:** `?project=PM&status=ready&sort=due` — ссылкой можно поделиться.
- **Срок** (`due_date`, `ГГГГ-ММ-ДД`): на карточке «до 12 дек.», «срок завтра», «просрочено».
- **Markdown** в описании и комментариях: `**жирный**`, `*курсив*`, `` `код` ``, ссылки, списки `- `.
- **Тёмная тема:** кнопка с луной в шапке, выбор запоминается в браузере.

## Уведомления в Telegram

Бот пишет в чат команды: новая задача, кто-то взял задачу, статус «Ожидает тестирования»,
«Необходимо исправление», «Выполнена» или «Оплачена», новое сообщение в чате задачи. Как включить:

1. В Telegram напишите [@BotFather](https://t.me/BotFather) → `/newbot` → получите токен.
2. Добавьте бота в группу команды и отправьте в группу любое сообщение.
3. Узнайте id группы: откройте `https://api.telegram.org/bot<токен>/getUpdates`,
   найдите `"chat":{"id":-100…`. Если в группе включены темы — там же `message_thread_id`.
4. Допишите в `.env` на сервере `TELEGRAM_BOT_TOKEN`, `TELEGRAM_CHAT_ID`
   (и `TELEGRAM_THREAD_ID`, если нужна тема) и `PUBLIC_URL`, затем `docker compose up -d backend`.
   В логе бэкенда появится «Уведомления в Telegram включены».

Токен — как пароль: только в `.env` на сервере, не в git и не в чатах.

Пароль печатается один раз — передайте его человеку лично. В базе хранится только хеш.

## Состояние PR с GitHub

Для открытых репозиториев ничего настраивать не нужно. Состояние обновляется, когда открывают карточку
(не чаще раза в две минуты), и само раз в 15 минут. Без токена GitHub разрешает 60 запросов в час с
адреса сервера, одна проверка PR — три запроса. Если лимит кончился, карточка показывает последнее
известное состояние и причину. Для большего числа PR задайте `GITHUB_TOKEN` в `.env`.

## Тесты

```bash
cd backend && npm install && DB_HOST=127.0.0.1 DB_PORT=5432 npm test   # нужна пустая база PostgreSQL
cd frontend && npm install && npm test
cd mcp && npm install && npm test
```

Страница с мгновенным обновлением при правке кода: `npm run dev` в папке `frontend`, бэкенд рядом на порту 3000
(или его адрес в `API_URL`).

## Общий прокси и HTTPS

На сервере `89.125.58.64` порты 80 и 443 занимает общий прокси
[lessons-proxy](https://github.com/forestjava/lessons-proxy) (контейнер `proxy-nginx`).
Он принимает HTTPS на `*.blizu.club` с общим wildcard-сертификатом и по имени поддомена
отправляет запросы в контейнеры проектов через docker-сеть `proxy`:

| Адрес                                   | Куда                                  |
|-----------------------------------------|---------------------------------------|
| `https://tasktracker.blizu.club/`       | `krmoff23-tasktracker-frontend:80`    |
| `https://tasktracker.blizu.club/api/`   | `krmoff23-tasktracker-backend:3000`   |

Путь передаётся как есть: `/api/tasks` приходит в бэкенд как `/api/tasks`. Прокси ставит
заголовки `X-Real-IP` (по нему работает защита от подбора пароля) и `X-Forwarded-Proto: https`
(cookie входа получает флаг `Secure`). Сертификат и его продление тоже на стороне lessons-proxy.

Поэтому в проекте нет своего прокси: ни отдельного прокси-контейнера перед приложением, ни передачи
`/api/` из nginx фронта в бэкенд. Фронт только отдаёт страницу, маршруты живут в общем прокси.
Контейнеры не публикуют порты наружу, база в сеть `proxy` не подключена.
Прокси находит контейнеры по `container_name` из `docker-compose.yml`: если их переименовать,
нужно поправить и маршрут.

Чтобы загружались вложения больше 1 МБ, в блоке `server` трекера нужна строка
`client_max_body_size 12m;`.

Маршрут трекера - блок `server` для `tasktracker.blizu.club` в `nginx.conf` репозитория
lessons-proxy. Как его добавить или изменить, написано в README того репозитория.

## Резервные копии

`scripts/backup.sh` сохраняет базу (задачи, пользователи, история, чат) и вложения в `backups/`.
Копии базы старше 14 дней удаляются, вложения копируются один раз и остаются. Включить раз в сутки, в 03:00 (на сервере, путь — к папке трекера):

```sh
echo '0 3 * * * root sh /root/TaskTrecker/scripts/backup.sh >> /var/log/tasktracker-backup.log 2>&1' > /etc/cron.d/tasktracker-backup
```

Сделать копию вручную: `sh scripts/backup.sh`.
Восстановить (текущие данные заменятся копией): `sh scripts/restore.sh backups/tasktracker-<дата>.sql.gz`.

Копии лежат на том же сервере: они спасают от ошибки или сломанного тома Docker, но не от
потери сервера. Время от времени скачивайте свежую копию к себе:
`scp root@89.125.58.64:TaskTrecker/backups/<файл> .`

## Деплой на сервер

Трекер открывается по адресу https://tasktracker.blizu.club. Общий прокси и сеть `proxy`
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
   и `PUBLIC_URL=https://tasktracker.blizu.club`.
3. Запустите:
   ```bash
   docker compose up -d --build
   ```
4. Проверьте, что контейнеры подключены к сети `proxy`:
   ```bash
   docker network inspect proxy --format '{{range .Containers}}{{.Name}} {{end}}'
   ```
   В списке должны быть `krmoff23-tasktracker-frontend` и `krmoff23-tasktracker-backend`.
5. Откройте https://tasktracker.blizu.club. Если маршрута в lessons-proxy ещё нет,
   его нужно добавить там (см. «Общий прокси и HTTPS»).

Обновить приложение после изменений в репозитории:

```bash
git pull
docker compose up -d --build
```
