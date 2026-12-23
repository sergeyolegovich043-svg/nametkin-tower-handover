# Наметкин Тауэр · Приём замечаний

Отдельный интерфейс для ЖК «Наметкин Тауэр». Секция, этаж, номер апартаментов. Для отправки нужны контакты, согласие и текст замечаний или хотя бы один файл.

## Как проект связан с сервером

Обработку обращений, очередь SQLite, SMTP, Docker Compose и Nginx содержит [SMTP-backend](https://github.com/sergeyolegovich043-svg/SMTP-backend). На сервере этот репозиторий подключён как подмодуль `sites/nametkin`. Развёртывается каталог `public/`. Никаких паролей и файлов окружения в лендинге нет.

- Домен в настройках бэкенда задаёт `NAMETKIN_ORIGIN`. Входящий адрес Service Desk задаёт `MAIL_TO` или `NAMETKIN_MAIL_TO`.
- Через `GET /api/config` форма получает ограничения загрузки и сверяет название проекта. Она отправляет заявку на `POST /api/remarks` на собственном домене. [Описание API](https://github.com/sergeyolegovich043-svg/SMTP-backend/blob/main/API.md).
- После ответа HTTP 202 на экране появляется код принятого обращения. Подтверждение жителю отправляет Service Desk.

## Проверка и передача

Для просмотра без отправки откройте [локальный макет](demo/index.html). Для проверки всей системы используйте Node.js 24 и Git.

```sh
git clone --recurse-submodules https://github.com/sergeyolegovich043-svg/SMTP-backend.git
cd SMTP-backend
npm ci --ignore-scripts
npm test
npm start
```

Откройте [форму Наметкин Тауэр](http://127.0.0.1:18766/). По умолчанию тестовый SMTP работает локально. Используйте вымышленные контакты.

После изменения лендинга опубликуйте его коммит и обновите ссылку `sites/nametkin` в репозитории сервера. [Инструкция для ИТ](https://github.com/sergeyolegovich043-svg/SMTP-backend/blob/main/deploy/README.md).
