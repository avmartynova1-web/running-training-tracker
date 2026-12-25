# Развёртывание и обслуживание

Схема: **адрес сайта → HTTPS Caddy → Node-приложение → SQLite + uploads на постоянном диске VPS**. Подготовленный архив позволяет запустить и обновлять приложение без публикации на GitHub. Релизы кода отделены от данных и конфигурации.

## Перед запуском

Эта инструкция подходит для личного VPS с Docker и постоянным диском. В примерах `SERVER_IP` означает адрес вашего сервера, а `run.example.com` — выбранный hostname. Замените их своими значениями. Покупка собственного домена необязательна: можно использовать hostname [sslip.io/nip.io](https://nip.io/), содержащий IPv4 сервера. Его работа зависит от внешнего DNS-сервиса. Для собственного домена создайте A-запись на IPv4 сервера; AAAA добавляйте только при настроенном IPv6.

Проверка Docker/Caddy и основных HTTPS-сценариев выполнена для ранее установленного релиза; [результаты и ограничения](verification.md). Публикация исходников на GitHub не обновляет приложение на VPS автоматически. Локальный OCR включён в исходники версии 1.0.0 и требует установки соответствующего релиза.

Оставьте место для пользовательских данных, резервных копий и нескольких Docker-образов. Проверяйте `df -h` и `docker system df`; очистку старых образов выполняйте после проверки новой версии и сохранения образа для отката.

## 1. Подготовка VPS

Для нового сервера выберите Ubuntu 24.04 LTS, публичный IPv4 и SSH-ключ. Timeweb Cloud в Москве/Санкт-Петербурге — исследованный вариант; [цены и ограничения](hosting-research.md). Приложение переносится на любой VPS с Docker и постоянным диском.

В облачном firewall разрешите TCP 80/443 для сайта и доступ к SSH 22 для администратора. UDP 443 необязателен: это HTTP/3. API-порт 3000 наружу не публикуется. Существующие правила для SSH и других сервисов сохраняйте.

На свежем Ubuntu скрипт `scripts/install-docker-ubuntu.sh` устанавливает Docker из [официального apt-репозитория](https://docs.docker.com/engine/install/ubuntu/). Он прекращает работу при конфликтующих пакетах и не удаляет их автоматически. Текущий VPS уже подготовлен: повторная установка не нужна. Для нового VPS перенесите скрипт с компьютера и запустите от root:

```powershell
scp .\scripts\install-docker-ubuntu.sh root@SERVER_IP:/root/install-docker-ubuntu.sh
```

На сервере:

```sh
bash /root/install-docker-ubuntu.sh
docker version
docker compose version
```

## 2. Архив и постоянная конфигурация

На Windows, в каталоге проекта:

```powershell
.\scripts\package-release.ps1
$taskReleaseHash = (Get-FileHash -LiteralPath .\artifacts\running-training-tracker.tar.gz -Algorithm SHA256).Hash.ToLowerInvariant()
$taskReleaseHash
scp .\artifacts\running-training-tracker.tar.gz root@SERVER_IP:/root/running-training-tracker.tar.gz
scp .\scripts\deploy-release.sh root@SERVER_IP:/root/deploy-release.sh
```

Замените `SERVER_IP` адресом вашего сервера. Архив создаётся из явного списка исходников; `.env`, БД, uploads, SSH-ключи, node_modules и backups туда не входят. Значение `$taskReleaseHash` — контрольная сумма архива; сохраните его для команды установки. После изменения кода или документации заново создайте архив и вычислите его SHA256.

При первой установке на VPS создайте конфигурацию отдельно от релизов:

```sh
install -d -m 0755 /opt/running-training-tracker
umask 077
nano /opt/running-training-tracker/.env
chmod 600 /opt/running-training-tracker/.env
```

В `.env` укажите hostname сайта, квоту и длинный случайный `REGISTRATION_INVITE_CODE`. Пример настройки домена:

```dotenv
DOMAIN=run.example.com
MAX_USER_STORAGE_MB=100
```

Invite-код добавьте только в приватный `.env`; не помещайте настоящий код в README, исходники или архив. Передавайте его участникам, которым разрешено зарегистрироваться. Он не заменяет личный пароль существующего аккаунта. При обновлениях не копируйте `.env.example` поверх рабочей конфигурации.

Compose сам задаёт `NODE_ENV=production`, `PUBLIC_ORIGIN=https://DOMAIN`, `DATA_DIR=/app/data`, `COOKIE_SECURE=true`, `HOST=0.0.0.0`. Контактный email для сертификата в текущей конфигурации не требуется; при необходимости его можно добавить в глобальный блок Caddyfile. `DOMAIN` — только hostname, без `https://`, пути и завершающего `/`.

## 3. Первый релиз и обновления

Запустите от root на VPS, подставив реальный SHA256 и новое уникальное имя релиза:

```sh
bash /root/deploy-release.sh /root/running-training-tracker.tar.gz EXPECTED_SHA256 RELEASE_ID
```

`EXPECTED_SHA256` — 64 шестнадцатеричных символа из предыдущего шага. `RELEASE_ID` содержит только латинские буквы, цифры и дефисы, например `20261010-update-1`; существующий каталог релиза скрипт не перезаписывает. Для обновления повторите упаковку/перенос архива и эту же команду с новым ID. **До упаковки и сборки следующего изменения frontend увеличьте версию `CACHE` в `public/sw.js`**: версия с Garmin Personal API использует `running-tracker-shell-v4`, следующая — `running-tracker-shell-v5`. Это обновляет кеш оболочки установленной PWA; одной перезагрузки старого кеша недостаточно.

Структура на VPS:

```text
/opt/running-training-tracker/
  .env                         приватная конфигурация, mode 0600
  data/                        database.sqlite + uploads/, владелец UID 1000
  backups/                     копии БД и вложений, владелец UID 1000
  releases/RELEASE_ID/          исходники конкретного релиза
    .env -> ../../.env
    data -> ../../data
    backups -> ../../backups
  current -> releases/RELEASE_ID
```

`deploy-release.sh` проверяет checksum и пути архива, создаёт отдельный релиз и ссылки на постоянные каталоги. До сборки обновления сохраняет текущий образ под тегом `running-training-tracker-app:before-RELEASE_ID`. Затем собирает новый образ, пока старый контейнер продолжает обслуживать сайт.

При обновлении скрипт останавливает записи в старое приложение и создаёт согласованный backup. После успешного backup старый контейнер остаётся остановленным до переключения: новые записи не оказываются за пределами копии. Если backup завершается с ошибкой, скрипт пытается запустить старое приложение и прекращает обновление. При первом запуске прежней БД нет, поэтому backup не создаётся.

Если UFW включён, скрипт добавляет доступ на 80/443. При существующем явном `deny 443/tcp` он удаляет именно это правило и добавляет `allow 443/tcp`; остальные правила и SSH сохраняются. После этого нужно проверить итоговый `ufw status`: более общие или облачные запреты также могут блокировать доступ. Docker-порты могут обрабатываться иначе, чем обычные UFW-правила; наружу открыты только порты Caddy.

Запуск выполняется с `docker compose up -d --wait --wait-timeout 120`, затем проверяется API health из контейнера. Только после успешной проверки ссылка `current` переключается на новый релиз. Ошибка запуска требует диагностики и при необходимости ручного отката; скрипт не объявляет релиз успешным раньше health. Двухминутный timeout относится к ожиданию контейнеров, а не к длительности сборки или получению сертификата.

Текущие команды обслуживания выполняйте из `current`:

```sh
cd /opt/running-training-tracker/current
docker compose ps
docker compose logs --tail=100 app caddy
curl --fail https://run.example.com/api/health
```

Миграции применяются автоматически при старте. Production seed запрещён; новый участник получает пустой календарь. Caddy получает и обновляет TLS-сертификат; постоянные сертификаты находятся в Docker volume `caddy_data`. Для [automatic HTTPS](https://caddyserver.com/docs/automatic-https) нужны работающий DNS и доступные 80/443. Проверка с VPS подтверждает серверную сторону; [проверка из российских домашних/мобильных сетей](hosting-research.md#проверка-россии-без-vpn) выполняется отдельно.

## Ручной откат релиза

Если обновление не запускается, старый каталог кода сам по себе не возвращает старый Docker-образ: имя `running-training-tracker-app:latest` уже указывает на новую сборку. Сначала остановите контейнер нового/неудачного релиза, затем верните сохранённый образ. Подставьте `FAILED_RELEASE_ID` и `OLD_RELEASE_ID`:

```sh
cd /opt/running-training-tracker/releases/FAILED_RELEASE_ID
docker compose stop app
docker tag running-training-tracker-app:before-FAILED_RELEASE_ID running-training-tracker-app:latest
```

**Не используйте `--build` при таком откате**: он снова заменит возвращённый образ. Тег `before-FAILED_RELEASE_ID` появляется при обновлении существующего релиза; у самой первой установки прежнего образа нет.

Если новая миграция несовместима со старым приложением, перед запуском старого релиза восстановите backup по инструкции ниже. Сохраните данные неудачного запуска под другим именем: там могут быть записи, сделанные после обновления. При совместимой БД сохраняйте текущие данные.

После выбора совместимой БД запустите сохранённый образ из старого каталога:

```sh
cd /opt/running-training-tracker/releases/OLD_RELEASE_ID
docker compose up -d --no-build --force-recreate --wait --wait-timeout 120
```

После успешного запуска старой версии и проверки календаря переключите `current`:

```sh
cd /opt/running-training-tracker
ln -s releases/OLD_RELEASE_ID current.rollback
mv -Tf current.rollback current
```

Проверьте health, login, календарь, экспорт и скачивание вложений. Не удаляйте неудачный релиз, образ и сохранённые данные до завершения диагностики.

## Восстановление доступа

Вход требует личный пароль, регистрация — код клуба и новый username. Пароли имеют длину 12–128 символов Unicode и максимум 512 байт UTF-8. Самостоятельного сброса через email пока нет. Старые username-only профили сохраняют ID/тренировки, но заблокированы для самостоятельного присвоения; миграция v2 отзывает прежние сессии.

Администратор сначала проверяет владельца аккаунта. На VPS от root остановите приложение, введите новый пароль скрыто и передайте его только через environment variable:

```sh
cd /opt/running-training-tracker/current
docker compose stop app
read -rs ACCOUNT_RECOVERY_PASSWORD
export ACCOUNT_RECOVERY_PASSWORD
docker compose run --rm --no-deps -e ACCOUNT_RECOVERY_PASSWORD app node dist-server/server/set-password.js --maintenance USERNAME
unset ACCOUNT_RECOVERY_PASSWORD
docker compose start app
```

После `read` введите пароль и нажмите Enter; символы не отображаются. `USERNAME` замените нужным логином, заключив его в кавычки при пробелах. Не записывайте пароль в аргументы, историю shell или логи. Команда сохраняет ID и тренировки, отзывает сессии этого аккаунта и не создаёт неизвестный профиль. При ошибке установки пароля очистите переменную и запустите приложение после диагностики.

## Резервные копии

Экспорт JSON полезен для AI-анализа, но не заменяет backup: в нём нет байтов вложений и всех внутренних таблиц. Для согласованной копии SQLite и uploads нужен короткий период без записей:

```sh
cd /opt/running-training-tracker/current
docker compose stop app
docker compose run --rm --no-deps app node scripts/backup.mjs --maintenance /app/backups
docker compose start app
```

Если backup завершился с ошибкой, восстановите доступность командой `docker compose start app` и разберите причину. Backup содержит `database.sqlite`, `uploads/` и `backup-manifest.json` с размерами/SHA256. БД копируется через SQLite backup API с учётом WAL и проверяется `PRAGMA integrity_check`; завершённый снимок не требует отдельных WAL/SHM. Незавершённые каталоги с `.partial` для восстановления не используйте. Скрипт не удаляет старые копии.

Готовые копии находятся в `/opt/running-training-tracker/backups/` независимо от релиза. Скопируйте их на другое устройство/хранилище, например с компьютера:

```sh
scp -r root@SERVER_IP:/opt/running-training-tracker/backups/running-tracker-EXACT-NAME ./
```

Копии включают личные данные, password hashes и сессии. Ограничьте доступ к ним. `.env` сохраните отдельно в защищённом месте: скрипт намеренно не включает конфигурацию и секреты. Рекомендуемая регулярность — ежедневно и перед каждым обновлением; сохраняйте несколько копий и хотя бы одну вне VPS. Provider snapshots дополняют переносимый backup. Проверяйте восстановление в отдельном каталоге.

## Восстановление

Восстановление заменяет текущие данные состоянием копии. Сверьте SHA256 с manifest и выберите совместимую версию кода. Сначала остановите приложение из текущего либо неудачного релиза. Саму замену выполняйте **в базовом каталоге `/opt/running-training-tracker`**, где `data` — настоящий каталог, а не ссылка релиза:

```sh
cd /opt/running-training-tracker/current
docker compose stop app
cd /opt/running-training-tracker
mv data data-before-restore-YYYYMMDD-HHMM
install -d -m 0700 -o 1000 -g 1000 data
cp backups/running-tracker-EXACT-NAME/database.sqlite data/database.sqlite
cp -a backups/running-tracker-EXACT-NAME/uploads data/uploads
if [ -f backups/running-tracker-EXACT-NAME/garmin-encryption.key ]; then
  install -m 0600 -o 1000 -g 1000 backups/running-tracker-EXACT-NAME/garmin-encryption.key data/garmin-encryption.key
fi
chown -R 1000:1000 data
```

Укажите уникальное имя `data-before-restore-...`; текущие данные сохраняются для проверки/отмены. Не переносите прежние `database.sqlite-wal`/`-shm`: backup — завершённый снимок. Все релизы ссылаются на новый базовый `data/`. Чтобы восстановить старый код при несовместимой миграции, сначала верните его образ по разделу rollback, затем запустите его Compose с `--no-build --force-recreate`.

Для восстановления данных с текущим совместимым кодом:

```sh
cd /opt/running-training-tracker/current
docker compose up -d --no-build --force-recreate --wait --wait-timeout 120
```

На новом VPS сначала установите зависимости и конфигурацию, восстановите `data/`, затем запускайте релиз. Проверьте login, результаты и скачивание файлов. Не запускайте seed. Сохранённые данные/старые копии удаляйте только после проверки.

## Ключи Garmin при обновлении

Новая миграция создаёт отдельные таблицы подключений и не изменяет существующие результаты. При обычном запуске сервер создаёт `data/garmin-encryption.key` автоматически, права на Linux — 0600. Не удаляйте этот файл при обновлении: он открывает зашифрованные личные ключи. Backup-скрипт включает его в приватную копию. При использовании `GARMIN_ENCRYPTION_KEY` сохраните прежнее значение в защищённой конфигурации и восстановите его вместе с данными. [Подробности синхронизации и восстановления](garmin-sync.md).

## PWA на телефоне

Откройте публичный **HTTPS** URL. На iPhone: Safari → «Поделиться» → «На экран Домой». На Android: Chrome → меню → «Установить приложение»/«Добавить на главный экран». Установка на физические телефоны пока требует отдельной проверки.

Service worker кеширует оболочку, а данные и вложения получает с сервера. Без сети актуальные тренировки и запись результатов не гарантируются; offline queue ещё нет. После обновления перезагрузите приложение с сетью. При очистке site data серверные тренировки сохранятся, но нужно будет снова войти.

## Диагностика

| Симптом                            | Проверить                                                        |
| ---------------------------------- | ---------------------------------------------------------------- |
| HTTPS не открывается               | DNS, IPv4/IPv6, UFW и облачный firewall 80/443, логи Caddy       |
| `current` остался на старом релизе | Логи установки: сборка, backup или health не завершились успешно |
| Permission denied                  | UID 1000 на базовых `data/` и `backups/`                         |
| Не сохраняется login               | HTTPS, secure cookie и совпадение домена/origin                  |
| HTTP 403 при регистрации           | Настроен правильный код клуба; origin совпадает с сайтом         |
| HTTP 429 при входе                 | Лимит IP/логина: дождитесь указанного Retry-After                |
| Вложения не добавляются            | 10 MiB на файл, 5 за запрос, quota профиля и свободный диск      |
| После обновления пустой календарь  | Ссылки релиза ведут на прежний базовый `data/`; нужный аккаунт   |
| HTTP 502                           | Состояние `app`, его логи и внутренний порт 3000                 |

Команды выполняйте из `/opt/running-training-tracker/current`: `docker compose ps`, `docker compose logs --tail=100 app caddy`. Место на диске: `df -h` и `docker system df`. Не выводите `.env`, пароли, invite-коды, содержимое БД или приватные вложения в публичные issue.
