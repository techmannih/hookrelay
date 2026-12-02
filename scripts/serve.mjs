import worker from "../dist/server/index.js";
import { serve } from "./node-server.mjs";
await serve({ assetFetch: (request) => worker.fetch(request, {}) });
