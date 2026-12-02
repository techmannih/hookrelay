import { createServer } from "node:http";
import { Readable } from "node:stream";
import { handleApi } from "../apps/api/index.ts";
import { handleReceiver, processDue } from "../apps/worker/relay.ts";
import { openRuntime } from "./runtime.mjs";

export async function serve({ ui, assetFetch }) {
  const host = process.env.HOST || "127.0.0.1",
    port = Number(process.env.PORT || 3457);
  const { db, env, close } = await openRuntime();
  let work = null;
  const wake = () => {
    if (!work)
      work = processDue(db, env, { limit: 16 })
        .catch(() =>
          console.error("Background dispatch failed; due work remains in SQL."),
        )
        .finally(() => {
          work = null;
        });
  };
  const interval =
    process.env.REDIS_URL || process.env.HOOKRELAY_EXTERNAL_WORKER === "1"
      ? null
      : setInterval(wake, 350);
  const server = createServer(async (incoming, outgoing) => {
    try {
      const url = new URL(
        incoming.url,
        process.env.PUBLIC_ORIGIN || "http://" + incoming.headers.host,
      );
      const receiver = url.pathname.match(
        /^\/internal\/receivers\/([a-zA-Z0-9_-]+)$/,
      );
      const api = /^\/(api|v1)\//.test(url.pathname);
      if (!api && !receiver && ui) return await ui(incoming, outgoing);
      const method = incoming.method || "GET",
        headers = new Headers();
      for (const [name, value] of Object.entries(incoming.headers))
        if (value !== undefined)
          headers.set(name, Array.isArray(value) ? value.join(", ") : value);
      headers.set("cf-connecting-ip", incoming.socket.remoteAddress || "local");
      const init = { method, headers };
      if (method !== "GET" && method !== "HEAD") {
        init.body = Readable.toWeb(incoming);
        init.duplex = "half";
      }
      const request = new Request(url, init);
      const response = receiver
        ? await handleReceiver(request, db, env, receiver[1])
        : api
          ? await handleApi(request, env)
          : await assetFetch(request);
      outgoing.writeHead(response.status, Object.fromEntries(response.headers));
      if (response.body) Readable.fromWeb(response.body).pipe(outgoing);
      else outgoing.end();
    } catch (error) {
      console.error("HookRelay request failed", error.name);
      if (!outgoing.headersSent) outgoing.writeHead(500);
      outgoing.end("Unable to complete the request.");
    }
  });
  server.listen(port, host, () =>
    console.log("HookRelay  http://" + host + ":" + port),
  );
  for (const signal of ["SIGINT", "SIGTERM"])
    process.once(signal, async () => {
      if (interval) clearInterval(interval);
      await work;
      server.close(async () => {
        await close();
        process.exit(0);
      });
    });
}
