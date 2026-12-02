import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { createServer } from "node:http";
import { once } from "node:events";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { openLocalDb } from "../../packages/db/local.ts";
import { stmt } from "../../packages/db/db.ts";
import {
  createEndpoint,
  verifyEndpoint,
  submitEvent,
  dispatchOutbox,
  processDue,
  processDelivery,
  changeReceiverMode,
  replayDelivery,
  handleReceiver,
} from "../../apps/worker/relay.ts";
import { signedRequest } from "../../apps/worker/protocol.ts";

const env = { RELAY_MASTER_KEY: btoa("local-test-key-1".repeat(2)) };
const wid = "workspace-a";
const past = "2000-01-01T00:00:00.000Z";
async function workspace(db, id = wid) {
  await stmt(
    db,
    "INSERT INTO workspaces(id,name,created_at) VALUES (?,?,?)",
    id,
    id,
    past,
  ).run();
}
async function setup(t) {
  const db = openLocalDb();
  t.after(() => db.close());
  await workspace(db);
  return db;
}
const endpoint = (db, name = "Checkout", origin = env) =>
  createEndpoint(db, origin, wid, {
    name,
    destination: "demo",
    eventTypes: ["order.created", "*"],
  });
const submit = (db, key = null) =>
  submitEvent(db, wid, {
    type: "order.created",
    idempotencyKey: key,
    payload: { amount: 15, sku: "book" },
  });
const row = (db, id) =>
  stmt(db, "SELECT * FROM deliveries WHERE id=?", id).first();
const history = (db, id) =>
  stmt(
    db,
    "SELECT * FROM delivery_attempts WHERE delivery_id=? ORDER BY attempt_no",
    id,
  )
    .all()
    .then((result) => result.results);
const makeDue = (db, id) =>
  stmt(db, "UPDATE deliveries SET next_at=? WHERE id=?", past, id).run();

test("idempotency and verified subscription snapshot survive concurrent ingestion and dispatch", async (t) => {
  const db = await setup(t);
  const primary = await endpoint(db);
  const later = await endpoint(db, "Later");
  await verifyEndpoint(db, env, wid, primary.id);
  const [initial, duplicate] = await Promise.all([
    submit(db, "checkout-1"),
    submitEvent(db, wid, {
      type: "order.created",
      idempotencyKey: "checkout-1",
      payload: { sku: "book", amount: 15 },
    }),
  ]);
  assert.equal(initial.event.id, duplicate.event.id);
  assert.notEqual(initial.duplicate, duplicate.duplicate);
  await assert.rejects(
    submitEvent(db, wid, {
      type: "order.created",
      idempotencyKey: "checkout-1",
      payload: { amount: 16 },
    }),
    { status: 409, code: "idempotency_conflict" },
  );
  await workspace(db, "workspace-b");
  const separate = await submitEvent(db, "workspace-b", {
    type: "order.created",
    idempotencyKey: "checkout-1",
    payload: {},
  });
  assert.notEqual(initial.event.id, separate.event.id);
  await verifyEndpoint(db, env, wid, later.id);
  await stmt(
    db,
    "DELETE FROM subscriptions WHERE endpoint_id=?",
    primary.id,
  ).run();
  await Promise.all([dispatchOutbox(db), dispatchOutbox(db)]);
  const { results } = await stmt(db, "SELECT * FROM deliveries").all();
  assert.equal(results.length, 1);
  assert.equal(results[0].endpoint_id, primary.id);
  await Promise.all([
    processDelivery(db, env, results[0].id),
    processDelivery(db, env, results[0].id),
  ]);
  assert.equal((await history(db, results[0].id)).length, 1);
  assert.equal((await row(db, results[0].id)).status, "delivered");
});

test("five retries exhaust the run, then a manual replay keeps all previous attempts", async (t) => {
  const db = await setup(t),
    ep = await endpoint(db);
  await verifyEndpoint(db, env, wid, ep.id);
  await changeReceiverMode(db, wid, ep.id, "failure");
  await submit(db);
  await processDue(db, env);
  const { id } = await db.prepare("SELECT id FROM deliveries").first();
  for (let attempt = 2; attempt <= 6; attempt++) {
    const last = await row(db, id);
    assert.equal(last.status, "retrying");
    assert.ok(Date.parse(last.next_at) > Date.parse(last.updated_at));
    await makeDue(db, id);
    await processDelivery(db, env, id);
  }
  assert.equal((await row(db, id)).status, "failed");
  assert.equal(await processDelivery(db, env, id), false);
  assert.deepEqual(
    (await history(db, id)).map((record) => record.status_code),
    [503, 503, 503, 503, 503, 503],
  );
  await changeReceiverMode(db, wid, ep.id, "success");
  await replayDelivery(db, wid, id);
  await processDue(db, env);
  const records = await history(db, id);
  assert.equal(records.length, 7);
  assert.equal(records[6].replay_no, 1);
  assert.equal(records[6].status_code, 200);
  assert.equal((await row(db, id)).status, "delivered");
  await assert.rejects(replayDelivery(db, wid, id), { status: 409 });
});

test("controlled HTTP responses classify redirects, invalid requests, timeouts and Retry-After", async (t) => {
  const db = await setup(t),
    ep = await endpoint(db);
  await verifyEndpoint(db, env, wid, ep.id);
  for (const [mode, code, status] of [
    ["redirect", 302, "failed"],
    ["bad-request", 400, "failed"],
    ["timeout", 408, "retrying"],
    ["rate-limit", 429, "retrying"],
  ]) {
    await changeReceiverMode(db, wid, ep.id, mode);
    const { event } = await submit(db);
    await dispatchOutbox(db);
    const { id } = await stmt(
      db,
      "SELECT id FROM deliveries WHERE event_id=?",
      event.id,
    ).first();
    await processDelivery(db, env, id);
    const result = await row(db, id);
    assert.equal(result.status, status);
    assert.equal((await history(db, id))[0].status_code, code);
    if (code === 429)
      assert.ok(
        Date.parse(result.next_at) - Date.parse(result.updated_at) >= 2000,
      );
  }
});

test("restart recovers both the outbox and an expired in-flight send without double-applying its event", async (t) => {
  const directory = mkdtempSync(join(tmpdir(), "hookrelay-test-"));
  const path = join(directory, "relay.sqlite");
  let db = openLocalDb(path);
  t.after(() => {
    db.close();
    rmSync(directory, { force: true, recursive: true });
  });
  await workspace(db);
  const ep = await endpoint(db);
  await verifyEndpoint(db, env, wid, ep.id);
  const { event } = await submit(db);
  db.close();
  db = openLocalDb(path);
  assert.equal(await dispatchOutbox(db), 1);
  const { id } = await stmt(
    db,
    "SELECT id FROM deliveries WHERE event_id=?",
    event.id,
  ).first();
  const receiving = await stmt(
    db,
    "SELECT * FROM endpoints WHERE id=?",
    ep.id,
  ).first();
  const request = await signedRequest(
    env,
    receiving,
    event.id,
    JSON.stringify({ id: event.id, type: event.type, data: event.payload }),
    "https://receiver.internal",
  );
  await db.batch([
    stmt(
      db,
      "UPDATE deliveries SET status='processing',lease_token='old-lease',lease_until=?,next_at=NULL,attempt_count=1,run_attempts=1,updated_at=? WHERE id=?",
      past,
      past,
      id,
    ),
    stmt(
      db,
      "INSERT INTO delivery_attempts(id,delivery_id,attempt_no,created_at) VALUES ('old-lease',?,1,?)",
      id,
      past,
    ),
  ]);
  assert.equal(
    (await (await handleReceiver(request, db, env, ep.id)).json()).duplicate,
    false,
  );
  // Receipt committed, worker crashed before storing its outcome.
  db.close();
  db = openLocalDb(path);
  await processDue(db, env);
  assert.match((await history(db, id))[0].error, /outcome unknown/);
  await makeDue(db, id);
  await processDue(db, env);
  assert.equal((await row(db, id)).status, "delivered");
  assert.equal((await history(db, id)).length, 2);
  assert.equal(
    (await db.prepare("SELECT count(*) AS n FROM receiver_receipts").first()).n,
    1,
  );
});

test("receiver verifies the body bytes, event ID and freshness, and registration enforces its registry", async (t) => {
  const db = await setup(t),
    ep = await endpoint(db);
  const receiver = await stmt(
    db,
    "SELECT * FROM endpoints WHERE id=?",
    ep.id,
  ).first();
  const url = "https://receiver.internal",
    eventId = "evt_1";
  const body = '{"id":"evt_1","type":"order.created"}';
  const request = await signedRequest(env, receiver, eventId, body, url);
  const alter = (value, headers = request.headers) =>
    new Request(url, { method: "POST", headers, body: value });
  assert.equal(
    (await handleReceiver(alter(body + " "), db, env, ep.id)).status,
    401,
  );
  const wrongId = new Headers(request.headers);
  wrongId.set("X-Relay-Id", "evt_2");
  assert.equal(
    (await handleReceiver(alter(body, wrongId), db, env, ep.id)).status,
    401,
  );
  const expired = new Headers(request.headers);
  expired.set("X-Relay-Timestamp", "1000000000");
  assert.equal(
    (await handleReceiver(alter(body, expired), db, env, ep.id)).status,
    401,
  );
  assert.equal((await handleReceiver(request, db, env, ep.id)).status, 200);
  await assert.rejects(
    createEndpoint(db, env, wid, {
      name: "Ignored",
      destination: "https://example.test",
      eventTypes: ["*"],
    }),
    { code: "destination_blocked" },
  );
});

test("local worker sends a real signed HTTP POST only to its configured, app-owned receiver", async (t) => {
  const db = await setup(t);
  const received = [];
  const server = createServer(async (incoming, outgoing) => {
    const chunks = [];
    for await (const chunk of incoming) chunks.push(chunk);
    received.push(incoming.url);
    const request = new Request("http://localhost" + incoming.url, {
      method: incoming.method,
      headers: incoming.headers,
      body: Buffer.concat(chunks),
    });
    const response = await handleReceiver(
      request,
      db,
      env,
      incoming.url.split("/").pop(),
    );
    outgoing.writeHead(response.status, Object.fromEntries(response.headers));
    outgoing.end(Buffer.from(await response.arrayBuffer()));
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => new Promise((resolve) => server.close(resolve)));
  const local = {
    ...env,
    RELAY_LOCAL_RECEIVER_ORIGIN: "http://127.0.0.1:" + server.address().port,
  };
  const ep = await endpoint(db, "HTTP receiver", local);
  await verifyEndpoint(db, local, wid, ep.id);
  await submit(db);
  await processDue(db, local);
  assert.deepEqual(received, Array(2).fill("/internal/receivers/" + ep.id));
  assert.equal(
    (await db.prepare("SELECT status FROM deliveries").first()).status,
    "delivered",
  );
});
