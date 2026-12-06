// Testes de entrada e saída: servidores MCP (stdio, HTTP e SSE antigo) e terminal com PTY. Rodar com: npm test
import { test } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { AddressInfo } from "node:net";
import { ensureServers, mcpStatus, mcpTools, mcpInstructions, callMcpTool, stopServers, validateServer, saveProjectServer, deleteProjectServer, readProjectConfig, mcpConfigForUi, mergeMasked } from "../mcp.ts";
import { startTerminal, readTerminal, writeTerminal, resizeTerminal, killTerminal } from "../terminal.ts";

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), "zenith-io-"));
const listen = (server: http.Server) => new Promise<number>((resolve) => server.listen(0, "127.0.0.1", () => resolve((server.address() as AddressInfo).port)));
const bodyOf = (req: http.IncomingMessage) => new Promise<string>((resolve) => { let b = ""; req.on("data", (c) => (b += c)); req.on("end", () => resolve(b)); });

const TOOLS = [{ name: "eco", description: "Repete o texto", inputSchema: { type: "object", properties: { texto: { type: "string" } } } }];
function answer(msg: any): any {
  if (msg.method === "initialize") return { jsonrpc: "2.0", id: msg.id, result: { protocolVersion: "2025-03-26", capabilities: { tools: {} }, serverInfo: { name: "mock", version: "1" }, instructions: "Use a ferramenta eco." } };
  if (msg.method === "tools/list") return { jsonrpc: "2.0", id: msg.id, result: { tools: TOOLS } };
  if (msg.method === "tools/call") return { jsonrpc: "2.0", id: msg.id, result: { content: [{ type: "text", text: `eco:${msg.params.arguments.texto}` }] } };
  return null;
}

test("MCP por HTTP (Streamable): sessão, cabeçalho de autorização, resposta JSON e em fluxo SSE", async () => {
  const seen: string[] = [];
  const server = http.createServer(async (req, res) => {
    if (req.headers.authorization !== "Bearer segredo") { res.writeHead(401).end("sem autorização"); return; }
    const msg = JSON.parse(await bodyOf(req));
    seen.push(`${msg.method}|${req.headers["mcp-session-id"] ?? ""}`);
    if (!msg.id) { res.writeHead(202).end(); return; }
    if (msg.method !== "initialize" && req.headers["mcp-session-id"] !== "sessao-1") { res.writeHead(400).end("sem sessão"); return; }
    if (msg.method === "tools/list") {
      res.writeHead(200, { "content-type": "text/event-stream" });
      res.write(`event: message\ndata: ${JSON.stringify(answer(msg))}\n\n`);
      res.end();
      return;
    }
    res.writeHead(200, { "content-type": "application/json", ...(msg.method === "initialize" ? { "mcp-session-id": "sessao-1" } : {}) });
    res.end(JSON.stringify(answer(msg)));
  });
  const port = await listen(server);
  const ws = tmp();
  try {
    saveProjectServer(ws, "remoto", { url: `http://127.0.0.1:${port}/mcp`, headers: { Authorization: "Bearer segredo" } });
    await ensureServers(ws);
    const st = mcpStatus().find((s) => s.name === "remoto")!;
    assert.equal(st.error, undefined);
    assert.equal(st.kind, "http");
    assert.deepEqual(mcpTools().map((t) => t.name), ["mcp__remoto__eco"]);
    assert.match(mcpInstructions(), /ferramenta eco/);
    const r = await callMcpTool("mcp__remoto__eco", { texto: "olá" });
    assert.deepEqual(r, { ok: true, output: "eco:olá" });
    assert.ok(seen.includes("tools/call|sessao-1"), "a chamada deve levar o id da sessão");
  } finally {
    stopServers();
    server.close();
    fs.rmSync(ws, { recursive: true, force: true });
  }
});

test("MCP por HTTP: autorização recusada vira erro legível, sem derrubar os outros servidores", async () => {
  const server = http.createServer((_req, res) => { res.writeHead(401).end("negado"); });
  const port = await listen(server);
  const ws = tmp();
  try {
    saveProjectServer(ws, "fechado", { url: `http://127.0.0.1:${port}/` });
    await ensureServers(ws);
    const st = mcpStatus().find((s) => s.name === "fechado")!;
    assert.match(st.error ?? "", /HTTP 401.*autorização/);
    const r = await callMcpTool("mcp__fechado__eco", {});
    assert.equal(r.ok, false);
  } finally {
    stopServers();
    server.close();
    fs.rmSync(ws, { recursive: true, force: true });
  }
});

test("MCP por SSE antigo: GET abre o fluxo, evento endpoint e respostas pelo fluxo", async () => {
  let stream: http.ServerResponse | null = null;
  const server = http.createServer(async (req, res) => {
    if (req.method === "GET") {
      res.writeHead(200, { "content-type": "text/event-stream" });
      stream = res;
      res.write("event: endpoint\ndata: /mensagens?s=1\n\n");
      return;
    }
    if (req.url?.startsWith("/mensagens")) {
      const msg = JSON.parse(await bodyOf(req));
      res.writeHead(202).end();
      const out = answer(msg);
      if (out) stream?.write(`event: message\ndata: ${JSON.stringify(out)}\n\n`);
      return;
    }
    res.writeHead(405).end(); // POST na URL principal: servidor só com o SSE antigo
  });
  const port = await listen(server);
  const ws = tmp();
  try {
    saveProjectServer(ws, "antigo", { url: `http://127.0.0.1:${port}/sse` });
    await ensureServers(ws);
    const st = mcpStatus().find((s) => s.name === "antigo")!;
    assert.equal(st.error, undefined, st.error);
    assert.deepEqual(st.tools, ["mcp__antigo__eco"]);
    assert.deepEqual(await callMcpTool("mcp__antigo__eco", { texto: "x" }), { ok: true, output: "eco:x" });
  } finally {
    stopServers();
    (stream as http.ServerResponse | null)?.end();
    server.closeAllConnections();
    server.close();
    fs.rmSync(ws, { recursive: true, force: true });
  }
});

test("MCP por stdio continua funcionando ao lado de um servidor remoto", async () => {
  const ws = tmp();
  const script = path.join(ws, "srv.mjs");
  fs.writeFileSync(script, `import readline from "node:readline";
const tools = ${JSON.stringify(TOOLS)};
readline.createInterface({ input: process.stdin }).on("line", (l) => {
  const m = JSON.parse(l); if (m.id === undefined) return;
  const r = m.method === "initialize" ? { protocolVersion: "2024-11-05", capabilities: {} }
    : m.method === "tools/list" ? { tools } : { content: [{ type: "text", text: "local:" + m.params.arguments.texto }] };
  process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id: m.id, result: r }) + "\\n");
});`);
  try {
    saveProjectServer(ws, "local", { command: process.execPath, args: [script] });
    saveProjectServer(ws, "quebrado", { url: "http://127.0.0.1:1/nada" });
    await ensureServers(ws);
    const by = Object.fromEntries(mcpStatus().map((s) => [s.name, s]));
    assert.equal(by.local.error, undefined, by.local.error);
    assert.ok(by.quebrado.error, "o servidor inalcançável deve ter erro");
    assert.deepEqual(await callMcpTool("mcp__local__eco", { texto: "a" }), { ok: true, output: "local:a" });
  } finally {
    stopServers();
    fs.rmSync(ws, { recursive: true, force: true });
  }
});

test("MCP: validação da configuração, máscara de segredos e remoção", () => {
  assert.throws(() => validateServer("a b", { command: "x" }), /nome do servidor/);
  assert.throws(() => validateServer("ok", { url: "ftp://x" }), /https/);
  assert.throws(() => validateServer("ok", { url: "http://exemplo.com/mcp" }), /https/);
  assert.throws(() => validateServer("ok", {}), /comando/);
  assert.equal(validateServer("ok", { url: "http://localhost:3000/mcp" }).url, "http://localhost:3000/mcp");
  const ws = tmp();
  try {
    saveProjectServer(ws, "api", { url: "https://exemplo.com/mcp", headers: { Authorization: "Bearer abc" } });
    const shown = mcpConfigForUi(ws, "****");
    assert.equal(shown.api.headers?.Authorization, "****");
    // Salvar de novo com o valor mascarado preserva o segredo gravado.
    const merged = mergeMasked(readProjectConfig(ws).api, { url: "https://exemplo.com/mcp", headers: { Authorization: "****" } }, "****");
    assert.equal(merged.headers?.Authorization, "Bearer abc");
    assert.equal(deleteProjectServer(ws, "api"), true);
    assert.deepEqual(readProjectConfig(ws), {});
  } finally {
    stopServers();
    fs.rmSync(ws, { recursive: true, force: true });
  }
});

test("Terminal PTY: o shell enxerga um terminal, aceita entrada, redimensiona e encerra", async () => {
  const cwd = tmp();
  const prevToken = process.env.ZENITH_TOKEN;
  process.env.ZENITH_TOKEN = "segredo-da-sessao";
  const { id } = await startTerminal(cwd, 100, 28);
  const wait = async (cond: () => boolean, ms = 15000) => { const t = Date.now(); while (!cond() && Date.now() - t < ms) await new Promise((r) => setTimeout(r, 100)); };
  const text = () => readTerminal(id, 0)!.text;
  try {
    await wait(() => text().length > 0);
    const win = process.platform === "win32";
    writeTerminal(id, win ? "Write-Output ('redir=' + [Console]::IsOutputRedirected); Write-Output ('env=' + [bool]$env:ZENITH_TOKEN)\r" : "echo redir=false; echo env=${ZENITH_TOKEN:+True}\r");
    await wait(() => /redir=False|redir=false/.test(text()) && /env=False|\nenv=\r?\n/.test(text()));
    assert.match(text(), /redir=False|redir=false/i);
    assert.doesNotMatch(text(), /env=True/, "a senha do servidor local não pode vazar para o shell");
    assert.ok(resizeTerminal(id, 80, 24));
    assert.ok(readTerminal(id, 0)!.alive);
  } finally {
    assert.ok(killTerminal(id));
    assert.equal(readTerminal(id, 0), null);
    process.env.ZENITH_TOKEN = prevToken;
    if (prevToken === undefined) delete process.env.ZENITH_TOKEN;
    await new Promise((r) => setTimeout(r, 500)); // o Windows demora a soltar a pasta do shell encerrado
    fs.rmSync(cwd, { recursive: true, force: true, maxRetries: 10, retryDelay: 300 });
  }
});
