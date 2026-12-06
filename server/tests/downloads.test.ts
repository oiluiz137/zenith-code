// Testes do download de modelos (servidor local imitando o Hugging Face). Rodar com: npm test
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { AddressInfo } from "node:net";

const models = fs.mkdtempSync(path.join(os.tmpdir(), "zenith-models-"));
process.env.ZENITH_MODELS = models;
const dl = await import("../downloads.ts");

const GOOD = Buffer.concat([Buffer.from("GGUF"), Buffer.alloc(3_000_000, 7)]);
const BAD = Buffer.alloc(5000, 1);
let server: http.Server;

before(async () => {
  server = http.createServer((req, res) => {
    const url = new URL(req.url ?? "/", "http://x");
    if (url.pathname === "/api/models/dono/repo-GGUF/tree/main") {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify([
        { type: "file", path: "README.md", size: 10 },
        { type: "file", path: "pesos/b-Q4.gguf", size: BAD.length, lfs: { size: BAD.length } },
        { type: "file", path: "a-Q8.gguf", size: GOOD.length, lfs: { size: GOOD.length } },
      ]));
      return;
    }
    const m = /^\/dono\/repo-GGUF\/resolve\/main\/(.+)$/.exec(url.pathname);
    if (!m) { res.writeHead(404).end(); return; }
    const data = decodeURIComponent(m[1]).startsWith("pesos/") ? BAD : GOOD;
    const range = /bytes=(\d+)-/.exec(String(req.headers.range ?? ""));
    if (range) {
      const from = Number(range[1]);
      res.writeHead(206, { "content-length": data.length - from, "content-range": `bytes ${from}-${data.length - 1}/${data.length}` });
      res.end(data.subarray(from));
    } else {
      res.writeHead(200, { "content-length": data.length });
      res.end(data);
    }
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", () => r()));
  process.env.ZENITH_HF_BASE = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
after(() => {
  server.close();
  fs.rmSync(models, { recursive: true, force: true });
});

const finished = async (id: string) => {
  const t = Date.now();
  for (;;) {
    const j = dl.listDownloads().find((x) => x.id === id)!;
    if (j.status !== "running" || Date.now() - t > 20000) return j;
    await new Promise((r) => setTimeout(r, 50));
  }
};

test("parseModelSource aceita dono/repo e URLs do Hugging Face e recusa o resto", () => {
  assert.deepEqual(dl.parseModelSource("Qwen/Qwen3-8B-GGUF"), { repo: "Qwen/Qwen3-8B-GGUF" });
  assert.deepEqual(dl.parseModelSource("https://huggingface.co/Qwen/Qwen3-8B-GGUF/tree/main"), { repo: "Qwen/Qwen3-8B-GGUF" });
  assert.deepEqual(dl.parseModelSource("https://huggingface.co/a/b/resolve/main/x/y-Q4.gguf?download=true"), { repo: "a/b", file: "x/y-Q4.gguf" });
  assert.throws(() => dl.parseModelSource("https://exemplo.com/a/b"), /huggingface/);
  assert.throws(() => dl.parseModelSource("http://huggingface.co/a/b"), /huggingface/);
  assert.throws(() => dl.parseModelSource("qualquer coisa"), /dono\/reposit/);
  assert.throws(() => dl.safeModelName("../x.gguf.exe"), /gguf/);
  assert.equal(dl.safeModelName("pasta/modelo-Q4_K_M.gguf"), "modelo-Q4_K_M.gguf");
});

test("listGguf devolve só os .gguf, com tamanho", async () => {
  const files = await dl.listGguf("dono/repo-GGUF");
  assert.deepEqual(files.map((f) => f.path), ["a-Q8.gguf", "pesos/b-Q4.gguf"]);
  assert.equal(files[0].size, GOOD.length);
  await assert.rejects(() => dl.listGguf("dono/inexistente"), /não encontrado/);
});

test("download completo: progresso, conferência do tamanho e do cabeçalho GGUF", async () => {
  const job = dl.startDownload("dono/repo-GGUF", "a-Q8.gguf");
  assert.equal(job.status, "running");
  assert.throws(() => dl.startDownload("dono/repo-GGUF", "a-Q8.gguf"), /já está sendo baixado/);
  const j = await finished(job.id);
  assert.equal(j.status, "done", j.error);
  assert.equal(j.received, GOOD.length);
  assert.equal(j.total, GOOD.length);
  assert.ok(fs.existsSync(path.join(models, "a-Q8.gguf")));
  assert.ok(!fs.existsSync(path.join(models, "a-Q8.gguf.part")));
  assert.throws(() => dl.startDownload("dono/repo-GGUF", "a-Q8.gguf"), /já está em models/);
});

test("download retoma de um arquivo parcial com Range", async () => {
  const name = "retomado.gguf";
  // O servidor entrega o mesmo conteúdo para qualquer arquivo fora de pesos/: o parcial são os primeiros bytes.
  fs.writeFileSync(path.join(models, name + ".part"), GOOD.subarray(0, 1_000_000));
  const job = dl.startDownload("dono/repo-GGUF", name);
  const j = await finished(job.id);
  assert.equal(j.status, "done", j.error);
  assert.deepEqual(fs.readFileSync(path.join(models, name)), GOOD);
});

test("arquivo que não é GGUF é recusado e removido; arquivo inexistente dá erro claro", async () => {
  const bad = await finished(dl.startDownload("dono/repo-GGUF", "pesos/b-Q4.gguf").id);
  assert.equal(bad.status, "error");
  assert.match(bad.error ?? "", /não é um GGUF/);
  assert.ok(!fs.existsSync(path.join(models, "b-Q4.gguf")) && !fs.existsSync(path.join(models, "b-Q4.gguf.part")));
  // O servidor de teste responde 404 para caminhos fora do padrão.
  const missing = await finished(dl.startDownload("outro/repo", "x.gguf").id);
  assert.equal(missing.status, "error");
  assert.match(missing.error ?? "", /não encontrado/);
});
