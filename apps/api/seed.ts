import { stmt, type Statement } from "../../packages/db/db.ts";
import { prepareEndpointSecret } from "../worker/relay.ts";
import { id } from "./http.ts";
import type { RelayEnv } from "./index.ts";

type Value = string | number | null;
export async function sampleHistory(
  env: RelayEnv,
  wid: string,
): Promise<Statement[]> {
  const db = env.DB,
    writes: Statement[] = [];
  // Keep each prepared statement below D1's 100-variable limit and issue a single transaction.
  function insert(table: string, columns: string[], rows: Value[][]) {
    const size = Math.floor(95 / columns.length);
    for (let start = 0; start < rows.length; start += size) {
      const chunk = rows.slice(start, start + size);
      const tuple = "(" + columns.map(() => "?").join(",") + ")";
      writes.push(
        stmt(
          db,
          `INSERT INTO ${table} (${columns.join(",")}) VALUES ${chunk.map(() => tuple).join(",")}`,
          ...chunk.flat(),
        ),
      );
    }
  }
  const now = Date.now(),
    stamp = (n: number) => new Date(n).toISOString();
  const endpoints = [
    {
      id: "ep_" + id(),
      name: "Commerce API",
      types: ["order.created", "order.updated"],
    },
    {
      id: "ep_" + id(),
      name: "Billing service",
      types: ["payment.succeeded", "payment.failed"],
    },
    {
      id: "ep_" + id(),
      name: "Customer sync",
      types: ["customer.created", "customer.updated"],
    },
  ];
  const added = stamp(now - 3 * 86400000);
  for (const ep of endpoints) {
    const secret = await prepareEndpointSecret(env, wid, ep.id);
    insert(
      "endpoints",
      [
        "id",
        "workspace_id",
        "name",
        "destination",
        "active",
        "verified",
        "receiver_mode",
        "signing_ciphertext",
        "created_at",
        "verified_at",
      ],
      [[ep.id, wid, ep.name, "demo", 1, 1, "success", secret, added, added]],
    );
    insert(
      "subscriptions",
      ["endpoint_id", "event_type"],
      ep.types.map((type) => [ep.id, type]),
    );
  }
  const events: Value[][] = [],
    outbox: Value[][] = [],
    targets: Value[][] = [],
    deliveries: Value[][] = [],
    attempts: Value[][] = [],
    receipts: Value[][] = [];
  // Historical illustrations are actual stored records belonging to this sample workspace.
  // Uneven volumes across the day give the dashboard a realistic incident and recovery shape.
  let sequence = 0;
  for (let hour = 23; hour >= 0; hour--) {
    const volume = 1 + ((hour * 7 + 3) % 5);
    for (let j = 0; j < volume; j++) {
      sequence++;
      const ep = endpoints[(sequence + hour) % endpoints.length];
      const type = ep.types[sequence % ep.types.length],
        eventId = "evt_" + id(),
        deliveryId = "del_" + id();
      const occurred = now - hour * 3600000 - (j * 43 + 15) * 1000;
      const created = stamp(occurred),
        failed = sequence % 13 === 0 || (hour === 0 && j === 1);
      const retrying = hour === 0 && j === 2;
      const retried = !failed && !retrying && sequence % 7 === 0;
      const status = failed ? "failed" : retrying ? "retrying" : "delivered";
      const count = retried ? 2 : 1,
        next = retrying ? stamp(now + 45000) : null;
      const payload = type.startsWith("order.")
        ? {
            order_id: "ord_" + (8000 + sequence),
            total: 24 + sequence,
            currency: "USD",
          }
        : type.startsWith("payment.")
          ? {
              invoice_id: "inv_" + (4000 + sequence),
              amount: 19 + sequence,
              currency: "USD",
            }
          : { customer_id: "cus_" + (7000 + sequence), source: "storefront" };
      const body = JSON.stringify(payload);
      const finish = stamp(occurred + 50 + ((sequence * 7) % 175));
      events.push([eventId, wid, type, body, null, "sample-history", created]);
      outbox.push([eventId, created, created]);
      targets.push([eventId, ep.id]);
      deliveries.push([
        deliveryId,
        wid,
        eventId,
        ep.id,
        status,
        count,
        count,
        next,
        created,
        finish,
      ]);
      for (let n = 1; n <= count; n++) {
        const code = failed
          ? 400
          : retrying || (retried && n === 1)
            ? 503
            : 200;
        const start = stamp(occurred + (n - 1) * 50),
          end = stamp(occurred + (n - 1) * 50 + 60 + ((sequence * 7) % 100));
        attempts.push([
          id(),
          deliveryId,
          n,
          code,
          Date.parse(end) - Date.parse(start),
          code >= 400 ? "Receiver returned HTTP " + code : null,
          start,
          end,
        ]);
      }
      if (status === "delivered") receipts.push([ep.id, eventId, finish]);
    }
  }
  insert(
    "events",
    [
      "id",
      "workspace_id",
      "event_type",
      "payload",
      "idempotency_key",
      "fingerprint",
      "created_at",
    ],
    events,
  );
  insert("outbox", ["event_id", "created_at", "dispatched_at"], outbox);
  insert("outbox_targets", ["event_id", "endpoint_id"], targets);
  insert(
    "deliveries",
    [
      "id",
      "workspace_id",
      "event_id",
      "endpoint_id",
      "status",
      "attempt_count",
      "run_attempts",
      "next_at",
      "created_at",
      "updated_at",
    ],
    deliveries,
  );
  insert(
    "delivery_attempts",
    [
      "id",
      "delivery_id",
      "attempt_no",
      "status_code",
      "duration_ms",
      "error",
      "created_at",
      "finished_at",
    ],
    attempts,
  );
  insert(
    "receiver_receipts",
    ["endpoint_id", "event_id", "created_at"],
    receipts,
  );
  return writes;
}
