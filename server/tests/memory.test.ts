// Memória do Zenith Flux: plano de encaixe, leitura das placas e do swap, configuração e script do swap (só texto, nada é executado).
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";

process.env.ZENITH_HOME = fs.mkdtempSync(path.join(os.tmpdir(), "zenith-mem-"));
const mem = await import("../memory.ts");
const flux = await import("../flux.ts");

const GB = 1024 ** 3;
const base = { ctx: 8192, kv: "f16" as const, moe: false, ramGb: 16, swapGb: 0, dedicatedVramGb: 0, unified: false };

test("planMemory: cabe na RAM, só cabe com a memória unificada, ou não cabe", () => {
  assert.equal(mem.planMemory({ ...base, fileBytes: 4.7 * GB }).tier, "ram");
  const big = { ...base, fileBytes: 20 * GB };
  assert.equal(mem.planMemory(big).tier, "nao_cabe");
  const off = mem.planMemory({ ...big, swapGb: 32 });
  assert.equal(off.tier, "nao_cabe", "com a unificada desligada o swap não conta");
  assert.match(off.note, /unificada/);
  const on = mem.planMemory({ ...big, swapGb: 32, unified: true });
  assert.equal(on.tier, "unificada");
  assert.ok(on.spillGb > 0);
  assert.equal(mem.planMemory({ ...big, swapGb: 4, unified: true }).tier, "nao_cabe");
});

test("planMemory: placa dedicada soma, integrada não; cache q8_0 ocupa menos; pior caso só para modelo denso", () => {
  const m = { ...base, fileBytes: 14 * GB, unified: true };
  assert.ok(mem.planMemory({ ...m, dedicatedVramGb: 8 }).unifiedBudgetGb > mem.planMemory(m).unifiedBudgetGb);
  assert.ok(mem.planMemory({ ...m, kv: "q8_0" }).kvGb < mem.planMemory(m).kvGb);
  const dense = mem.planMemory({ ...m, readMBs: 3000 });
  assert.ok(dense.worstCaseTps !== null && dense.worstCaseTps > 0);
  assert.equal(mem.planMemory({ ...m, moe: true, readMBs: 3000 }).worstCaseTps, null);
  assert.equal(mem.planMemory({ ...base, fileBytes: 2 * GB, readMBs: 3000 }).worstCaseTps, null, "sem excesso não há pior caso");
});

test("parseDevices lê as placas do --list-devices e separa integrada de dedicada", () => {
  const out = "Available devices:\n  Vulkan0: Intel(R) Iris(R) Xe Graphics (8083 MiB, 7423 MiB free)\n  Vulkan1: NVIDIA GeForce RTX 4060 (8188 MiB, 7900 MiB free)\n";
  const g = mem.parseDevices(out);
  assert.deepEqual(g.map((x) => [x.integrated, x.memGb]), [[true, 7.9], [false, 8]]);
  assert.deepEqual(mem.parseDevices("nada"), []);
  assert.equal(mem.isIntegratedGpu("Intel(R) Arc(TM) A770 Graphics"), false);
  assert.equal(mem.isIntegratedGpu("AMD Radeon(TM) Graphics"), true);
});

test("parseSwapProbe lê a saída do PowerShell (um arquivo vira objeto, não lista) e classifica o disco", () => {
  const one = mem.parseSwapProbe('{"files":{"path":"C:\\\\pagefile.sys","allocatedMb":11063,"usedMb":616},"configuredMb":null,"automatic":true,"drive":"C","bus":"NVMe","media":"SSD","freeBytes":108217946112}');
  assert.deepEqual([one?.files.length, one?.files[0].allocatedGb, one?.automatic, one?.driveKind, one?.freeGb, one?.configuredGb], [1, 10.8, true, "nvme", 100.8, null]);
  const none = mem.parseSwapProbe('{"files":null,"configuredMb":16384,"automatic":false,"drive":"C","bus":"USB","media":"Unspecified","freeBytes":0}');
  assert.deepEqual([none?.files.length, none?.configuredGb, none?.driveKind, none?.freeGb], [0, 16, "usb", null]);
  assert.equal(mem.parseSwapProbe("lixo"), null);
  assert.deepEqual(["SATA", "HDD", "SSD", ""].map((b, i) => mem.driveKindFrom(b, ["HDD", "HDD", "SSD", ""][i])), ["hdd", "hdd", "ssd", "desconhecido"]);
});

test("setMemoryConfig aceita só 0, 4, 8, 16, 32 e 64 GB e guarda o modo unificado", () => {
  assert.deepEqual(mem.setMemoryConfig({ swapGb: 16, unified: true }), { swapGb: 16, unified: true });
  assert.throws(() => mem.setMemoryConfig({ swapGb: 12 }), /inválido/);
  assert.throws(() => mem.setMemoryConfig({ swapGb: -4 }), /inválido/);
  assert.deepEqual(mem.memoryConfig(), { swapGb: 16, unified: true });
  assert.deepEqual(mem.setMemoryConfig({ unified: false }), { swapGb: 16, unified: false });
  assert.deepEqual(mem.setMemoryConfig({ swapGb: 0 }), { swapGb: 0, unified: false });
});

test("swapScript valida tamanho e unidade e escreve tamanho fixo em MB; o texto é PowerShell válido", () => {
  assert.throws(() => mem.swapScript(12, "C"), /inválido/);
  assert.throws(() => mem.swapScript(8, "C:\\; calc"), /inválida/);
  const s = mem.swapScript(8, "c");
  assert.match(s, /C:\\pagefile\.sys/);
  assert.equal(s.match(/\[uint32\]8192/g)?.length, 4, "inicial e máximo iguais, nos dois ramos");
  assert.match(mem.autoSwapScript(), /AutomaticManagedPagefile = \$true/);
  if (process.platform !== "win32") return;
  // Só analisa a sintaxe; não executa nada.
  for (const script of [s, mem.autoSwapScript()]) {
    const cmd = "$e=$null; [void][System.Management.Automation.Language.Parser]::ParseInput([Console]::In.ReadToEnd(), [ref]$null, [ref]$e); $e.Count";
    const out = execFileSync("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", cmd], { input: script, encoding: "utf8" }).trim();
    assert.equal(out, "0");
  }
});

test("buildArgs com memória unificada: mmap, sem aquecimento quando passa da RAM, e --fit decide as camadas com placa dedicada", () => {
  const [eq, , , vk] = flux.PROFILES;
  const c = { model: "m.gguf", port: 8091, threads: 8, moe: false, alias: "m" };
  const a = flux.buildArgs(eq, { ...c, unified: { paging: true, discreteGpu: false } });
  assert.deepEqual(a.slice(a.indexOf("-lm"), a.indexOf("-lm") + 3), ["-lm", "mmap", "--no-warmup"]);
  assert.ok(!flux.buildArgs(eq, { ...c, unified: { paging: false, discreteGpu: false } }).includes("--no-warmup"));
  assert.ok(!flux.buildArgs(eq, c).includes("-lm"), "desligada, os argumentos não mudam");
  const g = flux.buildArgs(vk, { ...c, moe: true, unified: { paging: true, discreteGpu: true } });
  assert.ok(!g.includes("-ngl") && g.includes("--cpu-moe"));
  assert.ok(flux.buildArgs(vk, { ...c, unified: { paging: false, discreteGpu: false } }).includes("-ngl"), "iGPU continua com -ngl 99");
});

test("fluxStatus traz o plano de memória de cada modelo para todos os perfis e a configuração", () => {
  fs.mkdirSync(path.join(process.env.ZENITH_HOME!, "models"), { recursive: true });
  fs.writeFileSync(path.join(process.env.ZENITH_HOME!, "models", "p.gguf"), Buffer.concat([Buffer.from("GGUF"), Buffer.alloc(60)]));
  const st = flux.fluxStatus();
  assert.ok("memoryConfig" in st);
  const m = st.models.find((x) => x.name === "p.gguf");
  assert.ok(m, "modelo listado mesmo sem cabeçalho legível");
  assert.deepEqual(Object.keys(m.plans).sort(), flux.PROFILES.map((p) => p.id).sort());
});
