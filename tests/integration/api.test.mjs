import test from "node:test";
import assert from "node:assert/strict";
import { handleApi } from "../../apps/api/index.ts";
import { openLocalDb } from "../../packages/db/local.ts";
import { processDue } from "../../apps/worker/relay.ts";

function fixture(t) {
  const db = openLocalDb();
  const env = {
    DB: db,
    RELAY_MASTER_KEY: Buffer.from(
      crypto.getRandomValues(new Uint8Array(32)),
    ).toString("base64"),
  };
  t.after(() => db.close());
  function client() {
    let cookie = "";
    return async (method, path, data, expected = 200, headers = {}) => {
      const req = new Request("https://relay.example" + path, {
        method,
        headers: { "Content-Type": "application/json", cookie, ...headers },
        body: data === undefined ? undefined : JSON.stringify(data),
      });
      const res = await handleApi(req, env);
      const value = await res.json();
      assert.equal(
        res.status,
        expected,
        JSON.stringify({ method, path, value }),
      );
      assert.ok(res.headers.get("x-request-id"));
      if (res.headers.has("set-cookie"))
        cookie = res.headers.get("set-cookie").split(";")[0];
      if (expected >= 400) assert.ok(value.error.code && value.requestId);
      return value;
    };
  }
  return { db, env, client };
}
const credentials = {
  name: "Nora",
  email: "nora@example.test",
  workspaceName: "Saffron Systems",
  password: "glass-river-pond",
};
test("isolated demo history powers chart, filtering, details and replay", async (t) => {
  const { client, env, db } = fixture(t),
    a = client(),
    b = client();
  const one = await a("POST", "/api/demo", {}),
    two = await b("POST", "/api/demo", {});
  assert.notEqual(one.workspace.id, two.workspace.id);
  assert.equal(one.workspace.demo, true);
  assert.equal(
    (await a("POST", "/api/demo", {})).workspace.id,
    one.workspace.id,
  );
  const overview = await a("GET", "/api/overview?hours=24");
  assert.equal(overview.series.length, 24);
  assert.ok(
    overview.totals.delivered > 0 &&
      overview.totals.failed > 0 &&
      overview.totals.retrying > 0,
  );
  assert.equal(
    overview.series.reduce(
      (n, bucket) =>
        n + bucket.delivered + bucket.failed + bucket.retrying + bucket.queued,
      0,
    ),
    overview.totals.deliveries,
  );
  assert.equal((await a("GET", "/api/overview?hours=168")).series.length, 168);
  assert.equal(overview.endpoints.length, 3);
  const { deliveries } = await a("GET", "/api/deliveries?status=failed");
  const failed = deliveries[0];
  const before = await a("GET", "/api/deliveries/" + failed.id);
  assert.equal(before.attempts.at(-1).statusCode, 400);
  await b("GET", "/api/events/" + failed.eventId, undefined, 404);
  await b("GET", "/api/deliveries/" + failed.id + "/attempts", undefined, 404);
  await b("POST", "/api/deliveries/" + failed.id + "/replay", {}, 404);
  await a("POST", "/api/deliveries/" + failed.id + "/replay", {}, 202);
  await processDue(db, env, { limit: 8 });
  const after = await a("GET", "/api/deliveries/" + failed.id);
  assert.equal(after.delivery.status, "delivered");
  assert.equal(after.attempts.length, before.attempts.length + 1);
  const p1 = await a("GET", "/api/events");
  assert.equal(p1.events.length, 50);
  assert.ok(p1.nextCursor);
  const p2 = await a(
    "GET",
    "/api/events?cursor=" + encodeURIComponent(p1.nextCursor),
  );
  assert.ok(
    p2.events.length &&
      !p2.events.some((e) => p1.events.some((p) => p.id === e.id)),
  );
});
test("password sessions, allowlisted verified subscriptions, idempotent ingestion and scoped keys", async (t) => {
  const { db, env, client } = fixture(t),
    owner = client(),
    guest = client();
  const created = await owner("POST", "/api/signup", credentials);
  assert.equal(created.workspace.demo, false);
  await owner("POST", "/api/logout", {});
  await owner("GET", "/api/session", undefined, 401);
  await owner(
    "POST",
    "/api/login",
    { email: credentials.email, password: "wrong" },
    401,
  );
  await owner("POST", "/api/login", credentials);
  assert.equal((await owner("GET", "/api/overview")).totals.events, 0);
  await owner(
    "POST",
    "/api/endpoints",
    {
      name: "Invalid",
      url: "https://unregistered.example",
      subscriptions: ["order.created"],
    },
    400,
  );
  const ep = (
    await owner(
      "POST",
      "/api/endpoints",
      { name: "Commerce API", subscriptions: ["order.created"] },
      201,
    )
  ).endpoint;
  assert.equal(ep.verified, false);
  await owner("POST", "/api/endpoints/" + ep.id + "/verify", {});
  const key = await owner(
    "POST",
    "/api/api-keys",
    { name: "Commerce ingestion", scope: "events:write" },
    201,
  );
  const auth = { Authorization: "Bearer " + key.secret };
  const read = await owner(
    "POST",
    "/api/api-keys",
    { name: "Diagnostics", scope: "events:read" },
    201,
  );
  const readAuth = { Authorization: "Bearer " + read.secret };
  const body = {
    type: "order.created",
    payload: { amount: 20, order_id: "ord_1" },
  };
  const h = { ...auth, "Idempotency-Key": "order-1" };
  const sent = await guest("POST", "/v1/events", body, 202, h);
  const dup = await guest(
    "POST",
    "/v1/events",
    { ...body, payload: { order_id: "ord_1", amount: 20 } },
    202,
    h,
  );
  assert.equal(sent.event.id, dup.event.id);
  assert.equal(dup.duplicate, true);
  await guest(
    "POST",
    "/v1/events",
    { ...body, payload: { amount: 21 } },
    409,
    h,
  );
  await guest("GET", "/v1/events/" + sent.event.id, undefined, 403, auth);
  await guest("POST", "/v1/events", body, 403, readAuth);
  await guest("GET", "/v1/api-keys", undefined, 403, readAuth);
  const secrets = await db
    .prepare("SELECT token_hash AS hash FROM api_keys ORDER BY created_at")
    .all();
  assert.match(secrets.results[0].hash, /^[0-9a-f]{64}$/);
  assert.ok(
    !JSON.stringify(await owner("GET", "/api/api-keys")).includes(key.secret),
  );
  await processDue(db, env, { limit: 8 });
  const event = await guest(
    "GET",
    "/v1/events/" + sent.event.id,
    undefined,
    200,
    readAuth,
  );
  assert.equal(event.deliveries[0].status, "delivered");
  assert.equal(event.attempts.length, 1);
  await owner("PATCH", "/api/endpoints/" + ep.id, {
    active: false,
    subscriptions: ["payment.succeeded"],
  });
  const next = await guest("POST", "/v1/events", body, 202, auth);
  await processDue(db, env, { limit: 8 });
  assert.equal(
    (await owner("GET", "/api/events/" + next.event.id)).deliveries.length,
    0,
  );
  await owner("DELETE", "/api/api-keys/" + key.key.id);
  await guest("POST", "/v1/events", body, 401, auth);
  await db
    .prepare("UPDATE api_keys SET expires_at=? WHERE id=?")
    .bind("2000-01-01T00:00:00.000Z", read.key.id)
    .run();
  await guest("GET", "/v1/events", undefined, 401, readAuth);
});
test("rate limits, JSON size and origin checks produce structured errors", async (t) => {
  const { client } = fixture(t),
    a = client();
  await a("POST", "/api/signup", credentials);
  await a(
    "POST",
    "/api/events",
    { type: "cart.checkout", payload: { data: "x".repeat(17000) } },
    413,
  );
  await a("POST", "/api/events", { type: "cart.checkout", payload: {} }, 403, {
    Origin: "https://elsewhere.example",
  });
  await a("POST", "/api/events", { type: "cart.checkout", payload: [] }, 400);
  // Reuse the same key to test the submission limit independently of queue volume.
  const value = { type: "cart.checkout", payload: { order: 1 } };
  for (let i = 0; i < 118; i++)
    await a("POST", "/api/events", value, 202, { "Idempotency-Key": "same" });
  await a("POST", "/api/events", value, 429, { "Idempotency-Key": "same" });
});
