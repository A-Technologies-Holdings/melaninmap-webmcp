// Loopback teaching fixture. One synthetic session, no external writes.
import { createServer } from "node:http";
import { readFile } from "node:fs/promises";
import { once } from "node:events";
import { pathToFileURL } from "node:url";
import { createConsentGateway, createHoldTicketsAuthorizationPolicy } from "../.test-build/examples/serverGateway.js";

const assets = new Map([
  ["/", "localGateway.html"],
  ["/client.js", "localGatewayClient.mjs"],
  ["/consent.css", "consent-surface.css"],
  ...["index", "consent", "digest", "defineTool", "queue", "observability", "register", "domConsentSurface"]
    .map(name => ["/" + name + ".js", "../dist/" + name + ".js"]),
]);
const refused = { status: 403, body: { ok: false, error: "refused" } };

export async function startDemo() {
  const subject = "local-demo";
  const recommendation = {
    subject, recommendationId: "demo", eventId: "walking-tour",
    maxQuantity: 2, expiresAt: Date.now() + 3600000,
  };
  const gateway = createConsentGateway({
    secret: crypto.getRandomValues(new Uint8Array(32)),
    audience: "local-demo/hold",
    authorize: createHoldTicketsAuthorizationPolicy({
      loadRecommendation: id => id === recommendation.recommendationId ? recommendation : undefined,
    }),
  });
  const holds = new Map();
  const server = createServer(async (req, res) => {
    const send = ({ status, body }) => {
      res.writeHead(status, { "Content-Type": "application/json" });
      res.end(JSON.stringify(body));
    };
    res.setHeader("Cache-Control", "no-store");
    res.setHeader("Content-Security-Policy", "default-src 'self'; img-src data:; frame-ancestors 'none'; base-uri 'none'");
    try {
      if (req.headers.host !== new URL(url).host) return send(refused);
      const file = assets.get(req.url);
      if (req.method === "GET" && file) {
        const bytes = await readFile(new URL(file, import.meta.url));
        res.setHeader("Content-Type", file.endsWith(".html") ? "text/html; charset=utf-8"
          : file.endsWith(".css") ? "text/css" : "text/javascript");
        return res.end(bytes);
      }
      if (req.method !== "POST" || req.headers.origin !== url ||
          req.headers["content-type"] !== "application/json" ||
          !["/consent", "/hold"].includes(req.url)) return send(refused);
      let body = "";
      req.setEncoding("utf8");
      for await (const chunk of req) {
        body += chunk;
        if (body.length > 8192) return send(refused);
      }
      const { toolName, args, proof, idempotencyKey } = JSON.parse(body);
      const request = { toolName, args, proof, idempotencyKey,
        remoteKey: req.socket.remoteAddress, authenticatedSubject: subject };
      if (req.url === "/consent") return send(await gateway.issueConsentProof(request));
      return send(await gateway.performConsequentialAction(request, async (operation, context) => {
        const key = context.idempotencyKey;
        if (!holds.has(key)) holds.set(key, { number: holds.size + 1, quantity: operation.quantity });
        return holds.get(key);
      }));
    } catch { return send(refused); }
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const url = "http://127.0.0.1:" + server.address().port;
  return { url, close: () => new Promise(resolve => server.close(resolve)) };
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  console.log("Local ticket demo", (await startDemo()).url);
}
