import { DatabaseSync } from "node:sqlite";
import { readSchema } from "./schema.ts";
import type { DB, Statement } from "./db.ts";

class LocalStatement implements Statement {
  db: DatabaseSync;
  sql: string;
  values: (string | number | null)[];

  constructor(
    db: DatabaseSync,
    sql: string,
    values: (string | number | null)[] = [],
  ) {
    this.db = db;
    this.sql = sql;
    this.values = values;
  }
  bind(...values: (string | number | null)[]) {
    return new LocalStatement(this.db, this.sql, values);
  }
  async first<T>() {
    return (this.db.prepare(this.sql).get(...this.values) as T) ?? null;
  }
  async all<T>() {
    return { results: this.db.prepare(this.sql).all(...this.values) as T[] };
  }
  execute() {
    const result = this.db.prepare(this.sql).run(...this.values);
    return { meta: { changes: Number(result.changes) } };
  }
  async run() {
    return this.execute();
  }
}

export function openLocalDb(path = ":memory:"): DB & { close(): void } {
  const sqlite = new DatabaseSync(path);
  sqlite.exec(
    "PRAGMA foreign_keys = ON; PRAGMA journal_mode = WAL; PRAGMA busy_timeout = 5000;",
  );
  sqlite.exec(readSchema());
  return {
    prepare: (sql) => new LocalStatement(sqlite, sql),
    async batch(statements) {
      sqlite.exec("BEGIN IMMEDIATE");
      try {
        const result = statements.map((statement) =>
          (statement as LocalStatement).execute(),
        );
        sqlite.exec("COMMIT");
        return result;
      } catch (error) {
        sqlite.exec("ROLLBACK");
        throw error;
      }
    },
    close: () => sqlite.close(),
  };
}
