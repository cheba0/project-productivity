# ТПУ.Метрика — запуск backend и подключение реальных данных

Проект состоит из React/TypeScript frontend (`frontend/`) и Python/FastAPI backend (`backend/`). Рабочий сайт: **https://tpu-metrics.ru**, сервер — Yandex Cloud. Frontend и backend собираются и публикуются отдельно.

## Как проходят данные

1. Пользователь входит через ТПУ и создаёт проект запросом `POST /api/projects` с HTTPS-ссылками на проекты GitLab/Redmine и токенами. Источники независимы: можно подключить один или оба.
2. Backend проверяет, что адрес каждого источника — публичный HTTPS-хост, и **сохраняет токены только в зашифрованном виде** в `auth_db.projects`.
3. Сразу после ответа `201 Created` запускается первая синхронизация; отдельный `project_sync_worker` проверяет новые подключения каждые 10 секунд, повторяет неудачные попытки и обновляет существующие данные раз в 15 минут.
4. GitLab API v4 отдаёт коммиты и Merge Requests, Redmine REST API — задачи, их статусы и затраченное время. Запросы к внешним системам делает только backend, не браузер.
5. `auth_db.project_metric_snapshots` содержит актуальный снимок данных для вычисления аналитики и всех endpoint-ов дашборда. `analytics_db.project_source_snapshots` получает идемпотентную копию данных для дальнейших аналитических задач. Старые нормализованные таблицы `analytics_db` **не перезаписываются**.
6. Frontend получает готовую аналитику через `GET /api/projects/{id}/dashboard`, `/workload`, `/sprint-hours`, `/deadlines`, `/merge-requests` и др.

**Важно:** существующий модуль `analytics_service` для старых Kafka-событий и новые снимки источников — два независимых канала. Новый API дашборда вычисляет результаты из `auth_db`, а не из старого API `/analytics/projects`. Фронтендеру нужно использовать новые endpoint-ы.

## Локальный запуск (Windows PowerShell)

Нужны Docker Desktop с актуальным Compose V2 (поддержка `!reset`/`!override` для CD), Git, Python 3.12 для локальных тестов и Node.js 22.x (совместимая актуальная версия, как в frontend CI) для frontend. Команды ниже выполнять из `backend/`.

```powershell
git clone https://github.com/cheba0/project-productivity.git
cd project-productivity/backend
Copy-Item .env.example .env
```

Откройте `backend/.env` и **замените все** `REPLACE_...` (пароли, TPU OAuth). Строки `AUTH_DATABASE_URL`, `GITLAB_DATABASE_URL`, `REDMINE_DATABASE_URL`, `ANALYTICS_DATABASE_URL` должны содержать **те же пароли**, что соответствующие `*_DB_PASSWORD`. Внутри Docker используются `auth_db`, `gitlab_db`, `redmine_db`, `analytics_db`, а не `localhost`. Особые символы в паролях внутри URL необходимо URL-кодировать.

Создайте **один постоянный Fernet-ключ**, скопируйте его в `PROJECT_TOKEN_ENCRYPTION_KEY` файла `.env`; не добавляйте значение в GitHub:

```powershell
py -3 -c "from cryptography.fernet import Fernet; print(Fernet.generate_key().decode())"
```

Если зависимости ещё не установлены, можно получить ключ с помощью:

```powershell
py -3 -m pip install cryptography
```

Для локального frontend по адресу `http://localhost:5173` задайте `TPU_FRONTEND_URL=http://localhost:5173` и `TPU_COOKIE_SECURE=false`. Значение `TPU_REDIRECT_URI` должно точно совпадать с callback, зарегистрированным у провайдера ТПУ; для локальной конфигурации в `.env.example` это `http://localhost:8000/auth/tpu/callback`. Для любого публичного HTTPS-сервера используйте **`TPU_COOKIE_SECURE=true`** и зарегистрированный HTTPS OAuth callback. Без реальных параметров TPU OAuth вход через ТПУ **не заработает**, хотя `/health` и тесты могут работать.

Поднимите инфраструктуру, соберите backend, затем **до запуска приложений** примените миграции:

```powershell
$composeArgs = @("--env-file",".env","-f","docker-compose.yml","-f","compose.services.yml")
docker compose @composeArgs up -d --wait auth_db gitlab_db redmine_db analytics_db kafka
# Kafka отключает автоматическое создание топиков. После готовности брокера:
foreach ($topic in @("gitlab.commits","redmine.issues","redmine.time_entries")) {
    docker compose @composeArgs exec -T kafka /opt/kafka/bin/kafka-topics.sh --bootstrap-server kafka:9094 --create --if-not-exists --topic $topic --partitions 1 --replication-factor 1
    if ($LASTEXITCODE -ne 0) { throw "Kafka topic creation failed: $topic (wait for Kafka and retry)" }
}

# Собираем образы всех app-сервисов; одной сборки auth_service недостаточно
# для запуска остальных сервисов с --no-build без общего тега.
docker compose @composeArgs build
if ($LASTEXITCODE -ne 0) { throw "Backend image build failed" }

foreach ($service in @("auth_service","gitlab_service","redmine_service","analytics_service")) {
    docker compose @composeArgs run --rm --no-deps auth_service python -m alembic -c "$service/alembic.ini" upgrade head
    if ($LASTEXITCODE -ne 0) { throw "Migration failed: $service" }
}

docker compose @composeArgs up -d --no-build
docker compose @composeArgs ps
curl.exe http://127.0.0.1:8000/health
```

По умолчанию API работают на `127.0.0.1:8000` (auth и проекты), `8001` (старый GitLab-сервис), `8002` (старый Redmine-сервис), `8003` (analytics). Сервисы PostgreSQL и Kafka также публикуют **только localhost**. Frontend разрабатывается и запускается отдельно (папка `frontend/`, `npm ci`, `npm run dev`).

### Локальный запуск (Linux / macOS, Docker Compose)

Из корня репозитория (в Bash):

```bash
cd backend
cp -n .env.example .env
chmod 600 .env
```

Заполните `.env` по правилам выше **до запуска**. Для нового окружения с пустыми БД:

```bash
set -e
compose=(docker compose --env-file .env -f docker-compose.yml -f compose.services.yml)
"${compose[@]}" up -d --wait auth_db gitlab_db redmine_db analytics_db kafka
# Если брокер ещё загружается — дождитесь готовности и повторите создание топиков.
for topic in gitlab.commits redmine.issues redmine.time_entries; do
  "${compose[@]}" exec -T kafka /opt/kafka/bin/kafka-topics.sh \
    --bootstrap-server kafka:9094 --create --if-not-exists \
    --topic "$topic" --partitions 1 --replication-factor 1
done
"${compose[@]}" build
for service in auth_service gitlab_service redmine_service analytics_service; do
  "${compose[@]}" run --rm --no-deps auth_service \
    python -m alembic -c "$service/alembic.ini" upgrade head
done
"${compose[@]}" up -d --no-build
"${compose[@]}" ps
curl -fsS http://127.0.0.1:8000/health
```

Команды предназначены для Bash (на macOS Docker Desktop). Для существующих БД перед миграциями необходима резервная копия. Не используйте `docker compose down -v` для обычной остановки: это удаляет тома с данными.

Frontend запускается из отдельного терминала:

```bash
cd frontend
npm ci
npm run dev
```

Если вы находитесь в `backend/`, сначала выполните `cd ../frontend`. Локальные `/auth` и `/api` проксируются Vite на локальный backend (порт 8000). Для production используйте сборку `npm run build`, а не Vite dev server.

Логи синхронизации (Windows PowerShell):

```powershell
docker compose @composeArgs logs --tail=50 project_sync_worker
docker compose @composeArgs logs --tail=50 auth_service
```

В Bash: `"${compose[@]}" logs --tail=50 project_sync_worker`.

## Подключение реального GitLab и Redmine

Форма создания проекта должна отправлять JSON в **`POST /api/projects`** с cookie-сессией ТПУ. Пример тела (не подставлять настоящие секреты в документацию):

```json
{
  "name": "Мой проект",
  "gitlab_url": "https://gitlab.com/my-group/my-repository",
  "gitlab_token": "GITLAB_READ_ONLY_TOKEN",
  "redmine_url": "https://redmine.example.org/projects/my-project",
  "redmine_token": "REDMINE_READ_ONLY_API_KEY",
  "sprint_weeks": 2,
  "start_date": "2026-11-01",
  "active_after_days": 3,
  "delayed_after_days": 7
}
```

Для GitLab используйте токен с минимальными правами чтения API (например, `read_api` при наличии доступа к проекту). Redmine API должен быть включён; ключ должен иметь доступ к указанному проекту. Не храните эти токены во frontend, localStorage или репозитории: передавайте только в HTTPS-запросе к backend. API никогда не возвращает исходные токены, только флаги `gitlab_token_configured` и `redmine_token_configured`.

**Ссылки имеют строгий формат:**
- GitLab: `https://gitlab.com/group/repository` (или публичный HTTPS-хост своего GitLab).
- Redmine: `https://redmine.example.org/projects/project-identifier`.
- Сервер должен иметь публичный HTTPS/DNS и быть доступным **со стороны backend**. `localhost`, внутренние адреса, IP-литералы, HTTP, нестандартные порты, query и fragment в URL не принимаются.

Для нового подключения не требуется вручную добавлять домен в `PROJECT_API_ALLOWED_HOSTS`: актуальный `_project_endpoint` допускает публичные HTTPS-домены, прошедшие проверку URL и DNS. Перед каждым запросом проверяются публичные IP; соединение привязывается к проверенному адресу, TLS проверяется по имени хоста, перенаправления отключены. Это не заменяет сетевую защиту сервера. Временный туннель Redmine перестанет работать, если его адрес исчезнет.

При создании проекта URL проходят раннюю проверку; синхронизация с внешними API запускается **после сохранения**, без ожидания полной загрузки всех коммитов и задач в HTTP-запросе. Ошибка доступа/токена отобразится через `sync-status`, а не затеряется как нулевые метрики. Для явной предварительной проверки есть `POST /api/projects/integrations/verify` (тело: `service`, `url`, `token`; ответ: `connected`, `project_id`, `project_name`). Она не сохраняет токен.

## API для frontend-разработчика

Каждый запрос выполняется с `credentials: "include"` и действующей сессией TPU. Для POST/PATCH браузер отправляет `Origin` текущего frontend сайта; CSRF-проверка блокирует чужие источники.

| Метод | URL | Для чего |
| --- | --- | --- |
| POST | `/api/projects` | создать проект со ссылками и токенами, вернуть `201` и UUID |
| POST | `/api/projects/integrations/verify` | проверить доступ к внешнему проекту до сохранения |
| PATCH | `/api/projects/{id}` | добавить/обновить интеграции, повторно поставить на синхронизацию |
| GET | `/api/projects` | список и статусы карточек |
| GET | `/api/projects/{id}/sync-status` | `configured`, `state`, `providers`, `last_error`, `has_cached_data` |
| POST | `/api/projects/{id}/sync` | запросить ручную синхронизацию (только владелец) |
| GET | `/api/projects/{id}/dashboard` | общая аналитика: метрики, задачи, участники, графики |
| GET | `/api/projects/{id}/workload` | загруженность участников |
| GET | `/api/projects/{id}/merge-requests` | GitLab MR из кэша |
| GET | `/api/projects/{id}/sprint-hours` | план/факт часов |
| GET | `/api/projects/{id}/deadlines` | сроки задач |
| GET | `/api/projects/{id}/members/{member_id}/dashboard` | личные метрики |
| PATCH | `/api/projects/{id}/members/{member_id}/profile` | привязать `gitlab_email`, `redmine_user_id` и ссылки на профили; владелец или сам участник |
| GET | `/api/projects/{id}/sprints` | список спринтов |
| GET | `/api/projects/{id}/planning-quality` | показатели планирования |

После `201 Created` показывайте состояние загрузки, опрашивая `sync-status`; `ready` означает, что кэш можно читать. Пока данных нет, `GET /dashboard` может ответить `409` (`metrics_not_synced`) — это ожидаемо. При `error` отображайте `last_error` и кнопку повтора, не заменяя отсутствующие данные нулями. При `has_cached_data: true` можно показывать предыдущие данные с предупреждением об их актуальности. При `outside_cached_period` выбирайте период из `detail.available`. Синхронизация двух подключённых источников пока общая: ошибка одного может помешать обновлению снимка обоих. Когда дата начала проекта не задана, дашборд по умолчанию показывает **последние 30 дней**, а график спринтов возвращает `available: false` до настройки даты начала.

**Ограничения:** данные GitLab и Redmine сами по себе не определяют соответствие задачи конкретному коммиту и не позволяют делать выводы о качестве кода по количеству коммитов. Для личных показателей укажите в профиле участника `gitlab_email` — именно `author_email` из GitLab-коммита (он может отличаться от ТПУ-почты) — и/или числовой `redmine_user_id`. Если GitLab email не указан, backend использует email участника проекта. Ссылка на GitLab-профиль сама по себе не сопоставляет коммиты. Просмотр чужих проектов требует членства в проекте.

## CI/CD в GitHub Actions

Workflow `.github/workflows/backend-ci-cd.yml`:

1. Для Pull Request в `main` и push в `main` с изменениями в `backend/**` или самом backend workflow запускает offline-тесты, проверку Python-синтаксиса. Тестовые токены фиктивные, внешние провайдеры и рабочие базы не используются.
2. После успешных тестов на `main` собирает Docker-образ `linux/amd64`, публикует **неизменяемый тег по SHA коммита** в `ghcr.io/cheba0/project-productivity-backend:<full-sha>`.
3. Деплой на Yandex Cloud можно запустить вручную через `Actions → Backend CI/CD → Run workflow` на `main`. Автоматический CD при подходящем push в `main` работает только если GitHub Actions Variable `BACKEND_AUTO_DEPLOY=true`. Ручной деплой на новом сервере проверен. Старое название job с Cloud.ru и имена `CLOUD_*` сохранены в workflow; фактический сервер задаёт `CLOUD_SSH_HOST`.
4. Деплой использует GitHub Environment `production` (рекомендуются required reviewers), SSH с проверкой `known_hosts`, предварительный backup четырёх PostgreSQL БД и создание контрольных сумм SHA256, Alembic миграции, последовательное обновление только шести app-контейнеров и HTTP health-check. Kafka и БД **не пересоздаются**. Автоматического rollback БД нет — резервные копии сохраняются на сервере.

Настройте через **GitHub → Settings → Secrets and variables → Actions** следующие значения, не добавляя их в код:

| Тип | Имя | Значение |
| --- | --- | --- |
| Secret | `CLOUD_SSH_PRIVATE_KEY` | отдельный приватный ключ деплоя, без passphrase; публичная часть — в `authorized_keys` на сервере Yandex Cloud |
| Secret | `CLOUD_SSH_KNOWN_HOSTS` | запись `known_hosts` с **проверенным** отпечатком SSH-ключа нового сервера |
| Variable | `CLOUD_SSH_HOST` | публичный IP нового сервера (`84.201.169.147` на момент миграции) |
| Variable | `CLOUD_SSH_USER` | пользователь SSH, например `user1` |
| Variable | `CLOUD_RUNTIME_ENV_PATH` | абсолютный путь к приватному production env, например `/home/user1/.tpu-metrics-release/cloud-release.env` |
| Variable | `CLOUD_REDMINE_ENV_PATH` | на новом сервере — тот же путь, что `CLOUD_RUNTIME_ENV_PATH`; отдельный файл нужен только при отдельной legacy-конфигурации |
| Variable | `BACKEND_AUTO_DEPLOY` | `true` — только после проверки CI, SSH, резервных копий и рабочей конфигурации |

Не нужно переносить API-токены из локального `.env` в GitHub Secrets для каждой новой интеграции: токены пользователей сохраняются через API в БД, зашифрованными с помощью постоянного серверного `PROJECT_TOKEN_ENCRYPTION_KEY`. Этот ключ **не менять при каждом деплое**.

## Production: Yandex Cloud

- Сайт: `https://tpu-metrics.ru`; DNS для основного домена и www направлен на новую VM.
- Ubuntu 22.04, Docker Engine/Compose; четыре БД PostgreSQL, Kafka и шесть app-контейнеров (всего 11).
- Backend работает на loopback-портах 8000–8003. Nginx обслуживает `/auth`, `/api` и `/health` через auth_service (8000); frontend — статические файлы в `/var/www/tpu-metrics`. БД и Kafka не нужно открывать в интернет.
- На сервере `/home/user1/.tpu-metrics-release/cloud-release.env` — ссылка на `/home/user1/project-productivity/backend/.env` (права целевого файла 600). Оба deployment env-параметра указывают на этот путь.
- Production OAuth: `TPU_FRONTEND_URL=https://tpu-metrics.ru`, `TPU_REDIRECT_URI=https://tpu-metrics.ru/auth/tpu/callback`, `TPU_COOKIE_SECURE=true`. Секреты и Fernet-ключ хранятся приватно.
- Nginx и HTTPS настроены отдельно от Docker. Backend CD не пересобирает frontend.

### Проверка рабочего сервера (SSH, Bash)

```bash
docker ps --format 'table {{.Names}}\t{{.Image}}\t{{.Status}}'
for port in 8000 8001 8002 8003; do
  curl -fsS --max-time 5 "http://127.0.0.1:$port/health"
  echo
done
docker logs --tail 50 backend-project_sync_worker-1
docker logs --tail 50 backend-analytics_consumer-1
sudo nginx -t
free -h
df -h /
```

С внешнего компьютера проверьте `https://tpu-metrics.ru/health`, открытие сайта, вход через ТПУ и создание тестового проекта с GitLab/Redmine. Локальный health-check не заменяет проверку авторизации и реальных данных.

### Обновления и резервные копии

Обычное обновление backend — через GitHub Actions, без пересборки БД и Kafka. Перед миграциями CD создаёт четыре PostgreSQL-архива и `SHA256SUMS` в `~/.tpu-metrics-release/backup-ci-*`. Проверяйте целостность архивов командой `sha256sum -c SHA256SUMS` из каталога копии. Храните защищённую копию архивов и соответствующего постоянного ключа шифрования вне VM. Восстановление сначала проверяйте на отдельном окружении. Не меняйте ключ шифрования при обычном деплое.

На Yandex Cloud развернут новый экземпляр приложения; старые пользовательские данные Cloud.ru автоматически не перенесены. Для их восстановления потребуется доступный архив старых баз и исходный ключ шифрования токенов. Не восстанавливайте старые дампы поверх рабочей базы без отдельного плана.

Frontend CI выполняет lint/build. Публикация нового `dist/` в `/var/www/tpu-metrics` — отдельная операция, согласуемая с ответственным за сервер. Не запускайте production-деплой из произвольной ветки.

## Тестирование

Для тестов без БД и внешних токенов (из каталога `backend/`, с установленными Python-зависимостями):

```powershell
python -m unittest -v test_provider_token_contracts test_connection_lifecycle test_mixed_provider_snapshot test_project_snapshot_selection test_dashboard_student_metrics test_dashboard_extras test_browser_security
```

Отдельный интеграционный тест с PostgreSQL `test_new_provider_api.py` **запускается только** на специально изолированной тестовой БД `127.0.0.1:55440/tpu_auth_test` с применёнными миграциями; не запускайте его на production-сервере или рабочей базе. Проверка реальных API (не mock) требует собственных токенов чтения и валидного публичного HTTPS-адреса; CI не хранит реальные токены.

Полные контракты: `PROJECT_METRICS_API.md`, `FIGMA_METRICS_BACKEND.md`, `SPRINT_AND_DEADLINES_API.md`, `PROVIDER_CONNECTIONS.md`.
