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

/** Todas as pastas onde o Flux procura .gguf: a de modelos e as extras. Em nomes repetidos vale a primeira. */
function modelFiles(): Map<string, string> {
  const found = new Map<string, string>();
  for (const dir of [MODELS_DIR, ...EXTRA_MODEL_DIRS]) {
    if (!fs.existsSync(dir)) continue;
    for (const f of fs.readdirSync(dir)) if (f.toLowerCase().endsWith(".gguf") && !found.has(f)) found.set(f, path.join(dir, f));
  }
  return found;
}
import { getKv, setKv } from "./store.ts";
import type { ProviderConfig, Settings } from "./types.ts";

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
export interface GgufInfo { arch: string; experts: number; expertsUsed: number; contextLength: number; fileBytes: number }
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
    return { arch, experts: num("expert_count"), expertsUsed: num("expert_used_count"), contextLength: num("context_length"), fileBytes };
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

export interface LaunchContext { model: string; port: number; threads: number; moe: boolean; alias: string }

/** Argumentos do llama-server para um perfil. Função pura (testável); cada flag foi conferida no `--help` do b13033. */
export function buildArgs(profile: FluxProfile, c: LaunchContext): string[] {
  const a = ["-m", c.model, "--host", "127.0.0.1", "--port", String(c.port), "-c", String(profile.ctx), "-t", String(c.threads), "-np", "1", "--no-webui", "--jinja", "-a", c.alias];
  if (profile.backend === "cpu") a.push("-ngl", "0");
  else a.push("-ngl", "99", ...(c.moe ? ["--cpu-moe"] : [])); // MoE: especialistas ficam na RAM; a iGPU divide a mesma RAM, então não há ganho em copiá-los
  if (profile.kv !== "f16") a.push("-fa", "on", "-ctk", profile.kv, "-ctv", profile.kv);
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
export async function launch(opts: { bin: string; preArgs?: string[]; args: string[]; port: number; cwd?: string; readyTimeoutMs?: number }): Promise<{ child: ChildProcess; log: string[] }> {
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
    await new Promise((r) => setTimeout(r, 500));
  }
  cp.kill();
  throw new Error(`o motor não ficou pronto a tempo. Últimas linhas:\n${log.slice(-8).join("\n")}`);
}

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

export async function startFlux(file: string, profileId: string, opts: { threads?: number } = {}): Promise<RunningFlux> {
  const profile = PROFILES.find((p) => p.id === profileId) ?? PROFILES[0];
  const full = modelPath(file);
  const { bin, cwd } = resolveBin(profile.backend);
  stopFlux();
  const info = readGgufInfo(full);
  const port = await freePort(8091);
  const alias = file.replace(/\.gguf$/i, "");
  const args = buildArgs(profile, { model: full, port, threads: opts.threads ?? defaultThreads(), moe: !!info && info.experts > 0, alias });
  const r: RunningFlux = { model: file, profile: profile.id, backend: profile.backend, port, pid: undefined, startedAt: Date.now(), ready: false, log: [] };
  const started = await launch({ bin, args, port, cwd });
  child = started.child;
  r.pid = child.pid;
  r.ready = true;
  r.log = started.log;
  running = r;
  child.once("exit", () => { if (running === r) { running = null; child = null; } });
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

/** Velocidade de leitura em MB/s (amostra de 32 MB no meio do arquivo), ou null enquanto mede. Se o trecho já está em cache, o número sai alto, o que também é verdade. */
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
      const at = Math.max(0, Math.floor(size / 2) - SAMPLE);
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

// ---- Estado e provedor ----
export function fluxStatus() {
  const files = modelFiles();
  const withInfo = [...files.keys()].sort().map((name) => {
    const info = readGgufInfo(files.get(name)!);
    const sizeGb = info ? Math.round((info.fileBytes / 1024 ** 3) * 10) / 10 : 0;
    const readMBs = diskReadMBs(name);
    return { name, sizeGb, moe: !!info && info.experts > 0, experts: info?.experts ?? 0, tune: lastTune(name), readMBs, coldLoadSeconds: coldLoadSeconds(sizeGb, readMBs) };
  });
  return {
    tag: LLAMA_TAG,
    downloadSupported: downloadSupported(),
    builds: { cpu: { installed: isInstalled("cpu"), mb: Math.round(BUILDS.cpu.size / 1048576) }, vulkan: { installed: isInstalled("vulkan"), mb: Math.round(BUILDS.vulkan.size / 1048576) } },
    install: installJob,
    running: running ? { ...running, log: running.log.slice(-6) } : null,
    tune: tuneJob,
    models: withInfo,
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
