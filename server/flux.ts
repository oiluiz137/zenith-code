// Zenith Flux: motor local para CPU, gráficos integrados e RAM. Não reimplementa a inferência: gerencia um
// `llama-server` do llama.cpp (build oficial, versão e SHA-256 fixos), escolhe os parâmetros para esta máquina,
// mede qual perfil rende mais e expõe o resultado como um provedor compatível com a API da OpenAI.
// Tudo que está aqui foi conferido contra o `--help` do build b13033 e medido nesta máquina; ver docs/03 (passo 7C).
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import net from "node:net";
import crypto from "node:crypto";
import { spawn, execFile, type ChildProcess } from "node:child_process";
import { DATA_DIR, EXTRA_MODEL_DIRS, MODELS_DIR } from "./paths.ts";
import { getKv, getSettings, saveSettings, setKv } from "./store.ts";
import { applySwap, cachedMemory, memoryConfig, planMemory, probeMemory, restoreAutoSwap, setMemoryConfig, type MemoryPlan } from "./memory.ts";
import type { ProviderConfig, Settings } from "./types.ts";

const MODEL_DIRS_KEY = "flux:modelDirs";

/** Pastas extras de modelos escolhidas pelo usuário (ex.: um SSD), mais as da variável ZENITH_MODELS_EXTRA. */
export function fluxModelDirs(): string[] {
  return [...new Set([...getKv<string[]>(MODEL_DIRS_KEY, []), ...EXTRA_MODEL_DIRS])];
}

/** Grava as pastas extras. Recusa as que não existem; devolve a lista salva. */
export function setFluxModelDirs(dirs: unknown): string[] {
  if (!Array.isArray(dirs)) throw new Error("Envie a lista de pastas.");
  const clean = [...new Set(dirs.map((d) => String(d).trim()).filter(Boolean))];
  for (const d of clean) {
    if (!path.isAbsolute(d)) throw new Error(`Use o caminho completo da pasta: ${d}`);
    if (!fs.existsSync(d) || !fs.statSync(d).isDirectory()) throw new Error(`A pasta não existe: ${d}`);
  }
  setKv(MODEL_DIRS_KEY, clean);
  return clean;
}

/** Todas as pastas onde o Flux procura .gguf. As extras vêm antes da pasta padrão: em nomes repetidos vale a primeira (a cópia no SSD vence a do HD). */
function modelFiles(): Map<string, string> {
  const found = new Map<string, string>();
  for (const dir of [...fluxModelDirs(), MODELS_DIR]) {
    if (!fs.existsSync(dir)) continue;
    for (const f of fs.readdirSync(dir)) if (f.toLowerCase().endsWith(".gguf") && !found.has(f)) found.set(f, path.join(dir, f));
  }
  return found;
}

export const LLAMA_TAG = "b13033";
export const FLUX_PROVIDER_ID = "zenith-flux";
export type BuildKind = "cpu" | "vulkan";

/** Builds oficiais fixados (github.com/ggml-org/llama.cpp, release b13033). Nada é executado sem o SHA-256 conferir. */
export const BUILDS: Record<BuildKind, { asset: string; size: number; sha256: string }> = {
  cpu: { asset: `llama-${LLAMA_TAG}-bin-win-cpu-x64.zip`, size: 25631211, sha256: "4e2af34cbbb633d10b4e47324fd4f1b95ab92afcf8bdcffcc336aef6c3809c1c" },
  vulkan: { asset: `llama-${LLAMA_TAG}-bin-win-vulkan-x64.zip`, size: 38682305, sha256: "1a578271e8b2bcae6fdacb70492e99767381bb5b0ea783a60eec46a78bad633a" },
};
/** O download automático só existe para Windows x64; nos outros sistemas só se usa um llama-server já instalado. */
export const downloadSupported = () => process.platform === "win32" && process.arch === "x64";

const fluxRoot = () => path.join(DATA_DIR, "flux");
const buildDir = (kind: BuildKind) => path.join(fluxRoot(), LLAMA_TAG, kind);
const exe = (name: string) => (process.platform === "win32" ? `${name}.exe` : name);
export const toolPath = (kind: BuildKind, tool: "llama-server" | "llama-bench") => path.join(buildDir(kind), exe(tool));
export const isInstalled = (kind: BuildKind) => fs.existsSync(toolPath(kind, "llama-server"));

// ---- Leitura mínima do cabeçalho GGUF (para saber se o modelo é MoE e qual o contexto de treino) ----
export interface GgufInfo { arch: string; experts: number; expertsUsed: number; contextLength: number; fileBytes: number; /** bytes de cache de contexto por token em f16, ou 0 se o cabeçalho não permite calcular (ex.: camadas híbridas) */ kvBytesPerToken: number }
const SCALAR: Record<number, number> = { 0: 1, 1: 1, 2: 2, 3: 2, 4: 4, 5: 4, 6: 4, 7: 1, 10: 8, 11: 8, 12: 8 };

export function readGgufInfo(file: string): GgufInfo | null {
  let fd = -1;
  try {
    fd = fs.openSync(file, "r");
    const fileBytes = fs.fstatSync(fd).size;
    const buf = Buffer.alloc(Math.min(fileBytes, 4 * 1024 * 1024));
    fs.readSync(fd, buf, 0, buf.length, 0);
    if (buf.toString("latin1", 0, 4) !== "GGUF") return null;
    let o = 8; // magic + versão
    o += 8; // quantidade de tensores
    const kvCount = Number(buf.readBigUInt64LE(o));
    o += 8;
    const kv: Record<string, number | string> = {};
    const str = () => {
      const n = Number(buf.readBigUInt64LE(o));
      o += 8;
      if (o + n > buf.length) throw new RangeError("fim do buffer");
      const s = buf.toString("utf8", o, o + n);
      o += n;
      return s;
    };
    const scalar = (t: number): number | string => {
      const v = t === 4 ? buf.readUInt32LE(o) : t === 5 ? buf.readInt32LE(o) : t === 10 ? Number(buf.readBigUInt64LE(o)) : t === 11 ? Number(buf.readBigInt64LE(o)) : 0;
      o += SCALAR[t];
      return v;
    };
    for (let i = 0; i < kvCount; i++) {
      const key = str();
      if (key.startsWith("tokenizer.")) break; // as chaves da arquitetura vêm antes do vocabulário
      const t = buf.readUInt32LE(o);
      o += 4;
      if (t === 8) kv[key] = str();
      else if (t === 9) {
        const et = buf.readUInt32LE(o);
        const n = Number(buf.readBigUInt64LE(o + 4));
        o += 12;
        if (et === 8) for (let j = 0; j < n; j++) str();
        else o += n * (SCALAR[et] ?? 0);
      } else if (SCALAR[t]) kv[key] = scalar(t);
      else break;
    }
    const arch = String(kv["general.architecture"] ?? "");
    const num = (k: string) => Number(kv[`${arch}.${k}`] ?? 0) || 0;
    const layers = num("block_count");
    const heads = num("attention.head_count");
    const kvHeads = num("attention.head_count_kv") || heads;
    const headDim = num("attention.key_length") || (heads ? Math.floor(num("embedding_length") / heads) : 0);
    // K e V, 2 bytes cada em f16. Se algum valor vem como lista (camadas diferentes), o parser não lê e cai na estimativa.
    const kvBytesPerToken = layers && kvHeads && headDim ? 2 * layers * kvHeads * headDim * 2 : 0;
    return { arch, experts: num("expert_count"), expertsUsed: num("expert_used_count"), contextLength: num("context_length"), fileBytes, kvBytesPerToken };
  } catch {
    return null;
  } finally {
    if (fd >= 0) fs.closeSync(fd);
  }
}

// ---- Perfis de execução ----
export interface FluxProfile { id: string; label: string; backend: BuildKind; ctx: number; kv: "f16" | "q8_0"; note: string }
export const PROFILES: FluxProfile[] = [
  { id: "equilibrado", label: "Equilibrado (CPU)", backend: "cpu", ctx: 8192, kv: "f16", note: "Geração mais rápida nesta máquina (medido). Padrão." },
  { id: "economia", label: "Economia de memória (CPU)", backend: "cpu", ctx: 4096, kv: "q8_0", note: "Contexto menor e cache comprimido: sobra RAM para modelos grandes." },
  { id: "contexto", label: "Máximo contexto (CPU)", backend: "cpu", ctx: 32768, kv: "q8_0", note: "Conversas longas; usa mais RAM e lê o prompt mais devagar." },
  { id: "prompt-rapido", label: "Prompt rápido (gráficos integrados, Vulkan)", backend: "vulkan", ctx: 8192, kv: "f16", note: "Lê o prompt mais rápido, mas gera mais devagar (medido: ~metade). Bom para prompts longos e respostas curtas." },
];

/** Memória unificada: o modelo é lido do arquivo sob demanda (mmap, sem travar na RAM) e, havendo placa dedicada, o `--fit` do llama.cpp reparte as camadas. */
export interface UnifiedOpts { /** modelo passa da RAM útil: pula o aquecimento, que leria o arquivo inteiro antes de responder */ paging: boolean; /** há placa dedicada: deixa o --fit escolher as camadas na VRAM em vez de forçar -ngl */ discreteGpu: boolean }
export interface LaunchContext { model: string; port: number; threads: number; moe: boolean; alias: string; unified?: UnifiedOpts }

/** Argumentos do llama-server para um perfil. Função pura (testável); cada flag foi conferida no `--help` do b13033. */
export function buildArgs(profile: FluxProfile, c: LaunchContext): string[] {
  const a = ["-m", c.model, "--host", "127.0.0.1", "--port", String(c.port), "-c", String(profile.ctx), "-t", String(c.threads), "-np", "1", "--no-webui", "--jinja", "-a", c.alias];
  if (profile.backend === "cpu") a.push("-ngl", "0");
  else if (c.unified?.discreteGpu) a.push(...(c.moe ? ["--cpu-moe"] : [])); // sem -ngl: o --fit (padrão ligado) decide quantas camadas cabem na VRAM
  else a.push("-ngl", "99", ...(c.moe ? ["--cpu-moe"] : [])); // MoE: especialistas ficam na RAM; a iGPU divide a mesma RAM, então não há ganho em copiá-los
  // Flash attention na CPU: medido neste computador (LFM2-8B-A1B, 8 threads) leitura de prompt 90 contra 71 tok/s e geração 32,6 contra 28 tok/s, e com menos variação. Na iGPU não foi medido, então fica como estava.
  if (profile.backend === "cpu" || profile.kv !== "f16") a.push("-fa", "on");
  if (profile.kv !== "f16") a.push("-ctk", profile.kv, "-ctv", profile.kv);
  if (c.unified) a.push("-lm", "mmap", ...(c.unified.paging ? ["--no-warmup"] : []));
  return a;
}

export const defaultThreads = () => Math.max(1, os.cpus().length);

// ---- Instalação do build ----
export interface InstallJob { kind: BuildKind; status: "running" | "done" | "error"; received: number; total: number; error?: string }
let installJob: InstallJob | null = null;
const base = () => process.env.ZENITH_FLUX_BASE ?? `https://github.com/ggml-org/llama.cpp/releases/download/${LLAMA_TAG}`;

function run(cmd: string, args: string[], timeout = 120000): Promise<{ ok: boolean; out: string; stdout: string }> {
  return new Promise((resolve) => execFile(cmd, args, { timeout, windowsHide: true, maxBuffer: 16 * 1024 * 1024 }, (err, stdout, stderr) => resolve({ ok: !err, out: String(stdout) + String(stderr), stdout: String(stdout) })));
}

export function startInstall(kind: BuildKind): InstallJob {
  if (!downloadSupported()) throw new Error("O download automático do motor só existe para Windows x64 por enquanto. Instale o llama.cpp e coloque o llama-server no PATH.");
  if (installJob?.status === "running") throw new Error("Já há uma instalação em andamento.");
  const spec = BUILDS[kind];
  const job: InstallJob = { kind, status: "running", received: 0, total: spec.size };
  installJob = job;
  void (async () => {
    const dir = buildDir(kind);
    const tmp = `${dir}.tmp`;
    const zip = path.join(fluxRoot(), LLAMA_TAG, spec.asset + ".part");
    try {
      fs.mkdirSync(path.dirname(zip), { recursive: true });
      fs.rmSync(tmp, { recursive: true, force: true });
      const res = await fetch(`${base()}/${spec.asset}`, { signal: AbortSignal.timeout(15 * 60 * 1000) });
      if (!res.ok || !res.body) throw new Error(`o servidor respondeu ${res.status}`);
      const hash = crypto.createHash("sha256");
      const out = fs.createWriteStream(zip);
      for await (const chunk of res.body as unknown as AsyncIterable<Uint8Array>) {
        hash.update(chunk);
        job.received += chunk.length;
        if (!out.write(chunk)) await new Promise<void>((r) => out.once("drain", () => r()));
      }
      await new Promise<void>((r, j) => out.end((e: Error | null | undefined) => (e ? j(e) : r())));
      if (hash.digest("hex") !== spec.sha256) throw new Error("o SHA-256 do arquivo baixado não confere com o esperado; ele foi descartado e nada foi executado");
      fs.mkdirSync(tmp, { recursive: true });
      const x = await run("tar", ["-xf", zip, "-C", tmp]);
      if (!x.ok) throw new Error(`não foi possível extrair: ${x.out.slice(0, 200)}`);
      if (!fs.existsSync(path.join(tmp, exe("llama-server")))) throw new Error("o pacote não contém o llama-server");
      fs.rmSync(dir, { recursive: true, force: true });
      fs.renameSync(tmp, dir);
      job.status = "done";
    } catch (e) {
      job.status = "error";
      job.error = (e as Error).message;
      fs.rmSync(tmp, { recursive: true, force: true });
    } finally {
      fs.rmSync(zip, { force: true });
    }
  })();
  return job;
}

// ---- Servidor ----
export interface RunningFlux { model: string; profile: string; backend: BuildKind; port: number; pid: number | undefined; startedAt: number; ready: boolean; log: string[] }
let child: ChildProcess | null = null;
let running: RunningFlux | null = null;

function freePort(start: number): Promise<number> {
  return new Promise((resolve) => {
    const s = net.createServer();
    s.once("error", () => resolve(freePort(start + 1)));
    s.listen(start, "127.0.0.1", () => s.close(() => resolve(start)));
  });
}

/** Sobe um processo e espera o /health responder. Exportada para os testes (que usam um servidor de mentira). */
export async function launch(opts: { bin: string; preArgs?: string[]; args: string[]; port: number; cwd?: string; readyTimeoutMs?: number; /** chamada a cada checagem enquanto o servidor carrega o modelo */ onPoll?: (info: { elapsedMs: number; log: string[] }) => void }): Promise<{ child: ChildProcess; log: string[] }> {
  const t0 = Date.now();
  const log: string[] = [];
  const push = (d: Buffer) => { for (const l of String(d).split(/\r?\n/)) if (l.trim()) { log.push(l); if (log.length > 80) log.shift(); } };
  const cp = spawn(opts.bin, [...(opts.preArgs ?? []), ...opts.args], { cwd: opts.cwd, windowsHide: true, stdio: ["ignore", "pipe", "pipe"] });
  cp.stdout?.on("data", push);
  cp.stderr?.on("data", push);
  let exited: number | null | undefined;
  cp.once("exit", (code) => { exited = code ?? -1; });
  cp.once("error", (e) => { exited = -1; log.push(String(e)); });
  const deadline = Date.now() + (opts.readyTimeoutMs ?? 300000);
  while (Date.now() < deadline) {
    if (exited !== undefined) throw new Error(`o motor encerrou ao iniciar (código ${exited}). Últimas linhas:\n${log.slice(-8).join("\n")}`);
    try {
      const r = await fetch(`http://127.0.0.1:${opts.port}/health`, { signal: AbortSignal.timeout(1500) });
      if (r.ok) return { child: cp, log };
    } catch {
      // ainda carregando
    }
    opts.onPoll?.({ elapsedMs: Date.now() - t0, log });
    await new Promise((r) => setTimeout(r, 400));
  }
  cp.kill();
  throw new Error(`o motor não ficou pronto a tempo. Últimas linhas:\n${log.slice(-8).join("\n")}`);
}

export const fluxRunningPort = (): number | null => (running?.ready ? running.port : null);

export function stopFlux(): boolean {
  if (!child) return false;
  child.kill();
  child = null;
  running = null;
  return true;
}
process.on("exit", () => { child?.kill(); });

/** Caminho do binário: o build instalado pelo Zenith ou, fora do Windows x64, um llama-server do PATH. */
function resolveBin(kind: BuildKind): { bin: string; cwd?: string } {
  if (isInstalled(kind)) return { bin: toolPath(kind, "llama-server"), cwd: buildDir(kind) };
  if (!downloadSupported() && kind === "cpu") return { bin: "llama-server" };
  throw new Error(`O motor ${kind === "cpu" ? "de CPU" : "Vulkan"} ainda não está instalado. Instale-o na aba Modo Strata.`);
}

export function modelPath(file: string): string {
  if (file !== path.basename(file) || !file.toLowerCase().endsWith(".gguf")) throw new Error("Modelo inválido.");
  const full = modelFiles().get(file);
  if (!full || !fs.existsSync(full)) throw new Error("Modelo não encontrado nas pastas de modelos.");
  return full;
}

const vulkanServer = () => (isInstalled("vulkan") ? toolPath("vulkan", "llama-server") : null);

/** Memória: escolher o modo, aplicar o swap (pede administrador) ou devolver o swap ao Windows. */
export const fluxSetMemory = setMemoryConfig;
export const fluxApplySwap = (sizeGb: number) => applySwap(sizeGb, vulkanServer());
export const fluxAutoSwap = () => restoreAutoSwap(vulkanServer());

function planWith(info: GgufInfo | null, profile: FluxProfile, unified: boolean, mem: { ramGb: number; swapGb: number; dedicatedVramGb: number }, readMBs: number | null = null): MemoryPlan {
  return planMemory({ fileBytes: info?.fileBytes ?? 0, ctx: profile.ctx, kv: profile.kv, kvBytesPerTokenF16: info?.kvBytesPerToken || undefined, moe: !!info && info.experts > 0, unified, readMBs, ...mem });
}

/** Plano de memória para subir um modelo agora (espera a leitura do sistema). */
async function planFor(info: GgufInfo | null, profile: FluxProfile, unified: boolean): Promise<MemoryPlan> {
  const m = await probeMemory(vulkanServer());
  return planWith(info, profile, unified, { ramGb: m.ramGb, swapGb: m.swap.totalGb, dedicatedVramGb: m.dedicatedVramGb });
}

// ---- Chave liga/desliga e carga sob demanda ----
export interface FluxPrefs { enabled: boolean; model: string; profile: string }
const PREFS_KEY = "flux:prefs";
export const fluxPrefs = (): FluxPrefs => {
  try { return { enabled: false, model: "", profile: "equilibrado", ...getKv<Partial<FluxPrefs>>(PREFS_KEY, {}) }; } catch { return { enabled: false, model: "", profile: "equilibrado" }; }
};

/** Estado da carga do modelo. O llama-server não informa a %: ela é uma ESTIMATIVA pelo tempo decorrido e pela velocidade medida do disco; vai a 100% quando o /health responde. */
export interface LoadState { status: "loading" | "ready" | "error" | "idle"; model: string | null; percent: number; stage: string; error?: string; startedAt: number; estimated: true }
let loadState: LoadState = { status: "idle", model: null, percent: 0, stage: "", startedAt: 0, estimated: true };
const loadListeners = new Set<(s: LoadState) => void>();
const setLoad = (s: Partial<LoadState>) => { loadState = { ...loadState, ...s }; for (const l of loadListeners) l(loadState); };

/** Velocidade do disco do modelo, esperando a amostra terminar (até 4 s). */
async function awaitDiskMBs(file: string): Promise<number | null> {
  let v = diskReadMBs(file);
  for (let i = 0; i < 20 && diskSpeeds.get(file)?.busy; i++) { await new Promise((r) => setTimeout(r, 200)); v = diskSpeeds.get(file)?.mbs ?? v; }
  return v;
}

/** Texto da etapa a partir das linhas de log do servidor. */
export function loadStage(log: string[]): string {
  const t = log.join("\n");
  if (/server_run_i: model loaded|listening on/.test(t)) return "iniciando o servidor";
  if (/load_model: initializing/.test(t)) return "preparando o contexto";
  return "lendo o modelo do disco";
}
/** % estimada: o tempo previsto vem do tamanho e da velocidade do disco. Até o previsto sobe linear até 90%; se demorar mais, continua devagar (nunca passa de 99% antes do servidor responder). */
export function estimatePercent(elapsedMs: number, expectedSec: number, stage: string): number {
  const x = elapsedMs / 1000 / Math.max(1, expectedSec);
  const p = x <= 1 ? 90 * x : 90 + 9 * (1 - 1 / x);
  return Math.round(stage === "lendo o modelo do disco" ? p : Math.max(p, 90));
}

let starting: Promise<RunningFlux> | null = null;

/** Liga ou desliga a chave. Ligada, o motor sobe na primeira mensagem (ensureFlux); desligada, o processo é encerrado e a memória volta. */
export function setFluxEnabled(enabled: boolean, model?: string, profile?: string): FluxPrefs {
  const cur = fluxPrefs();
  const next: FluxPrefs = { enabled, model: model ?? cur.model, profile: profile ?? cur.profile };
  if (enabled) {
    if (!next.model) throw new Error("Escolha um modelo antes de ligar o motor.");
    modelPath(next.model);
    if (!PROFILES.some((p) => p.id === next.profile)) throw new Error("Perfil inválido.");
    resolveBin((PROFILES.find((p) => p.id === next.profile) ?? PROFILES[0]).backend);
  } else {
    stopFlux();
    setLoad({ status: "idle", percent: 0, stage: "", error: undefined });
  }
  setKv(PREFS_KEY, next);
  // Trocar de modelo ou perfil com o motor ligado: o processo atual não serve mais, a próxima mensagem sobe o novo.
  if (enabled && running && (running.model !== next.model || running.profile !== next.profile)) stopFlux();
  return next;
}

/** Garante o motor rodando (sobe na primeira mensagem). Chama onProgress enquanto o modelo carrega. */
export async function ensureFlux(onProgress?: (s: LoadState) => void): Promise<{ port: number; loaded: boolean }> {
  if (running?.ready && child && child.exitCode === null) return { port: running.port, loaded: false };
  const prefs = fluxPrefs();
  if (!prefs.enabled) throw new Error("O Zenith Flux está desligado. Ligue a chave em Configurações → Modo Strata → Zenith Flux.");
  if (tuneJob?.status === "running") throw new Error("O Zenith Flux está medindo o modelo agora; tente de novo quando terminar.");
  if (onProgress) loadListeners.add(onProgress);
  try {
    starting ??= startFlux(prefs.model, prefs.profile).finally(() => { starting = null; });
    const r = await starting;
    saveSettings(setFluxProvider(getSettings(), r.port));
    return { port: r.port, loaded: true };
  } finally {
    if (onProgress) loadListeners.delete(onProgress);
  }
}

export async function startFlux(file: string, profileId: string, opts: { threads?: number } = {}): Promise<RunningFlux> {
  const profile = PROFILES.find((p) => p.id === profileId) ?? PROFILES[0];
  const full = modelPath(file);
  const { bin, cwd } = resolveBin(profile.backend);
  stopFlux();
  setLoad({ status: "loading", model: file, percent: 0, stage: "lendo o modelo do disco", error: undefined, startedAt: Date.now() });
  try {
    return await startFluxInner(file, profile, full, bin, cwd, opts);
  } catch (e) {
    setLoad({ status: "error", error: (e as Error).message });
    throw e;
  }
}

async function startFluxInner(file: string, profile0: FluxProfile, full: string, bin: string, cwd: string | undefined, opts: { threads?: number }): Promise<RunningFlux> {
  let profile = profile0;
  const info = readGgufInfo(full);
  const port = await freePort(8091);
  const alias = file.replace(/\.gguf$/i, "");
  const cfg = memoryConfig();
  let unified: UnifiedOpts | undefined;
  if (cfg.unified) {
    const plan = await planFor(info, profile, true);
    if (plan.tier === "nao_cabe") throw new Error(plan.note);
    const paging = plan.spillGb > 0;
    // Passando da RAM, o contexto e o cache também encolhem: cada GB a menos é um GB a menos lido do disco.
    if (paging) profile = { ...profile, ctx: Math.min(profile.ctx, 4096), kv: "q8_0" };
    const mem = await probeMemory(isInstalled("vulkan") ? toolPath("vulkan", "llama-server") : null);
    unified = { paging, discreteGpu: profile.backend === "vulkan" && mem.dedicatedVramGb > 0 };
  }
  const args = buildArgs(profile, { model: full, port, threads: opts.threads ?? defaultThreads(), moe: !!info && info.experts > 0, alias, unified });
  const r: RunningFlux = { model: file, profile: profile.id, backend: profile.backend, port, pid: undefined, startedAt: Date.now(), ready: false, log: [] };
  const mbs = await awaitDiskMBs(file);
  const sizeMb = (info?.fileBytes ?? 0) / 1048576;
  // Tempo previsto: ler o arquivo na velocidade medida do disco, mais ~2 s de preparo. Sem medida, 3 s por GB.
  const expectedSec = mbs ? sizeMb / mbs + 2 : (sizeMb / 1024) * 3;
  const started = await launch({
    bin, args, port, cwd,
    onPoll: ({ elapsedMs, log }) => {
      const stage = loadStage(log);
      const late = stage === "lendo o modelo do disco" && elapsedMs / 1000 > expectedSec * 1.3;
      setLoad({ stage: late ? `${stage} (mais lento que o previsto: o arquivo não estava no cache do sistema)` : stage, percent: Math.max(loadState.percent, estimatePercent(elapsedMs, expectedSec, stage)) });
    },
  });
  child = started.child;
  r.pid = child.pid;
  r.ready = true;
  r.log = started.log;
  running = r;
  setLoad({ status: "ready", percent: 100, stage: "pronto" });
  child.once("exit", () => { if (running === r) { running = null; child = null; setLoad({ status: "idle", percent: 0, stage: "" }); } });
  return r;
}

// ---- Medição e escolha automática ----
export interface TuneRow { id: string; label: string; backend: BuildKind; threads: number; ppTps: number; tgTps: number; /** segundos estimados para 1000 tokens de prompt + 200 de resposta */ seconds: number }
export interface TuneJob { model: string; status: "running" | "done" | "error"; step: string; rows: TuneRow[]; best?: string; error?: string; log?: string }
let tuneJob: TuneJob | null = null;
const tuneKey = (file: string) => { const s = fs.statSync(modelPath(file)); return `flux:tune:${file}:${s.size}`; };

export function estimateSeconds(pp: number, tg: number): number {
  return Math.round((1000 / pp + 200 / tg) * 10) / 10;
}

/** Lê a saída `-o json` do llama-bench e devolve prompt e geração em tokens por segundo. */
export function parseBench(json: string): { pp: number; tg: number } | null {
  try {
    const rows = JSON.parse(json) as { n_prompt?: number; n_gen?: number; avg_ts?: number }[];
    const pp = rows.find((r) => (r.n_prompt ?? 0) > 0 && !(r.n_gen ?? 0))?.avg_ts;
    const tg = rows.find((r) => (r.n_gen ?? 0) > 0 && !(r.n_prompt ?? 0))?.avg_ts;
    return pp && tg ? { pp, tg } : null;
  } catch {
    return null;
  }
}

export function startTune(file: string): TuneJob {
  if (running) throw new Error("Pare o motor antes de medir (a medição precisa da memória livre).");
  if (tuneJob?.status === "running") throw new Error("Já há uma medição em andamento.");
  const full = modelPath(file);
  const key = tuneKey(file);
  const info = readGgufInfo(full);
  const job: TuneJob = { model: file, status: "running", step: "preparando", rows: [] };
  tuneJob = job;
  const cores = defaultThreads();
  const half = Math.max(1, Math.floor(cores / 2));
  const candidates: { id: string; label: string; backend: BuildKind; threads: number }[] = [
    { id: "cpu-fisicos", label: `CPU, ${half} threads`, backend: "cpu", threads: half },
    { id: "cpu-todos", label: `CPU, ${cores} threads`, backend: "cpu", threads: cores },
    { id: "vulkan", label: "Gráficos integrados (Vulkan)", backend: "vulkan", threads: Math.max(1, Math.floor(cores / 2)) },
  ];
  void (async () => {
    try {
      for (const c of candidates) {
        if (!isInstalled(c.backend)) continue;
        job.step = c.label;
        const args = ["-m", full, "-p", "128", "-n", "32", "-t", String(c.threads), "-ngl", c.backend === "vulkan" ? "99" : "0", "-r", "1", "-o", "json", ...(c.backend === "vulkan" && info && info.experts > 0 ? ["--cpu-moe"] : [])];
        const r = await run(toolPath(c.backend, "llama-bench"), args, 15 * 60 * 1000);
        // O JSON vem só no stdout; o stderr traz o log do motor (que pode ter colchetes).
        const parsed = r.ok ? parseBench(r.stdout.slice(Math.max(0, r.stdout.indexOf("[")))) : null;
        if (!parsed) job.log = `${c.label}: ${r.out.slice(-300)}`;
        if (parsed) job.rows.push({ ...c, ppTps: Math.round(parsed.pp * 10) / 10, tgTps: Math.round(parsed.tg * 10) / 10, seconds: estimateSeconds(parsed.pp, parsed.tg) });
      }
      if (!job.rows.length) throw new Error(`nenhuma medição funcionou${job.log ? ` (${job.log})` : "; instale o motor de CPU primeiro"}`);
      job.best = [...job.rows].sort((a, b) => a.seconds - b.seconds)[0].id;
      setKv(key, { rows: job.rows, best: job.best, at: Date.now(), tag: LLAMA_TAG });
      job.status = "done";
    } catch (e) {
      job.status = "error";
      job.error = (e as Error).message;
    }
  })();
  return job;
}

export function lastTune(file: string): { rows: TuneRow[]; best: string; at: number } | null {
  try { return getKv<{ rows: TuneRow[]; best: string; at: number } | null>(tuneKey(file), null); } catch { return null; }
}

// ---- Velocidade de leitura do disco dos modelos ----
// Medido nesta máquina: o disco de modelos (HD USB) lê ~62 MB/s e o NVMe milhares de MB/s. O primeiro carregamento
// de um modelo é limitado por isso (o mesmo modelo, já em cache, sobe em ~3 s). Mede-se uma amostra do próprio arquivo.
const diskSpeeds = new Map<string, { at: number; mbs: number | null; busy: boolean }>();
const SAMPLE = 32 * 1024 * 1024;

/** Velocidade de leitura em MB/s (amostra de 32 MB em posição sorteada do arquivo), ou null enquanto mede. Se o trecho já está em cache, o número sai alto, o que também é verdade. */
export function diskReadMBs(file: string): number | null {
  const hit = diskSpeeds.get(file);
  if (hit && !hit.busy && Date.now() - hit.at < 10 * 60 * 1000) return hit.mbs;
  if (hit?.busy) return hit.mbs;
  const entry = { at: Date.now(), mbs: hit?.mbs ?? null, busy: true };
  diskSpeeds.set(file, entry);
  void (async () => {
    let fh: fs.promises.FileHandle | null = null;
    try {
      fh = await fs.promises.open(modelPath(file), "r");
      const size = (await fh.stat()).size;
      // Posição sorteada: uma posição fixa ficaria no cache do sistema depois da primeira leitura e passaria a medir a memória.
      const at = Math.floor(Math.random() * Math.max(0, size - SAMPLE));
      const buf = Buffer.alloc(SAMPLE);
      const t0 = process.hrtime.bigint();
      const { bytesRead } = await fh.read(buf, 0, SAMPLE, at);
      const sec = Number(process.hrtime.bigint() - t0) / 1e9;
      entry.mbs = bytesRead > 0 ? Math.round(bytesRead / 1048576 / Math.max(sec, 1e-4)) : null;
    } catch {
      entry.mbs = null;
    } finally {
      await fh?.close();
      entry.busy = false;
      entry.at = Date.now();
    }
  })();
  return entry.mbs;
}

/** Segundos estimados para ler o arquivo do disco no primeiro carregamento (0 = rápido o bastante para ignorar). */
export const coldLoadSeconds = (sizeGb: number, mbs: number | null) => (mbs && mbs < 800 ? Math.round((sizeGb * 1024) / mbs) : 0);

/** Quanto do prompt o llama-server já leu (endpoint /slots, medido pelo próprio servidor). null se não está lendo. */
export async function promptProgress(): Promise<{ done: number; total: number } | null> {
  const port = running?.ready ? running.port : null;
  if (!port) return null;
  try {
    const r = await fetch(`http://127.0.0.1:${port}/slots`, { signal: AbortSignal.timeout(1500) });
    if (!r.ok) return null;
    const slots = (await r.json()) as { is_processing?: boolean; n_prompt_tokens?: number; n_prompt_tokens_processed?: number }[];
    const s = slots.find((x) => x.is_processing);
    return s && s.n_prompt_tokens ? { done: Math.min(s.n_prompt_tokens_processed ?? 0, s.n_prompt_tokens), total: s.n_prompt_tokens } : null;
  } catch {
    return null;
  }
}

export const fluxModelNames = (): string[] => [...modelFiles().keys()].sort();

/** Estado leve (sem ler os modelos), para a tela consultar com frequência. */
export function fluxState() {
  const prefs = fluxPrefs();
  const engine = (!prefs.enabled ? "off" : running?.ready ? "ready" : loadState.status === "loading" ? "loading" : "idle") as "off" | "idle" | "loading" | "ready";
  return { engine, prefs, load: loadState, port: running?.ready ? running.port : null };
}

// ---- Estado e provedor ----
export function fluxStatus() {
  const files = modelFiles();
  const memory = cachedMemory(vulkanServer());
  const config = memoryConfig();
  const mem = { ramGb: memory?.ramGb ?? Math.round((os.totalmem() / 1024 ** 3) * 10) / 10, swapGb: memory?.swap.totalGb ?? 0, dedicatedVramGb: memory?.dedicatedVramGb ?? 0 };
  const withInfo = [...files.keys()].sort().map((name) => {
    const info = readGgufInfo(files.get(name)!);
    const sizeGb = info ? Math.round((info.fileBytes / 1024 ** 3) * 10) / 10 : 0;
    const readMBs = diskReadMBs(name);
    const plans = Object.fromEntries(PROFILES.map((p) => [p.id, planWith(info, p, config.unified, mem, readMBs)]));
    return { name, sizeGb, moe: !!info && info.experts > 0, experts: info?.experts ?? 0, tune: lastTune(name), readMBs, coldLoadSeconds: coldLoadSeconds(sizeGb, readMBs), plans };
  });
  return {
    tag: LLAMA_TAG,
    downloadSupported: downloadSupported(),
    builds: { cpu: { installed: isInstalled("cpu"), mb: Math.round(BUILDS.cpu.size / 1048576) }, vulkan: { installed: isInstalled("vulkan"), mb: Math.round(BUILDS.vulkan.size / 1048576) } },
    install: installJob,
    running: running ? { ...running, log: running.log.slice(-6) } : null,
    /** engine — off: chave desligada · idle: ligada, aguardando a 1ª mensagem · loading · ready */
    ...fluxState(),
    tune: tuneJob,
    models: withInfo,
    /** Pastas extras de modelos (têm prioridade sobre a pasta padrão) e a pasta padrão. */
    modelDirs: fluxModelDirs(),
    defaultModelsDir: MODELS_DIR,
    memory,
    memoryConfig: config,
    profiles: PROFILES,
    threads: defaultThreads(),
    ramGb: Math.round((os.totalmem() / 1024 ** 3) * 10) / 10,
  };
}

/** Liga ou desliga o provedor "Zenith Flux (local)" apontando para a porta do motor em execução. */
export function setFluxProvider(settings: Settings, port: number | null): Settings {
  const existing = settings.providers.find((p) => p.id === FLUX_PROVIDER_ID);
  const provider: ProviderConfig = { id: FLUX_PROVIDER_ID, kind: "openai", name: "Zenith Flux (local)", baseUrl: `http://127.0.0.1:${port ?? 8091}/v1`, enabled: port !== null };
  if (!existing && port === null) return settings;
  const providers = existing ? settings.providers.map((p) => (p.id === FLUX_PROVIDER_ID ? { ...p, ...provider } : p)) : [...settings.providers, provider];
  return { ...settings, providers };
}
