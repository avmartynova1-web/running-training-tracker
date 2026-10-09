import express from "express";
import { existsSync } from "node:fs";
import { resolve } from "node:path";
import { createApp } from "./app.js";

try {
  process.loadEnvFile();
} catch (error) {
  if (
    !(
      error &&
      typeof error === "object" &&
      "code" in error &&
      error.code === "ENOENT"
    )
  )
    throw error;
}
const app = createApp();
const dist = resolve(process.cwd(), "dist");
if (existsSync(resolve(dist, "index.html"))) {
  app.use(
    express.static(dist, {
      index: false,
      setHeaders(res, path) {
        if (path.endsWith("sw.js") || path.endsWith("manifest.webmanifest"))
          res.setHeader("Cache-Control", "no-cache");
        res.setHeader("X-Content-Type-Options", "nosniff");
        res.setHeader("Referrer-Policy", "same-origin");
        res.setHeader("X-Frame-Options", "DENY");
      },
    }),
  );
  app.get("/{*path}", (_req, res) => {
    res.setHeader("Cache-Control", "no-cache");
    res.sendFile(resolve(dist, "index.html"));
  });
}
const port = Number(process.env.PORT ?? 3000);
const host = process.env.HOST ?? "127.0.0.1";
const server = app.listen(port, host, () =>
  console.log(`Running Training Tracker: http://${host}:${port}`),
);
let closing = false;
function shutdown(): void {
  if (closing) return;
  closing = true;
  server.close(() => {
    app.locals.close();
    process.exit(0);
  });
  server.closeIdleConnections();
  const timeout = setTimeout(() => {
    server.closeAllConnections();
    app.locals.close();
    process.exit(1);
  }, 15_000);
  timeout.unref();
}
process.on("SIGTERM", shutdown);
process.on("SIGINT", shutdown);
