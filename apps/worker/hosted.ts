import { stmt, type DB } from "../../packages/db/db.ts";
import { processDue } from "./queue.ts";
import type { RelayEnv } from "./protocol.ts";

async function nextWork(db: DB) {
  const result = await stmt(
    db,
    `SELECT min(ready) AS ready FROM (
 SELECT min(created_at) AS ready FROM outbox WHERE dispatched_at IS NULL
 UNION ALL SELECT min(next_at) AS ready FROM deliveries WHERE status IN ('queued','retrying')
 UNION ALL SELECT min(lease_until) AS ready FROM deliveries WHERE status='processing') AS due`,
  ).first<{ ready: string | null }>();
  return result?.ready ? Date.parse(result.ready) : null;
}
// A Worker can spend a short post-response window dispatching due retries.
// SQL owns progress across windows and a Node worker can run continuously.
export async function wakeHosted(db: DB, env: RelayEnv) {
  const until = Date.now() + 24000;
  for (let turn = 0; turn < 18; turn++) {
    const next = await nextWork(db);
    if (next === null || next > until || Date.now() > until) return;
    if (next > Date.now())
      await new Promise((resolve) => setTimeout(resolve, next - Date.now()));
    await processDue(db, env, { limit: 4 });
  }
}
