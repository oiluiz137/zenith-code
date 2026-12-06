// Download de modelos GGUF do Hugging Face para a pasta models/, com progresso, retomada e checagens.
// Só repositórios públicos, só arquivos .gguf, só https://huggingface.co. Nenhum dado do usuário é enviado.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { MODELS_DIR } from "./paths.ts";

export interface GgufFile { path: string; size: number }
export interface DownloadJob {
  id: string;
  repo: string;
  file: string;
  /** Nome gravado em models/. */
  name: string;
  received: number;
  total: number;
  /** Bytes por segundo (média dos últimos segundos). */
  speed: number;
  status: "running" | "done" | "error" | "canceled";
  error?: string;
  startedAt: number;
}

const jobs = new Map<string, DownloadJob & { abort?: AbortController }>();
const MAX_RUNNING = 2;
/** Endereço base do Hugging Face; ZENITH_HF_BASE existe só para os testes apontarem para um servidor local. */
const hf = () => process.env.ZENITH_HF_BASE ?? "https://huggingface.co";
const REPO = /^[A-Za-z0-9][A-Za-z0-9._-]{0,95}\/[A-Za-z0-9][A-Za-z0-9._-]{0,95}$/;

/** Aceita "dono/repositório" ou uma URL do Hugging Face (da página do modelo ou do arquivo) e devolve repositório e arquivo opcional. */
export function parseModelSource(input: string): { repo: string; file?: string } {
  const text = input.trim();
  if (REPO.test(text)) return { repo: text };
  let u: URL;
  try {
    u = new URL(text);
  } catch {
    throw new Error("Informe dono/repositório (ex.: Qwen/Qwen3-8B-GGUF) ou a URL da página do modelo no Hugging Face.");
  }
  if (u.protocol !== "https:" || !["huggingface.co", "hf.co", "www.huggingface.co"].includes(u.hostname)) throw new Error("Só são aceitos endereços de https://huggingface.co.");
  const parts = u.pathname.split("/").filter(Boolean).map(decodeURIComponent);
  if (parts.length < 2 || !REPO.test(`${parts[0]}/${parts[1]}`)) throw new Error("Não achei dono/repositório nessa URL.");
  const repo = `${parts[0]}/${parts[1]}`;
  if ((parts[2] === "resolve" || parts[2] === "blob") && parts.length > 4) return { repo, file: parts.slice(4).join("/") };
  return { repo };
}

/** Arquivos .gguf de um repositório público (inclui subpastas), do menor para o maior dentro de cada nome. */
export async function listGguf(repo: string): Promise<GgufFile[]> {
  if (!REPO.test(repo)) throw new Error("Repositório inválido.");
  const res = await fetch(`${hf()}/api/models/${repo}/tree/main?recursive=true`, { signal: AbortSignal.timeout(20000) });
  if (res.status === 404) throw new Error("Repositório não encontrado (ou é privado).");
  if (!res.ok) throw new Error(`O Hugging Face respondeu HTTP ${res.status}.`);
  const tree = (await res.json()) as { type: string; path: string; size?: number; lfs?: { size?: number } }[];
  return tree
    .filter((f) => f.type === "file" && /\.gguf$/i.test(f.path))
    .map((f) => ({ path: f.path, size: f.lfs?.size ?? f.size ?? 0 }))
    .sort((a, b) => a.path.localeCompare(b.path));
}

export interface ModelFit { ramGb: number; freeDiskGb: number }
/** Memória e disco da máquina, para a interface avisar quando o modelo não cabe. */
export function machineFit(): ModelFit {
  let free = 0;
  try {
    const s = fs.statfsSync(MODELS_DIR);
    free = Number(s.bavail) * Number(s.bsize);
  } catch {
    // sem informação de disco
  }
  return { ramGb: os.totalmem() / 1024 ** 3, freeDiskGb: free / 1024 ** 3 };
}

/** Nome seguro para gravar em models/: só o nome do arquivo, só .gguf. */
export function safeModelName(file: string): string {
  const base = path.basename(file.replace(/\\/g, "/"));
  if (!/\.gguf$/i.test(base) || !/^[\w.\- ()+]+$/.test(base)) throw new Error("Só arquivos .gguf com nome simples.");
  return base;
}

export function listDownloads(): DownloadJob[] {
  return [...jobs.values()].map(({ abort: _a, ...j }) => j).sort((a, b) => b.startedAt - a.startedAt);
}

export function startDownload(repo: string, file: string): DownloadJob {
  if (!REPO.test(repo)) throw new Error("Repositório inválido.");
  if (file.includes("..") || file.startsWith("/")) throw new Error("Caminho de arquivo inválido.");
  const name = safeModelName(file);
  const target = path.join(MODELS_DIR, name);
  if (fs.existsSync(target)) throw new Error(`${name} já está em models/.`);
  if ([...jobs.values()].some((j) => j.status === "running" && j.name === name)) throw new Error(`${name} já está sendo baixado.`);
  if ([...jobs.values()].filter((j) => j.status === "running").length >= MAX_RUNNING) throw new Error(`No máximo ${MAX_RUNNING} downloads ao mesmo tempo.`);
  const job: DownloadJob & { abort?: AbortController } = { id: randomUUID().slice(0, 8), repo, file, name, received: 0, total: 0, speed: 0, status: "running", startedAt: Date.now(), abort: new AbortController() };
  jobs.set(job.id, job);
  void run(job, target);
  const { abort: _a, ...pub } = job;
  return pub;
}

async function run(job: DownloadJob & { abort?: AbortController }, target: string): Promise<void> {
  const part = target + ".part";
  try {
    fs.mkdirSync(MODELS_DIR, { recursive: true });
    const have = fs.existsSync(part) ? fs.statSync(part).size : 0;
    const url = `${hf()}/${job.repo}/resolve/main/${job.file.split("/").map(encodeURIComponent).join("/")}`;
    const res = await fetch(url, { headers: have ? { range: `bytes=${have}-` } : {}, signal: job.abort!.signal });
    if (res.status === 401 || res.status === 403) throw new Error("Repositório protegido (precisa de login no Hugging Face). Só repositórios públicos são aceitos.");
    if (res.status === 404) throw new Error("Arquivo não encontrado no repositório.");
    if (res.status !== 200 && res.status !== 206) throw new Error(`O Hugging Face respondeu HTTP ${res.status}.`);
    if (!res.body) throw new Error("Resposta sem conteúdo.");
    const resumed = res.status === 206 && have > 0;
    const len = Number(res.headers.get("content-length") ?? 0);
    job.total = resumed ? have + len : len;
    job.received = resumed ? have : 0;
    // Confere o espaço em disco antes de gravar: precisa do que falta mais 1 GB de folga.
    const need = job.total - job.received;
    const free = machineFit().freeDiskGb * 1024 ** 3;
    if (free > 0 && need > 0 && free < need + 1024 ** 3) throw new Error(`Espaço em disco insuficiente: faltam ${(need / 1024 ** 3).toFixed(1)} GB e há ${(free / 1024 ** 3).toFixed(1)} GB livres.`);

    const out = fs.createWriteStream(part, { flags: resumed ? "a" : "w" });
    let windowBytes = 0;
    let windowStart = Date.now();
    const reader = res.body.getReader();
    try {
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        if (!out.write(value)) await new Promise<void>((r) => out.once("drain", () => r()));
        job.received += value.length;
        windowBytes += value.length;
        const now = Date.now();
        if (now - windowStart >= 1000) {
          job.speed = (windowBytes * 1000) / (now - windowStart);
          windowBytes = 0;
          windowStart = now;
        }
      }
    } finally {
      await new Promise<void>((r) => out.end(() => r()));
    }
    if (job.total && job.received !== job.total) throw new Error(`Download incompleto (${job.received} de ${job.total} bytes). Inicie de novo para retomar.`);
    const fd = fs.openSync(part, "r");
    const magic = Buffer.alloc(4);
    fs.readSync(fd, magic, 0, 4, 0);
    fs.closeSync(fd);
    if (magic.toString("ascii") !== "GGUF") {
      fs.rmSync(part, { force: true });
      throw new Error("O arquivo baixado não é um GGUF válido.");
    }
    fs.renameSync(part, target);
    job.status = "done";
    job.speed = 0;
  } catch (e) {
    job.speed = 0;
    if (job.abort?.signal.aborted) {
      job.status = "canceled";
    } else {
      job.status = "error";
      job.error = (e as Error).message;
    }
  }
}

/** Interrompe um download em andamento. O arquivo parcial fica para retomar; `discard` apaga o parcial. */
export function cancelDownload(id: string, discard = false): boolean {
  const job = jobs.get(id);
  if (!job) return false;
  if (job.status === "running") job.abort?.abort();
  if (discard) {
    const part = path.join(MODELS_DIR, job.name + ".part");
    // Dá um instante para o fluxo fechar o arquivo antes de apagar.
    setTimeout(() => fs.rmSync(part, { force: true }), 500);
    jobs.delete(id);
  }
  return true;
}

/** Tira da lista os downloads que já terminaram, falharam ou foram cancelados. */
export function clearFinished(): void {
  for (const [id, j] of jobs) if (j.status !== "running") jobs.delete(id);
}
