import { readFileSync } from "node:fs";
export function readSchema(): string {
  return ["../../apps/api/schema.sql", "./relay.sql"]
    .map((path) => readFileSync(new URL(path, import.meta.url), "utf8"))
    .join("\n");
}
