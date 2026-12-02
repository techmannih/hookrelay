import assert from "node:assert/strict";
import { test } from "node:test";
import { spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { once } from "node:events";
import { mkdtemp, rm } from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { Queue } from "bullmq";
import { openLocalDb } from "../../packages/db/local.ts";
import { stmt } from "../../packages/db/db.ts";
import {
  createEndpoint,
  verifyEndpoint,
  submitEvent,
  dispatchOutbox,
} from "../../apps/worker/relay.ts";
import {
  deliveryJobId,
  openQueueRuntime,
} from "../../scripts/queue-runtime.mjs";

const binary = process.env.HOOKRELAY_TEST_REDIS_BINARY;
async function localPort() {
  const socket = createServer();
  socket.listen(0, "127.0.0.1");
  await once(socket, "listening");
  const port = socket.address().port;
  await new Promise((resolve) => socket.close(resolve));
  return port;
}
async function startRedis(directory, port) {
  const child = spawn(
    binary,
    [
      "--bind",
      "127.0.0.1",
      "--port",
      String(port),
      "--dir",
      directory,
      "--save",
      "",
      "--appendonly",
      "no",
    ],
    { stdio: ["ignore", "pipe", "pipe"] },
  );
  const ended = once(child, "exit");
  let log = "";
  child.stdout.on("data", (data) => (log += data));
  try {
    for (let i = 0; i < 200; i++) {
      if (child.exitCode !== null)
        throw Error("Test Redis exited before listening.");
      if (log.includes("Ready to accept connections"))
        return async () => {
          child.kill("SIGTERM");
          await ended;
        };
      await delay(25);
    }
    throw Error("Test Redis startup timed out.");
  } catch (error) {
    if (child.exitCode === null) {
      child.kill("SIGTERM");
      await ended;
    }
    throw error;
  }
}

test(
  "a queued, accepted delivery survives complete loss of the temporary Redis process",
  { skip: !binary, timeout: 25000 },
  async () => {
    const dir = await mkdtemp(join(tmpdir(), "hookrelay-empty-redis-")),
      db = openLocalDb(join(dir, "relay.sqlite"));
    const env = {
        DB: db,
        RELAY_MASTER_KEY: randomBytes(32).toString("base64"),
      },
      queueName = "restart-" + crypto.randomUUID();
    const port = await localPort(),
      url = "redis://127.0.0.1:" + port;
    const connection = { url, maxRetriesPerRequest: 1 };
    let stop, queue, bridge;
    try {
      stop = await startRedis(dir, port);
      await stmt(
        db,
        "INSERT INTO workspaces(id,name,created_at) VALUES ('isolated','Restart test',?)",
        new Date().toISOString(),
      ).run();
      const ep = await createEndpoint(db, env, "isolated", {
        name: "Fixture",
        destination: "demo",
        eventTypes: ["*"],
      });
      await verifyEndpoint(db, env, "isolated", ep.id);
      const { event } = await submitEvent(db, "isolated", {
        type: "order.created",
        idempotencyKey: "ordinary-order",
        payload: { quantity: 1 },
      });
      await dispatchOutbox(db);
      const { id } = await stmt(
        db,
        "SELECT id FROM deliveries WHERE event_id=?",
        event.id,
      ).first();
      const jid = deliveryJobId(id);
      queue = new Queue(queueName, { connection });
      await queue.add("deliver", { deliveryId: id }, { jobId: jid });
      assert.equal(await queue.getJobState(jid), "waiting");
      await queue.close();
      queue = undefined;
      await stop();
      stop = undefined;
      stop = await startRedis(dir, port);
      queue = new Queue(queueName, { connection });
      assert.equal(await queue.getJobState(jid), "unknown");
      assert.equal(
        (await stmt(db, "SELECT status FROM deliveries WHERE id=?", id).first())
          .status,
        "queued",
      );
      bridge = openQueueRuntime({
        db,
        env,
        redisUrl: url,
        queueName,
        pollMs: 100,
      });
      const current = () =>
        stmt(db, "SELECT status FROM deliveries WHERE id=?", id).first();
      for (let i = 0; i < 150 && (await current()).status !== "delivered"; i++)
        await delay(40);
      assert.equal((await current()).status, "delivered");
      assert.equal(
        (
          await stmt(
            db,
            "SELECT COUNT(*) AS n FROM delivery_attempts WHERE delivery_id=?",
            id,
          ).first()
        ).n,
        1,
      );
      assert.equal(
        (
          await stmt(
            db,
            "SELECT COUNT(*) AS n FROM receiver_receipts WHERE event_id=?",
            event.id,
          ).first()
        ).n,
        1,
      );
    } finally {
      await bridge?.close();
      await queue?.close();
      if (stop) await stop();
      db.close();
      await rm(dir, { recursive: true, force: true });
    }
  },
);
