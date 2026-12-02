import { readSchema } from "../db/schema.ts";
import type { DB } from "../db/db.ts";
import { openPostgresDb } from "./index.ts";

export async function migratePostgres(db: DB) {
  const schema = readSchema();
  const ddl = schema
    .split(/;\s*(?:\n|$)/)
    .map((statement) => statement.trim())
    .filter(Boolean);
  const lock = db.prepare("SELECT pg_advisory_xact_lock(732592, 1)");
  await db.batch([lock, ...ddl.map((statement) => db.prepare(statement))]);
}

if (import.meta.main) {
  const url = process.env.DATABASE_URL;
  if (!url)
    throw new Error(
      "Set DATABASE_URL before running the PostgreSQL migration.",
    );
  const db = openPostgresDb(url);
  try {
    await migratePostgres(db);
    console.log("HookRelay PostgreSQL schema is ready.");
  } finally {
    await db.close();
  }
}
