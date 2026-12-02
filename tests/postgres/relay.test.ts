import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { Queue, Worker } from "bullmq";
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { adaptPostgres } from "../../packages/postgres/index.ts";
import { migratePostgres } from "../../packages/postgres/migrate.ts";
import { handleApi } from "../../apps/api/index.ts";
import { stmt } from "../../packages/db/db.ts";
import {
  createEndpoint,
  verifyEndpoint,
  submitEvent,
  dispatchOutbox,
  changeReceiverMode,
  processDue,
  replayDelivery,
} from "../../apps/worker/relay.ts";
import {
  deliveryJobId,
  openQueueRuntime,
} from "../../scripts/queue-runtime.mjs";

async function fixture(t: TestContext) {
  const pg = new PGlite(),
    db = adaptPostgres(drizzle(pg));
  t.after(() => pg.close());
  await migratePostgres(db);
  const env = { DB: db, RELAY_MASTER_KEY: btoa("test-secret-1234".repeat(2)) };
  const wid = "bench-workspace";
  await stmt(
    db,
    "INSERT INTO workspaces(id,name,created_at) VALUES (?,'Test',?)",
    wid,
    new Date().toISOString(),
  ).run();
  const ep = await createEndpoint(db, env, wid, {
    name: "Store",
    destination: "demo",
    eventTypes: ["*"],
  });
  await verifyEndpoint(db, env, wid, ep.id);
  return { db, env, wid, ep };
}

test("PostgreSQL preserves acceptance, scoped idempotency, attempt history and demo overview", async (t) => {
  const { db, env, wid, ep } = await fixture(t);
  const data = {
    type: "order.created",
    payload: { id: "one" },
    idempotencyKey: "order-one",
  };
  const [a, b] = await Promise.all([
    submitEvent(db, wid, data),
    submitEvent(db, wid, data),
  ]);
  assert.equal(a.event.id, b.event.id);
  assert.notEqual(a.duplicate, b.duplicate);
  await changeReceiverMode(db, wid, ep.id, "bad-request");
  await processDue(db, env);
  const failed = await stmt(
    db,
    "SELECT id,status FROM deliveries WHERE event_id=?",
    a.event.id,
  ).first<{ id: string; status: string }>();
  assert.equal(failed?.status, "failed");
  await changeReceiverMode(db, wid, ep.id, "success");
  await replayDelivery(db, wid, failed!.id);
  await processDue(db, env);
  assert.deepEqual(
    (
      await stmt(
        db,
        "SELECT status_code FROM delivery_attempts WHERE delivery_id=? ORDER BY attempt_no",
        failed!.id,
      ).all()
    ).results,
    [{ status_code: 400 }, { status_code: 200 }],
  );
  const visit = await handleApi(
    new Request("https://relay.test/api/demo", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: "{}",
    }),
    env,
  );
  assert.equal(visit.status, 200);
  const cookie = visit.headers.get("set-cookie")!.split(";")[0];
  const response = await handleApi(
    new Request("https://relay.test/api/overview?hours=24", {
      headers: { Cookie: cookie },
    }),
    env,
  );
  assert.equal(response.status, 200);
  const overview = await response.json();
  assert.equal(overview.series.length, 24);
  assert.ok(overview.totals.delivered > 0 && overview.totals.failed > 0);
});

const redisUrl = process.env.HOOKRELAY_TEST_REDIS_URL;
async function until(check: () => Promise<boolean>, description: string) {
  const end = Date.now() + 10000;
  while (Date.now() < end) {
    if (await check()) return;
    await delay(35);
  }
  assert.fail("Timed out waiting for " + description);
}

test(
  "BullMQ releases failed and completed IDs and recovers a retained job before retrying",
  { skip: !redisUrl },
  async (t) => {
    const { db, env, wid, ep } = await fixture(t);
    await changeReceiverMode(db, wid, ep.id, "failure");
    const { event } = await submitEvent(db, wid, {
      type: "order.created",
      payload: { id: "two" },
    });
    await dispatchOutbox(db);
    const { id } = (await stmt(
      db,
      "SELECT id FROM deliveries WHERE event_id=?",
      event.id,
    ).first<{ id: string }>())!;
    const read = () =>
      stmt(db, "SELECT status,next_at FROM deliveries WHERE id=?", id).first<{
        status: string;
        next_at: string;
      }>();
    const queueName = "hookrelay-test-" + crypto.randomUUID(),
      jobId = deliveryJobId(id);
    const connection = { url: redisUrl!, maxRetriesPerRequest: null };
    const queue = new Queue(queueName, { connection });
    let bridge: ReturnType<typeof openQueueRuntime> | undefined;
    try {
      // Simulate a historical worker retaining its completed Redis job.
      const old = new Worker(queueName, async () => true, { connection });
      try {
        await queue.add(
          "deliver",
          { deliveryId: id },
          { jobId, removeOnComplete: false },
        );
        await until(
          async () => (await queue.getJobState(jobId)) === "completed",
          "retained completed job",
        );
      } finally {
        await old.close();
      }

      // Simulate a transient SQL error before any receiver call. The background
      // job fails, while SQL still says this delivery is due for its first send.
      let fault = true;
      const transientDb = {
        ...db,
        prepare(source: string) {
          if (
            fault &&
            source.includes("lease_token,updated_at FROM deliveries")
          ) {
            fault = false;
            throw new Error("Transient database disconnect");
          }
          return db.prepare(source);
        },
      };
      bridge = openQueueRuntime({
        db: transientDb,
        env,
        redisUrl,
        queueName,
        pollMs: 60000,
      });
      await until(
        async () => !fault && !(await queue.getJob(jobId)),
        "failed job removal",
      );
      assert.equal((await read())?.status, "queued");
      await bridge.sweep();
      await until(
        async () =>
          (await read())?.status === "retrying" && !(await queue.getJob(jobId)),
        "503 and completed job removal",
      );
      await changeReceiverMode(db, wid, ep.id, "success");
      await delay(
        Math.max(0, Date.parse((await read())!.next_at) - Date.now()) + 10,
      );
      await bridge.sweep();
      await until(
        async () =>
          (await read())?.status === "delivered" &&
          !(await queue.getJob(jobId)),
        "successful re-enqueue and delivery",
      );
      assert.deepEqual(
        (
          await stmt(
            db,
            "SELECT status_code FROM delivery_attempts WHERE delivery_id=? ORDER BY attempt_no",
            id,
          ).all()
        ).results,
        [{ status_code: 503 }, { status_code: 200 }],
      );
    } finally {
      await bridge?.close();
      try {
        await queue.obliterate({ force: true });
      } finally {
        await queue.close();
      }
    }
  },
);
