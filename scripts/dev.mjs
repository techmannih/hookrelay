import next from "next";
import { resolve } from "node:path";
import { serve } from "./node-server.mjs";
const app = next({ dev: true, dir: resolve("apps/web"), webpack: true });
await app.prepare();
await serve({ ui: app.getRequestHandler() });
