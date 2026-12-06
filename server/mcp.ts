// Cliente MCP (Model Context Protocol): servidores locais (stdio) e remotos (HTTP).
// Configuração em <workspace>/.zenith/mcp.json:
// { "servers": {
//     "arquivos": { "command": "node", "args": ["servidor.js"] },
//     "docs":     { "url": "https://exemplo.com/mcp", "headers": { "Authorization": "Bearer ..." } } } }
// HTTP: transporte "Streamable HTTP" (POST, resposta JSON ou fluxo SSE) e, como reserva, o SSE antigo (GET + endpoint).
// Cada ferramenta vira "mcp__<servidor>__<ferramenta>" e sempre pede permissão (risco de execução).
import fs from "node:fs";
import path from "node:path";
import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import type { ToolSpec } from "./types.ts";
import { pluginMcpServers } from "./plugins.ts";

export interface ServerConfig {
  command?: string;
  args?: string[];
  env?: Record<string, string>;
  /** Servidor remoto (http/https). Quando existe, `command` é ignorado. */
  url?: string;
  headers?: Record<string, string>;
}

type JsonRpc = { jsonrpc: "2.0"; id?: number; method?: string; params?: unknown; result?: any; error?: { message?: string } };

interface Transport {
  send(msg: JsonRpc): Promise<void>;
  close(): void;
}

interface Connection {
  name: string;
  kind: "stdio" | "http";
  origin: "projeto" | "plugin";
  transport: Transport | null;
  pending: Map<number, { resolve: (v: any) => void; reject: (e: Error) => void }>;
  nextId: number;
  tools: ToolSpec[];
  /** Texto de instruções que o servidor devolve no initialize (campo instructions). */
  instructions?: string;
  error?: string;
}

const connections = new Map<string, Connection>();
let loadedFor = "";
let loading: Promise<void> | null = null;
export const MCP_NAME = /^[A-Za-z0-9_-]{1,40}$/;
const CONNECT_TIMEOUT = 20000;

const mcpFile = (workspace: string) => path.join(workspace, ".zenith", "mcp.json");

/** Servidores do projeto (arquivo mcp.json). */
export function readProjectConfig(workspace: string): Record<string, ServerConfig> {
  const file = mcpFile(workspace);
  if (!fs.existsSync(file)) return {};
  try {
    return (JSON.parse(fs.readFileSync(file, "utf8")).servers ?? {}) as Record<string, ServerConfig>;
  } catch {
    return {};
  }
}

function readConfig(workspace: string): { name: string; cfg: ServerConfig; origin: "projeto" | "plugin" }[] {
  // Servidores dos plugins ligados (nome "plugin-servidor"); os do projeto têm prioridade.
  const own = readProjectConfig(workspace);
  const plug = pluginMcpServers() as Record<string, ServerConfig>;
  return [
    ...Object.entries(plug).filter(([n]) => !(n in own)).map(([name, cfg]) => ({ name, cfg, origin: "plugin" as const })),
    ...Object.entries(own).map(([name, cfg]) => ({ name, cfg, origin: "projeto" as const })),
  ];
}

/** Valida o que a tela de servidores envia antes de gravar. Devolve a configuração limpa ou lança erro em português. */
export function validateServer(name: string, raw: ServerConfig): ServerConfig {
  if (!MCP_NAME.test(name)) throw new Error("O nome do servidor usa só letras, números, - e _ (até 40).");
  if (raw.url) {
    let u: URL;
    try {
      u = new URL(raw.url);
    } catch {
      throw new Error("URL inválida.");
    }
    const local = ["localhost", "127.0.0.1", "[::1]"].includes(u.hostname);
    if (u.protocol !== "https:" && !(u.protocol === "http:" && local)) throw new Error("Servidores remotos precisam de https (http só em localhost).");
    const headers: Record<string, string> = {};
    for (const [k, v] of Object.entries(raw.headers ?? {})) if (/^[A-Za-z0-9-]+$/.test(k) && typeof v === "string") headers[k] = v;
    return { url: u.toString(), ...(Object.keys(headers).length ? { headers } : {}) };
  }
  if (!raw.command || !String(raw.command).trim()) throw new Error("Informe o comando (servidor local) ou a URL (servidor remoto).");
  const env: Record<string, string> = {};
  for (const [k, v] of Object.entries(raw.env ?? {})) if (/^[A-Za-z_][A-Za-z0-9_]*$/.test(k) && typeof v === "string") env[k] = v;
  return { command: String(raw.command).trim(), args: (raw.args ?? []).map(String), ...(Object.keys(env).length ? { env } : {}) };
}

export function saveProjectServer(workspace: string, name: string, cfg: ServerConfig): void {
  const file = mcpFile(workspace);
  const all = readProjectConfig(workspace);
  all[name] = validateServer(name, cfg);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify({ servers: all }, null, 2), "utf8");
  loadedFor = ""; // reconecta na próxima vez
}

export function deleteProjectServer(workspace: string, name: string): boolean {
  const all = readProjectConfig(workspace);
  if (!(name in all)) return false;
  delete all[name];
  fs.writeFileSync(mcpFile(workspace), JSON.stringify({ servers: all }, null, 2), "utf8");
  loadedFor = "";
  return true;
}

// ---------- JSON-RPC ----------

function dispatch(conn: Connection, msg: JsonRpc): void {
  if (msg.id !== undefined && !msg.method && conn.pending.has(msg.id)) {
    const p = conn.pending.get(msg.id)!;
    conn.pending.delete(msg.id);
    if (msg.error) p.reject(new Error(msg.error.message ?? "erro MCP"));
    else p.resolve(msg.result);
    return;
  }
  // Pedido do servidor ao cliente: só "ping" é atendido; o resto recebe "método não suportado".
  if (msg.method && msg.id !== undefined && conn.transport) {
    const reply: JsonRpc = msg.method === "ping" ? { jsonrpc: "2.0", id: msg.id, result: {} } : { jsonrpc: "2.0", id: msg.id, error: { message: `Método não suportado: ${msg.method}` } };
    void conn.transport.send(reply).catch(() => undefined);
  }
}

function request(conn: Connection, method: string, params: unknown, timeoutMs = 15000): Promise<any> {
  const id = conn.nextId++;
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      conn.pending.delete(id);
      reject(new Error(`${conn.name}: tempo esgotado em ${method}`));
    }, timeoutMs);
    conn.pending.set(id, {
      resolve: (v) => {
        clearTimeout(timer);
        resolve(v);
      },
      reject: (e) => {
        clearTimeout(timer);
        reject(e);
      },
    });
    if (!conn.transport) return reject(new Error(`${conn.name}: sem conexão`));
    conn.transport.send({ jsonrpc: "2.0", id, method, params }).catch((e) => {
      clearTimeout(timer);
      conn.pending.delete(id);
      reject(e as Error);
    });
  });
}

function failAll(conn: Connection, why: string): void {
  conn.error ??= why;
  for (const p of conn.pending.values()) p.reject(new Error(`${conn.name}: ${why}`));
  conn.pending.clear();
}

// ---------- Transporte stdio ----------

function stdioTransport(conn: Connection, cfg: ServerConfig): Transport {
  const proc: ChildProcessWithoutNullStreams = spawn(cfg.command!, cfg.args ?? [], { env: { ...process.env, ...(cfg.env ?? {}) }, shell: process.platform === "win32", windowsHide: true });
  let buffer = "";
  proc.stdout.on("data", (chunk: Buffer) => {
    buffer += chunk.toString("utf8");
    let idx: number;
    while ((idx = buffer.indexOf("\n")) >= 0) {
      const line = buffer.slice(0, idx).trim();
      buffer = buffer.slice(idx + 1);
      if (!line) continue;
      try {
        dispatch(conn, JSON.parse(line));
      } catch {
        // linha que não é JSON-RPC (log do servidor): ignorada
      }
    }
  });
  proc.on("error", (err) => failAll(conn, err.message));
  proc.on("exit", () => failAll(conn, "servidor encerrou"));
  return {
    send: async (msg) => {
      proc.stdin.write(JSON.stringify(msg) + "\n");
    },
    close: () => proc.kill(),
  };
}

// ---------- Transporte HTTP (Streamable HTTP, com reserva para o SSE antigo) ----------

/** Lê um fluxo SSE e chama `onEvent` para cada evento completo. Termina quando o fluxo fecha. */
async function readSse(body: ReadableStream<Uint8Array>, onEvent: (event: string, data: string) => void): Promise<void> {
  const reader = body.getReader();
  const dec = new TextDecoder();
  let buf = "";
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    buf += dec.decode(value, { stream: true }).replace(/\r\n/g, "\n");
    let idx: number;
    while ((idx = buf.indexOf("\n\n")) >= 0) {
      const raw = buf.slice(0, idx);
      buf = buf.slice(idx + 2);
      let event = "message";
      const data: string[] = [];
      for (const line of raw.split("\n")) {
        if (line.startsWith("event:")) event = line.slice(6).trim();
        else if (line.startsWith("data:")) data.push(line.slice(5).replace(/^ /, ""));
      }
      if (data.length) onEvent(event, data.join("\n"));
    }
  }
}

async function httpTransport(conn: Connection, cfg: ServerConfig): Promise<Transport> {
  const base = new URL(cfg.url!);
  const abort = new AbortController();
  const baseHeaders = { ...(cfg.headers ?? {}) };
  let sessionId = "";
  let postUrl = base.toString();
  let legacy = false;

  const onMessage = (data: string) => {
    try {
      const parsed = JSON.parse(data);
      for (const m of Array.isArray(parsed) ? parsed : [parsed]) dispatch(conn, m);
    } catch {
      // evento que não é JSON: ignorado
    }
  };

  const post = async (msg: JsonRpc): Promise<void> => {
    const headers: Record<string, string> = { ...baseHeaders, "content-type": "application/json", accept: "application/json, text/event-stream" };
    if (sessionId) headers["mcp-session-id"] = sessionId;
    const res = await fetch(postUrl, { method: "POST", headers, body: JSON.stringify(msg), signal: abort.signal, redirect: "manual" });
    if (res.status >= 300 && res.status < 400) throw new Error(`o servidor redirecionou (HTTP ${res.status}); use a URL final em "url"`);
    const sid = res.headers.get("mcp-session-id");
    if (sid) sessionId = sid;
    if (!res.ok) {
      const text = (await res.text().catch(() => "")).slice(0, 200);
      throw Object.assign(new Error(`HTTP ${res.status}${res.status === 401 || res.status === 403 ? " (recusado: confira o cabeçalho de autorização)" : ""}${text ? `: ${text}` : ""}`), { status: res.status });
    }
    if (legacy || res.status === 202) {
      await res.body?.cancel().catch(() => undefined);
      return;
    }
    const type = res.headers.get("content-type") ?? "";
    if (type.includes("text/event-stream") && res.body) {
      // A resposta chega como fluxo; é lida em segundo plano e termina quando o servidor fecha.
      void readSse(res.body, (_e, data) => onMessage(data)).catch(() => undefined);
    } else onMessage(await res.text());
  };

  /** SSE antigo: GET abre o fluxo; o evento "endpoint" informa para onde enviar as mensagens. */
  const openLegacy = async (): Promise<void> => {
    const res = await fetch(base, { headers: { ...baseHeaders, accept: "text/event-stream" }, signal: abort.signal, redirect: "manual" });
    if (!res.ok || !res.body) throw new Error(`HTTP ${res.status}`);
    legacy = true;
    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error("o servidor SSE não informou o endpoint")), 10000);
      void readSse(res.body!, (event, data) => {
        if (event === "endpoint") {
          const target = new URL(data.trim(), base);
          if (target.origin !== base.origin) return reject(new Error("o endpoint do servidor aponta para outro domínio"));
          postUrl = target.toString();
          clearTimeout(timer);
          resolve();
        } else onMessage(data);
      }).then(() => failAll(conn, "fluxo SSE encerrado"), (e) => failAll(conn, (e as Error).message));
    });
  };

  const transport: Transport = {
    send: async (msg) => {
      try {
        await post(msg);
      } catch (e) {
        // Servidor só com o SSE antigo: o primeiro POST falha com 400/404/405; troca de transporte uma vez.
        const status = (e as { status?: number }).status;
        if (msg.method === "initialize" && !legacy && (status === 400 || status === 404 || status === 405)) {
          await openLegacy();
          return post(msg);
        }
        throw e;
      }
    },
    close: () => {
      if (sessionId && !legacy) void fetch(base, { method: "DELETE", headers: { ...baseHeaders, "mcp-session-id": sessionId } }).catch(() => undefined);
      abort.abort();
    },
  };
  return transport;
}

// ---------- Conexão ----------

async function start(name: string, cfg: ServerConfig, origin: "projeto" | "plugin"): Promise<Connection> {
  const conn: Connection = { name, kind: cfg.url ? "http" : "stdio", origin, transport: null, pending: new Map(), nextId: 1, tools: [] };
  connections.set(name, conn);
  try {
    conn.transport = cfg.url ? await httpTransport(conn, cfg) : stdioTransport(conn, cfg);
    const init = await request(conn, "initialize", { protocolVersion: "2025-03-26", capabilities: {}, clientInfo: { name: "zenith-code", version: "1.0.4" } }, CONNECT_TIMEOUT);
    if (typeof init?.instructions === "string" && init.instructions.trim()) conn.instructions = init.instructions.trim().slice(0, 4000);
    await conn.transport.send({ jsonrpc: "2.0", method: "notifications/initialized" });
    // A lista de ferramentas pode vir em várias páginas (nextCursor).
    const tools: any[] = [];
    let cursor: string | undefined;
    for (let page = 0; page < 10; page++) {
      const listed = await request(conn, "tools/list", cursor ? { cursor } : {}, CONNECT_TIMEOUT);
      tools.push(...(listed?.tools ?? []));
      cursor = listed?.nextCursor;
      if (!cursor) break;
    }
    conn.tools = tools.map((t: any) => ({
      name: `mcp__${name}__${t.name}`,
      description: `[MCP ${name}] ${t.description ?? t.name}`,
      parameters: t.inputSchema ?? { type: "object", properties: {} },
    }));
  } catch (err) {
    conn.error = (err as Error).message;
    conn.transport?.close();
    conn.transport = null;
  }
  return conn;
}

/** Conecta aos servidores configurados (uma vez por pasta de trabalho), todos ao mesmo tempo. */
export async function ensureServers(workspace: string): Promise<void> {
  if (loadedFor === workspace) return loading ?? undefined;
  stopServers();
  loadedFor = workspace;
  // Chamadas simultâneas esperam a mesma conexão em andamento.
  loading = Promise.all(readConfig(workspace).map(({ name, cfg, origin }) => start(name, cfg, origin))).then(() => undefined).finally(() => { loading = null; });
  return loading;
}

/** Descarta as conexões e conecta de novo (botão "Reconectar" da tela de servidores). */
export async function reloadServers(workspace: string): Promise<void> {
  stopServers();
  await ensureServers(workspace);
}

export function mcpTools(): ToolSpec[] {
  return [...connections.values()].flatMap((c) => c.tools);
}

/** Instruções que os servidores MCP conectados pedem para o modelo seguir. */
export function mcpInstructions(): string {
  return [...connections.values()].filter((c) => c.instructions).map((c) => `[${c.name}] ${c.instructions}`).join("\n\n");
}

export interface McpStatus {
  name: string;
  kind: "stdio" | "http";
  origin: "projeto" | "plugin";
  tools: string[];
  error?: string;
}

export function mcpStatus(): McpStatus[] {
  return [...connections.values()].map((c) => ({ name: c.name, kind: c.kind, origin: c.origin, tools: c.tools.map((t) => t.name), error: c.error }));
}

/** Configuração dos servidores do projeto para a tela, com os valores dos cabeçalhos e variáveis escondidos. */
export function mcpConfigForUi(workspace: string, mask: string): Record<string, ServerConfig> {
  const out: Record<string, ServerConfig> = {};
  for (const [name, c] of Object.entries(readProjectConfig(workspace))) {
    out[name] = { ...c, ...(c.headers ? { headers: Object.fromEntries(Object.keys(c.headers).map((k) => [k, mask])) } : {}), ...(c.env ? { env: Object.fromEntries(Object.keys(c.env).map((k) => [k, mask])) } : {}) };
  }
  return out;
}

/** Ao salvar, valores iguais à máscara mantêm o que já estava gravado. */
export function mergeMasked(old: ServerConfig | undefined, next: ServerConfig, mask: string): ServerConfig {
  const fix = (n?: Record<string, string>, o?: Record<string, string>) => (n ? Object.fromEntries(Object.entries(n).map(([k, v]) => [k, v === mask ? (o?.[k] ?? "") : v])) : undefined);
  const headers = fix(next.headers, old?.headers);
  const env = fix(next.env, old?.env);
  return { ...next, ...(headers ? { headers } : {}), ...(env ? { env } : {}) };
}

/** Executa uma ferramenta MCP no formato mcp__<servidor>__<ferramenta>. */
export async function callMcpTool(fullName: string, args: Record<string, unknown>): Promise<{ ok: boolean; output: string }> {
  const [, server, ...rest] = fullName.split("__");
  const tool = rest.join("__");
  const conn = connections.get(server);
  if (!conn || conn.error || !conn.transport) return { ok: false, output: `Servidor MCP indisponível: ${server}${conn?.error ? ` (${conn.error})` : ""}` };
  try {
    const result = await request(conn, "tools/call", { name: tool, arguments: args }, 120000);
    const text = (result.content ?? []).map((c: any) => (c.type === "text" ? c.text : JSON.stringify(c))).join("\n");
    return { ok: !result.isError, output: text.slice(0, 12000) || "(sem saída)" };
  } catch (err) {
    return { ok: false, output: (err as Error).message };
  }
}

export function stopServers(): void {
  for (const c of connections.values()) {
    failAll(c, "desconectado");
    c.transport?.close();
  }
  connections.clear();
  loadedFor = "";
}
