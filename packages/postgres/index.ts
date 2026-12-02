import { DrizzleQueryError, sql, type SQL, type SQLChunk } from "drizzle-orm";
import { drizzle } from "drizzle-orm/postgres-js";
import postgres from "postgres";
import type { DB, Statement } from "../db/db.ts";

type Value = string | number | null;
type WriteResult = { meta: { changes: number } };
type RawResult =
  (unknown[] & { count: number }) | { rows: unknown[]; affectedRows?: number };
type Executor = { execute(query: SQL): PromiseLike<RawResult> };
type PgConnection = Executor & {
  transaction<T>(run: (tx: Executor) => Promise<T>): Promise<T>;
};

// API statements use positional question marks. Values stay bound parameters in
// the PostgreSQL driver, including search text containing quotes or question marks.
function bindQuery(source: string, values: Value[]): SQL {
  const chunks: SQLChunk[] = [];
  let offset = 0;
  let parameter = 0;
  for (const match of source.matchAll(/'(?:''|[^'])*'|"(?:""|[^"])*"|\?/g)) {
    if (match[0] !== "?") continue;
    if (parameter >= values.length) throw new Error("Missing SQL parameter");
    chunks.push(
      sql.raw(source.slice(offset, match.index)),
      sql.param(values[parameter++]),
    );
    offset = match.index + 1;
  }
  if (parameter !== values.length) throw new Error("Unexpected SQL parameter");
  chunks.push(sql.raw(source.slice(offset)));
  return sql.join(chunks, sql.empty());
}

class PostgresStatement implements Statement {
  readonly connection: Executor;
  readonly source: string;
  readonly values: Value[];

  constructor(connection: Executor, source: string, values: Value[] = []) {
    this.connection = connection;
    this.source = source;
    this.values = values;
  }

  bind(...values: Value[]) {
    return new PostgresStatement(this.connection, this.source, values);
  }

  async execute(connection = this.connection) {
    try {
      const result = await connection.execute(
        bindQuery(this.source, this.values),
      );
      return Array.isArray(result)
        ? { rows: result, changes: result.count }
        : { rows: result.rows, changes: result.affectedRows ?? 0 };
    } catch (error) {
      // Keep SQLSTATE available to API conflict handling. The Drizzle wrapper
      // includes query parameter values in its message; never expose that wrapper.
      if (error instanceof DrizzleQueryError && error.cause instanceof Error)
        throw error.cause;
      throw error;
    }
  }

  async first<T>() {
    const { rows } = await this.execute();
    return (rows[0] as T | undefined) ?? null;
  }

  async all<T>() {
    const { rows } = await this.execute();
    return { results: rows as T[] };
  }

  async run() {
    const { changes } = await this.execute();
    return { meta: { changes } };
  }
}

export function adaptPostgres(connection: PgConnection): DB {
  return {
    prepare: (source) => new PostgresStatement(connection, source),
    batch: (statements) =>
      connection.transaction(async (tx) => {
        const results: WriteResult[] = [];
        for (const statement of statements) {
          if (
            !(statement instanceof PostgresStatement) ||
            statement.connection !== connection
          )
            throw new Error(
              "Cannot batch statements from different database connections",
            );
          const { changes } = await statement.execute(tx);
          results.push({ meta: { changes } });
        }
        return results;
      }),
  };
}

export function openPostgresDb(url: string): DB & { close(): Promise<void> } {
  const client = postgres(url, { max: 10 });
  return { ...adaptPostgres(drizzle(client)), close: () => client.end() };
}
