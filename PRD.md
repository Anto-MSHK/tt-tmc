# PRD v2.0 — Fullstack Challenge: 1M Items Manager

**Версия:** 2.0
**Дата:** 13 мая 2026
**Статус:** Готов к реализации

---

## 0. Changelog v2.0

Документ переработан после технического ревью v1.0. Ключевые изменения:

- Cursor-based pagination вместо offset (устранение pagination drift при мутациях).
- Fractional indexing для DnD-порядка вместо передачи полного массива `orderedIds`.
- Idempotency-Key (HTTP header) + серверный кеш ответов — гарантия «одно и то же не добавится повторно».
- Bitmap-представление пула 1..1M (125 КБ) вместо `Set<number>` (~50 МБ).
- Leading-edge batching: первое действие летит мгновенно, последующие в окне — coalesce. Батчинг не убивает UX.
- Snapshot persistence через `fs` (RDB-style) — состояние переживает рестарт сервера и idle-sleep хостинга.
- SSE-стрим `/events` для real-time синхронизации между вкладками/посетителями.
- Tombstone-state для failed optimistic updates — UI честно сообщает об ошибках.
- `zod`-контракты в общем пакете + автогенерируемый `openapi.yaml`.
- A11y: keyboard DnD (`@dnd-kit/KeyboardSensor`), ARIA live regions, `prefers-reduced-motion`.
- Property-based тесты для ranking, k6 loadtest, performance budget.
- Решена связка `@dnd-kit + @tanstack/react-virtual`: `DragOverlay` обязателен, `SortableContext items={allIds}` без `strategy`.
- DnD между панелями + multi-select range/rubber-band.

---

## 1. Постановка задачи

Веб-приложение для управления списком из **1 000 000 элементов** (исходный диапазон ID 1..1 000 000, с возможностью добавления произвольных пользовательских ID за пределами диапазона).

Интерфейс — двухпанельный:

- **Левая панель** — все элементы, кроме выбранных.
- **Правая панель** — выбранные элементы, отсортированные пользовательским Drag&Drop.

Состояние выбора и порядка хранится на сервере, общее для всех посетителей, переживает обновления страницы и рестарты сервера (через файловый snapshot — формально не БД).

Все мутации проходят через очередь с дедупликацией, идемпотентностью и батчингом.

---

## 2. Технологический стек

| Слой | Технология | Версия | Обоснование |
|---|---|---|---|
| Backend runtime | Node.js | ≥ 20 LTS | Условие задания, нативный fetch, perf hooks |
| Backend framework | Express.js | 4.x | Условие задания |
| Backend язык | TypeScript | 5.x | Типобезопасность + shared contracts |
| Логирование | pino | 9.x | Структурированные JSON-логи, низкие накладные |
| Валидация и контракты | zod | 3.x | Runtime-валидация + автогенерация TS-типов и OpenAPI |
| Структуры данных | sorted-btree | 1.x | O(log n) для упорядоченного хранения rank-индексов |
| Фрактальные ранги | fractional-indexing | 3.x | Алгоритм Figma/Linear для стабильного порядка |
| Frontend | React | 18.x | Concurrent Mode, Suspense, `useTransition` |
| Frontend язык | TypeScript | 5.x | Общие контракты с backend |
| Состояние сервера | @tanstack/react-query | 5.x | Дедупликация, retry, optimistic updates из коробки |
| Локальное состояние | Zustand | 4.x | UI-state, undo/redo стек, селекция |
| Виртуализация | @tanstack/react-virtual | 3.x | Рендер только видимых строк |
| Drag & Drop | @dnd-kit/core + @dnd-kit/sortable | 6.x | A11y, KeyboardSensor, DragOverlay |
| Real-time | EventSource (SSE) | native | Однонаправленный стрим патчей, без WS-инфраструктуры |
| HTTP | fetch + кастомный `BatchQueue` | native | Полный контроль над батчингом и идемпотентностью |
| Сборка | Vite | 5.x | Быстрый HMR, оптимальный бандл |
| Контейнеризация | Docker + Compose | latest | Воспроизводимый деплой |
| Тестирование (unit) | vitest | 1.x | Быстрый, ESM-нативный |
| Property-based | fast-check | 3.x | Property-тесты на ranking-алгоритм |
| E2E | Playwright | 1.x | DnD-сценарии, кроссбраузерность |
| Нагрузка | k6 | latest | Скриптовый load-test 1M items |
| Деплой | Fly.io | — | Always-on, не уходит в idle-sleep |

---

## 3. Требования к функционалу

### 3.1 Левая панель — пул доступных элементов

- **Фильтрация по ID:** prefix-match (например, фильтр `"12"` → ID, начинающиеся с `12`: 12, 120..129, 1200..1299, …). Выбор именно prefix-match обоснован: substring-match по числам даёт сотни тысяч матчей и непредсказуемое UX; prefix-match реализуется как объединение диапазонов и работает за O(20) с курсором.
- **Дебаунс ввода:** 300 ms.
- **Infinite scroll:** порция 20, IntersectionObserver на sentinel-элементе. Подгрузка через cursor pagination.
- **Виртуализация:** `@tanstack/react-virtual`, в DOM находится только видимое окно (~30 элементов с overscan).
- **Добавление пользовательского ID:** инлайн-форма с валидацией: `Number.isSafeInteger(id) && id >= 1 && id <= 2^53 - 1`. Дубликат (ID уже в пуле или уже выбран) — отказ с понятным сообщением. Добавление через `BatchQueue` (окно 10 s, leading-edge). Поведение по умолчанию: добавляются ID, которых нет ни в исходном пуле 1..1M, ни в `extra`, ни в `selected`.
- **Перенос в правую панель:** клик по элементу или drag-and-drop на правую панель. Optimistic update + reconciliation.

### 3.2 Правая панель — выбранные с порядком

- **Фильтрация по ID:** prefix-match. **Серверная**, не локальная (важно: при 100k+ выбранных элементов локальный фильтр не работает; ТЗ явно говорит «подгружаются по мере прокрутки», что подразумевает серверный фильтр).
- **Infinite scroll:** порция 20, cursor pagination по rank-ключу.
- **Drag & Drop сортировка:** работает в том числе для отфильтрованного списка. Перенос рассчитывает новый `rank` относительно соседей (если соседи скрыты фильтром — относительно ближайших невидимых соседей в полном порядке; это интуитивно и предсказуемо).
- **Drag-and-drop между панелями:** перенос из левой в правую (=выбор) и из правой в левую (=отмена выбора).
- **Сохранение порядка на сервере:** rank-based, через `POST /selected/:id/move`.
- **Сохранение между обновлениями страницы:** server-side state + snapshot на диск.
- **Поиск НЕ сохраняется** между перезагрузками (по требованию ТЗ).

### 3.3 Multi-select и bulk-операции

- **Click** — выбрать/снять один элемент.
- **Shift+Click** — выбрать диапазон от последнего клика до текущего.
- **Ctrl/Cmd+Click** — toggle одного элемента в multi-selection.
- **Rubber-band selection** — drag прямоугольником по пустой области панели.
- **Ctrl/Cmd+A** — выбрать всё видимое окно.
- **Bulk-перенос:** drag любого выбранного в multi-selection переносит группу.

### 3.4 Общие требования

- Серверное хранение в памяти процесса + периодический snapshot на диск (`./data/snapshot.json`, debounced 5 s, atomic rename). Это **не БД** в смысле ТЗ — это файловая сериализация состояния, аналог Redis RDB.
- Учётные записи отсутствуют, данные общие.
- Все клиентские запросы проходят через локальную очередь с дедупликацией.
- Все серверные мутации идемпотентны через `Idempotency-Key`.
- Real-time синхронизация между сессиями через SSE.

---

## 4. Архитектура очереди и батчинга

### 4.1 Интерпретация требования ТЗ

> «Батчинг добавления элементов раз в 10 сек, получения и изменения данных раз в секунду.»

Буквальная интерпретация («ждать конец окна перед отправкой») разрушает UX. Правильная интерпретация — **батч-окно coalescing**: события, попавшие в окно, объединяются в один запрос; первое событие после периода тишины уходит мгновенно (leading edge).

### 4.2 Клиентский `BatchQueue<T>`

```typescript
interface BatchQueueOptions<T> {
  windowMs: number;                         // 10000 для add, 1000 для read/mutate
  send: (batch: T[], idemKey: string) => Promise<unknown>;
  dedupeKey: (item: T) => string;           // одинаковый key → перезаписывается последним значением
  maxBatchSize?: number;                    // безопасный потолок, по умолчанию 500
}

class BatchQueue<T> {
  private buffer = new Map<string, T>();    // dedupeKey -> item (last-write-wins внутри окна)
  private timer?: ReturnType<typeof setTimeout>;
  private inflight = false;

  enqueue(item: T) {
    this.buffer.set(this.opts.dedupeKey(item), item);
    if (!this.inflight && !this.timer) {
      // Leading edge: первое событие после тишины — мгновенный flush на microtask
      queueMicrotask(() => this.flush());
    } else if (!this.timer) {
      this.timer = setTimeout(() => this.flush(), this.opts.windowMs);
    }
  }

  private async flush() {
    if (this.buffer.size === 0) { this.timer = undefined; return; }
    const batch = Array.from(this.buffer.values()).slice(0, this.opts.maxBatchSize ?? 500);
    const keys = batch.map(this.opts.dedupeKey);
    keys.forEach(k => this.buffer.delete(k));
    this.timer = undefined;
    this.inflight = true;
    const idemKey = crypto.randomUUID();
    try {
      await this.opts.send(batch, idemKey);
    } catch (err) {
      // Retry с экспоненциальным backoff внутри ResilientSender (см. 4.4)
    } finally {
      this.inflight = false;
      if (this.buffer.size > 0) this.timer = setTimeout(() => this.flush(), this.opts.windowMs);
    }
  }
}
```

### 4.3 Три очереди на клиенте

| Очередь | Окно | Содержимое | Эндпоинт |
|---|---|---|---|
| `AddQueue` | 10 s | Пользовательские ID для добавления | `POST /items/batch` |
| `MutateQueue` | 1 s | Select/Unselect/Move события | `POST /actions/batch` |
| `ReadCoalescer` | 1 s | Запросы страниц/фильтров | `GET /items`, `GET /selected` |

`ReadCoalescer` объединяет одновременные запросы одной страницы (например, два компонента запросили `?cursor=X` → один сетевой round-trip).

### 4.4 ResilientSender — retry + idempotency

```typescript
async function sendWithRetry<T>(req: () => Promise<T>, idemKey: string): Promise<T> {
  for (let attempt = 0; attempt < 5; attempt++) {
    try {
      return await req();
    } catch (err) {
      if (!isRetryable(err)) throw err;
      await sleep(jitter(2 ** attempt * 200));
    }
  }
  throw new RetryExhaustedError(idemKey);
}
```

`Idempotency-Key` (одинаковый для всех retry-попыток) гарантирует, что сервер не выполнит операцию дважды.

### 4.5 Server-side дедупликация

Сервер хранит `Map<Idempotency-Key, { response, expiresAt }>` с TTL 24 ч. При повторе с тем же ключом возвращается закешированный ответ без re-execute. Это покрывает требование ТЗ «одно и то же не добавится повторно» даже в условиях сетевых retry/network partition.

---

## 5. Серверная модель данных (in-memory + snapshot)

### 5.1 Структуры

```typescript
class Store {
  // Пул "доступных": [1..1M] минус удалённые, плюс пользовательские extra.
  // Bitmap 1M бит = 125 КБ. removed[i] = 1 если ID (i+1) НЕ в пуле (выбран или удалён вручную).
  private universeRemoved = new Uint8Array(125_000);
  // Пользовательские ID за пределами 1..1M (или внутри, если их специально добавили после удаления).
  private extra           = new BTree<number, true>(); // sorted, O(log n) insert/iterate
  // Выбранные элементы: rank (lexicographic string) -> id
  private selectedByRank  = new BTree<string, number>();
  private rankById        = new Map<number, string>();
  // Идемпотентность
  private idemCache       = new Map<string, { response: unknown; expiresAt: number }>();
  // Версия состояния для ETag и SSE
  public  version         = 0;
  // Подписчики SSE
  private subscribers     = new Set<SSEClient>();
}
```

### 5.2 Реальный расход памяти

| Структура | Размер |
|---|---|
| `universeRemoved` (Uint8Array 1M бит) | 125 КБ |
| `extra` (BTree, пусто на старте) | ~0 |
| `selectedByRank` + `rankById` (пусто на старте) | ~0 |
| Идемпотентный кеш (TTL 24h, ~10k записей) | ~1–5 МБ |
| **Итого baseline** | **~150 КБ** |

При 100 000 выбранных: ~10 МБ (BTree-узлы + строковые ранги ~50–100 байт каждый).

### 5.3 Snapshot на диск

```typescript
let dirty = false;
function markDirty() { dirty = true; }

setInterval(async () => {
  if (!dirty) return;
  const tmp = './data/snapshot.json.tmp';
  const target = './data/snapshot.json';
  await fs.writeFile(tmp, serialize(store));
  await fs.rename(tmp, target);     // atomic
  dirty = false;
}, 5_000);

process.on('SIGTERM', async () => {
  await flushSnapshot();
  process.exit(0);
});
```

На старте: `loadSnapshot()` или пустое состояние. Snapshot переживает рестарт процесса и idle-sleep хостинга.

### 5.4 Fractional indexing для порядка

Используется библиотека `fractional-indexing` (Figma/Linear-style). Ranks — это лексикографически сравнимые ASCII-строки.

```typescript
import { generateKeyBetween } from 'fractional-indexing';

function moveItem(id: number, beforeId?: number, afterId?: number) {
  const beforeRank = beforeId ? store.rankById.get(beforeId) : null;
  const afterRank  = afterId  ? store.rankById.get(afterId)  : null;
  const newRank    = generateKeyBetween(beforeRank, afterRank);
  const oldRank    = store.rankById.get(id);
  if (oldRank) store.selectedByRank.delete(oldRank);
  store.selectedByRank.set(newRank, id);
  store.rankById.set(id, newRank);
  store.version++;
  broadcastSSE({ type: 'selected-reordered', id, newRank, version: store.version });
}
```

- Перемещение: **O(log n)** на BTree + ~30 байт payload.
- Конкурентные перемещения разных вкладок генерируют **разные ranks** между одними и теми же соседями — конфликта нет.
- Пагинация выбранных: курсор = `lastSeenRank`, выборка следующих 20 — `selectedByRank.entriesFromKey(lastRank, +∞)`.

---

## 6. API Design

Base URL: `/api/v1`. Все мутации требуют заголовок `Idempotency-Key: <uuid>`. Все ответы содержат `ETag: <version>` для optimistic concurrency.

### 6.1 Эндпоинты

| Метод | Эндпоинт | Headers | Описание | Идемпотентность |
|---|---|---|---|---|
| `GET` | `/state` | — | Bootstrap: counts, version, server time | n/a |
| `GET` | `/items` | — | Cursor pagination пула | n/a |
| `GET` | `/selected` | — | Cursor pagination выбранных | n/a |
| `POST` | `/items/batch` | `Idempotency-Key` | Добавить пользовательские ID | да |
| `POST` | `/actions/batch` | `Idempotency-Key` | Батч select/unselect/move | да |
| `POST` | `/selected/:id/move` | `Idempotency-Key`, `If-Match` | Одиночный move (не батчится) | да |
| `GET` | `/events` | — | SSE-стрим патчей | n/a |
| `GET` | `/health/liveness` | — | Процесс жив | n/a |
| `GET` | `/health/readiness` | — | Snapshot загружен | n/a |
| `GET` | `/metrics` | — | Prometheus-метрики | n/a |
| `GET` | `/openapi.json` | — | OpenAPI 3.1 спецификация | n/a |

### 6.2 `GET /items` — пул доступных

Query: `cursor?: number`, `limit: number (default 20, max 100)`, `filter?: string`.

```json
{
  "items": [
    { "id": 1, "label": "Item 1" },
    { "id": 2, "label": "Item 2" }
  ],
  "nextCursor": 20,
  "hasMore": true,
  "version": 17
}
```

Реализация: `iterateAvailable(afterId, limit, filter)` идёт по bitmap + extra-BTree, пропуская `selected`. Prefix-фильтр разворачивается в объединение диапазонов.

### 6.3 `GET /selected` — выбранные

Query: `cursor?: string (rank)`, `limit: number`, `filter?: string`.

```json
{
  "items": [
    { "id": 42, "rank": "a0", "label": "Item 42" }
  ],
  "nextCursor": "a0",
  "hasMore": true,
  "version": 17
}
```

### 6.4 `POST /items/batch` — добавить ID

```json
{ "ids": [5000001, 5000002, -7] }
```

Response 200:

```json
{
  "added":     [5000001, 5000002],
  "rejected":  [{ "id": -7, "reason": "INVALID_ID" }],
  "duplicates":[],
  "version":   18
}
```

Семантика **idempotent**: повторная отправка тех же ID не приводит к ошибке; они просто попадают в `duplicates`. При совпадении `Idempotency-Key` возвращается тот же ответ.

### 6.5 `POST /actions/batch` — батч действий

```json
{
  "actions": [
    { "op": "select",   "id": 42 },
    { "op": "unselect", "id": 17 },
    { "op": "move",     "id": 42, "afterId": 100 }
  ]
}
```

Действия применяются **атомарно последовательно** в порядке указания. Любая ошибка валидации одного действия не блокирует остальные (per-item result):

```json
{
  "results": [
    { "op": "select",   "id": 42, "ok": true, "rank": "a5" },
    { "op": "unselect", "id": 17, "ok": false, "reason": "NOT_SELECTED" },
    { "op": "move",     "id": 42, "ok": true, "newRank": "a8" }
  ],
  "version": 19
}
```

### 6.6 `POST /selected/:id/move` — точечный move

```http
POST /selected/42/move
Idempotency-Key: 8e6a3f12-...
If-Match: "17"
Content-Type: application/json

{ "beforeId": 100, "afterId": 105 }
```

Response 200:

```json
{ "id": 42, "newRank": "a8", "version": 18 }
```

Response 412 (Precondition Failed) если `version` сервера ≠ `If-Match` — клиент рефетчит и повторяет.

### 6.7 `GET /events` — SSE

```
event: hello
data: {"version":17}

event: items-added
data: {"ids":[5000001,5000002],"version":18}

event: selected-changed
data: {"added":[42],"removed":[],"version":19}

event: selected-reordered
data: {"id":42,"newRank":"a8","version":20}

event: heartbeat
data: {"version":20}
```

Heartbeat каждые 15 s для определения разрыва. При reconnect клиент шлёт `Last-Event-ID: <version>` и получает дельту с этой версии (сервер хранит лог последних N=1000 событий). Если версия слишком старая — полный рефреш.

### 6.8 Коды ошибок

| Код | Значение |
|---|---|
| 400 | Невалидный body (zod failure) |
| 409 | Conflict (например, добавление уже существующего ID без idempotency-key) |
| 412 | Precondition Failed (ETag mismatch) |
| 413 | Payload Too Large (батч > 500) |
| 429 | Rate Limit Exceeded |
| 503 | Snapshot не загружен (readiness fail) |

---

## 7. Real-time Sync (SSE)

### 7.1 Зачем

ТЗ говорит «данные общие для всех посетителей». Без real-time это формально соблюдено, но фактически — две открытые вкладки расходятся, и пользователь видит устаревшее состояние, пока не нажмёт F5. SSE решает это в 50 строк кода без WebSocket-инфраструктуры.

### 7.2 Серверная сторона

```typescript
const clients = new Set<{ res: Response; lastVersion: number }>();
const eventLog: Event[] = []; // ring buffer, последние 1000 событий

app.get('/api/v1/events', (req, res) => {
  res.writeHead(200, {
    'Content-Type': 'text/event-stream',
    'Cache-Control': 'no-cache',
    'Connection': 'keep-alive',
    'X-Accel-Buffering': 'no', // отключаем буферизацию nginx
  });

  const lastEventId = Number(req.headers['last-event-id'] ?? -1);
  const missed = eventLog.filter(e => e.version > lastEventId);
  if (missed.length > 0) {
    missed.forEach(e => res.write(formatSSE(e)));
  } else if (lastEventId > 0 && lastEventId < (eventLog[0]?.version ?? Infinity)) {
    res.write(formatSSE({ type: 'snapshot-stale', version: store.version }));
  }

  const client = { res, lastVersion: store.version };
  clients.add(client);
  const heartbeat = setInterval(() => res.write(`event: heartbeat\ndata: {}\n\n`), 15000);

  req.on('close', () => { clearInterval(heartbeat); clients.delete(client); });
});

function broadcast(event: Event) {
  eventLog.push(event);
  if (eventLog.length > 1000) eventLog.shift();
  for (const c of clients) c.res.write(formatSSE(event));
}
```

### 7.3 Клиентская сторона

```typescript
const es = new EventSource('/api/v1/events');
es.addEventListener('items-added',       e => applyItemsAdded(JSON.parse(e.data)));
es.addEventListener('selected-changed',  e => applySelectedChanged(JSON.parse(e.data)));
es.addEventListener('selected-reordered',e => applySelectedReordered(JSON.parse(e.data)));
es.addEventListener('snapshot-stale',    () => queryClient.invalidateQueries()); // полный рефреш
```

Z-state reducer применяет патчи к локальному кешу TanStack Query через `queryClient.setQueryData`.

### 7.4 Применение патчей и собственные действия

Каждое исходящее действие помечается клиентским `originId` (UUID вкладки). Сервер прокидывает `originId` в SSE-событии. Клиент игнорирует события со своим `originId`, чтобы не двойного апдейта (свои изменения уже применены оптимистично).

---

## 8. Idempotency

### 8.1 Заголовок

Все POST-запросы шлют `Idempotency-Key: <uuidv4>`. Один ключ — одно логическое действие; retry той же операции использует тот же ключ.

### 8.2 Серверный кеш

```typescript
type CachedResponse = { status: number; body: unknown; expiresAt: number };
const idemCache = new Map<string, CachedResponse>();

function withIdempotency(handler: Handler): Handler {
  return async (req, res, next) => {
    const key = req.header('Idempotency-Key');
    if (!key) return res.status(400).json({ error: 'MISSING_IDEMPOTENCY_KEY' });
    const cached = idemCache.get(key);
    if (cached && cached.expiresAt > Date.now()) {
      res.status(cached.status).json(cached.body);
      return;
    }
    const orig = res.json.bind(res);
    res.json = (body) => {
      idemCache.set(key, { status: res.statusCode, body, expiresAt: Date.now() + 24 * 3600 * 1000 });
      return orig(body);
    };
    return handler(req, res, next);
  };
}
```

### 8.3 GC

Раз в час проходит по `idemCache` и удаляет просроченные. Размер кеша мониторится через `/metrics`.

### 8.4 Гарантии

| Сценарий | Поведение |
|---|---|
| Network timeout → retry с тем же ключом | Сервер возвращает закешированный ответ, операция не повторяется |
| Тот же ключ с другим body | 400 Bad Request: `IDEMPOTENCY_KEY_REUSED_WITH_DIFFERENT_BODY` |
| Идемпотентная операция (move на ту же позицию) | Возвращает прежний ответ, version не инкрементится |

---

## 9. Error Handling

### 9.1 Классификация ошибок

| Тип | Поведение клиента |
|---|---|
| Network / timeout / 5xx | Retry с exp backoff (max 5 попыток) |
| 400 / 422 (валидация) | Не ретраить, показать пользователю |
| 409 / 412 (conflict) | Рефетч состояния + сообщить пользователю |
| 429 (rate limit) | Retry с `Retry-After` |

### 9.2 Tombstone state для optimistic updates

```typescript
interface OptimisticOp {
  id: string;                                  // локальный идентификатор операции
  type: 'add' | 'select' | 'unselect' | 'move';
  payload: unknown;
  status: 'pending' | 'confirmed' | 'failed';
  error?: { code: string; message: string };
  retries: number;
}
const pendingOps = new Map<string, OptimisticOp>();
```

UI отображает `pending` элементы полупрозрачными с спиннером, `failed` — с красной обводкой и кнопкой «Retry» / «Discard». Auto-discard НЕ происходит — пользователь решает.

### 9.3 Очередь персистится в IndexedDB

`pendingOps` сохраняется в IndexedDB через Dexie/idb. При перезагрузке вкладки незавершённые операции восстанавливаются и пересылаются на сервер. Это закрывает кейс «закрыл вкладку → потерял данные».

### 9.4 Глобальные error boundaries

`<ErrorBoundary fallback={<RecoveryUI />}>` оборачивает каждую панель независимо. Падение одной панели не сносит другую. `RecoveryUI` имеет кнопку «Reload data» (invalidate всех queries).

### 9.5 Server-side error format

```json
{
  "error": {
    "code": "INVALID_ID",
    "message": "ID must be a positive integer ≤ 2^53",
    "details": { "received": -7 }
  }
}
```

Стандартизован через `zod` + middleware преобразования.

---

## 10. Accessibility (A11y)

### 10.1 Keyboard navigation

| Клавиша | Действие |
|---|---|
| `Tab` | Переход между панелями и интерактивными элементами |
| `↑` / `↓` | Перемещение фокуса по строкам внутри панели |
| `Enter` / `Space` | Активация / pickup для DnD |
| `←` / `→` (после Space) | Перенос между панелями в режиме DnD |
| `Shift + ↑/↓` | Расширение выделения |
| `Ctrl/Cmd + A` | Выбрать видимое окно |
| `Esc` | Отменить DnD / очистить multi-select |
| `Ctrl/Cmd + Z / Y` | Undo / Redo (см. 11.4) |

`@dnd-kit/core` предоставляет `KeyboardSensor` из коробки.

### 10.2 ARIA live regions

```html
<div role="status" aria-live="polite" aria-atomic="true">
  Item 42 moved to position 3 of 1247 selected
</div>
```

Объявления формируются при каждом move / select / unselect для screen reader.

### 10.3 Semantic markup

- Левая и правая панели — `<section aria-labelledby="left-title">` / `right`.
- Списки — `<ul role="listbox" aria-multiselectable>` с `role="option"` на элементах.
- Drag handle — `<button aria-grabbed>` с `aria-describedby` подсказкой.

### 10.4 `prefers-reduced-motion`

```css
@media (prefers-reduced-motion: reduce) {
  * { animation-duration: 0.01ms !important; transition-duration: 0.01ms !important; }
}
```

Drag-анимации, optimistic-fade и spinner-анимации отключаются.

### 10.5 Контраст и focus-ring

- WCAG AA: контраст ≥ 4.5:1 для текста.
- Видимый focus-ring (`:focus-visible`) с 2px outline.
- Тёмная и светлая темы через `prefers-color-scheme`.

---

## 11. Отличительные улучшения v2

### 11.1 Виртуализация DOM — @tanstack/react-virtual

Только видимое окно (~30 элементов) рендерится. На 1M элементов это даёт стабильные 60fps и < 100 МБ памяти вкладки.

### 11.2 Optimistic updates + tombstone

Все мутации применяются мгновенно, неуспешные не откатываются молча — отображаются как `failed` с возможностью retry.

### 11.3 Queue indicator в шапке

```
Queue: 3 pending · 12 processed · 0 failed | SSE: connected | Server: v18
```

Это и debug-инструмент, и сигнал пользователю.

### 11.4 Undo/Redo (20 шагов, past/present/future)

Стек хранится в Zustand. Применяется только к локальным действиям пользователя; SSE-патчи от других сессий не попадают в undo-стек (иначе ломается семантика «отменить мои действия»).

### 11.5 Monorepo с zod-контрактами

```
packages/
  contracts/        # zod schemas → TS types + OpenAPI
  shared/           # fractional indexing, prefix ranges (используются клиентом и сервером)
```

Single source of truth: один schema → типы для FE/BE → runtime-валидация → автогенерация `openapi.yaml`.

### 11.6 SSE real-time sync

Главный wow-factor: открытие двух вкладок показывает изменения в реальном времени без F5.

### 11.7 Idempotency-Key + серверный кеш

Реализация уровня Stripe API. Закрывает требование ТЗ «гарантия что одно и то же не добавится повторно» формально и фактически.

### 11.8 Fractional indexing

Перемещение в списке — O(log n) с payload 30 байт вместо O(n) с payload ~10 МБ. Архитектура уровня Figma/Linear.

### 11.9 Bitmap для пула 1..1M

125 КБ вместо 50 МБ. Rank/select операции через линейный проход или Fenwick tree.

### 11.10 Snapshot persistence через fs

Состояние переживает рестарт и idle-sleep хостинга. Файл — не БД в смысле ТЗ.

### 11.11 Property-based тесты

```typescript
import fc from 'fast-check';

test('fractional ranking preserves total order under random move sequences', () => {
  fc.assert(fc.property(
    fc.commands([MoveCommand, InsertCommand, DeleteCommand], { maxCommands: 100 }),
    (cmds) => {
      const model = new ModelList();
      const real  = new RankedList();
      fc.modelRun(() => ({ model, real }), cmds);
      expect(real.toArray()).toEqual(model.toArray());
    }
  ));
});
```

### 11.12 Performance budget + k6 loadtest

Документированные SLA + воспроизводимая нагрузка.

### 11.13 DnD между панелями

Не только переупорядочивание внутри правой, но и перенос между панелями драгом.

### 11.14 Multi-select: Shift-range + rubber-band

UX-уровень файлового менеджера.

### 11.15 IndexedDB-персистенция очереди

Незавершённые операции переживают закрытие вкладки.

### 11.16 Service Worker (опционально)

Background Sync через Workbox для отправки отложенных мутаций при возвращении онлайн.

### 11.17 Debug DevPanel (toggleable)

Маленький overlay с метриками: размер очередей, p95 latency, SSE state, версия сервера.

### 11.18 Web Worker для тяжёлой клиентской фильтрации (резерв)

Если возникнет необходимость локальной фильтрации больших наборов — Comlink + Worker.

### 11.19 OpenAPI 3.1 спецификация

Автогенерируется из zod через `@asteasolutions/zod-to-openapi`. Доступна по `/api/v1/openapi.json` + рендер через Scalar/Swagger UI.

### 11.20 Структурированное логирование + /metrics

`pino` JSON-логи с `requestId`, Prometheus-эндпоинт с метриками (RPS, p95, размер очередей, snapshot lag).

---

## 12. Нюансы реализации @dnd-kit + @tanstack/react-virtual

Это самая хрупкая часть всего стека. Известные грабли и решения:

### 12.1 Грабля: drag-source размонтируется при скролле

Virtualizer удаляет невидимые row'ы из DOM. Если перетаскиваемый элемент ушёл за viewport, `@dnd-kit` теряет ссылку и drag ломается.

**Решение — обязательный `<DragOverlay>`:**

```tsx
<DndContext onDragStart={...} onDragEnd={...}>
  <SortableContext items={allSelectedIds /* ВСЕ id, не только visible */}>
    <div ref={parentRef} style={{ overflow: 'auto', height: '100%' }}>
      <div style={{ height: rowVirtualizer.getTotalSize(), position: 'relative' }}>
        {rowVirtualizer.getVirtualItems().map(v => (
          <VirtualRow key={v.key} id={allSelectedIds[v.index]} virtualItem={v} />
        ))}
      </div>
    </div>
  </SortableContext>
  <DragOverlay>{activeId ? <RowGhost id={activeId} /> : null}</DragOverlay>
</DndContext>
```

`DragOverlay` рендерится в портале и независим от virtualizer. Активный row в списке делается прозрачным через `opacity: 0`.

### 12.2 Грабля: `SortableContext` должен знать ВСЕ ID

Если передать только visible — collision detection не определит drop-target в невидимой области.

**Решение:** `items={allSelectedIds}` (полный массив). Это вынуждает держать массив на клиенте. Для 100k выбранных это ~400 КБ (numbers в JS-массиве) — приемлемо. Для случаев > 1M предусмотреть serverside-only DnD-режим (отключение reorder), но в реалистичных сценариях не нужно.

### 12.3 Грабля: `verticalListSortingStrategy` конфликтует с absolute-positioning virtualizer

Стратегия использует CSS `transform: translateY` на соседях для анимации сдвига. Это ломает `position: absolute; top: Xpx` от virtualizer.

**Решение:** НЕ передавать `strategy` в `SortableContext`:

```tsx
<SortableContext items={allIds}>{/* без strategy */}</SortableContext>
```

Без strategy `@dnd-kit` полагается только на DragOverlay (визуальная обратная связь) и collision detection. Это правильный путь для виртуализированных списков.

### 12.4 Грабля: auto-scroll при drag к краям

`@dnd-kit` имеет встроенный autoscroll, но он работает с реальным scrollHeight DOM. Виртуализация может вызывать рассинхронизацию.

**Решение:**

- Включить `autoScroll={{ enabled: true, threshold: { x: 0, y: 0.2 } }}`.
- В `onDragMove` дополнительно вызывать `rowVirtualizer.scrollBy(delta)` при приближении к краям для плавности.
- Использовать `modifiers={[restrictToVerticalAxis, restrictToParentElement]}`.

### 12.5 Грабля: drop в невидимую (далеко прокрученную) позицию

Пользователь не может физически дотащить элемент до позиции #50000.

**Решения:**

1. Auto-scroll (см. 12.4).
2. **"Jump to position"** инпут: ввод номера → scrollToIndex.
3. **Mini-map** справа: вертикальная полоска со scroll-indicator и preview-точками для bookmarks.

### 12.6 Грабля: `useSortable` на каждом row даёт ререндеры

`useSortable` подписывается на DnD-контекст. Если применять ко всем 1M (что невозможно), будет ад. Применяется только в видимых row'ах — virtualizer гарантирует, что в DOM ~30 элементов, значит ~30 подписок.

### 12.7 Грабля: пересчёт позиций после window resize

`measureElement` + ResizeObserver работают, но могут вызвать "прыжок" текущей позиции. После resize вызвать `rowVirtualizer.scrollToIndex(currentTopIndex, { align: 'start' })`.

### 12.8 Грабля: гонка optimistic select + virtual prefetch

User кликнул item 42 → optimistic в правую панель. Параллельно левая префетчит страницу с 42 → сервер ещё не получил `select`. Item появляется в обеих панелях.

**Решение:** клиентский `pendingSelections: Set<number>`. Левая фильтрует все query-результаты: `items.filter(id => !pendingSelections.has(id))`. После confirmation сервера `pendingSelections.delete(id)`. Тот же приём для `pendingUnselections` на правой панели.

### 12.9 Грабля: DnD внутри отфильтрованного списка

ТЗ требует «DnD работает также для отфильтрованного списка». Семантика:

- Видимые соседи дропа — A и B.
- Невидимые между ними (скрытые фильтром) — X, Y, Z.
- Новый rank вставляется между A и B → элемент окажется между X (или A) и Y (или B) в полном порядке.

**Это интуитивно**: пользователь видит порядок видимых, и его действие меняет только относительный порядок видимых. Невидимые остаются на своих абсолютных позициях. Реализуется fractional-indexing'ом естественно.

### 12.10 Грабля: cross-panel DnD

Два `SortableContext` под одним `DndContext`. `onDragEnd` определяет `over.containerId`:

```typescript
function onDragEnd(event: DragEndEvent) {
  const { active, over } = event;
  if (!over) return;
  const from = active.data.current?.panel;  // 'left' | 'right'
  const to   = over.data.current?.panel;
  if (from === 'left' && to === 'right') {
    selectItems([active.id], { afterId: over.id });
  } else if (from === 'right' && to === 'left') {
    unselectItems([active.id]);
  } else if (from === 'right' && to === 'right') {
    moveSelected(active.id, { beforeId: over.id });
  }
}
```

---

## 13. Performance Budget

| Операция | p50 | p95 | Budget | Метод измерения |
|---|---|---|---|---|
| `GET /items?cursor=X` | < 5 ms | < 15 ms | 50 ms | k6, 50 RPS |
| `GET /selected?cursor=X` | < 5 ms | < 20 ms | 50 ms | k6, 50 RPS |
| `POST /items/batch` (50 ID) | < 20 ms | < 50 ms | 200 ms | k6, 5 RPS |
| `POST /selected/:id/move` | < 10 ms | < 30 ms | 100 ms | k6, 10 RPS |
| Frontend FCP | < 1 s | < 2 s | 3 s | Lighthouse, 4G Fast |
| Frontend LCP | < 1.5 s | < 2.5 s | 4 s | Lighthouse |
| Frame time (idle scroll) | < 16 ms | < 16 ms | 33 ms | Chrome Performance |
| Frame time (active DnD) | < 16 ms | < 33 ms | 50 ms | Chrome Performance |
| Memory (после bootstrap) | < 50 МБ | < 80 МБ | 150 МБ | `performance.memory` |
| Server memory (baseline) | < 50 МБ | < 80 МБ | 200 МБ | `process.memoryUsage` |
| Server memory (100k selected) | < 100 МБ | < 150 МБ | 300 МБ | k6 + heap snapshot |

Воспроизводимость: `pnpm run loadtest` запускает k6-скрипт с фиксированным сценарием и валидирует бюджет.

---

## 14. Testing Strategy

### 14.1 Unit (vitest)

- `BatchQueue` — leading-edge, coalescing, dedup, retry.
- `fractional-indexing` обёртка — стабильный ordering.
- Prefix-ranges algorithm — корректность диапазонов.
- Bitmap rank/select — soundness.
- API handlers — happy path + edge cases (через supertest).

Coverage target: ≥ 80% lines, ≥ 70% branches на бизнес-логике.

### 14.2 Property-based (fast-check)

- Sequence of random insert/move/delete на rank-list поддерживает total order.
- BatchQueue: для любой последовательности enqueue события доставляются ровно один раз.
- Cursor pagination: проход с курсором по любой последовательности мутаций не теряет и не дублирует элементы (с учётом версии).

### 14.3 Integration

- `POST /items/batch` + retry с тем же `Idempotency-Key` → один и тот же ответ, state не меняется.
- SSE: подписка → действие из другой сессии → событие приходит подписчику.
- Snapshot: процесс пишет → kill -9 → перезапуск → state восстановлен.

### 14.4 E2E (Playwright)

- Сценарий "Happy path": открытие, скролл, фильтр, select, reorder, reload → состояние сохранено.
- Сценарий "Multi-tab sync": две вкладки, действие в одной → отражение в другой за < 1 s.
- Сценарий "Keyboard DnD": перемещение через Space + стрелки.
- Сценарий "Network failure": offline → действия → online → доставка.
- Сценарий "Cross-panel DnD": drag из левой в правую и обратно.

### 14.5 Loadtest (k6)

`tools/loadtest/script.js`:

```javascript
import http from 'k6/http';
import { sleep } from 'k6';

export const options = {
  scenarios: {
    reads: { executor: 'constant-arrival-rate', rate: 50, timeUnit: '1s', duration: '2m', preAllocatedVUs: 10 },
    writes: { executor: 'constant-arrival-rate', rate: 5, timeUnit: '1s', duration: '2m', preAllocatedVUs: 5 },
  },
  thresholds: {
    'http_req_duration{operation:read}':  ['p(95)<50'],
    'http_req_duration{operation:write}': ['p(95)<200'],
    'http_req_failed': ['rate<0.001'],
  },
};
```

Запуск: `k6 run tools/loadtest/script.js`. CI блокирует merge при нарушении thresholds.

### 14.6 Continuous Integration

GitHub Actions:

1. Install (`pnpm i --frozen-lockfile`)
2. Lint (`eslint`, `prettier --check`)
3. Typecheck (`tsc --noEmit`)
4. Unit + property tests (`vitest run`)
5. Build (`pnpm -r build`)
6. E2E (`playwright test`)
7. Docker image build
8. (опционально) Loadtest smoke

---

## 15. Структура проекта (monorepo)

```
├── apps/
│   ├── backend/
│   │   ├── src/
│   │   │   ├── server.ts                # Express + middlewares
│   │   │   ├── store/                   # Store, Snapshot, IdempotencyCache
│   │   │   ├── routes/                  # items, selected, actions, events, health, metrics
│   │   │   ├── middleware/              # idempotency, ratelimit, logging
│   │   │   └── sse/                     # broadcaster, eventLog
│   │   ├── tests/
│   │   └── package.json
│   └── frontend/
│       ├── src/
│       │   ├── api/                     # BatchQueue, ResilientSender, SSEClient
│       │   ├── components/
│       │   │   ├── LeftPanel/
│       │   │   ├── RightPanel/
│       │   │   ├── VirtualList/         # обёртка над useVirtualizer + DnD
│       │   │   ├── QueueIndicator/
│       │   │   ├── DevPanel/
│       │   │   └── ErrorBoundary/
│       │   ├── hooks/                   # useItems, useSelected, useSSE, useUndoRedo
│       │   ├── store/                   # zustand: ui-state, undo/redo
│       │   ├── a11y/                    # live-region, keyboard handlers
│       │   └── main.tsx
│       ├── tests/                       # e2e
│       └── package.json
├── packages/
│   ├── contracts/                       # zod schemas + TS types + openapi generation
│   │   ├── src/
│   │   │   ├── items.ts
│   │   │   ├── selected.ts
│   │   │   ├── actions.ts
│   │   │   ├── events.ts
│   │   │   └── index.ts
│   │   └── package.json
│   └── shared/                          # fractional-indexing utils, prefix-ranges
├── tools/
│   ├── loadtest/                        # k6 scripts
│   └── snapshot-inspector/              # CLI для просмотра snapshot.json
├── docker-compose.yml
├── Dockerfile
├── .github/workflows/ci.yml
├── pnpm-workspace.yaml
└── README.md
```

---

## 16. Деплой

### 16.1 Контейнеризация

Multi-stage Dockerfile:

```dockerfile
FROM node:20-alpine AS builder
WORKDIR /app
COPY pnpm-lock.yaml package.json pnpm-workspace.yaml ./
COPY apps apps
COPY packages packages
RUN corepack enable && pnpm install --frozen-lockfile
RUN pnpm -r build

FROM node:20-alpine AS runtime
WORKDIR /app
COPY --from=builder /app/apps/backend/dist ./dist
COPY --from=builder /app/apps/backend/package.json ./
COPY --from=builder /app/apps/frontend/dist ./public
COPY --from=builder /app/node_modules ./node_modules
VOLUME ["/app/data"]
EXPOSE 3000
HEALTHCHECK --interval=10s --timeout=3s --retries=3 CMD wget -qO- http://localhost:3000/api/v1/health/liveness || exit 1
CMD ["node", "dist/server.js"]
```

### 16.2 Хостинг

**Выбор: Fly.io** (не Railway/Render бесплатных tier'ов).

Обоснование: Render/Railway free засыпают через 15 минут idle, теряя in-memory state. Fly.io free machine с persistent volume:

- Always-on (machine не засыпает при auto_stop_machines=false).
- Persistent volume `/app/data` для snapshot.json.
- 256 МБ RAM достаточно для нашего baseline.

`fly.toml`:

```toml
app = "items-manager"
[mounts]
  source = "items_data"
  destination = "/app/data"
[[services]]
  internal_port = 3000
  protocol = "tcp"
  auto_stop_machines = false
  auto_start_machines = true
  min_machines_running = 1
```

### 16.3 CI/CD

GitHub Actions:

- На push в main → build → test → `flyctl deploy`.
- Smoke-test после деплоя: `curl /api/v1/health/readiness` + один e2e сценарий.

---

## 17. Observability

### 17.1 Логирование

`pino` JSON logs:

```json
{"level":30,"time":1715600000000,"requestId":"abc","msg":"select","ids":[42],"duration":3,"version":18}
```

В production — `pino-pretty` отключен.

### 17.2 Метрики (/metrics, Prometheus)

```
http_request_duration_seconds{route,method,status}
http_requests_total{route,method,status}
queue_size{queue}
sse_clients_connected
snapshot_lag_seconds
idempotency_cache_size
selected_total
items_extra_total
```

### 17.3 Healthchecks

- `/api/v1/health/liveness` — 200 если процесс жив.
- `/api/v1/health/readiness` — 200 если snapshot загружен и приложение готово.

### 17.4 Tracing (опционально)

OpenTelemetry stub с экспортом в stdout. В production может подключаться к Jaeger/Tempo.

---

## 18. Security

- `helmet` — стандартные security headers.
- `express-rate-limit` — 100 req/min per IP на mutations, 1000 req/min на reads.
- `cors` — whitelist origins (production: точечный список).
- `express.json({ limit: '256kb', strict: true })` — защита от больших payloads.
- Валидация всех bodies через `zod` (отказ при первой ошибке).
- Никаких eval/Function/dynamic require.
- `X-Content-Type-Options: nosniff`, `X-Frame-Options: DENY`.

---

## 19. Roadmap реализации (порядок задач)

1. Скелет monorepo (pnpm workspaces, TS configs, eslint, prettier).
2. `packages/contracts` — zod schemas, типы.
3. `packages/shared` — fractional indexing, prefix ranges.
4. `apps/backend`:
   - Store (bitmap + BTree).
   - Snapshot.
   - Endpoints: state, items, selected.
   - Idempotency middleware.
   - actions/batch + items/batch.
   - SSE.
   - /metrics, /health.
5. `apps/frontend`:
   - Vite-скелет, routing, TanStack Query setup.
   - `BatchQueue`, `ResilientSender`, `SSEClient`.
   - VirtualList компонент (без DnD).
   - LeftPanel: fetch, фильтр, infinite scroll, добавление.
   - RightPanel: fetch, фильтр, infinite scroll.
   - DnD внутри RightPanel (DragOverlay + SortableContext без strategy).
   - DnD между панелями.
   - Multi-select (Shift, Cmd, rubber-band).
   - Undo/Redo.
   - QueueIndicator + DevPanel.
   - A11y: keyboard sensor, live regions, focus management.
6. Testing:
   - Unit на backend.
   - Property-tests на ranking + BatchQueue.
   - E2E на ключевые сценарии.
   - k6 loadtest.
7. Docker + CI + Fly.io деплой.
8. README + демо-видео.

Оценка трудоёмкости: 5–7 дней для опытного разработчика при полной занятости.

---

## 20. Сравнение v1 vs v2

| Аспект | v1 | v2 | Эффект |
|---|---|---|---|
| Pagination | page/offset | cursor (id или rank) | Нет drift при одновременных мутациях |
| Порядок выбранных | `number[]` + `PUT /selected/order` (full array) | Fractional indexing + `POST /selected/:id/move` | O(log n) вместо O(n), payload 30 байт вместо ~10 МБ |
| Пул 1..1M | `Set<number>` (~50 МБ) | `Uint8Array` bitmap (125 КБ) | 400x экономия памяти |
| Дедупликация | Клиент `Map<key, Promise>` | Клиент + сервер `Idempotency-Key` с кешем 24h | Гарантия неповторяемости через retry/network partition |
| Батчинг | Жёсткое окно (UX-задержка до 10 s) | Leading-edge coalescing | Первый запрос мгновенный, остальные батчатся |
| Persistence | Только runtime | `fs` snapshot с atomic rename (debounced 5 s) | Переживает рестарт и idle-sleep |
| Multi-tab/multi-user sync | Отсутствует | SSE `/events` с reconnect и last-event-id | Real-time коллаборация |
| Failed optimistic | Auto-rollback (тихий) | Tombstone state с retry | Честный UX, нет «исчезновений» |
| Race optimistic + prefetch | Не учтено | `pendingSelections` Set + фильтрация query results | Нет двойного отображения |
| API контракты | Shared TS types | `zod` + автогенерация OpenAPI 3.1 | Runtime-валидация + единственный источник истины |
| DnD + virtualization | Упомянуто, нюансы не описаны | Детально: `DragOverlay` + `items={allIds}` + без `strategy` + collision tweak | Работающая комбинация без скрытых багов |
| Cross-panel DnD | Только клик-перенос | DnD между панелями | Естественный UX |
| Multi-select | Shift+Click упомянут | Shift-range + Cmd-toggle + rubber-band + bulk move | UX уровня файлового менеджера |
| Filter семантика | «по ID» (не определена) | Prefix-match с диапазонами + явное обоснование | Предсказуемо и быстро (O(20)) |
| A11y | Не упомянуто | Keyboard DnD, ARIA live, reduced motion, focus-visible | WCAG AA |
| Persistence очереди | Только в памяти | IndexedDB + Background Sync | Переживает закрытие вкладки |
| ETag / optimistic concurrency | Не упомянуто | `If-Match` + 412 на конфликте | Корректность при параллельных move |
| Memory расчёт | Ошибочный (8 МБ) | Реалистичный (150 КБ baseline, 10 МБ на 100k selected) | Соответствие реальности |
| Hosting | Railway/Render (засыпают) | Fly.io always-on + persistent volume | State выживает |
| Тестирование | Не специфицировано | Unit + property-based + integration + E2E + loadtest + CI thresholds | Доказуемая корректность |
| Performance budget | Отсутствует | Таблица p50/p95/budget + k6 валидация | SLA |
| Observability | Отсутствует | pino + /metrics + healthchecks | Production-ready |
| Security | Не упомянуто | helmet + rate-limit + cors + zod-валидация + размер payloads | Защита от базовых атак |
| Error UX | Auto-rollback | Tombstone + retry + IndexedDB queue + ErrorBoundary | Robust |
| Документация API | — | OpenAPI 3.1 + Scalar/Swagger UI | Discoverable |
| DevX | Базовый | DevPanel, structured logs, snapshot-inspector CLI | Дебажится за минуты, не часы |

---

## 21. Детальный план реализации по фазам

Ниже — пошаговый план с разбивкой по фазам, конкретными задачами, зависимостями и чеклистом приёмки. Оценка: **5–7 дней** при полной занятости.

---

### Фаза 0 — Скелет и инфраструктура (½ дня)

**Цель:** рабочее monorepo, общие инструменты, CI-пайплайн.

| # | Задача | Зависимости | Готово |
|---|--------|------------|--------|
| 0.1 | Инициализировать pnpm workspaces: `apps/backend`, `apps/frontend`, `packages/contracts`, `packages/shared`, `tools/loadtest` | — | [ ] |
| 0.2 | Настроить корневой `tsconfig.json` + project references для каждого пакета | 0.1 | [ ] |
| 0.3 | ESLint (flat config) + Prettier + `.editorconfig` — единые правила | 0.1 | [ ] |
| 0.4 | `docker-compose.yml`: backend (:3001) + frontend (:5173) с hot-reload | 0.1 | [ ] |
| 0.5 | GitHub Actions CI: lint → build → test на каждый push | 0.1 | [ ] |
| 0.6 | `.env.example` с комментариями: `PORT`, `SNAPSHOT_PATH`, `CORS_ORIGIN`, `LOG_LEVEL` | 0.1 | [ ] |

**Критерий приёмки:** `docker compose up --build` поднимает оба сервиса; CI зелёный на пустом проекте.

---

### Фаза 1 — Shared-пакеты: контракты и утилиты (½ дня)

**Цель:** единый источник истины для типов, валидации и алгоритмов между BE и FE.

| # | Задача | Зависимости | Готово |
|---|--------|------------|--------|
| 1.1 | `packages/contracts`: zod-схемы для `Item`, `SelectedItem`, запросов и ответов каждого эндпоинта | 0.2 | [ ] |
| 1.2 | Автогенерация TS-типов из zod (`z.infer<>`) + реэкспорт из `index.ts` | 1.1 | [ ] |
| 1.3 | Автогенерация `openapi.yaml` через `@asteasolutions/zod-to-openapi` + npm script `pnpm gen:openapi` | 1.1 | [ ] |
| 1.4 | `packages/shared`: функция `generateKeyBetween` (обёртка `fractional-indexing`) + тесты | 0.2 | [ ] |
| 1.5 | `packages/shared`: `expandPrefixFilter(prefix: string): Array<[min, max]>` — разворачивает prefix в диапазоны чисел | 1.4 | [ ] |
| 1.6 | `packages/shared`: `bitmapSet/Get/Clear/Count` — утилиты для Uint8Array bitmap | 1.4 | [ ] |
| 1.7 | Unit-тесты на `expandPrefixFilter` (граничные случаи: "0", "999999", "1000001") | 1.5 | [ ] |

**Критерий приёмки:** `pnpm --filter contracts build` без ошибок; тесты зелёные; `openapi.yaml` генерируется.

---

### Фаза 2 — Backend: store и эндпоинты (1.5 дня)

**Цель:** полностью рабочий API, проверяемый через curl/Postman.

#### 2.1 In-memory Store

| # | Задача | Зависимости | Готово |
|---|--------|------------|--------|
| 2.1.1 | `Store` класс: `universeRemoved: Uint8Array(125_000)`, `extra: BTree<number, true>`, `selectedByRank: BTree<string, number>`, `rankById: Map<number, string>`, `version: number` | 1.6 | [ ] |
| 2.1.2 | `Store.iterateAvailable(afterId, limit, filter?)` — cursor по bitmap + extra, пропуская selected, с prefix-фильтром | 2.1.1 + 1.5 | [ ] |
| 2.1.3 | `Store.iterateSelected(afterRank, limit, filter?)` — cursor по BTree rank | 2.1.1 | [ ] |
| 2.1.4 | `Store.select(id, afterId?)` / `Store.unselect(id)` — добавить/убрать из selected + BTree | 2.1.1 + 1.4 | [ ] |
| 2.1.5 | `Store.move(id, beforeId?, afterId?)` — обновить rank через fractional-indexing | 2.1.4 | [ ] |
| 2.1.6 | `Store.addItems(ids[])` — добавить в extra пула; игнорировать уже существующие | 2.1.1 | [ ] |
| 2.1.7 | Unit-тесты Store: select/unselect/move/iterate/paginate | 2.1.1–2.1.6 | [ ] |

#### 2.2 Snapshot

| # | Задача | Зависимости | Готово |
|---|--------|------------|--------|
| 2.2.1 | `serializeStore()` / `deserializeStore()` — JSON-сериализация всех полей | 2.1.1 | [ ] |
| 2.2.2 | `saveSnapshot()` — debounced 5s, atomic `write tmp + rename` | 2.2.1 | [ ] |
| 2.2.3 | `loadSnapshot()` — при старте читает `./data/snapshot.json`; при ошибке — пустое состояние | 2.2.1 | [ ] |
| 2.2.4 | `SIGTERM` handler: `await flushSnapshot(); process.exit(0)` | 2.2.2 | [ ] |

#### 2.3 Express middleware

| # | Задача | Зависимости | Готово |
|---|--------|------------|--------|
| 2.3.1 | `idempotencyMiddleware` — `Map<key, CachedResponse>`, TTL 24h, GC раз в час | 1.1 | [ ] |
| 2.3.2 | `etagMiddleware` — устанавливает `ETag: "<version>"` на все ответы, проверяет `If-Match` | 2.1.1 | [ ] |
| 2.3.3 | `validationMiddleware(schema)` — zod-обёртка, возвращает 400 со стандартным `{ error: { code, message, details } }` | 1.1 | [ ] |
| 2.3.4 | `requestId` + `pino` logger middleware — каждый запрос логируется с `requestId`, `method`, `url`, `statusCode`, `latencyMs` | — | [ ] |
| 2.3.5 | `helmet` + `cors` + `express-rate-limit` (100/min mutations, 1000/min reads) | — | [ ] |

#### 2.4 Роуты

| # | Задача | Зависимости | Готово |
|---|--------|------------|--------|
| 2.4.1 | `GET /api/v1/state` — `{ totalItems, totalSelected, version, serverTime }` | 2.1.1 | [ ] |
| 2.4.2 | `GET /api/v1/items` — query params: `cursor?, limit=20, filter?` → `{ items, nextCursor, hasMore, version }` | 2.1.2 | [ ] |
| 2.4.3 | `GET /api/v1/selected` — query params: `cursor?, limit=20, filter?` → `{ items, nextCursor, hasMore, version }` | 2.1.3 | [ ] |
| 2.4.4 | `POST /api/v1/items/batch` — `{ ids[] }` → `{ added, rejected, duplicates, version }` + idempotency | 2.1.6 + 2.3.1 | [ ] |
| 2.4.5 | `POST /api/v1/actions/batch` — `{ actions: [{op, id, afterId?}] }` → `{ results[], version }` + idempotency | 2.1.4–2.1.5 + 2.3.1 | [ ] |
| 2.4.6 | `POST /api/v1/selected/:id/move` — `{ beforeId?, afterId? }` + `If-Match` → `{ id, newRank, version }` | 2.1.5 + 2.3.2 | [ ] |
| 2.4.7 | `GET /api/v1/events` — SSE: `hello`, `items-added`, `selected-changed`, `selected-reordered`, `snapshot-stale`, `heartbeat` (15s) | 2.1.1 | [ ] |
| 2.4.8 | `GET /api/v1/health/liveness` + `GET /api/v1/health/readiness` | 2.2.3 | [ ] |
| 2.4.9 | `GET /api/v1/metrics` — Prometheus text format: rps, p95, queue sizes, snapshot age | 2.3.4 | [ ] |
| 2.4.10 | `GET /api/v1/openapi.json` — отдаёт сгенерированный `openapi.yaml` | 1.3 | [ ] |

**Критерий приёмки:** все эндпоинты проходят ручное тестирование; unit-тесты Store зелёные; `curl /api/v1/items?limit=20` возвращает 20 элементов с `nextCursor`.

---

### Фаза 3 — Frontend: инфраструктура (½ дня)

**Цель:** базовый FE-скелет с очередью, SSE и query-клиентом.

| # | Задача | Зависимости | Готово |
|---|--------|------------|--------|
| 3.1 | Vite-проект: React 18 + TypeScript + Tailwind (или CSS modules) | 0.2 | [ ] |
| 3.2 | TanStack Query `QueryClient` setup с `defaultOptions`: retry 3, staleTime 1s | 3.1 | [ ] |
| 3.3 | `lib/queue.ts` — `BatchQueue<T>`: leading-edge, dedup по `dedupeKey`, maxBatchSize 500 | 3.1 | [ ] |
| 3.4 | `lib/resilient.ts` — `sendWithRetry`: exponential backoff, jitter, 5 попыток | 3.3 | [ ] |
| 3.5 | `lib/sse.ts` — `SSEClient`: `EventSource` + reconnect, `Last-Event-ID`, `applyPatch` dispatcher | 3.1 | [ ] |
| 3.6 | `lib/idb.ts` — IndexedDB-персистенция `pendingOps` через `idb` | 3.1 | [ ] |
| 3.7 | `stores/items.ts` — Zustand стор: `pendingOps`, `pendingSelections`, `pendingUnselections`, `undoStack`, `redoStack` | 3.1 | [ ] |
| 3.8 | Unit-тесты `BatchQueue`: leading edge, dedup, maxBatch, retry | 3.3–3.4 | [ ] |

**Критерий приёмки:** unit-тесты BatchQueue зелёные; `SSEClient` подключается и получает heartbeat от бэкенда.

---

### Фаза 4 — Frontend: левая панель (½ дня)

**Цель:** левая панель с виртуализацией, фильтрацией, infinite scroll и добавлением элементов.

| # | Задача | Зависимости | Готово |
|---|--------|------------|--------|
| 4.1 | `useItems` hook: TanStack Query infinite query, `GET /items?cursor&filter` | 3.2 | [ ] |
| 4.2 | `VirtualList` компонент: `@tanstack/react-virtual` + `IntersectionObserver` sentinel | 3.1 | [ ] |
| 4.3 | `LeftPanel`: фильтр-инпут (debounce 300ms), `VirtualList`, счётчик результатов | 4.1 + 4.2 | [ ] |
| 4.4 | `AddItemForm`: инпут ID + валидация (`Number.isSafeInteger`, диапазон, уникальность) + `AddQueue.enqueue` | 3.3 + 4.3 | [ ] |
| 4.5 | Клик на элемент → `MutateQueue.enqueue({ op: 'select', id })` + optimistic: `pendingSelections.add(id)` | 3.7 + 4.3 | [ ] |
| 4.6 | Фильтрация query-результатов через `pendingSelections` (убирать оптимистично перенесённые) | 4.5 | [ ] |
| 4.7 | SSE `items-added` патч → `queryClient.invalidateQueries(['items'])` | 3.5 | [ ] |
| 4.8 | SSE `selected-changed` патч → `queryClient.invalidateQueries(['items'])` | 3.5 | [ ] |

**Критерий приёмки:** левая панель показывает 1M элементов с виртуализацией; фильтр работает; добавление нового ID появляется в списке; клик переносит элемент оптимистично.

---

### Фаза 5 — Frontend: правая панель без DnD (½ дня)

**Цель:** правая панель с виртуализацией, серверной фильтрацией, infinite scroll и отображением выбранных.

| # | Задача | Зависимости | Готово |
|---|--------|------------|--------|
| 5.1 | `useSelected` hook: TanStack Query infinite query, `GET /selected?cursor&filter` | 3.2 | [ ] |
| 5.2 | `RightPanel`: фильтр-инпут (только UI, сброс при reload), `VirtualList` без DnD | 5.1 + 4.2 | [ ] |
| 5.3 | Клик на элемент → `MutateQueue.enqueue({ op: 'unselect', id })` + optimistic | 3.7 + 5.2 | [ ] |
| 5.4 | Фильтрация query-результатов через `pendingUnselections` | 5.3 | [ ] |
| 5.5 | SSE `selected-changed` патч → `queryClient.setQueryData` (применить дельту, не инвалидировать) | 3.5 + 5.1 | [ ] |
| 5.6 | `QueueStatus` компонент: `Queue: N pending · M processed · K failed | SSE: connected | v{version}` | 3.7 + 3.5 | [ ] |

**Критерий приёмки:** правая панель показывает выбранные; unselect работает; SSE синхронизирует между двумя вкладками.

---

### Фаза 6 — Frontend: Drag & Drop (1 день)

**Цель:** DnD внутри правой панели + DnD между панелями. Самая сложная фаза.

| # | Задача | Зависимости | Готово |
|---|--------|------------|--------|
| 6.1 | Обернуть обе панели в один `DndContext` с `onDragStart`, `onDragEnd`, `onDragCancel` | 5.2 | [ ] |
| 6.2 | `SortableContext items={allSelectedIds}` (полный массив, без strategy) в правой панели | 6.1 | [ ] |
| 6.3 | `DragOverlay` компонент — `RowGhost` рендерится в портале, активный row: `opacity: 0` | 6.2 | [ ] |
| 6.4 | `useSortable` в `VirtualRow` правой панели — подключить к DnD | 6.2 | [ ] |
| 6.5 | `onDragEnd` логика: определить `from`/`to` панель → `select` / `unselect` / `move` | 6.1 | [ ] |
| 6.6 | `MutateQueue.enqueue({ op: 'move', id, afterId })` + optimistic rank update в Zustand | 6.5 + 3.7 | [ ] |
| 6.7 | Auto-scroll при drag к краям: `autoScroll + onDragMove → rowVirtualizer.scrollBy` | 6.1 | [ ] |
| 6.8 | DnD из левой панели в правую (select через drag) | 6.5 | [ ] |
| 6.9 | DnD из правой в левую (unselect через drag) | 6.5 | [ ] |
| 6.10 | `KeyboardSensor` для A11y DnD: `Space` pickup → `↑/↓` move → `Enter` drop → `Esc` cancel | 6.1 | [ ] |
| 6.11 | ARIA live region: объявлять каждый DnD-move для screen reader | 6.10 | [ ] |
| 6.12 | E2E тест: Playwright — drag element from left to right, verify order | 6.1–6.9 | [ ] |

**Критерий приёмки:** DnD внутри правой панели переставляет элементы и сохраняет порядок при F5; DnD между панелями работает; клавиатурный DnD работает; Playwright тест зелёный.

---

### Фаза 7 — Frontend: Multi-select и Undo/Redo (½ дня)

**Цель:** UX уровня файлового менеджера.

| # | Задача | Зависимости | Готово |
|---|--------|------------|--------|
| 7.1 | Click-select одного элемента + toggle | 4.5 | [ ] |
| 7.2 | `Shift+Click` — выбрать диапазон от `lastClickedIndex` до текущего | 7.1 | [ ] |
| 7.3 | `Ctrl/Cmd+Click` — toggle без сброса остальных | 7.1 | [ ] |
| 7.4 | `Ctrl/Cmd+A` — выбрать все видимые в текущем окне | 7.1 | [ ] |
| 7.5 | Rubber-band selection (drag по пустой области панели) | 7.1 | [ ] |
| 7.6 | Bulk-перенос: drag любого из multi-selection переносит всю группу | 6.5 + 7.1 | [ ] |
| 7.7 | `Undo/Redo` стек в Zustand: `past[]/present/future[]`, макс 20 шагов | 3.7 | [ ] |
| 7.8 | `Ctrl/Cmd+Z` / `Ctrl/Cmd+Y` — обработчики на `document.addEventListener` | 7.7 | [ ] |
| 7.9 | SSE-патчи от других вкладок НЕ попадают в undo-стек | 7.7 + 3.5 | [ ] |

**Критерий приёмки:** Shift+Click выделяет диапазон; Ctrl+Z отменяет последнее действие; bulk DnD работает.

---

### Фаза 8 — Error Handling и Tombstone (½ дня)

**Цель:** честный UX при ошибках сети и сервера.

| # | Задача | Зависимости | Готово |
|---|--------|------------|--------|
| 8.1 | `OptimisticOp` тип: `{ id, type, payload, status, error?, retries }` в Zustand | 3.7 | [ ] |
| 8.2 | При успехе запроса: `status = 'confirmed'` → убрать из `pendingOps` через 1s | 8.1 | [ ] |
| 8.3 | При ошибке (non-retryable): `status = 'failed'` → показать элемент с красной обводкой + кнопка Retry/Discard | 8.1 | [ ] |
| 8.4 | `ResilientSender` retry (5 попыток exp backoff): при исчерпании → `status = 'failed'` | 3.4 + 8.1 | [ ] |
| 8.5 | IndexedDB persistence `pendingOps` — при reload восстановить и отправить | 3.6 + 8.1 | [ ] |
| 8.6 | `ErrorBoundary` обёртка для каждой панели — падение одной не сносит другую | 3.1 | [ ] |
| 8.7 | `Tombstone` UI: полупрозрачный pending, красный failed, анимация `pending` (spinner) с `prefers-reduced-motion` | 8.3 | [ ] |

**Критерий приёмки:** при отключённом бэкенде UI показывает pending-состояние; при восстановлении — повторяет операции; failed-элементы видны с Retry-кнопкой.

---

### Фаза 9 — Тестирование (½ дня)

**Цель:** доказуемая корректность ключевых алгоритмов и user-flow.

| # | Задача | Зависимости | Готово |
|---|--------|------------|--------|
| 9.1 | Unit: `Store.iterateAvailable` — граничные случаи cursor pagination | Фаза 2 | [ ] |
| 9.2 | Unit: `expandPrefixFilter` — prefix "1", "99", "1000001", "" | Фаза 1 | [ ] |
| 9.3 | Unit: `BatchQueue` — leading-edge, dedup, maxBatch, retry | Фаза 3 | [ ] |
| 9.4 | Property-based (`fast-check`): fractional ranking сохраняет total order при 100 случайных move | Фаза 1 | [ ] |
| 9.5 | Property-based: `BatchQueue` dedup — дублирующиеся enqueue не удваивают запросы | Фаза 3 | [ ] |
| 9.6 | Integration: `POST /actions/batch` с одновременным select+move → корректный результат | Фаза 2 | [ ] |
| 9.7 | Integration: idempotency — повторный запрос с тем же ключом → тот же ответ, version не инкрементится | Фаза 2 | [ ] |
| 9.8 | E2E (Playwright): select element → F5 → element visible in right panel | Фаза 5 | [ ] |
| 9.9 | E2E (Playwright): DnD reorder → F5 → порядок сохранён | Фаза 6 | [ ] |
| 9.10 | E2E (Playwright): открыть две вкладки → select в одной → элемент появляется в другой за < 2s | Фаза 5 + SSE | [ ] |
| 9.11 | k6 loadtest: `GET /items` 50 RPS — p95 < 15ms | Фаза 2 | [ ] |
| 9.12 | k6 loadtest: concurrent 10 пользователей select/move — нет потери данных | Фаза 2 | [ ] |

**Критерий приёмки:** `pnpm test` зелёный; k6 укладывается в performance budget.

---

### Фаза 10 — Деплой и финальная полировка (½ дня)

**Цель:** живая ссылка и документация.

| # | Задача | Зависимости | Готово |
|---|--------|------------|--------|
| 10.1 | `Dockerfile` (multi-stage): build FE → копировать dist → backend serve static + API | Фаза 2, 3–8 | [ ] |
| 10.2 | `fly.toml` с persistent volume для `./data/snapshot.json` | 10.1 | [ ] |
| 10.3 | `fly deploy` → получить URL | 10.2 | [ ] |
| 10.4 | Smoke-тест на production: открыть 2 вкладки, проверить SSE, DnD, F5 | 10.3 | [ ] |
| 10.5 | `README.md`: Local setup, Tech stack, Architecture diagram (Mermaid), Live demo link | Все | [ ] |
| 10.6 | Swagger UI на `/api/docs` — подключить `openapi.json` | 2.4.10 | [ ] |
| 10.7 | Финальный Lighthouse audit: FCP < 3s, LCP < 4s, A11y > 90 | Все FE | [ ] |

**Критерий приёмки:** приложение доступно по публичному URL; все E2E-тесты проходят на production-URL.

---

### Сводная диаграмма зависимостей

```
Фаза 0 (инфра)
  └─ Фаза 1 (contracts + shared)
       ├─ Фаза 2 (backend)
       │    └─ (тесты 9.1, 9.6, 9.7, 9.11, 9.12)
       └─ Фаза 3 (FE инфра)
            ├─ Фаза 4 (левая панель)
            ├─ Фаза 5 (правая панель без DnD)
            │    └─ Фаза 6 (DnD)
            │         └─ Фаза 7 (multi-select + undo)
            └─ Фаза 8 (error handling)

Фаза 9 (тесты) — параллельно с каждой фазой, финализируется после 6–8
Фаза 10 (деплой) — после всех фаз
```

### Оценка трудоёмкости по фазам

| Фаза | Название | Оценка |
|------|---------|--------|
| 0 | Скелет и инфраструктура | 0.5 дня |
| 1 | Shared-пакеты | 0.5 дня |
| 2 | Backend | 1.5 дня |
| 3 | FE инфраструктура | 0.5 дня |
| 4 | Левая панель | 0.5 дня |
| 5 | Правая панель (без DnD) | 0.5 дня |
| 6 | Drag & Drop | 1.0 день |
| 7 | Multi-select + Undo/Redo | 0.5 дня |
| 8 | Error Handling | 0.5 дня |
| 9 | Тестирование | 0.5 дня |
| 10 | Деплой + полировка | 0.5 дня |
| **Итого** | | **7.0 дней** |

---

**Конец PRD v2.0.**
