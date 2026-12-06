// Zenith Flux: perfis, leitura do GGUF, medição, provedor, instalação com SHA-256 e subida do servidor (simulado).
// Dados num diretório temporário (ZENITH_HOME). O teste com o llama-server de verdade é manual (ver docs/03, passo 7C).
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { AddressInfo } from "node:net";

const home = fs.mkdtempSync(path.join(os.tmpdir(), "zenith-flux-"));
process.env.ZENITH_HOME = home;
let port = 0;
let server: http.Server;
let hits = 0;
before(async () => {
  server = http.createServer((req, res) => {
    hits++;
    res.writeHead(200);
    res.end("isto não é um zip de verdade");
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", () => r()));
  port = (server.address() as AddressInfo).port;
  process.env.ZENITH_FLUX_BASE = `http://127.0.0.1:${port}`;
});
after(() => {
  server.closeAllConnections();
  server.close();
});
const flux = await import("../flux.ts");

function gguf(arch: string, extra: [string, number][]): Buffer {
  const parts: Buffer[] = [];
  const str = (s: string) => { const b = Buffer.from(s, "utf8"); const l = Buffer.alloc(8); l.writeBigUInt64LE(BigInt(b.length)); return Buffer.concat([l, b]); };
  const u32 = (n: number) => { const b = Buffer.alloc(4); b.writeUInt32LE(n); return b; };
  const kvs: Buffer[] = [Buffer.concat([str("general.architecture"), u32(8), str(arch)])];
  for (const [k, v] of extra) kvs.push(Buffer.concat([str(`${arch}.${k}`), u32(4), u32(v)]));
  kvs.push(Buffer.concat([str("tokenizer.ggml.model"), u32(8), str("gpt2")]));
  const head = Buffer.alloc(24);
  head.write("GGUF", 0, "latin1");
  head.writeUInt32LE(3, 4);
  head.writeBigUInt64LE(0n, 8);
  head.writeBigUInt64LE(BigInt(kvs.length), 16);
  parts.push(head, ...kvs, Buffer.alloc(64));
  return Buffer.concat(parts);
}

test("readGgufInfo reconhece MoE e modelo denso; recusa arquivo que não é GGUF", () => {
  const moe = path.join(home, "moe.gguf");
  fs.writeFileSync(moe, gguf("qwen3moe", [["expert_count", 128], ["expert_used_count", 8], ["context_length", 40960]]));
  assert.deepEqual({ ...flux.readGgufInfo(moe), fileBytes: 0 }, { arch: "qwen3moe", experts: 128, expertsUsed: 8, contextLength: 40960, fileBytes: 0, kvBytesPerToken: 0 });
  // Com camadas, cabeças de KV e dimensão da cabeça no cabeçalho, o cache por token sai exato: 2 (K e V) * 36 * 8 * 128 * 2 bytes.
  const cheio = path.join(home, "cheio.gguf");
  fs.writeFileSync(cheio, gguf("qwen3", [["block_count", 36], ["attention.head_count", 32], ["attention.head_count_kv", 8], ["attention.key_length", 128]]));
  assert.equal(flux.readGgufInfo(cheio)?.kvBytesPerToken, 2 * 36 * 8 * 128 * 2);
  const dense = path.join(home, "denso.gguf");
  fs.writeFileSync(dense, gguf("qwen3", [["context_length", 32768]]));
  assert.equal(flux.readGgufInfo(dense)?.experts, 0);
  const lixo = path.join(home, "lixo.gguf");
  fs.writeFileSync(lixo, "nada a ver");
  assert.equal(flux.readGgufInfo(lixo), null);
});

test("buildArgs: CPU não usa GPU; Vulkan manda os especialistas MoE para a RAM; cache quantizado liga o flash attention", () => {
  const [eq, eco, , vk] = flux.PROFILES;
  const c = { model: "m.gguf", port: 8091, threads: 8, moe: false, alias: "m" };
  const a = flux.buildArgs(eq, c);
  assert.deepEqual(a.slice(a.indexOf("-ngl"), a.indexOf("-ngl") + 2), ["-ngl", "0"]);
  assert.ok(a.includes("--host") && a[a.indexOf("--host") + 1] === "127.0.0.1", "só escuta neste computador");
  assert.ok(!a.includes("--cpu-moe") && !a.includes("-ctk"));
  assert.deepEqual(a.slice(a.indexOf("-fa"), a.indexOf("-fa") + 2), ["-fa", "on"], "CPU usa flash attention (medido mais rápido)");
  const q = flux.buildArgs(eco, c);
  assert.deepEqual(q.slice(q.indexOf("-fa"), q.indexOf("-fa") + 6), ["-fa", "on", "-ctk", "q8_0", "-ctv", "q8_0"]);
  const v = flux.buildArgs(vk, c);
  assert.deepEqual(v.slice(v.indexOf("-ngl"), v.indexOf("-ngl") + 2), ["-ngl", "99"]);
  assert.ok(!v.includes("--cpu-moe") && !v.includes("-fa"), "iGPU não liga flash attention sem medida");
  assert.ok(flux.buildArgs(vk, { ...c, moe: true }).includes("--cpu-moe"));
});

test("parseBench e estimateSeconds usam os números do llama-bench (formato medido nesta máquina)", () => {
  const out = JSON.stringify([{ n_prompt: 128, n_gen: 0, avg_ts: 42.18 }, { n_prompt: 0, n_gen: 32, avg_ts: 7.65 }]);
  assert.deepEqual(flux.parseBench(out), { pp: 42.18, tg: 7.65 });
  assert.equal(flux.parseBench("[]"), null);
  assert.equal(flux.parseBench("não é json"), null);
  // CPU rende mais no total que a iGPU nos números medidos do 8B (pp 42/tg 7,65 contra pp 54/tg 3,3).
  assert.ok(flux.estimateSeconds(42.18, 7.65) < flux.estimateSeconds(53.78, 3.28));
});

test("setFluxProvider cria o provedor ligado na porta, desliga sem apagar e não cria ao desligar sem existir", () => {
  const s = { providers: [{ id: "local", kind: "native", name: "L", baseUrl: "", enabled: true }] } as never;
  assert.equal(flux.setFluxProvider(s, null).providers.length, 1);
  const on = flux.setFluxProvider(s, 8123);
  const p = on.providers.find((x) => x.id === flux.FLUX_PROVIDER_ID)!;
  assert.deepEqual([p.kind, p.enabled, p.baseUrl], ["openai", true, "http://127.0.0.1:8123/v1"]);
  assert.equal(flux.setFluxProvider(on, null).providers.find((x) => x.id === flux.FLUX_PROVIDER_ID)!.enabled, false);
});

test("instalação descarta o arquivo cujo SHA-256 não confere e não deixa nada executável", { skip: !flux.downloadSupported() }, async () => {
  const job = flux.startInstall("cpu");
  for (let i = 0; i < 100 && job.status === "running"; i++) await new Promise((r) => setTimeout(r, 100));
  assert.equal(job.status, "error");
  assert.match(job.error ?? "", /SHA-256/);
  assert.ok(hits >= 1);
  assert.equal(flux.isInstalled("cpu"), false);
});

test("modelPath só aceita nome simples de .gguf existente em models/", () => {
  for (const bad of ["../x.gguf", "a/b.gguf", "x.txt", ""]) assert.throws(() => flux.modelPath(bad), /inválido/, bad);
  assert.throws(() => flux.modelPath("nao-existe.gguf"), /não encontrado/);
});

test("launch espera o /health do servidor e avisa com as últimas linhas se o processo morre", async () => {
  const script = path.join(home, "fake.mjs");
  fs.writeFileSync(script, `import http from "node:http"; const port = Number(process.argv[2]); console.log("carregando"); setTimeout(() => http.createServer((q, r) => { r.writeHead(200); r.end("ok"); }).listen(port, "127.0.0.1"), 600);`);
  const free = await new Promise<number>((r) => { const s = http.createServer().listen(0, "127.0.0.1", () => { const p = (s.address() as AddressInfo).port; s.close(() => r(p)); }); });
  const ok = await flux.launch({ bin: process.execPath, preArgs: [script], args: [String(free)], port: free, readyTimeoutMs: 15000 });
  assert.ok(ok.log.join("\n").includes("carregando"));
  ok.child.kill();
  const bad = path.join(home, "morre.mjs");
  fs.writeFileSync(bad, `console.error("modelo corrompido"); process.exit(3);`);
  await assert.rejects(flux.launch({ bin: process.execPath, preArgs: [bad], args: [], port: free, readyTimeoutMs: 15000 }), /código 3[\s\S]*modelo corrompido/);
});

test("etapa e % da carga: estimativa pelo tempo previsto, trava em 95% e nunca passa de 100", () => {
  assert.equal(flux.loadStage(["srv load_model: loading model 'x.gguf'"]), "lendo o modelo do disco");
  assert.equal(flux.loadStage(["srv load_model: initializing, n_slots = 4"]), "preparando o contexto");
  assert.equal(flux.loadStage(["srv server_on_li: listening on http://127.0.0.1:8091"]), "iniciando o servidor");
  const lendo = "lendo o modelo do disco";
  assert.equal(flux.estimatePercent(0, 50, lendo), 0);
  assert.equal(flux.estimatePercent(25_000, 50, lendo), 45);
  assert.equal(flux.estimatePercent(50_000, 50, lendo), 90);
  const tarde = flux.estimatePercent(500_000, 50, lendo);
  assert.ok(tarde > flux.estimatePercent(100_000, 50, lendo) && tarde < 100, "se demora mais que o previsto, continua subindo devagar e não chega a 100%");
  assert.ok(flux.estimatePercent(1000, 50, "preparando o contexto") >= 90, "depois de ler o arquivo já passou de 90%");
});

test("chave do Flux: ligar exige modelo existente e motor instalado; sem a chave ligada o motor não sobe", async () => {
  assert.throws(() => flux.setFluxEnabled(true, ""), /Escolha um modelo/);
  assert.throws(() => flux.setFluxEnabled(true, "nao-existe.gguf"), /não encontrado/);
  fs.mkdirSync(path.join(home, "models"), { recursive: true });
  fs.writeFileSync(path.join(home, "models", "c.gguf"), Buffer.concat([Buffer.from("GGUF"), Buffer.alloc(60)]));
  if (flux.downloadSupported()) assert.throws(() => flux.setFluxEnabled(true, "c.gguf"), /não está instalado/, "sem o build instalado a chave não liga");
  assert.equal(flux.fluxPrefs().enabled, false);
  assert.equal(flux.fluxState().engine, "off");
  await assert.rejects(flux.ensureFlux(), /desligado/);
  assert.deepEqual(flux.setFluxEnabled(false, "c.gguf"), { enabled: false, model: "c.gguf", profile: "equilibrado" });
});

test("fluxStatus lista os modelos de models/ com tamanho e se são MoE", () => {
  fs.mkdirSync(path.join(home, "models"), { recursive: true });
  fs.writeFileSync(path.join(home, "models", "m-moe.gguf"), gguf("qwen3moe", [["expert_count", 64]]));
  const st = flux.fluxStatus();
  const m = st.models.find((x) => x.name === "m-moe.gguf");
  assert.equal(m?.moe, true);
  assert.equal(st.tag, flux.LLAMA_TAG);
  assert.equal(st.profiles[0].id, "equilibrado");
});
