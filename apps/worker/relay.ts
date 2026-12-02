import { stmt, type DB } from "../../packages/db/db.ts";
import { RelayError } from "./protocol.ts";

const iso = () => new Date().toISOString();
const validType = (value: unknown): value is string =>
  typeof value === "string" && /^[A-Za-z][A-Za-z0-9_.:-]{0,99}$/.test(value);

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
  if (!validType(data.type))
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
