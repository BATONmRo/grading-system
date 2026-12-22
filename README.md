# От MVP до бизнеса

Таблица оценок, админка и посещаемость по QR. Требования и правила оценивания — в [SPEC.md](SPEC.md).

## Запуск в Docker

Нужны Docker и Docker Compose. Выполняйте команды из корня репозитория.

1. Создайте `.env` из примера:

```sh
cp .env.example .env
```

В PowerShell: `Copy-Item .env.example .env`.

2. Соберите образ и создайте преподавателя:

```sh
docker compose build
docker compose run --rm app python run.py --init
```

Команда запросит логин и пароль. Для локального тестирования можно задать `admin` / `admin`.

3. Запустите приложение:

```sh
docker compose up -d
```

- Сайт: **http://localhost:8000/**
- Админка: **http://localhost:8000/teacher.html**

Порт 8000 должен быть свободен. Если на компьютере уже работает сервер без Docker, сначала остановите его.

## Проверка QR с телефона

Телефон и компьютер должны быть в одной сети. В `.env` укажите IPv4 компьютера и разрешите подключение к опубликованному порту:

```dotenv
PUBLIC_URL=http://192.168.1.20:8000
BIND_ADDRESS=0.0.0.0
```

Подставьте свой IP вместо `192.168.1.20`. Пересоздайте контейнер: `docker compose up -d`. На компьютере и телефоне открывайте адрес из `PUBLIC_URL`. При необходимости разрешите входящий TCP-порт 8000 в брандмауэре. Затем выберите занятие в админке и покажите новый QR.

## Linux-сервер с HTTPS

Направьте домен на сервер с Docker и Compose. Откройте TCP-порты 80 и 443. В `.env` задайте:

```dotenv
PUBLIC_URL=https://course.example.org
SITE_DOMAIN=course.example.org
BIND_ADDRESS=127.0.0.1
```

Создайте преподавателя командами первого запуска, затем поднимите приложение с Caddy:

```sh
docker compose -f compose.yml -f compose.production.yml up -d --build
```

Caddy настроит HTTPS. Приложение запускается в одном экземпляре; SQLite хранится в постоянном volume `grading_data`.

## Управление

```sh
docker compose ps                 # состояние
docker compose logs -f app        # логи
docker compose restart app        # перезапуск
docker compose up -d --build      # пересборка после обновления кода
docker compose down              # остановка с сохранением базы
```

Для HTTPS используйте те же команды с `-f compose.yml -f compose.production.yml`.

Создать учётную запись преподавателя или сменить её пароль:

```sh
docker compose run --rm app python run.py --init
```

Создать резервную копию работающей базы и выгрузить её:

```sh
docker compose exec app python deploy/backup.py /app/data/backup.sqlite3
docker compose cp app:/app/data/backup.sqlite3 ./backup.sqlite3
```

Для каждой новой копии выбирайте новое имя файла. Docker использует отдельную базу в volume; файл `data/grading.sqlite3` от запуска без Docker автоматически в него не переносится.
