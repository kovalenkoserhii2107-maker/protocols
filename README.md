# Журнал протоколів кафедри

MCP-сервер, через який секретар кафедри веде журнал протоколів у чаті з Claude: додає протоколи, переносить і дописує питання, звіряє протоколи з доповідною, робить протокол із витягу, формує витяги, веде довідник людей і завдання. Документи зберігаються в Google Диску, сервер тримає лише індекс.

Інтерфейс для перегляду — `public/app/`, адреса `/app/` на тому ж сервері Vercel. Вхід через Google; пускає адреси з `ALLOWED_EMAILS` і `VIEW_EMAILS` (власники) та тих, кому Claude дав доступ через `access_set`. Дані бере з `/api/view/data` лише після входу; змінювати щось в інтерфейсі не можна, усе робить Claude у чаті.

## Як це влаштовано

```
Чат Claude (Татьяна) ──MCP──▶ Vercel: /mcp/<ключ>  ──▶ Upstash Redis (індекс, журнал змін, довідник, стиль, завдання)
                                       │
                                       └──▶ Google Drive API (лише вибрані файли + створені журналом)
Татьяна один раз ──▶ /connect ──▶ згода Google ──▶ refresh token (зашифрований) у Redis
```

- **Документи — у Google Диску**, це джерело правди. У Redis — індекс: номер, дата, навчальний рік, порядок денний, присутні, підписи, посилання на файл.
- **Доступ до Диска** — одна згода Татьяни на сторінці `/connect`. Область `drive` (з 13.12.2026): журнал бачить увесь її Диск, тож може правити й копії, створені іншими застосунками. Refresh token шифрується (AES-256-GCM) і лежить у Redis, не в браузері й не в репозиторії.
- **Доступ до MCP** — секретний ключ у шляху: `https://<проєкт>.vercel.app/mcp/<ключ>`. У кожної людини свій ключ (`MCP_TOKENS`), її ім'я пишеться в журнал змін.

## Як працюють правки

Кожна зміна протоколу спершу змінює лише індекс: протокол стає чернеткою. Далі два режими:

1. **З прев'ю.** Татьяна просить показати, що вийшло: Claude викликає `changes_preview` (порівняння «було / стане» по рядках) і записує в Диск через `changes_apply` після її підтвердження.
2. **Одразу.** Без прев'ю Claude пропонує одним питанням записати всі правки (`changes_pending`) і після її «так» викликає `changes_apply` з `all=true`.

Без її «так» у Диск нічого не пишеться (`confirmed: true` обов'язковий). Наявний файл оновлюється новою редакцією, попередня лишається в історії версій Диска (`keepRevisionForever`). Сервер також тримає 10 попередніх записаних редакцій кожного протоколу: `changes_rollback` повертає попередню. Кожна дія пишеться в журнал змін: хто, коли, що змінилося.

## Модель даних (Redis, хеш `kp:<колекція>`)

| Колекція | Що зберігає |
|---|---|
| `protocols` | `year` («2025/2026»), `number`, `suffix` («а» для 5а), `date`, `title`, `status`, `origin` (imported / created / from_extract), `attendees {present, absent, invited}`, `chair`, `secretary`, `items[]`, `driveFileId`, `driveUrl`, `dirty`, `applied` (знімок останньої записаної редакції), `appliedHistory[]` |
| `items[]` у протоколі | `id`, `title`, `heard` (СЛУХАЛИ), `spoke` (ВИСТУПИЛИ), `decided` (УХВАЛИЛИ), `votes {for, against, abstained}`, `origin` (original / added / moved / extract), `memoItemId`, `extractId`, `note` |
| `memos` | доповідні: `title`, `date`, `items[] {text, year, expectedProtocolNumber, expectedDate, status: open / covered / added, protocolId, itemId}` |
| `extracts` | витяги: `year`, `protocolNumber`, `date`, `item`, `protocolId` (порожньо — протоколу немає) |
| `documents` | реєстр документів у Диску: доповідні, витяги, вхідні |
| `people` | довідник: `fullName`, `shortName` («Коваленко Т. В.»), `position`, `degree`, `title`, `roles` (head, secretary, member, speaker, guest), `active` |
| `tasks` | доручення: `title`, `details`, `protocolId`, `due`, `status`, `result` |
| `settings` | `main` (реквізити, папки, місяць початку навч. року), `style` (профіль стилю), `drive` (стан підключення, без токенів) |
| `audit` | журнал змін: `at`, `actor`, `tool`, `summary`, `changes` |
| `drive_selection` | файли, вибрані в Picker |
| `users` | для майбутнього інтерфейсу: email Google-акаунта і роль (owner / editor / viewer) |

Нумерація — в межах навчального року; наявні протоколи не перенумеровуються, вставка між ними — з літерним індексом.

## Стиль і довідник людей

- **Профіль стилю** (`settings/style`): шапка, шаблон назви, формат дати, мітки СЛУХАЛИ / ВИСТУПИЛИ / УХВАЛИЛИ, формат голосування, рядки підписів, оформлення витягу, типові формулювання (`phrasebook`). Після підключення Диска Claude читає зразки (`style_learn`) і зберігає профіль (`style_save`). Прев'ю і `.docx` будуються з одного й того самого профілю (`src/render.js`), тож прев'ю відповідає документу.
- **Довідник людей** (`people`): голова й секретар підставляються в нові протоколи автоматично, `presentAllMembers` бере всіх членів кафедри. Дані людей лежать лише в Redis, не в репозиторії.

## MCP-інструменти (40)

| Група | Інструменти |
|---|---|
| Журнал | `journal_list`, `protocol_get`, `items_search`, `journal_check`, `history_list` |
| Протоколи (чернетка) | `protocol_create`, `protocol_update`, `item_add`, `item_update`, `item_remove`, `items_move` |
| Погодження | `changes_pending`, `changes_preview`, `changes_apply`, `changes_rollback`, `changes_discard` |
| Доповідна | `memo_register`, `memo_coverage`, `memo_link_item` |
| Витяги | `extract_register`, `extracts_list`, `protocol_from_extract`, `extract_make` |
| Диск | `drive_list`, `drive_read`, `drive_upload`, `documents_list` |
| Стиль | `style_get`, `style_learn`, `style_save` |
| Люди | `people_list`, `person_upsert` |
| Завдання | `task_create`, `task_list`, `task_close` |
| Налаштування | `settings_get`, `settings_update`, `access_list`, `access_set`, `access_remove` |

Повні описи для Claude і правила роботи (`INSTRUCTIONS`) — у `src/tools.js`.

## Розгортання на Vercel

### 1. Google Cloud (робить власник)
1. https://console.cloud.google.com → новий проєкт «kafedra-protokoly».
2. **APIs & Services → Library**: увімкнути **Google Drive API** і **Google Picker API**.
3. **OAuth consent screen**: External, назва «Журнал протоколів», область `.../auth/drive`. Перевести в **In production** (у режимі Testing доступ злітає через 7 днів). `drive` — обмежена область: без перевірки Google показує попередження «застосунок не перевірено», його можна пройти через «Додатково» (до 100 користувачів).
4. **Credentials → Create credentials → OAuth client ID** → Web application. Authorized redirect URI: `https://<проєкт>.vercel.app/api/oauth/callback`. Authorized JavaScript origin: `https://<проєкт>.vercel.app`. Зберегти Client ID і Client secret.
5. **Credentials → API key**: обмежити Google Picker API і доменом `<проєкт>.vercel.app`.
6. Номер проєкту (Project number) — на головній сторінці проєкту.

### 2. Vercel
1. Add New → Project → імпортувати цей репозиторій (окремий проєкт, Framework: Other).
2. Storage → Marketplace → **Upstash Redis** (Free) → підключити до проєкту (додасть `KV_REST_API_URL`, `KV_REST_API_TOKEN`).
3. Settings → Environment Variables: усе з `.env.example`.
4. Redeploy.

### 3. Підключення
1. У змінну `ALLOWED_EMAILS` у Vercel вписати її адресу Google. Татьяна відкриває `https://<проєкт>.vercel.app/connect`, входить у Google тим акаунтом, дає згоду, вибирає папку для нових документів і наявні протоколи.
2. На сторінці `/connect` після входу через Google натисніть «Отримати адресу для Claude» (особистий ключ, у базі лише його SHA-256). У Claude: Settings → Connectors → Add custom connector → вставити цю адресу.
3. В окремому чаті: «Проіндексуй протоколи з Диска, вивчи стиль і заповни довідник людей».

## Локально

```
npm install
npm test          # сценарії через справжній MCP-клієнт, сховище в пам'яті, фальшивий Диск
npm start         # http://localhost:8787/mcp/<ключ>, без Диска
```

## Прямі правки документів

Журнал має доступ до всього Диску секретаря, тож її Claude може знайти будь-який документ (`drive_search`), прочитати його (`drive_read`, `doc_paragraphs`) і точково виправити (`doc_edit`), чи то .docx, чи Google Docs. Порядок завжди: прев'ю → пробна копія в папці «Тестові копії журналу» → запис у сам файл. Запис без пробної копії цього файлу за останню добу не проходить. Файли не видаляються; `drive_file_update` лише перейменовує й переносить. Журнал при цьому лишається списком протоколів.

## Папки, файли й реєстри в Google Таблицях

- `drive_create_folder`, `drive_create_file` (Google Doc, .docx, Google Таблиця), `drive_copy` (копія, за потреби з перетворенням .docx/.xlsx на Google-формат), `drive_file_update` (перейменування, перенесення).
- `sheet_read`, `sheet_update`, `sheet_append`: читання реєстрів і зміни в них; спершу `mode=preview`, запис лише з `confirmed=true` після «так» секретаря. Файли .xlsx спершу копіюються як Google Таблиця.
- Видаляти файли журнал не вміє.
- Потрібен увімкнений Google Sheets API у проєкті Google Cloud.
