import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { createServer } from "node:http";
import { cpus, arch, platform, release, totalmem, tmpdir } from "node:os";
import { join } from "node:path";
import { performance } from "node:perf_hooks";
import { setTimeout as delay } from "node:timers/promises";
import { handleApi } from "../apps/api/index.ts";
import { handleReceiver, processDue } from "../apps/worker/relay.ts";
import { openLocalDb } from "../packages/db/local.ts";

const settings = {
  warmup: 4,
  healthy: 80,
  recovery: 32,
  producers: 4,
  pollMs: 10,
  workerBatch: 16,
  payloadBytes: 1024,
};
const dir = await mkdtemp(join(tmpdir(), "hookrelay-benchmark-"));
const db = openLocalDb(join(dir, "benchmark.sqlite"));
const env = {
  DB: db,
  RELAY_MASTER_KEY: Buffer.from(
    crypto.getRandomValues(new Uint8Array(32)),
  ).toString("base64"),
};
let baseUrl,
  cookie = "",
  key = "",
  running = false,
  pump;
const server = createServer(async (incoming, outgoing) => {
  try {
    const body = [];
    for await (const part of incoming) body.push(part);
    const req = new Request(baseUrl + incoming.url, {
      method: incoming.method,
      headers: incoming.headers,
      body: body.length ? Buffer.concat(body) : undefined,
    });
    const path = new URL(req.url).pathname;
    const res = path.startsWith("/internal/receivers/")
      ? await handleReceiver(req, db, env, path.split("/").at(-1))
      : await handleApi(req, env);
    outgoing.writeHead(res.status, Object.fromEntries(res.headers));
    outgoing.end(Buffer.from(await res.arrayBuffer()));
  } catch {
    outgoing.writeHead(500);
    outgoing.end("Benchmark HTTP adapter failed");
  }
});
async function request(path, method = "GET", data, headers = {}) {
  const res = await fetch(baseUrl + path, {
    method,
    headers: { "Content-Type": "application/json", Cookie: cookie, ...headers },
    body: data === undefined ? undefined : JSON.stringify(data),
  });
  const value = await res.json();
  if (!res.ok)
    throw Error(
      method + " " + path + " returned " + res.status + " " + value.error?.code,
    );
  if (res.headers.has("set-cookie"))
    cookie = res.headers.get("set-cookie").split(";")[0];
  return value;
}
function payload(sequence) {
  const data = {
    order_id: String(sequence).padStart(6, "0"),
    currency: "USD",
    total: 74.5,
    padding: "",
  };
  data.padding = "x".repeat(
    settings.payloadBytes - Buffer.byteLength(JSON.stringify(data)),
  );
  return data;
}
async function produce(count, offset) {
  const times = [];
  let next = 0;
  async function producer() {
    while (next < count) {
      const index = offset + next++;
      const data = { type: "order.created", payload: payload(index) };
      const started = performance.now();
      const value = await request("/v1/events", "POST", data, {
        Authorization: "Bearer " + key,
        "Idempotency-Key": "benchmark-" + index,
      });
      times.push(performance.now() - started);
      assert.equal(value.duplicate, false);
    }
  }
  await Promise.all(Array.from({ length: settings.producers }, producer));
  return times;
}
async function waitForStatus(status, minimum) {
  const deadline = performance.now() + 30000;
  while (performance.now() < deadline) {
    const row = await db
      .prepare("SELECT count(*) AS n FROM deliveries WHERE status=?")
      .bind(status)
      .first();
    if (row.n >= minimum) return;
    await delay(5);
  }
  throw Error(
    "Timed out waiting for " + minimum + " " + status + " deliveries.",
  );
}
function quantiles(values) {
  assert.ok(values.length);
  const ordered = [...values].sort((a, b) => a - b);
  const percentile = (p) =>
    Number(ordered[Math.ceil(p * ordered.length) - 1].toFixed(2));
  return { n: values.length, p50Ms: percentile(0.5), p95Ms: percentile(0.95) };
}
try {
  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });
  baseUrl = "http://127.0.0.1:" + server.address().port;
  env.RELAY_LOCAL_RECEIVER_ORIGIN = baseUrl;
  await request("/api/signup", "POST", {
    name: "Benchmark",
    workspaceName: "Benchmark",
    email: "bench@example.test",
    password: crypto.randomUUID(),
  });
  key = (
    await request("/api/api-keys", "POST", {
      name: "Load generator",
      scope: "events:write",
    })
  ).secret;
  const { endpoint } = await request("/api/endpoints", "POST", {
    name: "Measured receiver",
    subscriptions: ["order.created"],
  });
  await request("/api/endpoints/" + endpoint.id + "/verify", "POST", {});
  running = true;
  pump = (async () => {
    while (running) {
      await processDue(db, env, { limit: settings.workerBatch });
      await delay(settings.pollMs);
    }
  })();
  await produce(settings.warmup, 0);
  await waitForStatus("delivered", settings.warmup);
  const healthy = await produce(settings.healthy, settings.warmup);
  await waitForStatus("delivered", settings.warmup + settings.healthy);
  await request("/api/endpoints/" + endpoint.id, "PATCH", { mode: "failure" });
  const recovery = await produce(
    settings.recovery,
    settings.warmup + settings.healthy,
  );
  await waitForStatus("retrying", settings.recovery);
  await request("/api/endpoints/" + endpoint.id, "PATCH", { mode: "success" });
  await waitForStatus(
    "delivered",
    settings.warmup + settings.healthy + settings.recovery,
  );
  const { results } = await db
    .prepare(
      `SELECT e.idempotency_key AS key,e.created_at AS accepted,d.updated_at AS delivered,
    a.attempt_no AS attempt,a.created_at AS started,a.finished_at AS finished,a.status_code AS code
    FROM events e JOIN deliveries d ON d.event_id=e.id JOIN delivery_attempts a ON a.delivery_id=d.id ORDER BY a.attempt_no`,
    )
    .all();
  const queue = [],
    delivery = [],
    endToEnd = [],
    retryRecovery = [],
    startedFailures = new Map();
  for (const row of results) {
    const ix = Number(row.key.split("-").at(-1));
    if (ix < settings.warmup) continue;
    const start = Date.parse(row.started),
      end = Date.parse(row.finished),
      accept = Date.parse(row.accepted);
    if (row.attempt === 1) queue.push(start - accept);
    if (ix < settings.warmup + settings.healthy) {
      assert.equal(row.code, 200);
      delivery.push(end - start);
      endToEnd.push(Date.parse(row.delivered) - accept);
    } else if (row.attempt === 1) {
      assert.equal(row.code, 503);
      startedFailures.set(row.key, end);
    } else if (row.code === 200) {
      retryRecovery.push(end - startedFailures.get(row.key));
    }
  }
  assert.equal(queue.length, settings.healthy + settings.recovery);
  assert.equal(delivery.length, settings.healthy);
  assert.equal(retryRecovery.length, settings.recovery);
  const sqlite = await db.prepare("SELECT sqlite_version() AS version").first();
  const receipts = await db
    .prepare("SELECT count(*) AS n FROM receiver_receipts")
    .first();
  assert.equal(
    receipts.n,
    settings.warmup + settings.healthy + settings.recovery,
  );
  console.log(
    JSON.stringify(
      {
        environment: {
          node: process.version,
          platform: platform(),
          release: release(),
          arch: arch(),
          cpu: cpus()[0].model,
          logicalCpus: cpus().length,
          memoryGiB: Math.round(totalmem() / 2 ** 30),
          sqlite: sqlite.version,
        },
        settings,
        rows: {
          events: receipts.n,
          deliveries: receipts.n,
          attempts: results.length,
          receipts: receipts.n,
        },
        results: {
          acceptance: quantiles([...healthy, ...recovery]),
          queue: quantiles(queue),
          healthyAttempt: quantiles(delivery),
          healthyEndToEnd: quantiles(endToEnd),
          retryRecovery: quantiles(retryRecovery),
        },
      },
      null,
      2,
    ),
  );
} finally {
  running = false;
  try {
    await pump;
  } finally {
    if (server.listening) await new Promise((resolve) => server.close(resolve));
    db.close();
    await rm(dir, { recursive: true, force: true });
  }
}
