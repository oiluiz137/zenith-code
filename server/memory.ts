// Memória do Zenith Flux: swap (arquivo de paginação do Windows), memória unificada (RAM + swap + VRAM dedicada) e o cálculo
// de "cabe ou não cabe". A detecção só lê o sistema. Mudar o swap exige administrador e reinício, e só roda com confirmação.
import os from "node:os";
import { execFile } from "node:child_process";
import { getKv, setKv } from "./store.ts";

export const SWAP_SIZES_GB = [4, 8, 16, 32, 64] as const;
export type DriveKind = "nvme" | "ssd" | "hdd" | "usb" | "desconhecido";

export interface PageFile { path: string; allocatedGb: number; usedGb: number }
export interface GpuInfo { name: string; memGb: number; integrated: boolean }
export interface MemoryInfo {
  platform: NodeJS.Platform;
  ramGb: number;
  swap: {
    /** Só o Windows tem o botão de aplicar; nos outros sistemas o Zenith apenas mostra o que existe. */
    canApply: boolean;
    automatic: boolean | null;
    /** Tamanho fixo já gravado na configuração (vale depois de reiniciar); null se o Windows gerencia sozinho. */
    configuredGb: number | null;
    files: PageFile[];
    totalGb: number;
    drive: string | null;
    driveKind: DriveKind;
    freeGb: number | null;
  };
  gpus: GpuInfo[];
  /** VRAM de placas dedicadas. Gráficos integrados usam a própria RAM, então não entram aqui (contaria duas vezes). */
  dedicatedVramGb: number;
}

export interface MemoryConfig { swapGb: number; unified: boolean }
const CONFIG_KEY = "flux:memory";
export const memoryConfig = (): MemoryConfig => {
  try { return { swapGb: 0, unified: false, ...getKv<Partial<MemoryConfig>>(CONFIG_KEY, {}) }; } catch { return { swapGb: 0, unified: false }; }
};
export function setMemoryConfig(patch: { swapGb?: unknown; unified?: unknown }): MemoryConfig {
  const cur = memoryConfig();
  const next = { ...cur };
  if (patch.swapGb !== undefined) {
    const n = Number(patch.swapGb);
    if (n !== 0 && !(SWAP_SIZES_GB as readonly number[]).includes(n)) throw new Error(`Tamanho de swap inválido. Use 0 (não mexer) ou ${SWAP_SIZES_GB.join(", ")} GB.`);
    next.swapGb = n;
  }
  if (patch.unified !== undefined) next.unified = patch.unified === true;
  setKv(CONFIG_KEY, next);
  return next;
}

/** Placas integradas dividem a RAM do sistema. Heurística pelo nome; só para não somar essa memória duas vezes. */
export const isIntegratedGpu = (name: string) => /iris|uhd graphics|hd graphics|intel\(r\) graphics|radeon\(tm\) (\d+m )?graphics|radeon graphics|vega \d+|apple|adreno|mali/i.test(name) && !/arc\s?[ab]\d/i.test(name);

/** Linhas de `llama-server --list-devices`: "  Vulkan0: Nome (8083 MiB, 7423 MiB free)". */
export function parseDevices(out: string): GpuInfo[] {
  const gpus: GpuInfo[] = [];
  for (const line of out.split(/\r?\n/)) {
    const m = /^\s*\w+\d+:\s+(.+?)\s+\((\d+)\s*MiB/.exec(line);
    if (m) gpus.push({ name: m[1], memGb: Math.round((Number(m[2]) / 1024) * 10) / 10, integrated: isIntegratedGpu(m[1]) });
  }
  return gpus;
}

export const driveKindFrom = (bus: string, media: string): DriveKind => {
  const b = bus.toLowerCase();
  if (b === "usb") return "usb";
  if (b === "nvme") return "nvme";
  const m = media.toLowerCase();
  if (m === "ssd") return "ssd";
  if (m === "hdd") return "hdd";
  return "desconhecido";
};

const DETECT_SCRIPT = `
$ErrorActionPreference = 'SilentlyContinue'
$files = @(Get-CimInstance Win32_PageFileUsage | ForEach-Object { @{ path = $_.Name; allocatedMb = [int]$_.AllocatedBaseSize; usedMb = [int]$_.CurrentUsage } })
$auto = (Get-CimInstance Win32_ComputerSystem).AutomaticManagedPagefile
$letter = if ($files.Count -gt 0) { $files[0].path.Substring(0,1) } else { $env:SystemDrive.Substring(0,1) }
$part = Get-Partition -DriveLetter $letter
$disk = if ($part) { Get-PhysicalDisk | Where-Object { [string]$_.DeviceId -eq [string]$part.DiskNumber } }
$vol = Get-Volume -DriveLetter $letter
$cfg = @(Get-CimInstance Win32_PageFileSetting | ForEach-Object { [int]$_.MaximumSize })
@{ files = $files; configuredMb = ($cfg | Measure-Object -Sum).Sum; automatic = $auto; drive = $letter; bus = [string]$disk.BusType; media = [string]$disk.MediaType; freeBytes = [double]$vol.SizeRemaining } | ConvertTo-Json -Compress -Depth 4
`;

function ps(script: string, timeout = 20000): Promise<{ ok: boolean; out: string }> {
  return new Promise((resolve) => execFile("powershell.exe", ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-EncodedCommand", Buffer.from(script, "utf16le").toString("base64")], { timeout, windowsHide: true, maxBuffer: 4 * 1024 * 1024 }, (err, stdout, stderr) => resolve({ ok: !err, out: String(stdout) || String(stderr) })));
}

const gb = (b: number) => Math.round((b / 1024 ** 3) * 10) / 10;
const ramGb = () => Math.round((os.totalmem() / 1024 ** 3) * 10) / 10;

export interface SwapProbe { files: PageFile[]; configuredGb: number | null; automatic: boolean | null; drive: string | null; driveKind: DriveKind; freeGb: number | null }
/** Converte a saída JSON do script de detecção. Separada para teste. */
export function parseSwapProbe(json: string): SwapProbe | null {
  try {
    const j = JSON.parse(json) as { files?: { path: string; allocatedMb: number; usedMb: number } | { path: string; allocatedMb: number; usedMb: number }[]; configuredMb?: number | null; automatic?: boolean | null; drive?: string; bus?: string; media?: string; freeBytes?: number };
    const list = j.files === undefined || j.files === null ? [] : Array.isArray(j.files) ? j.files : [j.files];
    return {
      files: list.map((f) => ({ path: f.path, allocatedGb: Math.round((f.allocatedMb / 1024) * 10) / 10, usedGb: Math.round((f.usedMb / 1024) * 10) / 10 })),
      configuredGb: typeof j.configuredMb === "number" && j.configuredMb > 0 ? Math.round((j.configuredMb / 1024) * 10) / 10 : null,
      automatic: typeof j.automatic === "boolean" ? j.automatic : null,
      drive: j.drive ?? null,
      driveKind: driveKindFrom(j.bus ?? "", j.media ?? ""),
      freeGb: typeof j.freeBytes === "number" && j.freeBytes > 0 ? gb(j.freeBytes) : null,
    };
  } catch {
    return null;
  }
}

async function probeLinuxSwap(): Promise<SwapProbe> {
  const fs = await import("node:fs");
  let totalKb = 0, freeKb = 0;
  try {
    const t = fs.readFileSync("/proc/meminfo", "utf8");
    totalKb = Number(/SwapTotal:\s+(\d+)/.exec(t)?.[1] ?? 0);
    freeKb = Number(/SwapFree:\s+(\d+)/.exec(t)?.[1] ?? 0);
  } catch {
    // sem /proc/meminfo
  }
  const files = totalKb ? [{ path: "swap do sistema", allocatedGb: Math.round((totalKb / 1048576) * 10) / 10, usedGb: Math.round(((totalKb - freeKb) / 1048576) * 10) / 10 }] : [];
  return { files, configuredGb: null, automatic: null, drive: null, driveKind: "desconhecido", freeGb: null };
}

let cache: { at: number; info: MemoryInfo } | null = null;
let probing: Promise<MemoryInfo> | null = null;
export const invalidateMemory = () => { cache = null; };

/** Lê RAM, swap, disco e placas. `vulkanServer` é o llama-server do build Vulkan (se instalado), usado para listar as placas. */
export function probeMemory(vulkanServer: string | null): Promise<MemoryInfo> {
  if (cache && Date.now() - cache.at < 20000) return Promise.resolve(cache.info);
  if (probing) return probing;
  probing = (async () => {
    const win = process.platform === "win32";
    const swapProbe = win ? await ps(DETECT_SCRIPT).then((r) => (r.ok ? parseSwapProbe(r.out) : null)) : process.platform === "linux" ? await probeLinuxSwap() : null;
    const devices = vulkanServer ? await new Promise<string>((resolve) => execFile(vulkanServer, ["--list-devices"], { timeout: 20000, windowsHide: true }, (_e, so, se) => resolve(String(so) + String(se)))) : "";
    const gpus = parseDevices(devices);
    const files = swapProbe?.files ?? [];
    const info: MemoryInfo = {
      platform: process.platform,
      ramGb: ramGb(),
      swap: { canApply: win, automatic: swapProbe?.automatic ?? null, configuredGb: swapProbe?.configuredGb ?? null, files, totalGb: Math.round(files.reduce((s, f) => s + f.allocatedGb, 0) * 10) / 10, drive: swapProbe?.drive ?? null, driveKind: swapProbe?.driveKind ?? "desconhecido", freeGb: swapProbe?.freeGb ?? null },
      gpus,
      dedicatedVramGb: Math.round(gpus.filter((g) => !g.integrated).reduce((s, g) => s + g.memGb, 0) * 10) / 10,
    };
    cache = { at: Date.now(), info };
    return info;
  })().finally(() => { probing = null; });
  return probing;
}
/** Último resultado já lido (ou null) e dispara uma nova leitura em segundo plano se estiver velho. */
export function cachedMemory(vulkanServer: string | null): MemoryInfo | null {
  if (!cache || Date.now() - cache.at >= 20000) void probeMemory(vulkanServer);
  return cache?.info ?? null;
}

// ---- Cálculo de encaixe ----
export interface PlanInput {
  fileBytes: number;
  ctx: number;
  kv: "f16" | "q8_0";
  /** bytes de cache por token em f16, se o cabeçalho do modelo permitiu calcular; senão uma estimativa grosseira */
  kvBytesPerTokenF16?: number;
  moe: boolean;
  ramGb: number;
  swapGb: number;
  dedicatedVramGb: number;
  unified: boolean;
  /** MB/s de leitura do disco do modelo, se conhecido */
  readMBs?: number | null;
}
export type FitTier = "ram" | "unificada" | "nao_cabe";
export interface MemoryPlan {
  weightsGb: number;
  kvGb: number;
  needGb: number;
  ramBudgetGb: number;
  unifiedBudgetGb: number;
  tier: FitTier;
  /** Quanto do modelo não cabe na RAM e será lido do disco sob demanda. */
  spillGb: number;
  /** Pior caso para modelo denso (cada token relê o trecho fora da RAM). Estimativa, não medida. null para MoE ou sem velocidade de disco. */
  worstCaseTps: number | null;
  note: string;
}
const round1 = (n: number) => Math.round(n * 10) / 10;
export const KV_FALLBACK_BYTES_PER_TOKEN = 160 * 1024;

export function planMemory(i: PlanInput): MemoryPlan {
  const perTok = (i.kvBytesPerTokenF16 ?? KV_FALLBACK_BYTES_PER_TOKEN) * (i.kv === "q8_0" ? 0.53 : 1);
  const weightsGb = i.fileBytes / 1024 ** 3;
  const kvGb = (perTok * i.ctx) / 1024 ** 3;
  const needGb = weightsGb + kvGb + 0.8; // 0,8 GB de buffers de cálculo (estimativa)
  const ramBudgetGb = i.ramGb * 0.8; // o resto fica para o sistema e outros programas
  const unifiedBudgetGb = ramBudgetGb + i.swapGb + i.dedicatedVramGb;
  const spillGb = Math.max(0, needGb - ramBudgetGb - i.dedicatedVramGb);
  const tier: FitTier = needGb <= ramBudgetGb ? "ram" : i.unified && needGb <= unifiedBudgetGb ? "unificada" : "nao_cabe";
  const worstCaseTps = !i.moe && spillGb > 0 && i.readMBs ? round1(i.readMBs / (spillGb * 1024)) : null;
  const note =
    tier === "ram" ? "Cabe na RAM."
    : tier === "unificada" ? `Passa da RAM útil em ${round1(spillGb)} GB: esse trecho é lido do disco sob demanda e a velocidade cai.`
    : i.unified ? `Não cabe nem somando RAM, swap e VRAM (${round1(unifiedBudgetGb)} GB). Aumente o swap ou escolha um modelo menor.`
    : `Passa da RAM útil (${round1(ramBudgetGb)} GB). Ligue a memória unificada e use swap em SSD NVMe para tentar.`;
  return { weightsGb: round1(weightsGb), kvGb: round1(kvGb), needGb: round1(needGb), ramBudgetGb: round1(ramBudgetGb), unifiedBudgetGb: round1(unifiedBudgetGb), tier, spillGb: round1(spillGb), worstCaseTps, note };
}

// ---- Swap no Windows (administrador + reinício) ----
/** Script que o Windows executa elevado. Gera só texto; nada roda aqui. */
export function swapScript(sizeGb: number, drive: string): string {
  if (!(SWAP_SIZES_GB as readonly number[]).includes(sizeGb)) throw new Error("Tamanho de swap inválido.");
  if (!/^[A-Za-z]$/.test(drive)) throw new Error("Letra de unidade inválida.");
  const mb = sizeGb * 1024;
  const name = `${drive.toUpperCase()}:\\pagefile.sys`;
  return `$ErrorActionPreference = 'Stop'
$cs = Get-CimInstance Win32_ComputerSystem
if ($cs.AutomaticManagedPagefile) { Set-CimInstance -InputObject $cs -Property @{ AutomaticManagedPagefile = $false } }
$name = '${name}'
$pf = Get-CimInstance Win32_PageFileSetting | Where-Object { $_.Name -eq $name }
if ($pf) { Set-CimInstance -InputObject $pf -Property @{ InitialSize = [uint32]${mb}; MaximumSize = [uint32]${mb} } }
else { New-CimInstance -ClassName Win32_PageFileSetting -Property @{ Name = $name; InitialSize = [uint32]${mb}; MaximumSize = [uint32]${mb} } | Out-Null }
`;
}
export const autoSwapScript = () => `$ErrorActionPreference = 'Stop'
$cs = Get-CimInstance Win32_ComputerSystem
Set-CimInstance -InputObject $cs -Property @{ AutomaticManagedPagefile = $true }
`;

/** Pede a elevação (o Windows mostra a janela de permissão) e roda o script. O texto vai codificado na linha de comando, sem arquivo para alguém trocar no meio. */
async function runElevated(script: string): Promise<void> {
  const enc = Buffer.from(script, "utf16le").toString("base64");
  const outer = `Start-Process -FilePath powershell.exe -Verb RunAs -Wait -WindowStyle Hidden -ArgumentList '-NoProfile','-ExecutionPolicy','Bypass','-EncodedCommand','${enc}'`;
  const r = await ps(outer, 120000);
  if (!r.ok) throw new Error(/cancel|recus|denied|operação foi cancelada/i.test(r.out) ? "A permissão de administrador foi negada ou cancelada. Nada foi alterado." : `Não foi possível pedir a permissão de administrador: ${r.out.slice(0, 200)}`);
}

export async function applySwap(sizeGb: number, vulkanServer: string | null): Promise<{ info: MemoryInfo; rebootRequired: boolean; matches: boolean }> {
  if (process.platform !== "win32") throw new Error("Aplicar swap pelo Zenith só existe no Windows. Em Linux e macOS, configure o swap pelo sistema.");
  invalidateMemory();
  const before = await probeMemory(vulkanServer);
  const drive = before.swap.drive ?? (process.env.SystemDrive ?? "C:").slice(0, 1);
  if (before.swap.driveKind === "usb") throw new Error("A unidade do swap é USB, e o Windows não aceita arquivo de paginação nela. Use um SSD interno.");
  if (before.swap.freeGb !== null && before.swap.freeGb < sizeGb + 10) throw new Error(`A unidade ${drive}: tem ${before.swap.freeGb} GB livres; para ${sizeGb} GB de swap é preciso deixar ao menos 10 GB de folga.`);
  await runElevated(swapScript(sizeGb, drive));
  invalidateMemory();
  const info = await probeMemory(vulkanServer);
  // O Windows só passa a usar o novo tamanho depois de reiniciar: a configuração muda já, o arquivo ativo muda no reinício.
  const matches = info.swap.configuredGb !== null && Math.abs(info.swap.configuredGb - sizeGb) < 0.6;
  const active = Math.abs(info.swap.totalGb - sizeGb) < 0.6;
  return { info, rebootRequired: matches && !active, matches };
}

export async function restoreAutoSwap(vulkanServer: string | null): Promise<MemoryInfo> {
  if (process.platform !== "win32") throw new Error("Só existe no Windows.");
  await runElevated(autoSwapScript());
  invalidateMemory();
  return probeMemory(vulkanServer);
}
