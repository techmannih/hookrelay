import { stmt, type DB } from "../../packages/db/db.ts";
import {
  createEndpoint,
  validEventType,
  verifyEndpoint,
  submitEvent,
  replayDelivery,
} from "../worker/relay.ts";
import { RelayError, type RelayEnv as SigningEnv } from "../worker/protocol.ts";
import { account, logout, session, throttle } from "./auth.ts";
import { bearerWorkspace, createKey, listKeys, revokeKey } from "./keys.ts";
import {
  endpoints,
  deliveryDetail,
  eventDetail,
  listDeliveries,
  listEvents,
  modes,
  overview,
} from "./dashboard.ts";
import {
  ApiError,
  choice,
  denied,
  fail,
  field,
  id,
  input,
  json,
  missing,
  type Data,
} from "./http.ts";
export interface RelayEnv extends SigningEnv {
  DB: DB;
}

function subscriptions(data: Data) {
  const values = data.subscriptions;
  if (
    !Array.isArray(values) ||
    !values.length ||
    values.length > 20 ||
    values.some(
      (v) =>
        typeof v !== "string" ||
        (v !== "*" && (v.length > 80 || !validEventType(v))),
    )
  )
    return fail(
      400,
      "invalid_subscriptions",
      "Choose one to twenty valid event subscriptions.",
    );
  return [...new Set(values as string[])];
}
function receiverMode(value: unknown) {
  return choice(value, modes, "receiver mode").replaceAll("_", "-");
}
function allowBuiltIn(data: Data) {
  if (
    ("destination" in data && data.destination !== "demo") ||
    "url" in data ||
    "targetUrl" in data
  )
    return fail(
      400,
      "blocked_destination",
      "Choose the built-in demo receiver.",
    );
}
async function updateEndpoint(db: DB, wid: string, eid: string, data: Data) {
  allowBuiltIn(data);
  if (
    !(await stmt(
      db,
      "SELECT id FROM endpoints WHERE workspace_id=? AND id=?",
      wid,
      eid,
    ).first())
  )
    return missing();
  const cols: string[] = [],
    values: (string | number)[] = [];
  if ("name" in data) {
    cols.push("name=?");
    values.push(field(data, "name", 80));
  }
  if ("active" in data) {
    if (typeof data.active !== "boolean")
      return fail(400, "invalid_active", "Choose an active state.");
    cols.push("active=?");
    values.push(data.active ? 1 : 0);
  }
  if ("mode" in data) {
    cols.push("receiver_mode=?");
    values.push(receiverMode(data.mode));
  }
  const writes = cols.length
    ? [
        stmt(
          db,
          "UPDATE endpoints SET " +
            cols.join(",") +
            " WHERE workspace_id=? AND id=?",
          ...values,
          wid,
          eid,
        ),
      ]
    : [];
  if ("subscriptions" in data) {
    const types = subscriptions(data);
    writes.push(stmt(db, "DELETE FROM subscriptions WHERE endpoint_id=?", eid));
    for (const type of types)
      writes.push(
        stmt(
          db,
          "INSERT INTO subscriptions(endpoint_id,event_type) VALUES (?,?)",
          eid,
          type,
        ),
      );
  }
  if (writes.length) await db.batch(writes);
  return (await endpoints(db, wid)).find((item) => item.id === eid);
}
async function route(request: Request, env: RelayEnv) {
  const url = new URL(request.url),
    db = env.DB,
    method = request.method;
  if (!/^\/(api|v1)\//.test(url.pathname)) return missing();
  const path = url.pathname.replace(/^\/(api|v1)/, "").replace(/\/+$/, "");
  const origin = request.headers.get("origin");
  if (
    method !== "GET" &&
    ((origin && origin !== url.origin) ||
      request.headers.get("sec-fetch-site") === "cross-site")
  )
    return denied();
  if (method === "POST" && path === "/demo")
    return account(request, env, {}, "demo");
  if (method === "POST" && (path === "/login" || path === "/signup"))
    return account(
      request,
      env,
      await input(request),
      path === "/login" ? "login" : "signup",
    );
  if (method === "POST" && path === "/logout") return logout(request, db);
  const bearer = request.headers.has("authorization");
  const canRead = method === "GET" && /^\/(events|deliveries)(\/|$)/.test(path);
  const canWrite = method === "POST" && path === "/events";
  if (bearer && !canRead && !canWrite)
    return fail(
      403,
      "session_required",
      "Use your dashboard session to manage this workspace.",
    );
  const signedIn = bearer ? null : await session(request, db);
  const wid = signedIn
    ? signedIn.workspace.id
    : await bearerWorkspace(request, db, canRead ? "read" : "write");
  if (method === "GET" && path === "/session") return json(signedIn);
  if (method === "GET" && path === "/overview")
    return json(
      await overview(db, wid, Number(url.searchParams.get("hours") || 24)),
    );
  if (path === "/api-keys") {
    if (method === "GET") return listKeys(db, wid);
    if (method === "POST") return createKey(db, wid, await input(request));
  }
  const key = path.match(/^\/api-keys\/([^/]+)$/);
  if (key && method === "DELETE") return revokeKey(db, wid, key[1]);
  if (path === "/endpoints") {
    if (method === "GET") return json({ endpoints: await endpoints(db, wid) });
    if (method === "POST") {
      const data = await input(request);
      allowBuiltIn(data);
      const eventTypes = subscriptions(data),
        name = field(data, "name", 80);
      const mode = receiverMode(data.mode ?? "success");
      const count = await stmt(
        db,
        "SELECT count(*) AS n FROM endpoints WHERE workspace_id=?",
        wid,
      ).first<{ n: number }>();
      if (Number(count?.n) >= 20)
        return fail(
          429,
          "endpoint_limit",
          "This workspace has reached its 20-endpoint limit.",
        );
      const created = await createEndpoint(db, env, wid, {
        name,
        destination: "demo",
        eventTypes,
      });
      if (mode !== "success")
        await stmt(
          db,
          "UPDATE endpoints SET receiver_mode=? WHERE id=? AND workspace_id=?",
          mode,
          created.id,
          wid,
        ).run();
      return json(
        {
          endpoint: (await endpoints(db, wid)).find((x) => x.id === created.id),
        },
        201,
      );
    }
  }
  const ep = path.match(/^\/endpoints\/([^/]+)(\/verify)?$/);
  if (ep && method === "POST" && ep[2])
    return json(await verifyEndpoint(db, env, wid, ep[1]));
  if (ep && !ep[2] && method === "PATCH")
    return json({
      endpoint: await updateEndpoint(db, wid, ep[1], await input(request)),
    });
  if (ep && !ep[2] && method === "GET") {
    const endpoint = (await endpoints(db, wid)).find((x) => x.id === ep[1]);
    return endpoint ? json({ endpoint }) : missing();
  }
  if (path === "/events") {
    if (method === "GET")
      return json(await listEvents(db, wid, url.searchParams));
    if (method === "POST") {
      await throttle(db, "events:" + wid, 120, 60);
      const data = await input(request),
        type = field(data, "type", 80),
        payload = data.payload;
      if (!payload || typeof payload !== "object" || Array.isArray(payload))
        return fail(
          400,
          "invalid_payload",
          "Supply a JSON object as the event payload.",
        );
      if (new TextEncoder().encode(JSON.stringify(payload)).length > 16384)
        return fail(
          413,
          "payload_limit",
          "Event payloads may contain up to 16 KiB.",
        );
      const key = request.headers.get("Idempotency-Key") ?? undefined;
      if (key && key.length > 160)
        return fail(
          400,
          "invalid_idempotency_key",
          "Use a key of up to 160 characters.",
        );
      const result = await submitEvent(db, wid, {
        type,
        payload,
        idempotencyKey: key,
      });
      return json(result, 202);
    }
  }
  const event = path.match(/^\/events\/([^/]+)$/);
  if (method === "GET" && event)
    return json(await eventDetail(db, wid, event[1]));
  if (method === "GET" && path === "/deliveries")
    return json(await listDeliveries(db, wid, url.searchParams));
  const d = path.match(/^\/deliveries\/([^/]+)(\/(attempts|replay))?$/);
  if (d && method === "GET" && (!d[2] || d[3] === "attempts")) {
    const detail = await deliveryDetail(db, wid, d[1]);
    return json(d[2] ? { attempts: detail.attempts } : detail);
  }
  if (d && method === "POST" && d[3] === "replay") {
    await throttle(db, "replay:" + wid, 60, 60);
    return json(await replayDelivery(db, wid, d[1]), 202);
  }
  return missing();
}
export async function handleApi(
  request: Request,
  env: RelayEnv,
): Promise<Response> {
  const requestId = id();
  try {
    const response = await route(request, env);
    response.headers.set("X-Request-ID", requestId);
    return response;
  } catch (error) {
    let problem: ApiError | RelayError;
    if (error instanceof ApiError || error instanceof RelayError)
      problem = error;
    else if (
      error instanceof Error &&
      (/unique constraint/i.test(error.message) ||
        ("code" in error && error.code === "23505"))
    )
      problem = new ApiError(409, "conflict", "This record already exists.");
    else {
      console.error("hookrelay.api_error", {
        requestId,
        method: request.method,
      });
      problem = new ApiError(
        500,
        "server_error",
        "The request could not be completed.",
      );
    }
    return json(
      { error: { code: problem.code, message: problem.message }, requestId },
      problem.status,
      { "X-Request-ID": requestId },
    );
  }
}
