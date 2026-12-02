import type { DB, Statement } from "../../packages/db/db.ts";
import { stmt } from "../../packages/db/db.ts";
import type { Data } from "./http.ts";
import { after, fail, field, id, iso, json } from "./http.ts";
import type { RelayEnv } from "./index.ts";
import { sampleHistory } from "./seed.ts";

type User = { id: string; name: string; email: string };
type Workspace = { id: string; name: string; demo: boolean };
export type Session = { user: User; workspace: Workspace };
const seconds = 7 * 86400;
const utf8 = new TextEncoder();
const hex = (bytes: ArrayBuffer | Uint8Array) =>
  Array.from(new Uint8Array(bytes as ArrayBuffer), (n) =>
    n.toString(16).padStart(2, "0"),
  ).join("");
export const random = () => hex(crypto.getRandomValues(new Uint8Array(32)));
export const digest = async (value: string) =>
  hex(await crypto.subtle.digest("SHA-256", utf8.encode(value)));
function emailOf(data: Data) {
  const email = field(data, "email", 254).toLowerCase();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email))
    fail(400, "invalid_email", "Enter a valid email address.");
  return email;
}
function passwordOf(data: Data, creating: boolean) {
  const password = data.password;
  if (
    typeof password !== "string" ||
    password.length > 256 ||
    password.length < (creating ? 10 : 1)
  )
    return fail(
      400,
      "invalid_password",
      "Use a password between 10 and 256 characters.",
    );
  return password;
}
// The iteration count is recorded with each hash. Worker's Web Crypto limits PBKDF2 to 100k iterations.
async function passwordBits(password: string, saltHex: string, rounds: number) {
  const key = await crypto.subtle.importKey(
    "raw",
    utf8.encode(password),
    "PBKDF2",
    false,
    ["deriveBits"],
  );
  const salt = Uint8Array.from(saltHex.match(/../g)!, (h) => parseInt(h, 16));
  return hex(
    await crypto.subtle.deriveBits(
      { name: "PBKDF2", hash: "SHA-256", salt, iterations: rounds },
      key,
      256,
    ),
  );
}
async function hashPassword(password: string) {
  const salt = hex(crypto.getRandomValues(new Uint8Array(16)));
  return `pbkdf2:100000:${salt}:${await passwordBits(password, salt, 100000)}`;
}
async function passwordMatches(password: string, hash: string | null) {
  const [scheme, count, salt, stored] = (
    hash || "pbkdf2:100000:161bcd4536dce38e17017097491b4a2f:" + "0".repeat(64)
  ).split(":");
  if (scheme !== "pbkdf2") return false;
  const actual = await passwordBits(password, salt, Number(count));
  let diff = stored.length ^ actual.length;
  for (let i = 0; i < actual.length; i++)
    diff |= actual.charCodeAt(i) ^ stored.charCodeAt(i);
  return !!hash && diff === 0;
}
function cookie(request: Request, token: string, age: number) {
  const secure = new URL(request.url).protocol === "https:" ? "; Secure" : "";
  return `hr_session=${token}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${age}${secure}`;
}
const cookieToken = (request: Request) =>
  (request.headers.get("cookie") || "").match(
    /(?:^|;\s*)hr_session=([0-9a-f]{64})(?:;|$)/,
  )?.[1];
export async function throttle(
  db: DB,
  key: string,
  max: number,
  windowSeconds: number,
) {
  const now = Math.floor(Date.now() / 1000);
  const result = await stmt(
    db,
    `INSERT INTO auth_limits(bucket,count,expires_at) VALUES (?,1,?)
    ON CONFLICT(bucket) DO UPDATE SET count=CASE WHEN auth_limits.expires_at<=? THEN 1 ELSE auth_limits.count+1 END,
    expires_at=CASE WHEN auth_limits.expires_at<=? THEN excluded.expires_at ELSE auth_limits.expires_at END RETURNING count`,
    await digest(key),
    now + windowSeconds,
    now,
    now,
  ).first<{ count: number }>();
  if ((result?.count ?? 0) > max)
    fail(
      429,
      "too_many_requests",
      "Too many attempts. Please try again later.",
    );
}
export async function session(request: Request, db: DB): Promise<Session> {
  const token = cookieToken(request);
  if (token) {
    const row = await stmt(
      db,
      `SELECT u.id,u.name,u.email,w.id AS wid,w.name AS wname,w.demo FROM sessions s
      JOIN users u ON u.id=s.user_id JOIN workspaces w ON w.id=s.workspace_id
      JOIN members m ON m.workspace_id=w.id AND m.user_id=u.id WHERE s.token_hash=? AND s.expires_at>?`,
      await digest(token),
      iso(),
    ).first<User & { wid: string; wname: string; demo: number }>();
    if (row)
      return {
        user: { id: row.id, name: row.name, email: row.email },
        workspace: { id: row.wid, name: row.wname, demo: !!row.demo },
      };
  }
  return fail(401, "sign_in_required", "Sign in to open your workspace.");
}
async function start(
  request: Request,
  db: DB,
  user: User,
  workspace: Workspace,
  writes: Statement[] = [],
) {
  const token = random();
  writes.push(
    stmt(
      db,
      "INSERT INTO sessions VALUES (?,?,?,?)",
      await digest(token),
      workspace.id,
      user.id,
      after(seconds),
    ),
  );
  await db.batch(writes);
  return json({ user, workspace }, 200, {
    "Set-Cookie": cookie(request, token, seconds),
  });
}
const ip = (request: Request) =>
  request.headers.get("cf-connecting-ip") || "local";
export async function account(
  request: Request,
  env: RelayEnv,
  data: Data,
  mode: "signup" | "login" | "demo",
) {
  const db = env.DB;
  if (mode === "login") {
    const email = emailOf(data);
    await throttle(db, "login:" + email + ":" + ip(request), 15, 900);
    const row = await stmt(
      db,
      `SELECT u.id,u.name,u.email,u.password_hash,w.id AS wid,w.name AS wname,w.demo
      FROM users u JOIN members m ON m.user_id=u.id JOIN workspaces w ON w.id=m.workspace_id
      WHERE u.email=? ORDER BY w.created_at LIMIT 1`,
      email,
    ).first<
      User & {
        password_hash: string | null;
        wid: string;
        wname: string;
        demo: number;
      }
    >();
    if (
      !(await passwordMatches(
        passwordOf(data, false),
        row?.password_hash ?? null,
      )) ||
      !row
    )
      return fail(401, "invalid_credentials", "Check your email and password.");
    return start(
      request,
      db,
      { id: row.id, name: row.name, email: row.email },
      { id: row.wid, name: row.wname, demo: !!row.demo },
    );
  }
  const isDemo = mode === "demo";
  if (isDemo && cookieToken(request)) {
    try {
      const current = await session(request, db);
      if (current.workspace.demo) return json(current);
    } catch (error) {
      if (!(
        error instanceof Error &&
        "status" in error &&
        error.status === 401
      ))
        throw error;
    }
  }
  await throttle(db, mode + ":" + ip(request), isDemo ? 30 : 20, 3600);
  const user = {
    id: id(),
    name: isDemo ? "Alex Chen" : field(data, "name", 80),
    email: isDemo ? "demo+" + id() + "@example.test" : emailOf(data),
  };
  const workspace = {
    id: id(),
    name: isDemo ? "Relay Studio" : field(data, "workspaceName", 80),
    demo: isDemo,
  };
  const password = isDemo ? null : await hashPassword(passwordOf(data, true));
  if (
    !isDemo &&
    (await stmt(db, "SELECT id FROM users WHERE email=?", user.email).first())
  )
    return fail(409, "account_exists", "This email already has an account.");
  const writes = [
    stmt(
      db,
      "INSERT INTO users VALUES (?,?,?,?)",
      user.id,
      user.name,
      user.email,
      password,
    ),
    stmt(
      db,
      "INSERT INTO workspaces VALUES (?,?,?,?)",
      workspace.id,
      workspace.name,
      isDemo ? 1 : 0,
      iso(),
    ),
    stmt(db, "INSERT INTO members VALUES (?,?)", workspace.id, user.id),
  ];
  if (isDemo) writes.push(...(await sampleHistory(env, workspace.id)));
  return start(request, db, user, workspace, writes);
}
export async function logout(request: Request, db: DB) {
  const token = cookieToken(request);
  if (token)
    await stmt(
      db,
      "DELETE FROM sessions WHERE token_hash=?",
      await digest(token),
    ).run();
  return json({ ok: true }, 200, { "Set-Cookie": cookie(request, "", 0) });
}
