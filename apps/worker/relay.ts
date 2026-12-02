import { stmt, type DB } from "../../packages/db/db.ts";
import {
  prepareEndpointSecret,
  RelayError,
  sendToReceiver,
  type Endpoint,
  type RelayEnv,
} from "./protocol.ts";
export {
  prepareEndpointSecret,
  RelayError,
  handleReceiver,
  type RelayEnv,
} from "./protocol.ts";
export {
  dispatchOutbox,
  dueDeliveryIds,
  processDelivery,
  processDue,
} from "./queue.ts";

const iso = () => new Date().toISOString();
export const validEventType = (value: unknown): value is string =>
  typeof value === "string" && /^[A-Za-z][A-Za-z0-9_.:-]{0,99}$/.test(value);
const missing = () =>
  new RelayError(404, "not_found", "This record could not be found.");

export async function createEndpoint(
  db: DB,
  env: RelayEnv,
  wid: string,
  data: Record<string, unknown>,
) {
  if (data.destination !== "demo" || "url" in data)
    throw new RelayError(
      400,
      "destination_blocked",
      "Choose the built-in demo receiver.",
    );
  const name = typeof data.name === "string" ? data.name.trim() : "";
  if (!name || name.length > 100)
    throw new RelayError(
      400,
      "invalid_name",
      "Choose a name of up to 100 characters.",
    );
  if (
    !Array.isArray(data.eventTypes) ||
    !data.eventTypes.length ||
    data.eventTypes.length > 32 ||
    !data.eventTypes.every((t) => t === "*" || validEventType(t))
  )
    throw new RelayError(
      400,
      "invalid_subscriptions",
      "Choose between 1 and 32 valid event types.",
    );
  const id = "ep_" + crypto.randomUUID();
  const now = iso();
  const secret = await prepareEndpointSecret(env, wid, id);
  const eventTypes = Array.from(new Set<string>(data.eventTypes));
  const mode = data.mode ?? "success";
  if (
    typeof mode !== "string" ||
    ![
      "success",
      "failure",
      "timeout",
      "rate-limit",
      "bad-request",
      "redirect",
    ].includes(mode)
  )
    throw new RelayError(
      400,
      "invalid_receiver_mode",
      "Choose a supported receiver behavior.",
    );
  const writes = await db.batch([
    // Serialize workspace quotas before the counting statement on PostgreSQL.
    stmt(db, "UPDATE workspaces SET name=name WHERE id=?", wid),
    stmt(
      db,
      `INSERT INTO endpoints(id,workspace_id,name,destination,signing_ciphertext,created_at,receiver_mode)
      SELECT ?,?,?,'demo',?,?,? WHERE (SELECT count(*) FROM endpoints WHERE workspace_id=?)<20`,
      id,
      wid,
      name,
      secret,
      now,
      mode,
      wid,
    ),
    ...eventTypes.map((type) =>
      stmt(
        db,
        "INSERT INTO subscriptions(endpoint_id,event_type) SELECT id,? FROM endpoints WHERE id=?",
        type,
        id,
      ),
    ),
  ]);
  if (!writes[1].meta.changes)
    throw new RelayError(
      429,
      "endpoint_limit",
      "This workspace has reached its 20-endpoint limit.",
    );
  return {
    id,
    name,
    destination: "demo",
    verified: false,
    active: true,
    eventTypes,
    createdAt: now,
  };
}

export async function verifyEndpoint(
  db: DB,
  env: RelayEnv,
  wid: string,
  eid: string,
) {
  const endpoint = await stmt(
    db,
    "SELECT * FROM endpoints WHERE workspace_id=? AND id=?",
    wid,
    eid,
  ).first<Endpoint>();
  if (!endpoint) throw missing();
  const id = crypto.randomUUID(),
    challenge = crypto.randomUUID();
  const response = await sendToReceiver(
    db,
    env,
    endpoint,
    id,
    JSON.stringify({ id, type: "relay.verify", challenge }),
  );
  if (
    response.status !== 200 ||
    ((await response.json()) as { challenge?: string }).challenge !== challenge
  )
    throw new RelayError(
      422,
      "verification_failed",
      "The receiver could not confirm the verification challenge.",
    );
  const now = iso();
  await stmt(
    db,
    "UPDATE endpoints SET verified=1,verified_at=? WHERE id=? AND workspace_id=?",
    now,
    eid,
    wid,
  ).run();
  return { id: eid, verified: true, verifiedAt: now };
}

export async function changeReceiverMode(
  db: DB,
  wid: string,
  eid: string,
  mode: string,
) {
  if (
    ![
      "success",
      "failure",
      "timeout",
      "rate-limit",
      "redirect",
      "bad-request",
    ].includes(mode)
  )
    throw new RelayError(
      400,
      "invalid_receiver_mode",
      "Choose a supported receiver behavior.",
    );
  const changed = await stmt(
    db,
    "UPDATE endpoints SET receiver_mode=? WHERE id=? AND workspace_id=?",
    mode,
    eid,
    wid,
  ).run();
  if (!changed.meta.changes) throw missing();
  return { id: eid, mode };
}

// Object key order is irrelevant to JSON semantics. Array order is significant.
function canonical(value: unknown, depth = 0): string {
  if (depth > 48)
    throw new RelayError(
      400,
      "invalid_payload",
      "The event payload is nested too deeply.",
    );
  if (
    value === null ||
    typeof value === "boolean" ||
    typeof value === "string" ||
    (typeof value === "number" && Number.isFinite(value))
  )
    return JSON.stringify(value);
  if (Array.isArray(value))
    return (
      "[" + value.map((item) => canonical(item, depth + 1)).join(",") + "]"
    );
  if (typeof value === "object") {
    const obj = value as Record<string, unknown>;
    return (
      "{" +
      Object.keys(obj)
        .sort()
        .map(
          (key) => JSON.stringify(key) + ":" + canonical(obj[key], depth + 1),
        )
        .join(",") +
      "}"
    );
  }
  throw new RelayError(400, "invalid_payload", "Supply a valid JSON payload.");
}

interface EventRow {
  id: string;
  event_type: string;
  payload: string;
  fingerprint: string;
  created_at: string;
}
export async function submitEvent(
  db: DB,
  wid: string,
  data: { type: unknown; payload: unknown; idempotencyKey?: unknown },
) {
  if (!validEventType(data.type))
    throw new RelayError(
      400,
      "invalid_event_type",
      "Supply a valid event type.",
    );
  const key = data.idempotencyKey ?? null;
  if (
    key !== null &&
    (typeof key !== "string" || !key.trim() || key.length > 160)
  )
    throw new RelayError(
      400,
      "invalid_idempotency_key",
      "Use an idempotency key of 1–160 characters.",
    );
  const id = "evt_" + crypto.randomUUID(),
    now = iso();
  const payload = canonical(data.payload);
  const utf8 = new TextEncoder();
  if (utf8.encode(payload).length > 32768)
    throw new RelayError(
      413,
      "payload_too_large",
      "Keep the event payload under 32 KiB.",
    );
  const hash = await crypto.subtle.digest(
    "SHA-256",
    utf8.encode(data.type + "\n" + payload),
  );
  const fingerprint = Array.from(new Uint8Array(hash), (b) =>
    b.toString(16).padStart(2, "0"),
  ).join("");
  const writes = await db.batch([
    stmt(
      db,
      `INSERT INTO events(id,workspace_id,event_type,payload,idempotency_key,fingerprint,created_at)
      VALUES (?,?,?,?,?,?,?) ON CONFLICT(workspace_id,idempotency_key) DO NOTHING`,
      id,
      wid,
      data.type,
      payload,
      key,
      fingerprint,
      now,
    ),
    stmt(
      db,
      "INSERT INTO outbox(event_id,created_at) SELECT id,created_at FROM events WHERE id=?",
      id,
    ),
    stmt(
      db,
      `INSERT INTO outbox_targets(event_id,endpoint_id)
      SELECT ev.id,ep.id FROM events ev JOIN endpoints ep ON ep.workspace_id=ev.workspace_id
      WHERE ev.id=? AND ep.active=1 AND ep.verified=1 AND EXISTS (
        SELECT 1 FROM subscriptions s WHERE s.endpoint_id=ep.id AND s.event_type IN (ev.event_type,'*')
      )`,
      id,
    ),
  ]);
  if (!writes[0].meta.changes) {
    const prior = await stmt(
      db,
      "SELECT * FROM events WHERE workspace_id=? AND idempotency_key=?",
      wid,
      key,
    ).first<EventRow>();
    if (!prior || prior.fingerprint !== fingerprint)
      throw new RelayError(
        409,
        "idempotency_conflict",
        "This idempotency key belongs to a different event.",
      );
    return {
      event: {
        id: prior.id,
        type: prior.event_type,
        payload: JSON.parse(prior.payload),
        createdAt: prior.created_at,
      },
      duplicate: true,
    };
  }
  return {
    event: {
      id,
      type: data.type,
      payload: JSON.parse(payload),
      createdAt: now,
    },
    duplicate: false,
  };
}

export async function replayDelivery(db: DB, wid: string, did: string) {
  const now = iso();
  const changed = await stmt(
    db,
    `UPDATE deliveries
    SET status='queued',run_attempts=0,replay_count=replay_count+1,next_at=?,updated_at=?
    WHERE workspace_id=? AND id=? AND status='failed'`,
    now,
    now,
    wid,
    did,
  ).run();
  if (!changed.meta.changes) {
    const exists = await stmt(
      db,
      "SELECT id FROM deliveries WHERE workspace_id=? AND id=?",
      wid,
      did,
    ).first();
    if (!exists) throw missing();
    throw new RelayError(
      409,
      "replay_unavailable",
      "Only a failed delivery can be replayed.",
    );
  }
  return { id: did, status: "queued" };
}
