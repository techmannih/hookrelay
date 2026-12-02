import { handleApi, type RelayEnv } from "../apps/api/index.ts";
import { wakeHosted } from "../apps/worker/hosted.ts";
// The packaging script supplies a map of files from the Next.js static export.
import files from "hookrelay:assets";

export default {
  async fetch(
    request: Request,
    env: RelayEnv,
    ctx?: { waitUntil(p: Promise<unknown>): void },
  ) {
    const url = new URL(request.url);
    if (/^\/(api|v1)\//.test(url.pathname)) {
      const response = await handleApi(request, env);
      if (response.ok && ctx)
        ctx.waitUntil(
          wakeHosted(env.DB, env).catch(() =>
            console.error(
              "Durable delivery work will resume on the next wake.",
            ),
          ),
        );
      return response;
    }
    if (!["GET", "HEAD"].includes(request.method))
      return new Response(null, {
        status: 405,
        headers: { Allow: "GET, HEAD" },
      });
    const candidates = [
      url.pathname,
      url.pathname.replace(/\/?$/, "/index.html"),
    ];
    const file = candidates.map((path) => files[path]).find(Boolean);
    const selected = file || files["/404.html"];
    if (!selected) return new Response("Page not found", { status: 404 });
    const headers = {
      "Content-Type": selected.type,
      "Cache-Control":
        file && url.pathname.startsWith("/_next/static/")
          ? "public, max-age=31536000, immutable"
          : "no-cache",
      "X-Content-Type-Options": "nosniff",
      "Referrer-Policy": "same-origin",
    };
    return new Response(
      request.method === "HEAD"
        ? null
        : Uint8Array.from(atob(selected.data), (char) => char.charCodeAt(0)),
      { status: file ? 200 : 404, headers },
    );
  },
};
