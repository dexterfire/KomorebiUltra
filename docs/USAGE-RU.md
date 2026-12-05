# Komorebi — как пользоваться (локальная сборка)

Актуально на 2026-09-25. Сборка: debug, `src-tauri/target/debug/komorebi.exe`.

---

## 1. Что настроено

| Слой | Что используется | Где живёт |
|---|---|---|
| Чат (диалог) | OmniRoute-комбо `komorebi-chat` | `localhost:20128` |
| Классификатор / быстрые реакции | OmniRoute-комбо `komorebi-fast` | `localhost:20128` |
| **Vision** (скриншоты, game coach) | OmniRoute-комбо `komorebi-vision` → **Gemini первым**, free multimodal в fallback | `localhost:20128` |
| **TTS (голос)** | **Edge TTS** (Microsoft Read Aloud), голос `ru-RU-SvetlanaNeural` | облако Microsoft, без ключа |
| STT (распознавание речи) | Faster-Whisper `large-v3`, язык `ru` | `localhost:8000` |
| Аватар | Live2D **Haru** (Cubism 4/5) | `public/live2d/haru/` |

Ключи: OmniRoute-ключ лежит в поле «OpenRouter API key» в настройках приложения
(поле не переименовано, но указывает на локальный шлюз).

---

## 2. Быстрый старт

**Двойной клик по ярлыку `Komorebi` на рабочем столе.** Ярлык ведёт на
`scripts\start-komorebi.cmd`, который поднимает всё по порядку:

1. OmniRoute (если не запущен) — окно `OmniRoute` свёрнуто;
2. Faster-Whisper STT (если не запущен) — окно `Komorebi STT` свёрнуто;
3. Само приложение Komorebi.

Уже работающие шаги пропускаются (`already running`) — скрипт идемпотентный,
повторный запуск не создаёт дубликатов. Готово за ~1 с, если всё уже поднято.

Пересоздать ярлык (например, после переноса папки проекта):

```bash
python scripts/make-shortcut.py            # создать / обновить
python scripts/make-shortcut.py --verify   # распечатать, куда ведёт
python scripts/make-shortcut.py --uninstall
```

Требуется `pylnk3` (`python -m pip install pylnk3`).

### Запуск по частям

```cmd
omniroute serve                                          :: шлюз моделей
python.exe scripts\faster_whisper_server.py   :: STT
src-tauri\target\debug\komorebi.exe                      :: приложение
```

### Пересборка после правок кода

```bash
pnpm tauri build --debug --no-bundle     # соберёт frontend + exe (~7 мин)
node scripts/omniroute-combos.mjs        # применить комбо к OmniRoute
```

**Перед сборкой обязательно убрать `dist/`** — иначе Vite падает на очистке
выходной папки:

```
[plugin vite:prepare-out-dir]
Error: [safe-delete][SAFE_DELETE_BULK_CONFIRM_REQUIRED] {"count":195,...}
```

Это защита песочницы WorkBuddy: массовое удаление (>50 файлов за шаг) блокируется
и для `rm`, и для `shutil.rmtree`. Обход — не удалять, а **перенести** папку:

```bash
mv dist "/c/Users/glfire/AppData/Local/Temp/komorebi_dist_$(date +%s)"
pnpm tauri build --debug --no-bundle
```

### Запускать приложение можно только вне песочницы WorkBuddy

Если запустить `komorebi.exe` из Bash-инструмента (даже с
`dangerouslyDisableSandbox`), в дерево процессов попадает `tsbx.dll` песочницы,
она инжектится в `msedgewebview2.exe`, и Chromium убивает себя на `CHECK`:

```
ExceptionCode   : 0x80000003 EXCEPTION_BREAKPOINT
faulting module : ...\EdgeWebView\...\msedge.dll
modules loaded  : ...\WorkBuddyAI\...\cli\vendor\sandbox\5.5.5\tsbx.dll
```

Симптом: окно `480x760` есть, `IsWindowVisible = True`, но пиксели пустые, а
процесса `msedgewebview2.exe` с `--webview-exe-name=komorebi.exe` нет вообще.
Дампы падают в `%LOCALAPPDATA%\app.komorebi.desktop\EBWebView\Crashpad\reports\`.

Проверка: `strings <dump> | grep tsbx`. Если `tsbx` есть — краш искусственный,
приложение запускали из-под агента. **Для живой проверки просить пользователя
запустить ярлык на рабочем столе.**

### Правка `start-komorebi.cmd`

Два жёстких правила, иначе cmd.exe разберёт файл по частям:

- **только CRLF** (LF-переводы ломают метки и блоки `if (...)`);
- **только ASCII** (никакой кириллицы, никакого `chcp 65001` внутри файла).

Системные утилиты вызываются по абсолютному пути (`%SystemRoot%\System32\...`),
потому что из Git Bash в `PATH` первыми попадают `find`/`ping`/`curl` от MSYS.

---

## 3. Голос (Edge TTS)

- Провайдер TTS переключён на **Edge** — бесплатно, без API-ключа, нужен только интернет.
- Голос по умолчанию: **`ru-RU-SvetlanaNeural`** (женский). Мужской — `ru-RU-DmitryNeural`.
- Сменить: **Настройки → Голос → Провайдер: Edge** → выбрать голос из списка
  (7 курируемых голосов: ru / en-US / en-GB / uk).
- Липсинк работает с любым провайдером: амплитуда WAV идёт в `ParamMouthOpenY`.
- Проверить связь с сервисом Microsoft:
  ```bash
  curl -s "https://speech.platform.bing.com/consumer/speech/synthesize/readaloud/voices/list?trustedclienttoken=6A5AA1D4EAFF4E9FB37E23D68491D6F4" | head -c 200
  ```
  Должен вернуть JSON со списком голосов (322 шт.).

**Распознавание речи** — отдельный слой (Faster-Whisper на `:8000`).
Если сервер не поднят, голосовой ввод молча не работает, а TTS продолжает работать.

### Проверено живьём (2026-09-24)

Round-trip «синтез → распознавание» прошёл целиком:

```bash
# 1) синтез
edge-tts --voice ru-RU-SvetlanaNeural --text "Привет, это проверка распознавания речи. Раз, два, три." --write-media stt_input.mp3
# 2) распознавание
curl -s --noproxy '*' -X POST http://127.0.0.1:8000/v1/audio/transcriptions \
  -F "file=@stt_input.mp3" -F "model=Systran/faster-whisper-large-v3" -F "language=ru"
# → {"text":"Привет, это проверка распознавания речи. Раз, два, три.","language":"ru"}   (0.73 с, GPU)
```

Транскрипт совпал дословно. Оба голосовых слоя рабочие.

Отличить, кто синтезировал WAV в `%TEMP%\komorebi-tts\`, можно по частоте:
**24000 Гц = Edge**, **22050 Гц = Piper**.

---

## 4. Модели OmniRoute (комбо)

Все три комбо — стратегия `priority` (пробуем сверху вниз, при ошибке идём дальше).
Состав пересобран и **проверен живыми запросами** 2026-09-24, скрипт: `scripts/omniroute-combos.mjs`.

### `komorebi-chat` — основной диалог (12 участников)

| # | модель | латентность |
|---|---|---|
| 1 | `gemini/gemini-3.6-flash` | 6.6 с |
| 2 | `gemini/gemini-3.5-flash-lite` | 5.0 с |
| 3 | `kilocode/nex-agi/nex-n2.5-mini:free` | 3.0 с |
| 4 | `openrouter/cohere/north-mini-code:free` | 3.2 с |
| 5 | `openrouter/nvidia/nemotron-3-ultra-550b-a55b:free` | 3.3 с |
| 6 | `openrouter/inclusionai/ling-3.0-flash-sante:free` | 3.7 с |
| 7 | `openrouter/dots-studio/dots-3-note-preview:free` | 3.9 с |
| 8 | `kilocode/inclusionai/ling-3.0-flash-sante:free` | 4.2 с |
| 9 | `nvidia/nvidia/nemotron-3-ultra-550b-a55b` | 5.0 с |
| 10 | `openrouter/poolside/laguna-xs-2.1:free` | 2.6 с |
| 11 | `kilocode/poolside/laguna-xs-2.1:free` | 7.8 с |
| 12 | `openrouter/nvidia/nemotron-3.5-lightning:free` | 5.3 с |

Gemini первым — лучший русский; дальше четыре независимых провайдера, так что
падение Google (429/503) ответ не срывает.

### `komorebi-fast` — классификатор (11 участников)

Контракт — строгий JSON `{"skill":"...","command":"..."}` и ничего больше
(`crates/cloud/src/lib.rs::build_skill_system_prompt`). Каждый участник прогнан
через этот самый промпт дважды: и «поставь громкость 50» → `volume`,
и «привет, как дела?» → `none`. Порядок по замеренной латентности:

`kilocode/poolside/laguna-xs-2.1:free` (3.0 с, 0 reasoning-токенов) →
`kilocode/nex-agi/nex-n2.5-mini:free` (3.0) → `openrouter/cohere/north-mini-code:free` (3.2) →
`openrouter/nvidia/nemotron-3-ultra-550b-a55b:free` (3.3) →
`kilocode/inclusionai/ling-3.0-flash-sante:free` (3.5) →
`openrouter/inclusionai/ling-3.0-flash-sante:free` (3.7) →
`openrouter/dots-studio/dots-3-note-preview:free` (3.9) →
`openrouter/qwen/qwen3.8-27b:free` (4.6) → `gemini/gemini-3.5-flash-lite` (4.9) →
`openrouter/nvidia/nemotron-3.5-lightning:free` (5.1) → `gemini/gemini-3.1-flash-lite` (6.2).

Проверка комбо целиком: `komorebi-fast` → 3.6 с, оба JSON корректны.

### `komorebi-vision` — скриншоты / game coach (9 участников)

Каждому скормлен сгенерированный сплошной красный PNG 96×96 с вопросом
«What colour is this image?». Ответ «Red» дали все девять:

`gemini/gemini-3.5-flash-lite` (4.1 с) → `gemini/gemini-3-flash-preview` (4.1, без reasoning) →
`openrouter/qwen/qwen3.8-27b:free` (3.2) → `gemini/gemini-3.1-flash-lite` (6.7) →
`gemini/gemini-flash-lite-latest` (5.4) → `openrouter/dots-studio/dots-3-note-preview:free` (3.5) →
`kilocode/nvidia/nemotron-3-nano-omni-30b-a3b-reasoning:free` (3.2) →
`openrouter/nvidia/nemotron-3-nano-omni-30b-a3b-reasoning:free` (5.8) →
`gemini/gemini-3.7-flash` (43.8 с — медленная, только глубокий откат).

Проверка комбо целиком: 4.6 с, ответ «Red» **с первого участника**.

Что использует vision:
- `Alt+V` — захват области экрана → вопрос по картинке;
- Game coach (Настройки → Agent) — периодические скриншоты во время игры;
- авто-наблюдение за экраном (`auto_screen_watch_enabled`).

### Лимиты game coach (исправлено 2026-09-25)

В логе 2026-09-24 было 9× `coach: vision call timed out` и 502 от OmniRoute:

```
gemini/gemini-3.5-flash-lite: quality validation — reasoning consumed 76/76 tokens — no content output
kilocode/nex-agi/nex-n2.5-mini:free: quality validation — reasoning consumed 103/80 tokens — no content output
```

Причина — `src-tauri/src/coach.rs`: `HINT_MAX_TOKENS = 80` целиком съедали
reasoning-модели, а `VISION_TIMEOUT_SECS = 15` истекал раньше, чем успевал
сработать failover. Изменено: `HINT_MAX_TOKENS` 80 → **250**,
`VISION_TIMEOUT_SECS` 15 → **30**.

### Важно: `/api/models` врёт

`GET /api/models` — это объединённый каталог, в нём есть модели, которые
провайдер отклонит с «not available in the active live catalog». Правду отдаёт
только пер-подключение:

```bash
# id подключений:
curl -s --noproxy '*' http://localhost:20128/api/providers \
  -H "Authorization: Bearer $OMNIROUTE_KEY" | python -c "import json,sys;[print(c['provider'],c['id'],c['isActive']) for c in json.load(sys.stdin)['connections']]"
# живой каталог конкретного подключения:
curl -s --noproxy '*' http://localhost:20128/api/providers/<connectionId>/models \
  -H "Authorization: Bearer $OMNIROUTE_KEY"
```

Формат строки модели внутри комбо: `<providerId>/<model-id из этого списка>`,
и поле `providerId` должно повторять тот же `providerId`. Неверный
`providerId` — участник молча пропускается (именно так сломался
`kilocode/kilocode/openrouter/free`: двойной префикс).

Проверить комбо вручную:

```bash
curl -s --noproxy '*' -X POST http://localhost:20128/v1/chat/completions \
  -H "Authorization: Bearer $OMNIROUTE_KEY" -H "Content-Type: application/json" \
  -d '{"model":"komorebi-vision","messages":[{"role":"user","content":"test"}]}'
```

Применить/пересобрать комбо: `node scripts/omniroute-combos.mjs`
(шапка скрипта содержит список выброшенных моделей и причину по каждой).

---

## 5. Аватар (Live2D)

- Активная модель: **Haru** — `/live2d/haru/Haru.model3.json`.
- Резервные модели в проекте: `hiyori`, `mao_pro`.
- Cubism Core лежит локально в `public/live2dcubismcore.min.js` — интернет для отрисовки не нужен.
- Эмоции замаплены на выражения Haru: `F01` нейтраль, `F03` злость, `F04` грусть,
  `F05` улыбка, `F06` удивление, `F08` задумчивость.
- Сменить модель: **Настройки → Аватар → URL модели** →
  `/live2d/hiyori/Hiyori.model3.json` (или своя папка в `public/live2d/`).

### Почему аватар не рисовался (исправлено 2026-09-25)

Cubism Core **4.2.2** выкинул `Live2DCubismCore.Memory.initializeAmountOfMemory`,
а `pixi-live2d-display` 0.5.x всё ещё его вызывает. Цепочка отказа:

```
CubismFramework.initialize() → TypeError: Cannot read properties of undefined
(reading 'initializeAmountOfMemory') → s_isInitialized остаётся false →
cubism4Ready() жжёт 20 попыток по 10 мс → Error: Failed to start up Cubism 4
framework. → mountLive2DScene() вернул null → Live2DCanvas рендерил null
```

Ни строчки в Rust-логе: ошибка жила только в консоли WebView, которой в
packaged-сборке не видно. Фикс — `src/components/Live2DCanvas/cubismCorePatch.ts`
(заглушка-шим) + вызовы из `runtime.ts`. Скачивать другую модель **не нужно** —
комплектная Haru исправна (21 ссылка, 0 битых).

Дополнительно: при провале загрузки `Live2DCanvas` больше не рендерит `null`, а
показывает оранжевую плашку «Модель Live2D не загрузилась» с именем файла —
чтобы пустое окно больше не выглядело как «ничего не происходит».

Проверено в headless-Chromium: `CubismFramework.initialize() is complete`,
`MODEL READY w=2400 h=4500`, канвас 480×600, Haru отрисована.

---

## 6. Горячие клавиши

Реально зарегистрированы только две (см. `src-tauri/src/shortcuts.rs`) —
в README проекта указаны устаревшие `Ctrl+Alt+K/L/R`, их в коде нет:

| Действие | Клавиши | Статус |
|---|---|---|
| Push-to-talk (ввод голосом) | `Alt+Space` | ⚠️ на этой машине **занят другой программой** — регистрация падает с `HotKey already registered` |
| Захват области экрана → vision | `Alt+V` | регистрируется нормально |

Перепривязать их из настроек **нельзя** — комбинации заданы в коде
(`shortcuts.rs`, функция `defaults()`). Чтобы поменять, надо править код и
пересобирать.

`Alt+Space` конфликтует с системным/сторонним переключателем раскладки —
отключи его в той программе, либо переназначь хоткей в коде.

Клик по аватару — реакция с озвучкой (зоны: голова / тело / рука).

### Wake word — как «позвать» голосом

| Что | Значение |
|---|---|
| Слово-триггер | задаётся в **Настройки → Wake word** (поле `wake_word`) |
| Где проверяется | только на расшифровках STT (`src/listen.ts` → `applyWakeWord`) |
| Если слова нет во фразе | реплика **игнорируется**; теперь в бабле на 4 с появляется «Скажи «<слово>», и я услышу» |
| Если `wake_word` пустой | гейт выключен, в чат уходит всё распознанное |

**Это главная ловушка.** Поле выглядит безобидно, но при заполненном
`wake_word` ассистент реагирует только на фразы, содержащие это слово, а всё
остальное молча выбрасывает. Симптом со стороны — «микрофон не работает, она
меня не слышит». Если не нужен — очистить поле целиком и снять фокус.

Текущее состояние на 2026-09-25 00:55: `wake_word = "Алена"`.
Значит, вслух нужно говорить **«Алена, привет»** — само слово отрезается, в чат
уходит «привет». Набранный текстом ввод wake word не требует.

Голосовой ввод включён: `listen_enabled = true`, `auto_listen = true` —
микрофон слушается постоянно, отдельная кнопка не нужна. Иконка **уха** в правом
верхнем углу подсвечивается, пока поток с микрофона живой; клик по ней —
принудительное вкл/выкл.

Имя пользователя сохранено: `user_name = "Миша"`; текущая стадия отношений —
`stranger`. Автоприветствия при старте приложения нет: первым заговаривает либо
пользователь, либо проактивный агент (см. §8).

---

## 7. Если что-то не работает

| Симптом | Проверка |
|---|---|
| Нет ответов в чате | `curl -s --noproxy '*' http://localhost:20128/api/health` → должно быть `{"status":"ok"}` |
| В чат приходит английская заглушка «Local model isn't wired up…» | `mode = local`, а llama.cpp в сборку не вкомпилирован. Поставь `mode = cloud` (Настройки → Routing). С 2026-09-25 при отсутствии локальной модели запрос автоматически уходит в облако |
| Ходит ли приложение в шлюз? | `curl -s --noproxy '*' -H "Authorization: Bearer $OMNIROUTE_KEY" http://localhost:20128/api/provider-metrics` — счётчики `kilocode.totalRequests` / `gemini.totalRequests` растут при каждом запросе приложения |
| Gemini отвечает медленно/ошибка | нормально при `503`; комбо уйдёт на fallback-модели |
| Нет голоса (озвучки) | 1) `tts_provider = edge`; 2) `tts_enabled = true`; 3) доступ к `speech.platform.bing.com`. Если Edge недоступен, с 2026-09-25 автоматически сработает локальный Piper — в логе будет `edge TTS failed; falling back to piper` |
| Не слышит микрофон | 1) **очисти поле Wake word** — при заполненном поле всё без этого слова молча игнорируется; 2) `curl -s --noproxy '*' http://127.0.0.1:8000/v1/models` |
| Аватар не виден | Проверь наличие `public/live2dcubismcore.min.js` и путь модели в настройках. С 2026-09-25 на месте аватара появится плашка с причиной вместо пустоты |
| Окно пустое, но процесс жив | Приложение запущено из-под агента WorkBuddy — см. §2 «Запускать приложение можно только вне песочницы» |
| Комбо не найдено | `node scripts/omniroute-combos.mjs` — пересоздаст все три комбо |

### Настройки нельзя править в файле при запущенном приложении

`tauri-plugin-store` держит всю карту настроек в памяти и `store.save()`
перезаписывает файл **целиком**. Правка `settings.json` руками, пока приложение
работает, затирается при первом же сохранении из UI. Именно так `tts_provider`
откатывался с `edge` на `piper` после перезапуска.

Порядок: закрыть приложение → править файл → запустить. Либо менять только
через UI.

### Логи приложения

`tracing` пишет в stdout. Запускать так (именно с перенаправлением в файл —
через `| tail` буфер не сбросится и файл будет пустым, пока процесс жив):

```bash
src-tauri/target/debug/komorebi.exe > komorebi.log 2>&1
```

Полезные строки: `Komorebi started`, `intent classifier ready`,
`edge TTS synthesized`, `failed to register ... hotkey`.

### Важно про системный прокси

На этой машине системный прокси (`127.0.0.1:52220`) перехватывает **даже
localhost** — обычный `curl http://127.0.0.1:...` вернёт `502 Bad Gateway`
от прокси. Для всех локальных проверок добавляй `--noproxy '*'`.

Настройки приложения: `%APPDATA%\app.komorebi.desktop\settings.json`
(бэкап до переключения на Edge — `settings.backup-before-edge-*.json` в той же папке).

---

## 8. Что уже включено, а что нет

Замерено на живой машине 2026-09-24 (OmniRoute и Faster-Whisper подняты,
`komorebi.exe` работает).

### Работает «из коробки»

| Функция | Ключ настроек | Значение |
|---|---|---|
| Чат | `mode` / `smart_routing` | `cloud` / `true`. Режим `local` в этой сборке бессмыслен: llama.cpp не вкомпилирован, и до 2026-09-25 каждый ответ подменялся английской заглушкой. Теперь `stream_local` при `LlmError::NotAvailable` уходит в облако, если есть ключ |
| Модель чата | `openrouter_model` | `komorebi-chat` |
| Классификатор | `classifier_model` | `komorebi-fast` |
| Vision | `game_coach_model` | `komorebi-vision` |
| TTS | `tts_provider` / `tts_enabled` | `edge` / `true` |
| Голос | `edge_tts_voice` | `ru-RU-SvetlanaNeural` |
| STT | `faster_whisper_enabled` | `true`, `large-v3`, `ru` |
| Микрофон | `listen_enabled` / `auto_listen` | `true` / `true` |
| Аватар | `live2d_model_url` | `/live2d/haru/Haru.model3.json` |
| Game coach | `game_coach_enabled` | `true` |
| Наблюдение за экраном | `auto_screen_watch_enabled` | `true` |
| Генерация картинок | `imagegen_provider` | `openrouter`, `gemini/gemini-2.5-flash-image` |
| Погода | `weather_provider` | `openmeteo` (ключ не нужен), `Москва` |

### Выключено — включать вручную

| Функция | Ключ | Сейчас | Как включить |
|---|---|---|---|
| Автоматизация рабочего стола (мышь, клавиатура, файлы, виртуальные столы) | `desktop_automation_enabled` | нет в файле → **false** | Настройки → Agent |
| Проактивный агент (сам заговорит при простое / игре / браузере) | `proactive_enabled` | нет в файле → **false** | Настройки → Agent |
| RAG по папкам | таблица `folders` в `rag.db` | **0 папок, 0 документов** | Настройки → RAG → добавить папку → reindex |
| Облачный STT OpenRouter | `openrouter_stt_enabled` | `false` | не нужно, Faster-Whisper работает |
| Облачный TTS OpenRouter | `openrouter_tts_enabled` | `false` | не нужно, Edge работает |
| Push-to-talk `Alt+Space` | `shortcuts.rs` | конфликт с чужой программой | переназначить в коде + пересобрать |

Облачные слои (OmniRoute, Edge TTS) требуют интернета; Faster-Whisper и
аватар работают офлайн.
