# HookRelay delivery architecture

An authenticated application submits an event to a workspace. A `202 Accepted` response confirms that its event, outbox entry and subscription snapshot committed together. The delivery dashboard reads the outcome from SQL after a worker attempts the send.

```mermaid
flowchart LR
    App[Client application] --> API[Event API]
    API -->|Single transaction| SQL[(Events, outbox, targets)]
    SQL --> Dispatch[Outbox dispatcher]
    Dispatch -->|Unique event and endpoint pair| Jobs[(SQL deliveries)]
    Jobs -->|Ready delivery ID| Redis[Redis and BullMQ]
    Redis --> Worker[Delivery worker]
    Jobs -->|SQL-only runtime| Worker
    Worker -->|Signed request| Receiver[Verified demo receiver]
    Receiver -->|Unique endpoint and event pair| Receipts[(Receiver receipts)]
    Worker -->|Lease-guarded outcome| Attempts[(Attempts and next retry)]
    Attempts --> UI[Workspace dashboard]
```

## Data relationships

```mermaid
erDiagram
    WORKSPACES ||--o{ EVENTS : owns
    WORKSPACES ||--o{ ENDPOINTS : registers
    ENDPOINTS ||--o{ SUBSCRIPTIONS : subscribes
    EVENTS ||--|| OUTBOX : enqueues
    EVENTS ||--o{ OUTBOX_TARGETS : snapshots
    ENDPOINTS ||--o{ OUTBOX_TARGETS : receives
    EVENTS ||--o{ DELIVERIES : fans_out
    ENDPOINTS ||--o{ DELIVERIES : receives
    DELIVERIES ||--o{ DELIVERY_ATTEMPTS : records
    ENDPOINTS ||--o{ RECEIVER_RECEIPTS : retains
```

## Acceptance and delivery

1. The API checks workspace access and the API key's scope. It fingerprints the event type and canonical JSON payload. A reused idempotency key returns the original event for equivalent input and a `409` for conflicting input.
2. The acceptance transaction snapshots active, verified subscriptions that match the event. Later subscription changes apply to subsequent events. If the dispatcher stops, the next process can find each unsent outbox entry.
3. The dispatcher expands a snapshot and marks it dispatched in one transaction. A unique event/endpoint constraint prevents duplicate logical deliveries.
4. Before sending, the worker starts an attempt and claims the delivery for 12 seconds with a fresh lease token. A matching token and unexpired lease are required to commit the response.
5. The receiver verifies an HMAC over the timestamp, event ID and exact request bytes. It accepts timestamps within five minutes and records a unique receipt for each endpoint/event pair. The sender seals each signing key with AES-256-GCM, binding it to the workspace and endpoint. The deployment supplies the 32-byte master key.
6. A worker that dies after the receiver commits leaves a recoverable lease. A later worker records the uncertain outcome and retries with the same event ID. This is at-least-once delivery. The receiver's uniqueness constraint prevents repeating its demo side effect.

## Retry and replay policy

| Receiver outcome | Result |
| --- | --- |
| HTTP 2xx | Mark delivered |
| Network error, timeout, HTTP 408, 429 or 5xx | Retry up to five times |
| HTTP 3xx | Record the redirect and end the run |
| Other HTTP 4xx | Mark failed for review |
| Sixth unsuccessful attempt | Mark failed and retain every attempt |

Retry delays start at 500 ms and double through 8 seconds, with up to 20% additive jitter. For HTTP 429, a valid `Retry-After` can increase that delay to at most 30 seconds. The Node transport uses a two-second request timeout. Manual replay opens a new six-attempt run on the same delivery and preserves the original event ID and attempt history.

## Runtime choices and tradeoffs

- **PostgreSQL and BullMQ.** The dedicated Node worker polls SQL for ready deliveries and sends their IDs to Redis. SQL retains attempt numbers, lease ownership and the retry schedule. Losing Redis jobs causes extra polling, while committed work remains recoverable. BullMQ uses one stable ID per delivery, removes terminal jobs immediately and removes previously retained terminal IDs before enqueueing a retry. Redis only carries delivery IDs.
- **Local SQL worker.** SQLite can run the full workflow for a single-machine demo. The Node API polls SQL directly by default. When using the separate worker, configure the API with the same `DATABASE_URL`, `RELAY_MASTER_KEY` and `REDIS_URL` (or `HOOKRELAY_EXTERNAL_WORKER=1` for SQL-only polling).
- **Sites runtime.** D1 stores the same durable records. Successful API requests wake the worker for bounded background processing. Work that outlives that window resumes on a later wake. Continuous unattended dispatch uses the dedicated Node worker.
- **Destination registry.** The sample receiver belongs to the application. In Node it receives actual loopback HTTP POSTs. Sites dispatches a signed Fetch request directly to the same receiver handler. This keeps the interactive failure modes repeatable and constrains outbound traffic to the approved destination.

## Reproduce the integration checks

The default suite exercises SQLite, a real loopback receiver and embedded PostgreSQL through PGlite. To also run the Redis/BullMQ test, point it at a test Redis instance.

```sh
HOOKRELAY_TEST_REDIS_URL=redis://127.0.0.1:6382 node --test tests/postgres/relay.test.ts
```

The Redis test creates a uniquely named queue and removes it on exit. It starts with a retained completed job, injects a pre-send database failure, checks that BullMQ releases the failed job ID, then verifies a 503 retry followed by successful delivery. This test passed against a temporary Redis 7.2.15 instance using loopback TCP and PGlite.
