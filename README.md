# HookRelay

HookRelay is a webhook delivery console. Submit an event, switch a receiver between healthy and failing responses, and inspect every attempt. The same event ID follows a delivery through retries and replay. The demo opens an isolated **Relay Studio** workspace with three approved receivers and sample activity.

## Try a delivery

1. Open **Endpoints**, choose **Commerce API**, and change its response to **503**.
2. On **Overview**, select **Send event**, use `order.created`, enter a JSON object, and choose an idempotency key. Select **View event** to see the attempts.
3. Switch Commerce API back to **200**. The next scheduled attempt can now succeed. The attempt history shows both outcomes.
4. To try manual recovery, submit a new event with a fresh key while the receiver returns **400**. Switch back to **200**, open **Failed deliveries**, and replay the delivery.
5. Submit the same event type and payload with its original key. The API returns the original event. A changed payload with that key returns HTTP 409.

The **workspace switcher** offers account creation and sign-in. Create a workspace to start with an empty event history. In **API keys**, issue a scoped credential, copy its value once, and revoke it when finished.

## Local setup

Use Node.js 24.12 or newer and npm.

```sh
npm ci
npm run dev
```

Open [HookRelay locally](http://127.0.0.1:3457). The default server keeps SQLite data and a generated local signing master key in `.data/`. It also runs the dispatcher and sends actual HTTP requests to the application's loopback receiver. Port and database settings are in `.env.example`.

For the built app, run `npm run build` followed by `npm start`. If you explicitly set `NODE_ENV=production`, provide `RELAY_MASTER_KEY` through your secret store.

## PostgreSQL, Redis and a separate worker

The supplied Compose file runs PostgreSQL on loopback port 5442 and Redis on 6382. The Node API and the worker run on the host using the same settings.

1. Copy `.env.example` to `.env` and enable `DATABASE_URL` and `REDIS_URL`.
2. Generate a 32-byte signing master key and store it as `RELAY_MASTER_KEY` in the private environment of both processes. Keep the same key across restarts. To create it locally, run `openssl rand -base64 32`.
3. Start and migrate the database, then launch the built API.

```sh
docker compose up -d --wait
npm run db:migrate
npm run build
npm start
```

4. In a second terminal, run `npm run worker`. With `REDIS_URL` set, the Node server leaves dispatch to the dedicated BullMQ process. It sweeps the SQL outbox and due delivery records even when every browser is closed.

## Hosted demo

The owner-private Sites deployment uses D1 for durable data and a secret runtime binding for encrypted endpoint signing keys. It dispatches to the built-in receiver through a Fetch request/response handler. After an API request the Worker can continue briefly in the background. Long-delayed or interrupted work resumes on the next successful API request. The independent Node worker is the continuously running deployment option.

Both versions restrict destinations to HookRelay's built-in receiver. Receiver settings control HTTP responses and subscriptions. Registration verifies the receiver with a signed challenge before it can receive new events.

## Verification

```sh
npm run typecheck
npm test
npm run build
npm run test:e2e
npm run benchmark
```

The browser suite uses installed Chrome, or bundled Chromium with `PLAYWRIGHT_CHANNEL=chromium` after `npx playwright install chromium`. The PostgreSQL tests use PGlite. Set `HOOKRELAY_TEST_REDIS_URL` to an isolated local Redis instance to run the dedicated queue integration test.

- [API contracts and examples](docs/api.md)
- [Architecture, worker lifecycle and tradeoffs](docs/architecture.md)
- [Measured latency and benchmark workload](docs/benchmark.md)

## Source layout

| Folder | Contains |
| --- | --- |
| `apps/web` | TypeScript and React console, built with Next.js |
| `apps/api` | Workspace sessions, scoped API keys, event intake and diagnostics |
| `apps/worker` | Transactional outbox, leased delivery attempts, signing and receiver verification |
| `packages/db`, `packages/postgres` | Portable SQL schema, SQLite and Drizzle/PostgreSQL adapters |
| `scripts` | Node server, worker runner, benchmark and packaging |
| `tests` | HTTP, recovery, queue and browser tests |
