import { stmt, type DB } from "../../packages/db/db.ts";
import {
  RelayError,
  sendToReceiver,
  type Endpoint,
  type RelayEnv,
} from "./protocol.ts";

const LEASE_MS = 12_000;
const MAX_ATTEMPTS = 6;
const iso = (time = Date.now()) => new Date(time).toISOString();
const bounded = (limit: number) =>
  Number.isFinite(limit) ? Math.min(64, Math.max(1, Math.floor(limit))) : 32;

export async function dispatchOutbox(db: DB, limit = 32): Promise<number> {
  const { results } = await stmt(
    db,
    `SELECT event_id FROM outbox WHERE dispatched_at IS NULL
    ORDER BY created_at,event_id LIMIT ?`,
    bounded(limit),
  ).all<{ event_id: string }>();
  let count = 0;
  for (const { event_id } of results) {
    const now = iso();
    const writes = await db.batch([
      stmt(
        db,
        `INSERT INTO deliveries(id,workspace_id,event_id,endpoint_id,status,next_at,created_at,updated_at)
        SELECT o.event_id || '_' || t.endpoint_id,e.workspace_id,e.id,t.endpoint_id,'queued',?,?,?
        FROM outbox o JOIN events e ON e.id=o.event_id JOIN outbox_targets t ON t.event_id=o.event_id
        WHERE o.event_id=? AND o.dispatched_at IS NULL ON CONFLICT(event_id,endpoint_id) DO NOTHING`,
        now,
        now,
        now,
        event_id,
      ),
      stmt(
        db,
        "UPDATE outbox SET dispatched_at=? WHERE event_id=? AND dispatched_at IS NULL",
        now,
        event_id,
      ),
    ]);
    count += writes[1].meta.changes;
  }
  return count;
}

export async function dueDeliveryIds(db: DB, limit = 32): Promise<string[]> {
  const now = iso();
  const { results } = await stmt(
    db,
    `SELECT id FROM deliveries WHERE
    (status IN ('queued','retrying') AND next_at<=?) OR (status='processing' AND lease_until<=?)
    ORDER BY coalesce(next_at,lease_until),id LIMIT ?`,
    now,
    now,
    bounded(limit),
  ).all<{ id: string }>();
  return results.map((row) => row.id);
}

interface Claim {
  id: string;
  run_attempts: number;
  lease_token: string;
}
interface Envelope extends Endpoint {
  event_id: string;
  event_type: string;
  payload: string;
  created_at: string;
}
interface Outcome {
  code: number | null;
  retry: boolean;
  error: string | null;
  retryAfter?: string | null;
}

function backoff(runAttempts: number, retryAfter?: string | null) {
  const base = 500 * 2 ** Math.max(0, runAttempts - 1);
  const jitter = Math.floor(Math.random() * base * 0.2);
  if (!retryAfter) return base + jitter;
  const delay = /^\d+$/.test(retryAfter)
    ? Number(retryAfter) * 1000
    : Date.parse(retryAfter) - Date.now();
  return Math.max(
    base + jitter,
    Number.isNaN(delay) ? 0 : Math.min(30_000, delay),
  );
}

async function finish(
  db: DB,
  claim: Claim,
  outcome: Outcome,
  elapsed: number,
  expired = false,
) {
  const now = iso();
  const retry = outcome.retry && claim.run_attempts < MAX_ATTEMPTS;
  const next = retry
    ? iso(Date.now() + backoff(claim.run_attempts, outcome.retryAfter))
    : null;
  const status =
    outcome.error === null ? "delivered" : retry ? "retrying" : "failed";
  // Both writes have the same fence. A late response from an older send cannot
  // close a newer attempt or overwrite the delivery's state.
  const fence =
    "id=? AND status='processing' AND lease_token=? AND lease_until" +
    (expired ? "<=" : ">") +
    "?";
  const args = [claim.id, claim.lease_token, now];
  const writes = await db.batch([
    stmt(
      db,
      `UPDATE delivery_attempts SET status_code=?,duration_ms=?,error=?,finished_at=?
      WHERE id=? AND finished_at IS NULL AND EXISTS(SELECT 1 FROM deliveries WHERE ${fence})`,
      outcome.code,
      elapsed,
      outcome.error,
      now,
      claim.lease_token,
      ...args,
    ),
    stmt(
      db,
      `UPDATE deliveries SET status=?,next_at=?,lease_token=NULL,lease_until=NULL,updated_at=? WHERE ${fence}`,
      status,
      next,
      now,
      ...args,
    ),
  ]);
  return writes[1].meta.changes === 1;
}

export async function processDelivery(
  db: DB,
  env: RelayEnv,
  deliveryId: string,
): Promise<boolean> {
  const started = Date.now(),
    now = iso(started);
  const stale = await stmt(
    db,
    `SELECT id,run_attempts,lease_token,updated_at FROM deliveries
    WHERE id=? AND status='processing' AND lease_until<=?`,
    deliveryId,
    now,
  ).first<Claim & { updated_at: string }>();
  if (stale) {
    return finish(
      db,
      stale,
      {
        code: null,
        retry: true,
        error: "Worker lease expired; receiver outcome unknown.",
      },
      Math.max(0, started - Date.parse(stale.updated_at)),
      true,
    );
  }

  const token = crypto.randomUUID();
  const claimResult = await db.batch([
    stmt(
      db,
      `UPDATE deliveries SET status='processing',lease_token=?,lease_until=?,next_at=NULL,updated_at=?,
        attempt_count=attempt_count+1,run_attempts=run_attempts+1
      WHERE id=? AND status IN ('queued','retrying') AND next_at<=?`,
      token,
      iso(started + LEASE_MS),
      now,
      deliveryId,
      now,
    ),
    stmt(
      db,
      `INSERT INTO delivery_attempts(id,delivery_id,attempt_no,created_at,replay_no)
      SELECT lease_token,id,attempt_count,?,replay_count FROM deliveries WHERE id=? AND lease_token=?`,
      now,
      deliveryId,
      token,
    ),
  ]);
  if (claimResult[0].meta.changes !== 1) return false;
  const job = await stmt(
    db,
    `SELECT ep.id,ep.workspace_id,ep.destination,ep.signing_ciphertext,ep.receiver_mode,
      d.event_id,d.run_attempts,e.event_type,e.payload,e.created_at
    FROM deliveries d JOIN endpoints ep ON ep.id=d.endpoint_id AND ep.workspace_id=d.workspace_id
    JOIN events e ON e.id=d.event_id AND e.workspace_id=d.workspace_id WHERE d.id=? AND d.lease_token=?`,
    deliveryId,
    token,
  ).first<Envelope & { run_attempts: number }>();
  if (!job) return false;
  const body = JSON.stringify({
    id: job.event_id,
    type: job.event_type,
    createdAt: job.created_at,
    data: JSON.parse(job.payload),
  });
  let outcome: Outcome;
  try {
    const response = await sendToReceiver(db, env, job, job.event_id, body);
    const code = response.status;
    outcome = {
      code,
      retry: code === 408 || code === 429 || (code >= 500 && code < 600),
      error:
        code >= 200 && code < 300 ? null : "Receiver returned HTTP " + code,
      retryAfter: code === 429 ? response.headers.get("Retry-After") : null,
    };
    await response.body?.cancel();
  } catch (error) {
    const blocked =
      error instanceof RelayError && error.code === "destination_blocked";
    outcome = {
      code: null,
      retry: !blocked,
      error: blocked
        ? "Destination blocked."
        : "Receiver unavailable or timed out.",
    };
  }
  return finish(
    db,
    { id: deliveryId, lease_token: token, run_attempts: job.run_attempts },
    outcome,
    Date.now() - started,
  );
}

export async function processDue(
  db: DB,
  env: RelayEnv,
  options: { limit?: number; deliveryId?: string } = {},
) {
  const limit = bounded(options.limit ?? 16);
  const dispatched = await dispatchOutbox(db, limit);
  const ids = options.deliveryId
    ? [options.deliveryId]
    : await dueDeliveryIds(db, limit);
  let processed = 0;
  for (const id of ids) if (await processDelivery(db, env, id)) processed++;
  return { dispatched, processed };
}
