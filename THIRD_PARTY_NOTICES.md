# Сторонние компоненты

Права на оригинальный код проекта описаны в [LICENSE](LICENSE). Они не изменяют лицензии сторонних библиотек, шрифтов и инструментов. Точные версии зависимостей закреплены в `pnpm-lock.yaml`.

| Компонент                         | Назначение                        | Лицензия и источник                                                                                                     |
| --------------------------------- | --------------------------------- | ----------------------------------------------------------------------------------------------------------------------- |
| React / React DOM                 | Интерфейс                         | MIT; [React](https://github.com/facebook/react)                                                                         |
| Express, Multer и Ajv             | API, вложения и проверка форматов | MIT; лицензии находятся в соответствующих установленных пакетах                                                         |
| Golos Text                        | Локальный шрифт                   | SIL Open Font License 1.1; [Fontsource](https://fontsource.org/fonts/golos-text)                                        |
| Lucide                            | Иконки интерфейса                 | ISC с указанием происхождения частей из Feather/MIT; [Lucide](https://github.com/lucide-icons/lucide)                   |
| Tesseract.js / Tesseract.js-core  | OCR Worker и WebAssembly          | Apache-2.0; [Tesseract.js](https://github.com/naptha/tesseract.js), [core](https://github.com/naptha/tesseract.js-core) |
| `@tesseract.js-data/eng` и `/rus` | Пакеты языковых данных            | MIT в metadata пакетов; исходники и сведения о данных — [tessdata](https://github.com/naptha/tessdata)                  |
| TypeScript                        | Проверка типов и компиляция       | Apache-2.0; [TypeScript](https://github.com/microsoft/TypeScript)                                                       |
| Vite и Playwright                 | Сборка и браузерные проверки      | MIT и Apache-2.0 соответственно; лицензии поставляются в установленных пакетах                                          |

Лицензионные тексты React, React DOM, Lucide и Golos Text включены в `public/licenses/` и распространяются вместе с собранным интерфейсом. Скрипт `scripts/prepare-ocr-assets.mjs` копирует имеющиеся лицензионные файлы OCR-пакетов, manifest версий и NOTICE в генерируемый каталог OCR. Остальные зависимости сохраняют свои лицензионные файлы в `node_modules/`.

Авторская иллюстрация бегуна и стадиона создана для этого проекта инструментом генерации изображений. Происхождение визуальных материалов и демонстрационных скриншотов описано в [docs/design-assets.md](docs/design-assets.md).
