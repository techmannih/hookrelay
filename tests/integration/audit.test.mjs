import assert from "node:assert/strict";
import test from "node:test";
import { handleApi } from "../../apps/api/index.ts";
import { openLocalDb } from "../../packages/db/local.ts";
import {
  createEndpoint,
  dispatchOutbox,
  processDelivery,
  processDue,
  submitEvent,
} from "../../apps/worker/relay.ts";

async function fixture(t) {
  const db = openLocalDb();
  t.after(() => db.close());
  const env = { DB: db, RELAY_MASTER_KEY: btoa("test-key-fixture".repeat(2)) };
  let cookie = "";
  async function request(
    path,
    body,
    headers = {},
    method = body === undefined ? "GET" : "POST",
  ) {
    const response = await handleApi(
      new Request("https://fixture.test/api/" + path, {
        method,
        headers: { cookie, "Content-Type": "application/json", ...headers },
        body: JSON.stringify(body),
      }),
      env,
    );
    const nextCookie = response.headers.get("set-cookie");
    if (nextCookie) cookie = nextCookie.split(";")[0];
    return { status: response.status, body: await response.json() };
  }
  const session = await request("signup", {
    email: "tester@example.test",
    name: "Tester",
    password: "testing-lantern-82",
    workspaceName: "Review",
  });
  assert.equal(session.status, 200);
  return { db, env, request, workspace: session.body.workspace.id };
}

test("an explicit empty idempotency key is rejected; optional and valid keys retain their semantics", async (t) => {
  const { db, request } = await fixture(t);
  const body = { type: "order.created", payload: { name: "Mélina" } };
  const blank = await request("events", body, { "Idempotency-Key": "" });
  assert.equal(blank.status, 400);
  assert.equal(blank.body.error.code, "invalid_idempotency_key");
  assert.equal((await request("events", body)).status, 202);
  const results = await Promise.all(
    Array.from({ length: 12 }, () =>
      request("events", body, { "Idempotency-Key": "sample" }),
    ),
  );
  assert.equal(new Set(results.map((r) => r.body.event.id)).size, 1);
  assert.equal(
    (
      await request(
        "events",
        { ...body, type: "order.updated" },
        { "Idempotency-Key": "sample" },
      )
    ).status,
    409,
  );
  assert.equal(
    (await db.prepare("SELECT count(*) AS n FROM events").first()).n,
    2,
  );
});

test("unmatched events finish visibly and a mixed-case custom exact subscription receives only its events", async (t) => {
  const { db, env, request } = await fixture(t);
  const first = (
    await request("events", { type: "Order:Created", payload: { n: 1 } })
  ).body.event;
  const detail = async (id) => (await request("events/" + id)).body;
  assert.equal((await detail(first.id)).event.status, "queued");
  await dispatchOutbox(db);
  assert.equal((await detail(first.id)).event.status, "no_matches");
  assert.equal((await request("events")).body.events[0].status, "no_matches");
  const endpoint = await request("endpoints", {
    name: "Orders",
    subscriptions: ["Order:Created"],
  });
  assert.equal(endpoint.status, 201);
  assert.equal(
    (await request("endpoints/" + endpoint.body.endpoint.id + "/verify", {}))
      .status,
    200,
  );
  const next = (
    await request("events", { type: "Order:Created", payload: { n: 2 } })
  ).body.event;
  await processDue(db, env);
  assert.equal((await detail(next.id)).event.status, "delivered");
  assert.equal((await detail(first.id)).deliveries.length, 0);
});

test("public and internal event-type limits preserve their existing callers", async (t) => {
  const { db, env, request, workspace } = await fixture(t);
  const publicType = "A".repeat(80);
  assert.equal(
    (
      await request("endpoints", {
        name: "Public",
        subscriptions: [publicType],
      })
    ).status,
    201,
  );
  assert.equal(
    (await request("events", { type: publicType, payload: {} })).status,
    202,
  );
  const internalType = "A".repeat(100);
  assert.equal(
    (await request("events", { type: internalType, payload: {} })).status,
    400,
  );
  assert.equal(
    (
      await request("endpoints", {
        name: "Outside public contract",
        subscriptions: [internalType],
      })
    ).status,
    400,
  );
  await createEndpoint(db, env, workspace, {
    name: "Service",
    destination: "demo",
    eventTypes: [internalType],
  });
  assert.equal(
    (await submitEvent(db, workspace, { type: internalType, payload: {} }))
      .event.type,
    internalType,
  );
});

test("concurrent registrations and key creation honor the workspace caps and persist the requested mode", async (t) => {
  const { db, request } = await fixture(t);
  for (let i = 0; i < 19; i++) {
    assert.equal(
      (
        await request("endpoints", {
          name: "Receiver " + i,
          subscriptions: ["order.created"],
        })
      ).status,
      201,
    );
    assert.equal((await request("api-keys", { name: "Key " + i })).status, 201);
  }
  const eps = await Promise.all(
    ["A", "B"].map((name) =>
      request("endpoints", {
        name,
        subscriptions: ["users.created"],
        mode: "rate_limit",
      }),
    ),
  );
  assert.deepEqual(eps.map((x) => x.status).sort(), [201, 429]);
  assert.equal(
    eps.find((x) => x.status === 201).body.endpoint.mode,
    "rate_limit",
  );
  assert.equal(
    (await db.prepare("SELECT count(*) AS n FROM subscriptions").first()).n,
    20,
  );
  const keys = await Promise.all(
    ["A", "B"].map((name) => request("api-keys", { name })),
  );
  assert.deepEqual(keys.map((x) => x.status).sort(), [201, 429]);
  assert.equal((await request("api-keys")).body.keys.length, 20);
});

test("dashboard workspace preconditions keep a changed browser session from reading or modifying a different workspace", async (t) => {
  const { request, workspace } = await fixture(t);
  assert.equal((await request("demo", {})).status, 200);
  const oldView = { "X-HookRelay-Workspace": workspace };
  for (const result of [
    await request("overview", undefined, oldView),
    await request("events", { type: "user.updated", payload: {} }, oldView),
    await request("logout", {}, oldView),
  ]) {
    assert.equal(result.status, 409);
    assert.equal(result.body.error.code, "workspace_changed");
  }
  const session = (await request("session")).body;
  assert.notEqual(session.workspace.id, workspace);
  const current = { "X-HookRelay-Workspace": session.workspace.id };
  assert.equal((await request("overview", undefined, current)).status, 200);
});

test("workspace access ends on membership removal and session expiration", async (t) => {
  const { db, request, workspace } = await fixture(t);
  const { user } = (await request("session")).body;
  await db
    .prepare("DELETE FROM members WHERE workspace_id=? AND user_id=?")
    .bind(workspace, user.id)
    .run();
  assert.equal((await request("overview")).status, 401);
  await db
    .prepare("INSERT INTO members(workspace_id,user_id) VALUES (?,?)")
    .bind(workspace, user.id)
    .run();
  assert.equal((await request("overview")).status, 200);
  await db
    .prepare("UPDATE sessions SET expires_at='2000-01-01' WHERE workspace_id=?")
    .bind(workspace)
    .run();
  assert.equal(
    (await request("events", { type: "order.updated", payload: {} })).status,
    401,
  );
});
