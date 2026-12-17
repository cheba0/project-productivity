# ТПУ.Метрика

Веб-приложение для мониторинга проектной работы: задачи и трудозатраты из **Redmine**, коммиты и Merge Requests из **GitLab**, активность участников, план/факт по спринтам и дедлайны.

## Рабочее приложение

- Сайт: [https://tpu-metrics.ru](https://tpu-metrics.ru).
- Backend и frontend размещены на виртуальной машине **Yandex Cloud**; публичный HTTPS обслуживает Nginx.
- Вход через единую авторизацию ТПУ. Для работы с проектами необходима действующая пользовательская сессия.

## Структура репозитория

- [backend/](backend/README.md) — Python 3.12, FastAPI, PostgreSQL 16, Apache Kafka, Alembic, Docker Compose, REST API и фоновая синхронизация.
- `frontend/` — React, TypeScript, Vite.
- [Backend CI/CD](.github/workflows/backend-ci-cd.yml) — тесты, публикация Docker-образа в GHCR и развёртывание backend на сервере через SSH.
- [Frontend CI](.github/workflows/frontend-ci.yml) — проверка и сборка frontend; публикация статических файлов выполняется отдельно.

## Подключение реальных данных

После входа через ТПУ пользователь создаёт проект и указывает публичные HTTPS-адреса проектов GitLab/Redmine и токены чтения. Можно подключить один или оба источника. Backend проверяет URL, шифрует токены и запускает фоновую синхронизацию. По умолчанию обновление выполняется каждые 15 минут; есть ручное обновление.

Показатели выдаются через `/api/projects/{id}/dashboard` и другие API проекта. Для персональных метрик в профиле участника указывают email автора GitLab-коммитов и/или числовой ID пользователя Redmine.

## Документация

- [Локальный запуск, настройка окружения, API и CI/CD](backend/README.md).
- [Подключение GitLab и Redmine](backend/PROVIDER_CONNECTIONS.md).
- [Контракт метрик проекта](backend/PROJECT_METRICS_API.md).
- [Спринты и дедлайны](backend/SPRINT_AND_DEADLINES_API.md).

Не добавляйте реальные ключи, пароли и токены в Git. Production-настройки хранятся на сервере, а не во frontend.
