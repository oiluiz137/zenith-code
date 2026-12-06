// Modo Strata: diagnóstico de hardware, "o que cabe", detecção do servidor (simulado) e ligar/desligar o provedor.
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import type { AddressInfo } from "node:net";
import { diagnose, fitAdvisor, probeStrata, setStrataMode, vendorOf, STRATA_PROVIDER_ID, type HardwareInput } from "../strata.ts";
import type { Settings } from "../types.ts";

const GB = 1024 ** 3;
const base = (over: Partial<HardwareInput>): HardwareInput => ({ platform: "win32", arch: "x64", gpuNames: [], vramBytes: 0, ramBytes: 16 * GB, freeDiskBytes: 100 * GB, ...over });

let server: http.Server;
let port = 0;
before(async () => {
  server = http.createServer((req, res) => {
    if (req.url === "/v1/models") {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ data: [{ id: "qwen3-8b" }, { id: "llama-3.1-8b" }] }));
    } else {
      res.writeHead(404);
      res.end();
    }
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", () => r()));
  port = (server.address() as AddressInfo).port;
});
after(() => {
  server.closeAllConnections();
  server.close();
});

test("vendorOf reconhece os fabricantes", () => {
  assert.equal(vendorOf("NVIDIA GeForce RTX 4070"), "nvidia");
  assert.equal(vendorOf("AMD Radeon RX 7800 XT"), "amd");
  assert.equal(vendorOf("Intel(R) Arc(TM) A770"), "intel");
  assert.equal(vendorOf("Intel(R) Iris(R) Xe Graphics"), "intel");
});

test("a máquina de desenvolvimento (Iris Xe, sem placa dedicada) não é compatível, com motivo", () => {
  const d = diagnose(base({ gpuNames: ["Intel(R) Iris(R) Xe Graphics"] }));
  assert.equal(d.support, "nao_compativel");
  assert.match(d.reason, /continua funcionando/);
  assert.equal(diagnose(base({})).support, "nao_compativel");
});

test("diagnose: RTX e Radeon compatíveis; GTX experimental; Arc só no Linux; Apple Silicon compatível", () => {
  assert.equal(diagnose(base({ gpuNames: ["NVIDIA GeForce RTX 4060"], vramBytes: 8 * GB })).support, "compativel");
  assert.equal(diagnose(base({ gpuNames: ["NVIDIA GeForce GTX 1060"], vramBytes: 6 * GB })).support, "experimental");
  assert.equal(diagnose(base({ gpuNames: ["AMD Radeon RX 7600"], vramBytes: 8 * GB })).support, "compativel");
  assert.equal(diagnose(base({ gpuNames: ["Intel(R) Arc(TM) A750"] })).support, "nao_compativel");
  assert.equal(diagnose(base({ platform: "linux", gpuNames: ["Intel(R) Arc(TM) A750"], vramBytes: 8 * GB })).support, "compativel");
  const mac = diagnose(base({ platform: "darwin", arch: "arm64", ramBytes: 32 * GB }));
  assert.equal(mac.support, "compativel");
  assert.ok(mac.usableBytes > 20 * GB);
});

test("fitAdvisor usa a VRAM com GPU compatível e a RAM sem GPU", () => {
  const gpu = base({ gpuNames: ["NVIDIA GeForce RTX 3080"], vramBytes: 10 * GB });
  const rows = fitAdvisor(gpu, diagnose(gpu));
  const by = (l: string) => rows.find((r) => r.label.startsWith(l))!;
  assert.equal(by("8B").where, "GPU");
  assert.equal(by("8B").fit, "cabe");
  assert.equal(by("14B").fit, "apertado");
  assert.equal(by("32B").fit, "nao_cabe");
  const cpu = base({ gpuNames: ["Intel(R) Iris(R) Xe Graphics"], ramBytes: 15.8 * GB });
  const cpuRows = fitAdvisor(cpu, diagnose(cpu));
  assert.equal(cpuRows[0].where, "RAM");
  assert.equal(cpuRows.find((r) => r.label.startsWith("70B"))!.fit, "nao_cabe");
});

test("probeStrata acha o servidor simulado e relata o que não responde", async () => {
  const ok = await probeStrata(`http://127.0.0.1:${port}/v1`);
  assert.equal(ok.reachable, true);
  assert.deepEqual(ok.models, ["qwen3-8b", "llama-3.1-8b"]);
  const nf = await probeStrata(`http://127.0.0.1:${port}/outro`);
  assert.equal(nf.reachable, false);
  assert.match(nf.error ?? "", /404/);
  const closed = await probeStrata("http://127.0.0.1:1/v1", 800);
  assert.equal(closed.reachable, false);
});

test("setStrataMode cria o provedor OpenAI-compatível, desliga sem apagar e recusa endereço remoto", () => {
  const s = { providers: [{ id: "local", kind: "native", name: "Local", baseUrl: "", enabled: true }] } as unknown as Settings;
  const on = setStrataMode(s, true, `http://127.0.0.1:${port}/v1`);
  const p = on.settings.providers.find((x) => x.id === STRATA_PROVIDER_ID)!;
  assert.equal(p.kind, "openai");
  assert.equal(p.enabled, true);
  assert.equal(p.baseUrl, `http://127.0.0.1:${port}/v1`);
  const off = setStrataMode(on.settings, false);
  assert.equal(off.settings.providers.find((x) => x.id === STRATA_PROVIDER_ID)!.enabled, false);
  assert.equal(setStrataMode(s, false).settings.providers.length, 1, "desligar sem existir não cria nada");
  assert.match(setStrataMode(s, true, "http://exemplo.com/v1").error ?? "", /127\.0\.0\.1/);
  assert.match(setStrataMode(s, true, "isto não é url").error ?? "", /inválido/);
});
