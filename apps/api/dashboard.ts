import { stmt, type DB } from "../../packages/db/db.ts";
import { choice, fail, missing } from "./http.ts";

export const modes = [
  "success",
  "failure",
  "timeout",
  "rate_limit",
  "bad_request",
  "redirect",
] as const;
export const statuses = [
  "queued",
  "processing",
  "retrying",
  "delivered",
  "failed",
] as const;
export async function endpoints(db: DB, wid: string) {
  const { results } = await stmt(
    db,
    `SELECT e.id,e.name,e.active,e.verified,e.receiver_mode AS mode,e.created_at AS "createdAt",s.event_type AS subscription
    FROM endpoints e LEFT JOIN subscriptions s ON s.endpoint_id=e.id WHERE e.workspace_id=? ORDER BY e.created_at,e.name,s.event_type`,
    wid,
  ).all<{
    id: string;
    name: string;
    active: number;
    verified: number;
    mode: string;
    createdAt: string;
    subscription: string | null;
  }>();
  const records = new Map<
    string,
    {
      id: string;
      name: string;
      active: boolean;
      verified: boolean;
      mode: string;
      createdAt: string;
      url: string;
      subscriptions: string[];
    }
  >();
  for (const row of results) {
    if (!records.has(row.id))
      records.set(row.id, {
        id: row.id,
        name: row.name,
        mode: row.mode.replaceAll("-", "_"),
        url: "/internal/receivers/" + row.id,
        active: !!row.active,
        verified: !!row.verified,
        createdAt: row.createdAt,
        subscriptions: [],
      });
    if (row.subscription)
      records.get(row.id)!.subscriptions.push(row.subscription);
  }
  return [...records.values()];
}
type Delivery = {
  id: string;
  eventId: string;
  eventType: string;
  endpointId: string;
  endpointName: string;
  status: string;
  attemptCount: number;
  lastStatusCode: number | null;
  nextAttemptAt: string | null;
  createdAt: string;
  updatedAt: string;
};
const deliverySql = `SELECT d.id,d.event_id AS "eventId",e.event_type AS "eventType",ep.id AS "endpointId",ep.name AS "endpointName",d.status,
  d.attempt_count AS "attemptCount",d.next_at AS "nextAttemptAt",d.created_at AS "createdAt",d.updated_at AS "updatedAt",
  (SELECT a.status_code FROM delivery_attempts a WHERE a.delivery_id=d.id ORDER BY a.attempt_no DESC LIMIT 1) AS "lastStatusCode"
  FROM deliveries d JOIN events e ON e.id=d.event_id JOIN endpoints ep ON ep.id=d.endpoint_id WHERE d.workspace_id=?`;
type EventRow = {
  id: string;
  type: string;
  payload: string;
  createdAt: string;
  dispatchedAt: string | null;
  deliveries: number;
  delivered: number;
  failed: number;
  retrying: number;
  processing: number;
  queued: number;
};
const eventSql = `SELECT e.id,e.event_type AS type,e.payload,e.created_at AS "createdAt",o.dispatched_at AS "dispatchedAt",count(d.id) AS deliveries,
  SUM(CASE WHEN d.status='delivered' THEN 1 ELSE 0 END) AS delivered,SUM(CASE WHEN d.status='failed' THEN 1 ELSE 0 END) AS failed,
  SUM(CASE WHEN d.status='retrying' THEN 1 ELSE 0 END) AS retrying,SUM(CASE WHEN d.status='processing' THEN 1 ELSE 0 END) AS processing,
  SUM(CASE WHEN d.status='queued' THEN 1 ELSE 0 END) AS queued
  FROM events e LEFT JOIN outbox o ON o.event_id=e.id LEFT JOIN deliveries d ON d.event_id=e.id WHERE e.workspace_id=?`;
const group =
  " GROUP BY e.id,e.event_type,e.payload,e.created_at,o.dispatched_at";
function eventRow(row: EventRow) {
  const counts = {
    deliveries: Number(row.deliveries),
    delivered: Number(row.delivered),
    failed: Number(row.failed),
  };
  const status = counts.failed
    ? "failed"
    : Number(row.retrying)
      ? "retrying"
      : Number(row.processing)
        ? "processing"
        : counts.deliveries > 0 && counts.deliveries === counts.delivered
          ? "delivered"
          : !counts.deliveries && row.dispatchedAt
            ? "no_matches"
            : "queued";
  return {
    id: row.id,
    type: row.type,
    payload: JSON.parse(row.payload),
    createdAt: row.createdAt,
    ...counts,
    status,
  };
}
const filterQ = (q: string) =>
  "%" + q.trim().slice(0, 180).replace(/[!%_]/g, "!$&") + "%";
function cursor(value: string | null) {
  if (!value) return null;
  const [ts, id, extra] = value.split("|");
  if (extra || !id || !Number.isFinite(Date.parse(ts)))
    return fail(400, "invalid_cursor", "This page cursor is invalid.");
  return [ts, ts, id];
}
export async function listEvents(db: DB, wid: string, query: URLSearchParams) {
  let sql = eventSql;
  const args = [wid],
    q = query.get("q"),
    c = cursor(query.get("cursor"));
  if (q) {
    sql +=
      " AND (lower(e.event_type) LIKE lower(?) ESCAPE '!' OR lower(e.id) LIKE lower(?) ESCAPE '!')";
    args.push(filterQ(q), filterQ(q));
  }
  if (c) {
    sql += " AND (e.created_at<? OR (e.created_at=? AND e.id<?))";
    args.push(...c);
  }
  const rows = (
    await stmt(
      db,
      sql + group + " ORDER BY e.created_at DESC,e.id DESC LIMIT 51",
      ...args,
    ).all<EventRow>()
  ).results;
  const page = rows.slice(0, 50).map(eventRow),
    last = page[page.length - 1];
  return {
    events: page,
    nextCursor: rows.length > 50 ? last.createdAt + "|" + last.id : null,
  };
}
export async function listDeliveries(
  db: DB,
  wid: string,
  query: URLSearchParams,
) {
  let sql = deliverySql;
  const args = [wid],
    q = query.get("q"),
    c = cursor(query.get("cursor"));
  if (query.get("status")) {
    sql += " AND d.status=?";
    args.push(choice(query.get("status"), statuses, "delivery status"));
  }
  if (q) {
    sql +=
      " AND (lower(e.event_type) LIKE lower(?) ESCAPE '!' OR lower(ep.name) LIKE lower(?) ESCAPE '!' OR lower(d.id) LIKE lower(?) ESCAPE '!' OR lower(e.id) LIKE lower(?) ESCAPE '!')";
    args.push(...Array(4).fill(filterQ(q)));
  }
  if (c) {
    sql += " AND (d.updated_at<? OR (d.updated_at=? AND d.id<?))";
    args.push(...c);
  }
  const rows = (
    await stmt(
      db,
      sql + " ORDER BY d.updated_at DESC,d.id DESC LIMIT 51",
      ...args,
    ).all<Delivery>()
  ).results;
  const deliveries = rows.slice(0, 50),
    last = deliveries[deliveries.length - 1];
  return {
    deliveries,
    nextCursor: rows.length > 50 ? last.updatedAt + "|" + last.id : null,
  };
}
const attemptSql = `SELECT a.id,a.delivery_id AS "deliveryId",a.attempt_no AS number,a.replay_no AS "replayNumber",a.status_code AS "statusCode",
  a.duration_ms AS "durationMs",a.error,a.created_at AS "createdAt",a.finished_at AS "finishedAt"
  FROM delivery_attempts a JOIN deliveries d ON d.id=a.delivery_id WHERE d.workspace_id=?`;
export async function eventDetail(db: DB, wid: string, eid: string) {
  const row = await stmt(
    db,
    eventSql + " AND e.id=?" + group,
    wid,
    eid,
  ).first<EventRow>();
  if (!row) return missing();
  const [ds, as] = await Promise.all([
    stmt(
      db,
      deliverySql + " AND e.id=? ORDER BY d.created_at,d.id",
      wid,
      eid,
    ).all<Delivery>(),
    stmt(
      db,
      attemptSql + " AND d.event_id=? ORDER BY a.created_at,a.attempt_no,a.id",
      wid,
      eid,
    ).all(),
  ]);
  return { event: eventRow(row), deliveries: ds.results, attempts: as.results };
}
export async function deliveryDetail(db: DB, wid: string, did: string) {
  const delivery = await stmt(
    db,
    deliverySql + " AND d.id=?",
    wid,
    did,
  ).first<Delivery>();
  if (!delivery) return missing();
  const [row, as] = await Promise.all([
    stmt(
      db,
      eventSql + " AND e.id=?" + group,
      wid,
      delivery.eventId,
    ).first<EventRow>(),
    stmt(db, attemptSql + " AND d.id=? ORDER BY a.attempt_no", wid, did).all(),
  ]);
  return { delivery, event: eventRow(row!), attempts: as.results };
}
export async function overview(db: DB, wid: string, hours: number) {
  if (hours !== 24 && hours !== 168)
    return fail(400, "invalid_period", "Choose the past 24 hours or 7 days.");
  const now = new Date();
  now.setUTCMinutes(0, 0, 0);
  const start = now.getTime() - (hours - 1) * 3600000,
    startIso = new Date(start).toISOString();
  const endIso = new Date(now.getTime() + 3600000).toISOString();
  const [counts, eventCount, latest, eps] = await Promise.all([
    stmt(
      db,
      `SELECT substr(created_at,1,13) AS hour,status,count(*) AS n FROM deliveries
      WHERE workspace_id=? AND created_at>=? AND created_at<? GROUP BY substr(created_at,1,13),status`,
      wid,
      startIso,
      endIso,
    ).all<{ hour: string; status: string; n: number }>(),
    stmt(
      db,
      "SELECT count(*) AS n FROM events WHERE workspace_id=? AND created_at>=? AND created_at<?",
      wid,
      startIso,
      endIso,
    ).first<{ n: number }>(),
    stmt(
      db,
      deliverySql +
        " AND d.created_at>=? AND d.created_at<? ORDER BY d.updated_at DESC,d.id DESC LIMIT 10",
      wid,
      startIso,
      endIso,
    ).all<Delivery>(),
    endpoints(db, wid),
  ]);
  const series = Array.from({ length: hours }, (_, i) => ({
    hour: new Date(start + i * 3600000).toISOString(),
    delivered: 0,
    failed: 0,
    retrying: 0,
    queued: 0,
  }));
  const totals = {
    events: Number(eventCount?.n || 0),
    deliveries: 0,
    delivered: 0,
    failed: 0,
    retrying: 0,
    queued: 0,
    successRate: null as number | null,
  };
  for (const row of counts.results) {
    const key =
      row.status === "processing"
        ? "queued"
        : (row.status as "delivered" | "failed" | "retrying" | "queued");
    const bucket = series[(Date.parse(row.hour + ":00:00Z") - start) / 3600000];
    if (!bucket) continue;
    bucket[key] += Number(row.n);
    totals[key] += Number(row.n);
    totals.deliveries += Number(row.n);
  }
  const completed = totals.delivered + totals.failed;
  if (completed)
    totals.successRate =
      Math.round((totals.delivered / completed) * 10000) / 100;
  return { hours, totals, series, deliveries: latest.results, endpoints: eps };
}
