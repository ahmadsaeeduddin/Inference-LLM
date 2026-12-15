// Local UI development with an existing panel on loopback (including a forwarded pod port).
// Start with: node scripts/preview-ui.cjs
const http = require("node:http");
const fs = require("node:fs");
const path = require("node:path");

const host = "127.0.0.1";
const port = Number(process.env.ILLM_PREVIEW_PORT || 7861);
const apiPort = Number(process.env.ILLM_PORT || 7860);
const ui = path.join(__dirname, "..", "ui");
const assets = new Map([
  ["/", ["index.html", "text/html; charset=utf-8"]],
  ["/index.html", ["index.html", "text/html; charset=utf-8"]],
  ["/style.css", ["style.css", "text/css; charset=utf-8"]],
  ["/app.js", ["app.js", "text/javascript; charset=utf-8"]],
  ["/terrain.png", ["terrain.png", "image/png"]],
]);

http.createServer((req, res) => {
  const authority = req.headers.host;
  if (![host + ":" + port, "localhost:" + port].includes(authority) ||
      (req.headers.origin && req.headers.origin !== "http://" + authority) ||
      req.headers["sec-fetch-site"] === "cross-site" && req.method !== "GET") {
    res.writeHead(403).end();
    return;
  }
  const pathname = req.url.split("?")[0];
  if (pathname.startsWith("/api/") || pathname.startsWith("/v1/")) {
    const upstream = http.request({
      host, port: apiPort, method: req.method, path: req.url,
      headers: { ...req.headers, host: host + ":" + apiPort, connection: "close" },
    }, (reply) => {
      res.writeHead(reply.statusCode, reply.headers);
      reply.on("error", () => res.destroy());
      reply.pipe(res);
    });
    upstream.on("error", () => {
      if (res.headersSent) return res.destroy();
      res.writeHead(502, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ detail: `Cannot reach the panel API on ${host}:${apiPort}. Check the panel or its port forward.` }));
    });
    res.on("close", () => upstream.destroy());
    req.pipe(upstream);
    return;
  }
  const asset = assets.get(pathname);
  if (!asset || !["GET", "HEAD"].includes(req.method)) {
    res.writeHead(404).end();
    return;
  }
  fs.readFile(path.join(ui, asset[0]), (error, bytes) => {
    if (error) return res.writeHead(500).end();
    res.writeHead(200, { "Content-Type": asset[1], "Cache-Control": "no-store" });
    res.end(req.method === "HEAD" ? undefined : bytes);
  });
}).listen(port, host, () => console.log(`Preview on http://${host}:${port} (API on port ${apiPort})`));
