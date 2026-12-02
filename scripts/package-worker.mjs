import { build } from "esbuild";
import {
  readdir,
  readFile,
  mkdir,
  copyFile,
  writeFile,
} from "node:fs/promises";
import { resolve, relative, extname, join } from "node:path";
const root = resolve("apps/web/out");
const files = {};
const contentTypes = {
  ".txt": "text/plain; charset=utf-8",
  ".html": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".svg": "image/svg+xml",
  ".woff2": "font/woff2",
  ".ico": "image/x-icon",
  ".png": "image/png",
  ".json": "application/json",
};
async function collect(directory) {
  for (const entry of await readdir(directory, { withFileTypes: true })) {
    const path = join(directory, entry.name);
    if (entry.isDirectory()) {
      await collect(path);
      continue;
    }
    if (!entry.isFile()) continue;
    const key = "/" + relative(root, path).split("\\").join("/");
    files[key] = {
      type: contentTypes[extname(path)] || "application/octet-stream",
      data: (await readFile(path)).toString("base64"),
    };
  }
}
await collect(root);
await mkdir("dist/server", { recursive: true });
await build({
  entryPoints: ["scripts/worker.ts"],
  outfile: "dist/server/index.js",
  format: "esm",
  target: "es2022",
  bundle: true,
  minify: true,
  plugins: [
    {
      name: "exported-files",
      setup(bundler) {
        bundler.onResolve({ filter: /^hookrelay:assets$/ }, () => ({
          path: "assets",
          namespace: "exported-files",
        }));
        bundler.onLoad({ filter: /.*/, namespace: "exported-files" }, () => ({
          contents: JSON.stringify(files),
          loader: "json",
        }));
      },
    },
  ],
});
await mkdir("dist/.openai", { recursive: true });
await copyFile(".openai/hosting.json", "dist/.openai/hosting.json");
console.log(
  `Packaged ${Object.keys(files).length} assets with the HookRelay API.`,
);
