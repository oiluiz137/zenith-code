// Modo Strata: o Strata (github.com/Niko1221/Strata) é um motor de inferência externo, que roda como servidor local
// compatível com a API da OpenAI. O Zenith NÃO embute o Strata: aqui só diagnosticamos o hardware, estimamos o que cabe,
// detectamos o servidor e o ligamos como um provedor comum. Nada é instalado nem executado automaticamente.
import os from "node:os";
import { execFile } from "node:child_process";
import type { ProviderConfig, Settings } from "./types.ts";

export const STRATA_PROVIDER_ID = "strata";
export const STRATA_DEFAULT_URL = "http://127.0.0.1:8080/v1";

export type Support = "compativel" | "experimental" | "nao_compativel";
export type Vendor = "nvidia" | "amd" | "intel" | "apple" | "outro";

export interface HardwareInput {
  platform: NodeJS.Platform;
  arch: string;
  gpuNames: string[];
  /** VRAM dedicada em bytes, quando conhecida (0 = desconhecida). */
  vramBytes: number;
  ramBytes: number;
  freeDiskBytes: number;
}

export interface Diagnosis {
  support: Support;
  vendor: Vendor | null;
  gpu: string | null;
  /** Memória que um modelo pode usar de verdade: VRAM dedicada, ou RAM em memória unificada (Apple). */
  usableBytes: number;
  reason: string;
}

export function vendorOf(name: string): Vendor {
  const n = name.toLowerCase();
  if (/nvidia|geforce|rtx|gtx|quadro|tesla/.test(n)) return "nvidia";
  if (/amd|radeon/.test(n)) return "amd";
  if (/\barc\b/.test(n) && /intel/.test(n)) return "intel";
  if (/intel|iris|uhd/.test(n)) return "intel";
  if (/apple|\bm[1-9]\b/.test(n)) return "apple";
  return "outro";
}

/**
 * Classifica o hardware pelas plataformas que o Strata declara (v0.2.x): NVIDIA RTX, AMD Radeon, Intel Arc (só Linux) e Apple Silicon.
 * É uma leitura conservadora: na dúvida, "experimental" ou "não compatível" com o motivo escrito; nunca bloqueia o resto do Zenith.
 */
export function diagnose(hw: HardwareInput): Diagnosis {
  if (hw.platform === "darwin" && hw.arch === "arm64") {
    return { support: "compativel", vendor: "apple", gpu: "Apple Silicon", usableBytes: Math.round(hw.ramBytes * 0.7), reason: "Apple Silicon usa memória unificada; cerca de 70% da RAM pode ser usada pelo modelo." };
  }
  const gpus = hw.gpuNames.map((name) => ({ name, vendor: vendorOf(name) }));
  const pick = (v: Vendor) => gpus.find((g) => g.vendor === v);
  const nv = pick("nvidia");
  if (nv) {
    const rtx = /rtx/i.test(nv.name);
    return rtx
      ? { support: "compativel", vendor: "nvidia", gpu: nv.name, usableBytes: hw.vramBytes, reason: "Placa NVIDIA RTX." }
      : { support: "experimental", vendor: "nvidia", gpu: nv.name, usableBytes: hw.vramBytes, reason: "Placa NVIDIA que não é da linha RTX; o Strata pode não aproveitá-la." };
  }
  const amd = pick("amd");
  if (amd) {
    return /radeon/i.test(amd.name)
      ? { support: "compativel", vendor: "amd", gpu: amd.name, usableBytes: hw.vramBytes, reason: "Placa AMD Radeon." }
      : { support: "experimental", vendor: "amd", gpu: amd.name, usableBytes: hw.vramBytes, reason: "Placa AMD fora da linha Radeon." };
  }
  const intel = gpus.find((g) => g.vendor === "intel" && /\barc\b/i.test(g.name));
  if (intel) {
    return hw.platform === "linux"
      ? { support: "compativel", vendor: "intel", gpu: intel.name, usableBytes: hw.vramBytes, reason: "Intel Arc no Linux." }
      : { support: "nao_compativel", vendor: "intel", gpu: intel.name, usableBytes: 0, reason: "Intel Arc só é suportada pelo Strata no Linux." };
  }
  const first = gpus[0];
  if (first) return { support: "nao_compativel", vendor: first.vendor, gpu: first.name, usableBytes: 0, reason: `${first.name} é uma GPU integrada ou fora da lista do Strata (NVIDIA RTX, AMD Radeon, Intel Arc no Linux, Apple Silicon). O motor local do Zenith (CPU) continua funcionando.` };
  return { support: "nao_compativel", vendor: null, gpu: null, usableBytes: 0, reason: "Nenhuma GPU compatível foi detectada. O motor local do Zenith (CPU) continua funcionando." };
}

// ---- "O que cabe" ----
// Estimativa do Zenith (não é o catálogo do Strata): um GGUF Q4_K_M ocupa ≈ 0,6 GB por bilhão de parâmetros;
// somamos ≈ 1,5 GB para contexto e buffers. Em MoE conta o total de parâmetros (todos os especialistas ficam carregados).
export const FIT_CATALOG = {
  updated: "2026-12-06",
  source: "estimativa Zenith: Q4_K_M ≈ 0,6 GB por bilhão de parâmetros + 1,5 GB de contexto",
  sizes: [
    { label: "4B (ex.: Qwen3-4B)", paramsB: 4 },
    { label: "8B (ex.: Qwen3-8B)", paramsB: 8 },
    { label: "14B", paramsB: 14 },
    { label: "32B", paramsB: 32 },
    { label: "35B MoE (ex.: Qwen-35B-A3B)", paramsB: 35 },
    { label: "70B", paramsB: 70 },
  ],
} as const;

export type Fit = "cabe" | "apertado" | "nao_cabe";
export interface FitRow { label: string; needGb: number; fit: Fit; where: "GPU" | "RAM"; note: string }

const GB = 1024 ** 3;

export function fitAdvisor(hw: HardwareInput, d: Diagnosis): FitRow[] {
  const useGpu = d.support !== "nao_compativel" && d.usableBytes > 0;
  const budget = useGpu ? d.usableBytes : hw.ramBytes * 0.75;
  const where = useGpu ? "GPU" : "RAM";
  return FIT_CATALOG.sizes.map((s) => {
    const need = (s.paramsB * 0.6 + 1.5) * GB;
    const fit: Fit = need <= budget * 0.85 ? "cabe" : need <= budget ? "apertado" : "nao_cabe";
    const note =
      fit === "cabe" ? `cabe com folga na ${where}`
      : fit === "apertado" ? `no limite da ${where}; contexto curto e nada mais aberto`
      : useGpu ? "não cabe na VRAM; teria de usar a RAM (bem mais lento)" : "não cabe na RAM livre; vai paginar no disco (muito lento)";
    return { label: s.label, needGb: Math.round((need / GB) * 10) / 10, fit, where, note };
  });
}

// ---- Leitura do sistema ----
function run(cmd: string, args: string[]): Promise<string> {
  return new Promise((resolve) => execFile(cmd, args, { timeout: 8000, windowsHide: true }, (err, out) => resolve(err ? "" : String(out))));
}

/** Nomes das GPUs do sistema (inclusive integradas), mesmo quando o motor local roda só em CPU. */
export async function systemGpuNames(): Promise<string[]> {
  if (process.platform === "win32") {
    const out = await run("powershell.exe", ["-NoProfile", "-Command", "(Get-CimInstance Win32_VideoController).Name"]);
    return out.split(/\r?\n/).map((s) => s.trim()).filter(Boolean);
  }
  if (process.platform === "linux") {
    const out = await run("lspci", []);
    return out.split("\n").filter((l) => /VGA|3D|Display/i.test(l)).map((l) => l.replace(/^.*?:\s*/, "").trim());
  }
  return [];
}

export interface ProbeResult { reachable: boolean; models: string[]; error?: string }

/** Testa o servidor do Strata: GET {baseUrl}/models (formato OpenAI). */
export async function probeStrata(baseUrl: string, timeoutMs = 2500): Promise<ProbeResult> {
  try {
    const url = baseUrl.replace(/\/+$/, "") + "/models";
    const res = await fetch(url, { signal: AbortSignal.timeout(timeoutMs) });
    if (!res.ok) return { reachable: false, models: [], error: `o servidor respondeu ${res.status}` };
    const json = (await res.json()) as { data?: { id?: string }[] };
    return { reachable: true, models: (json.data ?? []).map((m) => String(m.id ?? "")).filter(Boolean) };
  } catch (e) {
    return { reachable: false, models: [], error: (e as Error).name === "TimeoutError" ? "sem resposta" : "conexão recusada: o servidor não está rodando" };
  }
}

export function strataProvider(settings: Settings): ProviderConfig | undefined {
  return settings.providers.find((p) => p.id === STRATA_PROVIDER_ID);
}

/** Liga ou desliga o modo: cria/atualiza o provedor "Strata (local)" (OpenAI-compatível). Só aceita endereço local. */
export function setStrataMode(settings: Settings, enabled: boolean, baseUrl?: string): { settings: Settings; error?: string } {
  const existing = strataProvider(settings);
  let url = (baseUrl ?? existing?.baseUrl ?? STRATA_DEFAULT_URL).trim();
  if (enabled) {
    let parsed: URL;
    try { parsed = new URL(url); } catch { return { settings, error: "Endereço inválido." }; }
    if (!["127.0.0.1", "localhost", "[::1]"].includes(parsed.hostname)) return { settings, error: "O Strata roda neste computador: use 127.0.0.1 ou localhost." };
    url = parsed.toString().replace(/\/+$/, "");
  }
  const provider: ProviderConfig = { id: STRATA_PROVIDER_ID, kind: "openai", name: "Strata (local)", baseUrl: url, enabled };
  const providers = existing ? settings.providers.map((p) => (p.id === STRATA_PROVIDER_ID ? { ...p, ...provider } : p)) : enabled ? [...settings.providers, provider] : settings.providers;
  return { settings: { ...settings, providers } };
}

export async function strataStatus(settings: Settings, extra: { gpuTypeNames: string[]; vramBytes: number; freeDiskBytes: number }) {
  const names = [...new Set([...(await systemGpuNames()), ...extra.gpuTypeNames])];
  const hw: HardwareInput = { platform: process.platform, arch: process.arch, gpuNames: names, vramBytes: extra.vramBytes, ramBytes: os.totalmem(), freeDiskBytes: extra.freeDiskBytes };
  const diagnosis = diagnose(hw);
  const provider = strataProvider(settings);
  const probe = await probeStrata(provider?.baseUrl ?? STRATA_DEFAULT_URL);
  return {
    enabled: !!provider?.enabled,
    baseUrl: provider?.baseUrl ?? STRATA_DEFAULT_URL,
    hardware: { gpus: names, ramGb: Math.round((hw.ramBytes / GB) * 10) / 10, vramGb: Math.round((hw.vramBytes / GB) * 10) / 10, freeDiskGb: Math.round((hw.freeDiskBytes / GB) * 10) / 10, platform: hw.platform, arch: hw.arch },
    diagnosis,
    fit: fitAdvisor(hw, diagnosis),
    fitSource: { updated: FIT_CATALOG.updated, source: FIT_CATALOG.source },
    probe,
    install: "O Strata é instalado por fora (github.com/Niko1221/Strata). Depois de instalar e iniciar o servidor, ligue o modo aqui. O Zenith não baixa nem executa o instalador sozinho.",
  };
}
