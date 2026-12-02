import { randomBytes, randomUUID } from "node:crypto";
import { mkdir, readFile, writeFile, link, unlink } from "node:fs/promises";
import { resolve, dirname } from "node:path";

async function masterKey() {
  if (process.env.RELAY_MASTER_KEY) return process.env.RELAY_MASTER_KEY;
  if (process.env.DATABASE_URL || process.env.NODE_ENV === "production")
    throw new Error("Set RELAY_MASTER_KEY for this deployment.");
  const path = resolve(".data/receiver-master.key");
  await mkdir(dirname(path), { recursive: true, mode: 0o700 });
  const tmp = path + "." + randomUUID();
  try {
    try {
      return (await readFile(path, "utf8")).trim();
    } catch (e) {
      if (e.code !== "ENOENT") throw e;
    }
    await writeFile(tmp, randomBytes(32).toString("base64"), {
      mode: 0o600,
      flag: "wx",
    });
    try {
      await link(tmp, path);
    } catch (e) {
      if (e.code !== "EEXIST") throw e;
    }
    return (await readFile(path, "utf8")).trim();
  } finally {
    await unlink(tmp).catch((e) => {
      if (e.code !== "ENOENT") throw e;
    });
  }
}
export async function openRuntime() {
  const key = await masterKey();
  let db;
  if (process.env.DATABASE_URL) {
    const { openPostgresDb } = await import("../packages/postgres/index.ts");
    db = openPostgresDb(process.env.DATABASE_URL);
  } else {
    const { openLocalDb } = await import("../packages/db/local.ts");
    const path = resolve(process.env.HOOKRELAY_DB || ".data/hookrelay.sqlite");
    await mkdir(dirname(path), { recursive: true });
    db = openLocalDb(path);
  }
  const env = {
    DB: db,
    RELAY_MASTER_KEY: key,
    RELAY_LOCAL_RECEIVER_ORIGIN:
      process.env.RELAY_LOCAL_RECEIVER_ORIGIN ||
      "http://127.0.0.1:" + (process.env.PORT || 3457),
  };
  return { db, env, close: () => db.close() };
}
