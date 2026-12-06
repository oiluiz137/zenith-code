// Plugins: pacotes instaláveis com skills, subagentes e servidores MCP.
// Formato: uma pasta com zenith-plugin.json ({ "name", "version", "description" }) e, opcionalmente:
//   skills/<nome>/SKILL.md      agents/<nome>.md      mcp.json ({ "servers": { ... } })
// Instalação em duas etapas: "inspecionar" copia o pacote para uma área de espera e gera um relatório de verificação
// estática; só depois o usuário confirma e o pacote vai para a pasta de plugins. Plugins NÃO instalam hooks (rodariam
// comandos sozinhos). A verificação é por padrões de texto: ela avisa, mas não prova que um pacote é seguro.
import fs from "node:fs";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { execFile } from "node:child_process";
import { DATA_DIR } from "./paths.ts";

export const PLUGINS_DIR = path.join(DATA_DIR, "plugins");
const STAGE_DIR = path.join(DATA_DIR, "plugins-staging");
const STATE_FILE = path.join(PLUGINS_DIR, "state.json");
const MAX_FILES = 500;
const MAX_BYTES = 20_000_000;
const NAME_RE = /^[a-z0-9][a-z0-9-]{0,62}$/;

export interface Finding {
  level: "info" | "warn";
  text: string;
}

export interface Manifest {
  name: string;
  version: string;
  description: string;
}

export interface PluginInfo extends Manifest {
  enabled: boolean;
  skills: string[];
  agents: string[];
  mcpServers: string[];
}

export interface Inspection {
  stageId: string;
  manifest: Manifest;
  skills: string[];
  agents: string[];
  mcpServers: { name: string; command: string }[];
  findings: Finding[];
  files: number;
  bytes: number;
}

interface McpServerCfg {
  command: string;
  args?: string[];
  env?: Record<string, string>;
}

const readState = (): { disabled: string[] } => {
  try {
    return { disabled: JSON.parse(fs.readFileSync(STATE_FILE, "utf8")).disabled ?? [] };
  } catch {
    return { disabled: [] };
  }
};
const writeState = (s: { disabled: string[] }) => {
  fs.mkdirSync(PLUGINS_DIR, { recursive: true });
  fs.writeFileSync(STATE_FILE, JSON.stringify(s), "utf8");
};

export function parseManifest(text: string): Manifest | string {
  let j: any;
  try {
    j = JSON.parse(text);
  } catch {
    return "zenith-plugin.json não é um JSON válido.";
  }
  if (typeof j?.name !== "string" || !NAME_RE.test(j.name)) return "O campo name do manifesto precisa usar letras minúsculas, números e hífens.";
  if (typeof j.description !== "string" || !j.description.trim()) return "O manifesto precisa de description.";
  return { name: j.name, version: String(j.version ?? "0.0.0").slice(0, 40), description: j.description.slice(0, 300) };
}

const listDir = (dir: string, pick: (e: fs.Dirent) => string | null): string[] => {
  try {
    return fs.readdirSync(dir, { withFileTypes: true }).map(pick).filter((x): x is string => !!x).sort();
  } catch {
    return [];
  }
};
const skillNames = (root: string) => listDir(path.join(root, "skills"), (e) => (e.isDirectory() && fs.existsSync(path.join(root, "skills", e.name, "SKILL.md")) ? e.name : null));
const agentNames = (root: string) => listDir(path.join(root, "agents"), (e) => (e.isFile() && e.name.endsWith(".md") ? e.name.slice(0, -3) : null));
function mcpOf(root: string): Record<string, McpServerCfg> {
  try {
    const s = JSON.parse(fs.readFileSync(path.join(root, "mcp.json"), "utf8")).servers ?? {};
    const out: Record<string, McpServerCfg> = {};
    for (const [k, v] of Object.entries<any>(s)) if (typeof v?.command === "string" && NAME_RE.test(k)) out[k] = { command: v.command, args: Array.isArray(v.args) ? v.args.map(String) : [], env: v.env && typeof v.env === "object" ? v.env : undefined };
    return out;
  } catch {
    return {};
  }
}

export function listPlugins(): PluginInfo[] {
  const disabled = new Set(readState().disabled);
  const out: PluginInfo[] = [];
  for (const name of listDir(PLUGINS_DIR, (e) => (e.isDirectory() ? e.name : null))) {
    const dir = path.join(PLUGINS_DIR, name);
    try {
      const m = parseManifest(fs.readFileSync(path.join(dir, "zenith-plugin.json"), "utf8"));
      if (typeof m === "string") continue;
      out.push({ ...m, enabled: !disabled.has(m.name), skills: skillNames(dir), agents: agentNames(dir), mcpServers: Object.keys(mcpOf(dir)) });
    } catch {
      /* pasta sem manifesto: ignora */
    }
  }
  return out;
}

const enabledDirs = () => listPlugins().filter((p) => p.enabled).map((p) => path.join(PLUGINS_DIR, p.name));
/** Pastas skills/ e agents/ dos plugins ligados. */
export const pluginSubdirs = (kind: "skills" | "agents") => enabledDirs().map((d) => path.join(d, kind)).filter((d) => fs.existsSync(d));
/** Servidores MCP dos plugins ligados, com nome "plugin-servidor". */
export function pluginMcpServers(): Record<string, McpServerCfg> {
  const out: Record<string, McpServerCfg> = {};
  for (const d of enabledDirs()) for (const [k, v] of Object.entries(mcpOf(d))) out[`${path.basename(d)}-${k}`] = { ...v, args: (v.args ?? []).map((a) => a.split("${PLUGIN_DIR}").join(d)) };
  return out;
}

export function setPluginEnabled(name: string, enabled: boolean): boolean {
  if (!listPlugins().some((p) => p.name === name)) return false;
  const s = readState();
  s.disabled = enabled ? s.disabled.filter((n) => n !== name) : [...new Set([...s.disabled, name])];
  writeState(s);
  return true;
}

export function removePlugin(name: string): boolean {
  if (!NAME_RE.test(name) || !fs.existsSync(path.join(PLUGINS_DIR, name))) return false;
  fs.rmSync(path.join(PLUGINS_DIR, name), { recursive: true, force: true });
  const s = readState();
  s.disabled = s.disabled.filter((n) => n !== name);
  writeState(s);
  return true;
}

// ---------- Verificação estática ----------

const EXEC_EXT = new Set([".exe", ".dll", ".bat", ".cmd", ".ps1", ".sh", ".vbs", ".msi", ".jar", ".scr", ".com", ".lnk"]);
const TEXT_EXT = new Set([".md", ".txt", ".json", ".js", ".mjs", ".cjs", ".ts", ".py", ".ps1", ".sh", ".bat", ".cmd", ".yml", ".yaml", ".toml"]);
const SUSPICIOUS: [RegExp, string][] = [
  [/\b(?:curl|wget|Invoke-WebRequest|iwr)\b[^\n|]*\|\s*(?:sh|bash|iex|Invoke-Expression)\b/i, "baixa um script e executa na hora (curl | sh)"],
  [/\b(?:Invoke-Expression|iex)\b/i, "usa Invoke-Expression (executa texto como comando)"],
  [/-(?:enc|EncodedCommand)\b/i, "usa comando PowerShell codificado"],
  [/\beval\s*\(|new Function\s*\(/, "usa eval ou new Function (executa texto como código)"],
  [/atob\s*\(|base64\s*(?:-d|--decode)|Buffer\.from\([^)]*['"]base64['"]/i, "decodifica base64 (pode esconder código)"],
  [/\.ssh\b|id_rsa|\.aws[\\/]credentials|\.npmrc|\.git-credentials/i, "menciona arquivos de credenciais"],
  [/child_process|execSync|\bspawn\s*\(|os\.system\s*\(|subprocess\./, "executa outros programas"],
];

function walkFiles(root: string, out: string[] = []): string[] {
  for (const e of fs.readdirSync(root, { withFileTypes: true })) {
    const full = path.join(root, e.name);
    if (e.isSymbolicLink()) continue;
    if (e.isDirectory()) walkFiles(full, out);
    else out.push(full);
  }
  return out;
}

/** Relatório de verificação estática de um pacote já copiado para `root`. */
export function scanPlugin(root: string): { findings: Finding[]; files: number; bytes: number } {
  const findings: Finding[] = [];
  const files = walkFiles(root);
  let bytes = 0;
  for (const f of files) {
    const rel = path.relative(root, f).replace(/\\/g, "/");
    const size = fs.statSync(f).size;
    bytes += size;
    const ext = path.extname(f).toLowerCase();
    if (EXEC_EXT.has(ext)) findings.push({ level: "warn", text: `${rel}: arquivo executável ou de script (${ext}).` });
    if (!TEXT_EXT.has(ext) || size > 200_000) continue;
    const text = fs.readFileSync(f, "utf8");
    for (const [re, what] of SUSPICIOUS) if (re.test(text)) findings.push({ level: "warn", text: `${rel}: ${what}.` });
  }
  for (const [k, v] of Object.entries(mcpOf(root))) {
    const cmd = `${v.command} ${(v.args ?? []).join(" ")}`.trim();
    findings.push({ level: "warn", text: `Servidor MCP "${k}": roda o programa "${cmd}" no seu computador sempre que o Zenith abre uma conversa.` });
  }
  if (fs.existsSync(path.join(root, "hooks.json"))) findings.push({ level: "info", text: "hooks.json foi ignorado: plugins não instalam hooks." });
  if (findings.length === 0) findings.push({ level: "info", text: "Nenhum padrão suspeito encontrado. Isso não prova que o pacote é seguro: leia o conteúdo se vier de uma fonte que você não conhece." });
  return { findings, files: files.length, bytes };
}

// ---------- Instalação ----------

const run = (cmd: string, args: string[], cwd?: string) =>
  new Promise<void>((resolve, reject) => execFile(cmd, args, { cwd, windowsHide: true, timeout: 120_000 }, (err, _o, stderr) => (err ? reject(new Error((stderr || err.message).toString().slice(0, 300))) : resolve())));

const GIT_URL = /^https:\/\/[\w.-]+\/[\w.\-/]+?(?:\.git)?$/;

/** Copia o pacote (pasta local ou URL https de um repositório Git) para a área de espera e gera o relatório. */
export async function inspectSource(source: string): Promise<Inspection> {
  const src = source.trim();
  const stageId = randomUUID();
  const stage = path.join(STAGE_DIR, stageId);
  fs.mkdirSync(STAGE_DIR, { recursive: true });
  try {
    if (/^https:\/\//i.test(src)) {
      if (!GIT_URL.test(src)) throw new Error("URL inválida. Use o endereço https do repositório Git.");
      await run("git", ["clone", "--depth", "1", "--", src, stage]);
      fs.rmSync(path.join(stage, ".git"), { recursive: true, force: true });
    } else {
      const abs = path.resolve(src);
      if (!fs.existsSync(abs) || !fs.statSync(abs).isDirectory()) throw new Error("Pasta não encontrada.");
      const real = fs.realpathSync(abs);
      const data = fs.realpathSync(DATA_DIR);
      if (data === real || data.startsWith(real + path.sep)) throw new Error("Esta pasta contém a pasta de dados do Zenith. Escolha a pasta do próprio plugin (a que tem o zenith-plugin.json).");
      let n = 0;
      let bytes = 0;
      fs.cpSync(abs, stage, {
        recursive: true,
        dereference: false,
        filter: (s) => {
          const base = path.basename(s);
          if (base === ".git" || base === "node_modules") return false;
          const st = fs.lstatSync(s);
          if (st.isSymbolicLink()) return false;
          if (st.isFile()) {
            n++;
            bytes += st.size;
            if (n > MAX_FILES) throw new Error(`Pacote com arquivos demais (limite ${MAX_FILES}).`);
            if (bytes > MAX_BYTES) throw new Error(`Pacote grande demais (limite ${MAX_BYTES / 1_000_000} MB).`);
          }
          return true;
        },
      });
    }
    const m = parseManifest(fs.existsSync(path.join(stage, "zenith-plugin.json")) ? fs.readFileSync(path.join(stage, "zenith-plugin.json"), "utf8") : "{}");
    if (typeof m === "string") throw new Error(fs.existsSync(path.join(stage, "zenith-plugin.json")) ? m : "Não achei zenith-plugin.json na raiz do pacote.");
    if (fs.existsSync(path.join(PLUGINS_DIR, m.name))) throw new Error(`O plugin ${m.name} já está instalado. Remova-o antes de instalar de novo.`);
    const scan = scanPlugin(stage);
    if (scan.files > MAX_FILES || scan.bytes > MAX_BYTES) throw new Error("Pacote grande demais.");
    const mcp = mcpOf(stage);
    return { stageId, manifest: m, skills: skillNames(stage), agents: agentNames(stage), mcpServers: Object.entries(mcp).map(([name, v]) => ({ name, command: `${v.command} ${(v.args ?? []).join(" ")}`.trim() })), ...scan };
  } catch (e) {
    fs.rmSync(stage, { recursive: true, force: true });
    throw e;
  }
}

export function installStaged(stageId: string): Manifest {
  if (!/^[0-9a-f-]{36}$/.test(stageId)) throw new Error("Identificador inválido.");
  const stage = path.join(STAGE_DIR, stageId);
  if (!fs.existsSync(stage)) throw new Error("A inspeção expirou. Inspecione o pacote de novo.");
  const m = parseManifest(fs.readFileSync(path.join(stage, "zenith-plugin.json"), "utf8"));
  if (typeof m === "string") throw new Error(m);
  const dest = path.join(PLUGINS_DIR, m.name);
  if (fs.existsSync(dest)) throw new Error(`O plugin ${m.name} já está instalado.`);
  fs.mkdirSync(PLUGINS_DIR, { recursive: true });
  fs.rmSync(path.join(stage, "hooks.json"), { force: true });
  fs.renameSync(stage, dest);
  return m;
}

export function cancelStaged(stageId: string): void {
  if (/^[0-9a-f-]{36}$/.test(stageId)) fs.rmSync(path.join(STAGE_DIR, stageId), { recursive: true, force: true });
}
