import { mkdirSync, writeFileSync } from "node:fs";
import { readSchema } from "../packages/db/schema.ts";
// The first migration is frozen after publication. Add a new migration for later revisions.
const path = "drizzle/0000_hookrelay.sql";
mkdirSync("drizzle/meta", { recursive: true });
writeFileSync(
  path,
  readSchema()
    .trim()
    .split(/;\s*(?:\n|$)/)
    .filter(Boolean)
    .join(";\n--> statement-breakpoint\n") + ";\n",
  { flag: "wx" },
);
writeFileSync(
  "drizzle/meta/_journal.json",
  JSON.stringify(
    {
      version: "7",
      dialect: "sqlite",
      entries: [
        {
          idx: 0,
          version: "6",
          when: 1796187600000,
          tag: "0000_hookrelay",
          breakpoints: true,
        },
      ],
    },
    null,
    2,
  ) + "\n",
  { flag: "wx" },
);
