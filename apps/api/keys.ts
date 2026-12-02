import { stmt, type DB } from "../../packages/db/db.ts";
import {
  after,
  choice,
  fail,
  field,
  id,
  iso,
  json,
  missing,
  type Data,
} from "./http.ts";
import { digest, random } from "./auth.ts";
const select = `SELECT id,name,prefix,scope,created_at AS "createdAt",expires_at AS "expiresAt",revoked_at AS "revokedAt",last_used_at AS "lastUsedAt" FROM api_keys WHERE workspace_id=?`;
const scopes = ["events:read", "events:write", "events:read-write"] as const;
export async function listKeys(db: DB, wid: string) {
  return json({
    keys: (
      await stmt(db, select + " ORDER BY created_at DESC,id DESC", wid).all()
    ).results,
  });
}
export async function createKey(db: DB, wid: string, data: Data) {
  const name = field(data, "name", 80),
    scope = choice(data.scope ?? "events:write", scopes, "key scope");
  const days = data.expiresInDays ?? 90;
  if (
    typeof days !== "number" ||
    !Number.isInteger(days) ||
    days < 1 ||
    days > 365
  )
    return fail(
      400,
      "invalid_expiry",
      "Choose a key lifetime between 1 and 365 days.",
    );
  const secret = "hr_live_" + random(),
    kid = id(),
    now = iso();
  const [, result] = await db.batch([
    stmt(db, "UPDATE workspaces SET name=name WHERE id=?", wid),
    stmt(
      db,
      `INSERT INTO api_keys(id,workspace_id,name,token_hash,prefix,scope,created_at,expires_at)
    SELECT ?,?,?,?,?,?,?,? WHERE (SELECT count(*) FROM api_keys WHERE workspace_id=? AND revoked_at IS NULL AND expires_at>?)<20`,
      kid,
      wid,
      name,
      await digest(secret),
      secret.slice(0, 16),
      scope,
      now,
      after(days * 86400),
      wid,
      now,
    ),
  ]);
  if (!result.meta.changes)
    return fail(
      429,
      "key_limit",
      "Revoke an active key before creating another.",
    );
  return json(
    { key: await stmt(db, select + " AND id=?", wid, kid).first(), secret },
    201,
  );
}
export async function revokeKey(db: DB, wid: string, kid: string) {
  const row = await stmt(
    db,
    "UPDATE api_keys SET revoked_at=coalesce(revoked_at,?) WHERE id=? AND workspace_id=?",
    iso(),
    kid,
    wid,
  ).run();
  return row.meta.changes ? json({ ok: true }) : missing();
}
export async function bearerWorkspace(
  request: Request,
  db: DB,
  scope: "read" | "write",
) {
  const token = (request.headers.get("authorization") || "").match(
    /^Bearer (hr_live_[a-f0-9]{64})$/i,
  )?.[1];
  if (!token)
    return fail(401, "invalid_api_key", "A valid bearer API key is required.");
  const key = await stmt(
    db,
    "SELECT id,workspace_id AS wid,scope FROM api_keys WHERE token_hash=? AND revoked_at IS NULL AND expires_at>?",
    await digest(token),
    iso(),
  ).first<{ id: string; wid: string; scope: string }>();
  if (!key)
    return fail(
      401,
      "invalid_api_key",
      "This API key is invalid, expired or revoked.",
    );
  if (key.scope !== "events:read-write" && key.scope !== "events:" + scope)
    return fail(
      403,
      "insufficient_scope",
      "This key does not have the required scope.",
    );
  await stmt(
    db,
    "UPDATE api_keys SET last_used_at=? WHERE id=? AND workspace_id=?",
    iso(),
    key.id,
    key.wid,
  ).run();
  return key.wid;
}
