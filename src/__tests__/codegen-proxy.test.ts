import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { CodegenGateway } from "../tools/codegen-proxy.js";

let server: Server;
let baseUrl = "";
const seen: Array<{ auth?: string; sessionId?: string; body: any }> = [];

before(async () => {
  server = createServer((req, res) => {
    let raw = "";
    req.on("data", (d) => (raw += d));
    req.on("end", () => {
      const body = JSON.parse(raw);
      seen.push({ auth: req.headers.authorization as string | undefined, sessionId: req.headers["mcp-session-id"] as string | undefined, body });
      const { id, method } = body;
      const json = (obj: unknown, headers: Record<string, string> = {}) => {
        res.writeHead(200, { "Content-Type": "application/json", ...headers });
        res.end(JSON.stringify(obj));
      };
      if (method === "initialize") {
        return json({ jsonrpc: "2.0", id, result: { protocolVersion: "2025-06-18", capabilities: {} } }, { "Mcp-Session-Id": "sess-42" });
      }
      if (method === "notifications/initialized") {
        res.writeHead(202);
        return res.end();
      }
      if (method === "tools/call") {
        if (seen.filter((s) => s.body.method === "tools/call").length === 2) {
          // 第二次调用走 SSE 形态
          res.writeHead(200, { "Content-Type": "text/event-stream" });
          res.write(`event: message\ndata: ${JSON.stringify({ jsonrpc: "2.0", id, result: { content: [{ type: "text", text: "SSE-OK" }] } })}\n\n`);
          return res.end();
        }
        return json({ jsonrpc: "2.0", id, result: { content: [{ type: "text", text: "JSON-OK " + body.params.name }] } });
      }
      res.writeHead(400);
      res.end(JSON.stringify({ error: "bad method" }));
    });
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

after(() => server.close());

test("网关：初始化握手 → JSON 调用 → SSE 调用，session 透传与 token 鉴权", async () => {
  const gw = new CodegenGateway({ url: baseUrl, token: "tok-123", timeoutMs: 5000 });
  const r1 = await gw.callTool("codegen_pipeline_status", { pipelineId: 7 });
  assert.match(r1, /JSON-OK codegen_pipeline_status/);

  const r2 = await gw.callTool("codegen_pipeline_run", { pipelineId: 7, confirmed: true });
  assert.match(r2, /SSE-OK/);

  const inits = seen.filter((s) => s.body.method === "initialize");
  assert.equal(inits.length, 1, "只应初始化一次");

  const calls = seen.filter((s) => s.body.method === "tools/call");
  assert.ok(calls.every((c) => c.sessionId === "sess-42"), "tools/call 应携带 mcp-session-id");
  assert.ok(seen.every((s) => s.auth === "Bearer tok-123"), "应透传 Bearer token");
});

test("网关：平台 5xx 报错转译为可读消息", async () => {
  const bad = createServer((_q, res) => {
    res.writeHead(401);
    res.end("unauthorized");
  });
  await new Promise<void>((r) => bad.listen(0, "127.0.0.1", r));
  const url2 = `http://127.0.0.1:${(bad.address() as AddressInfo).port}`;
  const gw = new CodegenGateway({ url: url2, timeoutMs: 3000 });
  await assert.rejects(() => gw.callTool("codegen_spec_confirm", { artifactId: 1, confirmed: true }), /平台 401/);
  bad.close();
});
