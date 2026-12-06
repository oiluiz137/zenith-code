// Cliente da API local do Zenith Code 1.0.
import type { Conversation, Mode, ProviderConfig, Settings, StoredMessage, StreamEvent } from "../server/types";

export interface ContextData {
  limit: number;
  used: number;
  exact: boolean;
  /** Reserva do fim da janela para compactar. */
  buffer: number;
  /** Com used >= compactAt o Zenith compacta antes de responder. */
  compactAt: number;
  provider: string;
  autoCompact: boolean;
  categories: { key: string; label: string; tokens: number }[];
}

export interface PluginInfo {
  name: string;
  version: string;
  description: string;
  enabled: boolean;
  skills: string[];
  agents: string[];
  mcpServers: string[];
}

export interface PluginInspection {
  stageId: string;
  manifest: { name: string; version: string; description: string };
  skills: string[];
  agents: string[];
  mcpServers: { name: string; command: string }[];
  findings: { level: "info" | "warn"; text: string }[];
  files: number;
  bytes: number;
}

export interface Project {
  id: string;
  name: string;
  instructions: string;
  folder: string | null;
  createdAt: number;
}

export interface GitInfoData {
  isRepo: boolean;
  branch?: string;
  branches: string[];
  remote?: string;
  ahead: number;
  behind: number;
  hasCommits: boolean;
  userName?: string;
  ghAvailable: boolean;
}

export interface AgentEdit {
  id: string;
  relPath: string;
  toolCallId: string | null;
  status: "applied" | "reverted" | "partial" | "accepted";
  existed: boolean;
  createdAt: number;
  reviewable: boolean;
  stale: boolean;
  added: number;
  removed: number;
  hunks: { index: number; oldStart: number; newStart: number; lines: string[] }[];
}

export interface ScheduledTask {
  id: string;
  title: string;
  prompt: string;
  repeat: "once" | "hourly" | "daily" | "weekly";
  time: string;
  enabled: boolean;
  mode: Mode;
  folder: string | null;
  nextRun: number | null;
  lastRun: number | null;
  lastStatus: "ok" | "erro" | "executando" | null;
  lastConversationId: string | null;
  createdAt: number;
}

export interface Bootstrap {
  name: string;
  version: string;
  settings: Settings;
  conversations: Conversation[];
  skills: { name: string; description: string }[];
  hooks: Record<string, unknown>;
}

/** Ponte do app de desktop (Electron); ausente quando o Zenith roda no navegador. */
export const desktop = (window as unknown as { zenithDesktop?: { isDesktop: true; platform: string; pickFolder: (title?: string) => Promise<string | null>; openPath: (p: string) => Promise<string> } }).zenithDesktop;

async function call<T>(method: string, url: string, body?: unknown): Promise<T> {
  const res = await fetch(url, {
    method,
    headers: body ? { "content-type": "application/json" } : undefined,
    body: body ? JSON.stringify(body) : undefined,
  });
  const json = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(json.error ?? `Erro ${res.status}`);
  return json as T;
}

export interface StrataStatus {
  enabled: boolean;
  baseUrl: string;
  hardware: { gpus: string[]; ramGb: number; vramGb: number; freeDiskGb: number; platform: string; arch: string };
  diagnosis: { support: "compativel" | "experimental" | "nao_compativel"; gpu: string | null; reason: string };
  fit: { label: string; needGb: number; fit: "cabe" | "apertado" | "nao_cabe"; where: "GPU" | "RAM"; note: string }[];
  fitSource: { updated: string; source: string };
  probe: { reachable: boolean; models: string[]; error?: string };
  install: string;
}
export interface FluxTuneRow { id: string; label: string; backend: "cpu" | "vulkan"; threads: number; ppTps: number; tgTps: number; seconds: number }
export interface FluxMemoryPlan { weightsGb: number; kvGb: number; needGb: number; ramBudgetGb: number; unifiedBudgetGb: number; tier: "ram" | "unificada" | "nao_cabe"; spillGb: number; worstCaseTps: number | null; note: string }
export interface FluxMemoryInfo {
  platform: string;
  ramGb: number;
  swap: { canApply: boolean; automatic: boolean | null; configuredGb: number | null; files: { path: string; allocatedGb: number; usedGb: number }[]; totalGb: number; drive: string | null; driveKind: "nvme" | "ssd" | "hdd" | "usb" | "desconhecido"; freeGb: number | null };
  gpus: { name: string; memGb: number; integrated: boolean }[];
  dedicatedVramGb: number;
}
export interface FluxState {
  /** off: chave desligada · idle: ligada, o modelo carrega na 1ª mensagem · loading · ready */
  engine: "off" | "idle" | "loading" | "ready";
  prefs: { enabled: boolean; model: string; profile: string };
  load: { status: "loading" | "ready" | "error" | "idle"; model: string | null; percent: number; stage: string; error?: string; startedAt: number; estimated: true };
  port: number | null;
}
export interface FluxStatus extends FluxState {
  tag: string;
  downloadSupported: boolean;
  builds: { cpu: { installed: boolean; mb: number }; vulkan: { installed: boolean; mb: number } };
  install: { kind: "cpu" | "vulkan"; status: "running" | "done" | "error"; received: number; total: number; error?: string } | null;
  running: { model: string; profile: string; backend: string; port: number; startedAt: number; log: string[] } | null;
  tune: { model: string; status: "running" | "done" | "error"; step: string; rows: FluxTuneRow[]; best?: string; error?: string } | null;
  models: { name: string; sizeGb: number; moe: boolean; experts: number; readMBs: number | null; coldLoadSeconds: number; plans: Record<string, FluxMemoryPlan>; tune: { rows: FluxTuneRow[]; best: string; at: number } | null }[];
  modelDirs: string[];
  defaultModelsDir: string;
  memory: FluxMemoryInfo | null;
  memoryConfig:{ swapGb: number; unified: boolean };
  profiles: { id: string; label: string; backend: "cpu" | "vulkan"; ctx: number; note: string }[];
  threads: number;
  ramGb: number;
}
export interface DownloadJob { id: string; repo: string; file: string; name: string; received: number; total: number; speed: number; status: "running" | "done" | "error" | "canceled"; error?: string; startedAt: number }
export interface ModelInspection { repo: string; file: string | null; files: { path: string; size: number }[]; fit: { ramGb: number; freeDiskGb: number }; installed: string[] }
export interface McpServerStatus { name: string; kind: "stdio" | "http"; origin: "projeto" | "plugin"; tools: string[]; error?: string }
export interface McpServerConfig { command?: string; args?: string[]; env?: Record<string, string>; url?: string; headers?: Record<string, string> }

export const api = {
  bootstrap: () => call<Bootstrap>("GET", "/api/bootstrap"),
  conversations: () => call<Conversation[]>("GET", "/api/conversations"),
  createConversation: (title?: string, kind: "chat" | "cowork" | "code" = "chat", folder?: string | null) =>
    call<Conversation>("POST", "/api/conversations", { title, kind, folder: folder ?? null }),
  // No app de desktop usa o seletor nativo do sistema; no navegador, o do servidor.
  pickFolder: async (): Promise<{ path: string | null; error?: string }> => {
    if (desktop) return { path: await desktop.pickFolder() };
    return call<{ path: string | null; error?: string }>("POST", "/api/pick-folder");
  },
  gitStatus: (conversationId?: string) =>
    call<{ folder: string; isRepo: boolean; branch?: string; files: { status: string; path: string }[]; error?: string }>(
      "GET", `/api/git/status${conversationId ? `?conversationId=${conversationId}` : ""}`),
  gitDiff: (path: string, conversationId?: string) =>
    call<{ ok: boolean; diff: string }>("GET", `/api/git/diff?path=${encodeURIComponent(path)}${conversationId ? `&conversationId=${conversationId}` : ""}`),
  context: (conversationId: string, providerId?: string, toolFlags?: { web: boolean; mcp: boolean; skills: boolean; exec: boolean }) =>
    call<ContextData>("GET", `/api/context?conversationId=${conversationId}${providerId ? `&providerId=${encodeURIComponent(providerId)}` : ""}${toolFlags ? `&flags=${encodeURIComponent(JSON.stringify(toolFlags))}` : ""}`),
  jobs: () => call<{ id: string; command: string; cwd: string; status: string; output: string; startedAt: number }[]>("GET", "/api/jobs"),
  startJob: (command: string, conversationId?: string) => call<{ id: string }>("POST", "/api/jobs", { command, conversationId }),
  stopJob: (id: string) => call<{ ok: boolean }>("POST", `/api/jobs/${id}/stop`),
  getConversation: (id: string) => call<{ conversation: Conversation; messages: StoredMessage[] }>("GET", `/api/conversations/${id}`),
  extractDocument: (name: string, data: string) => call<{ text: string }>("POST", "/api/extract", { name, data }),
  mentionSearch: (q: string, conversationId?: string) => call<string[]>("GET", `/api/mention-search?q=${encodeURIComponent(q)}${conversationId ? `&conversationId=${conversationId}` : ""}`),
  updateConversation: (id: string, patch: { title?: string; pinned?: boolean; archived?: boolean; projectId?: string | null; folder?: string | null; style?: string | null }) => call<Conversation>("PATCH", `/api/conversations/${id}`, patch),
  deleteConversation: (id: string) => call<{ ok: boolean }>("DELETE", `/api/conversations/${id}`),
  plugins: () => call<PluginInfo[]>("GET", "/api/plugins"),
  inspectPlugin: (source: string) => call<PluginInspection>("POST", "/api/plugins/inspect", { source }),
  installPlugin: (stageId: string) => call<{ name: string }>("POST", "/api/plugins/install", { stageId }),
  cancelPlugin: (stageId: string) => call<{ ok: boolean }>("DELETE", `/api/plugins/stage/${stageId}`),
  setPlugin: (name: string, enabled: boolean) => call<{ ok: boolean }>("PATCH", `/api/plugins/${name}`, { enabled }),
  removePlugin: (name: string) => call<{ ok: boolean }>("DELETE", `/api/plugins/${name}`),
  agents: () => call<{ name: string; description: string; tools: string[]; canWrite: boolean; origin: "projeto" | "app" }[]>("GET", "/api/agents"),
  agentFile: (name: string) => call<{ content: string; origin: "projeto" | "app" }>("GET", `/api/agents/${encodeURIComponent(name)}`),
  saveAgent: (name: string, content: string) => call<{ ok: boolean }>("PUT", `/api/agents/${encodeURIComponent(name)}`, { content }),
  deleteAgent: (name: string) => call<{ ok: boolean }>("DELETE", `/api/agents/${encodeURIComponent(name)}`),
  tasks: (conversationId: string) => call<{ content: string; status: "pending" | "in_progress" | "completed" }[]>("GET", `/api/tasks?conversationId=${conversationId}`),
  skillFile: (name: string) => call<{ content: string; origin: "projeto" | "app" }>("GET", `/api/skills/${encodeURIComponent(name)}`),
  saveSkill: (name: string, content: string) => call<{ ok: boolean }>("PUT", `/api/skills/${encodeURIComponent(name)}`, { content }),
  deleteSkill: (name: string) => call<{ ok: boolean }>("DELETE", `/api/skills/${encodeURIComponent(name)}`),
  gitInfo: (conversationId?: string) => call<GitInfoData>("GET", `/api/git/info${conversationId ? `?conversationId=${conversationId}` : ""}`),
  gitLog: (conversationId?: string) => call<{ hash: string; subject: string; author: string; when: string }[]>("GET", `/api/git/log${conversationId ? `?conversationId=${conversationId}` : ""}`),
  gitAction: (action: "init" | "branch" | "switch" | "commit" | "push" | "pr" | "suggest", body: Record<string, unknown>) => call<{ ok?: boolean; message: string }>("POST", `/api/git/${action}`, body),
  termStart: (conversationId: string | null, cols = 100, rows = 28) => call<{ id: string; cwd: string; shell: string }>("POST", "/api/term/start", { conversationId, cols, rows }),
  termResize: (id: string, cols: number, rows: number) => call<{ ok: boolean }>("POST", `/api/term/${id}/resize`, { cols, rows }),
  termOutput: (id: string, since: number) => call<{ text: string; next: number; alive: boolean; code: number | null }>("GET", `/api/term/${id}/output?since=${since}`),
  termInput: (id: string, text: string) => call<{ ok: boolean }>("POST", `/api/term/${id}/input`, { text }),
  termKill: (id: string) => call<{ ok: boolean }>("POST", `/api/term/${id}/kill`, {}),
  jailbreakText: () => call<{ text: string }>("GET", "/api/jailbreak"),
  modelsDir: (open = false) => call<{ path: string }>(open ? "POST" : "GET", "/api/models-dir"),
  edits: (conversationId: string) => call<AgentEdit[]>("GET", `/api/edits?conversationId=${encodeURIComponent(conversationId)}`),
  revertEdit: (id: string, hunks?: number[]) => call<{ ok: boolean; message: string }>("POST", `/api/edits/${id}/revert`, hunks ? { hunks } : {}),
  acceptEdit: (id: string) => call<{ ok: boolean; message: string }>("POST", `/api/edits/${id}/accept`, {}),
  schedules: () => call<ScheduledTask[]>("GET", "/api/schedules"),
  createSchedule: (t: Partial<ScheduledTask> & { prompt: string }) => call<ScheduledTask>("POST", "/api/schedules", t),
  updateSchedule: (id: string, patch: Partial<ScheduledTask>) => call<ScheduledTask>("PATCH", `/api/schedules/${id}`, patch),
  deleteSchedule: (id: string) => call<{ ok: boolean }>("DELETE", `/api/schedules/${id}`),
  runSchedule: (id: string) => call<{ ok: boolean }>("POST", `/api/schedules/${id}/run`),
  disabledSkills: () => call<string[]>("GET", "/api/skills-disabled"),
  setDisabledSkills: (names: string[]) => call<string[]>("PUT", "/api/skills-disabled", { names }),
  exportAllUrl: "/api/export-all",
  artifacts: () => call<{ conversationId: string; title: string; messageId: string; content: string; createdAt: number }[]>("GET", "/api/artifacts"),
  search: (q: string) => call<{ conversationId: string; title: string; snippet: string }[]>("GET", `/api/search?q=${encodeURIComponent(q)}`),
  saveSettings: (s: Partial<Settings> & { providers?: ProviderConfig[] }) => call<Settings>("PUT", "/api/settings", s),
  models: (provider: string) => call<{ models: string[]; tiers?: Record<string, "gratuito" | "limitado" | "pago">; error?: string }>("GET", `/api/models?provider=${encodeURIComponent(provider)}`),
  permission: (id: string, decision: "once" | "always" | "deny") => call<{ ok: boolean }>("POST", `/api/permissions/${id}`, { decision }),
  undo: () => call<{ ok: boolean; message: string }>("POST", "/api/checkpoints/undo"),
  feedback: () => call<Record<string, string>>("GET", "/api/feedback"),
  setFeedback: (messageId: string, value: "up" | "down" | null) => call<Record<string, string>>("POST", "/api/feedback", { messageId, value }),
  memory: () => call<{ content: string }>("GET", "/api/memory"),
  saveMemory: (content: string) => call<{ ok: boolean }>("PUT", "/api/memory", { content }),
  mcp: () => call<McpServerStatus[]>("GET", "/api/mcp"),
  inspectModel: (source: string) => call<ModelInspection>("POST", "/api/model-downloads/inspect", { source }),
  strata: () => call<StrataStatus>("GET", "/api/strata"),
  setStrata: (enabled: boolean, baseUrl?: string) => call<{ ok: boolean }>("POST", "/api/strata", { enabled, baseUrl }),
  flux: () => call<FluxStatus>("GET", "/api/flux"),
  fluxInstall: (kind: "cpu" | "vulkan") => call<unknown>("POST", "/api/flux/install", { kind }),
  fluxTune: (model: string) => call<unknown>("POST", "/api/flux/tune", { model }),
  fluxStart: (model: string, profile: string) => call<unknown>("POST", "/api/flux/start", { model, profile }),
  fluxMemory: (patch: { swapGb?: number; unified?: boolean }) => call<{ swapGb: number; unified: boolean }>("POST", "/api/flux/memory", patch),
  fluxSwap: (sizeGb: number) => call<{ info: FluxMemoryInfo; rebootRequired: boolean; matches: boolean }>("POST", "/api/flux/swap", { sizeGb, confirm: true }),
  fluxSwapAuto: () => call<FluxMemoryInfo>("POST", "/api/flux/swap-auto", { confirm: true }),
  fluxModelDirs: (dirs: string[]) => call<{ dirs: string[] }>("POST", "/api/flux/model-dirs", { dirs }),
  fluxState: () => call<FluxState>("GET", "/api/flux/state"),
  fluxEnable: (enabled: boolean, model?: string, profile?: string) => call<FluxState["prefs"]>("POST", "/api/flux/enable", { enabled, model, profile }),
  fluxStop: () => call<unknown>("POST", "/api/flux/stop", {}),
  localModels: () => call<{ name: string; size: number; loaded: boolean }[]>("GET", "/api/local-models"),
  removeLocalModel: (name: string) => call<{ ok: boolean }>("DELETE", `/api/local-models/${encodeURIComponent(name)}`),
  modelDownloads: () => call<DownloadJob[]>("GET", "/api/model-downloads"),
  startModelDownload: (repo: string, file: string) => call<DownloadJob>("POST", "/api/model-downloads", { repo, file }),
  cancelModelDownload: (id: string, discard = false) => call<{ ok: boolean }>("DELETE", `/api/model-downloads/${id}${discard ? "?discard=1" : ""}`),
  mcpConfig: () => call<Record<string, McpServerConfig>>("GET", "/api/mcp/config"),
  saveMcp: (name: string, cfg: McpServerConfig) => call<McpServerStatus[]>("PUT", `/api/mcp/${encodeURIComponent(name)}`, cfg),
  deleteMcp: (name: string) => call<McpServerStatus[]>("DELETE", `/api/mcp/${encodeURIComponent(name)}`),
  reloadMcp: () => call<McpServerStatus[]>("POST", "/api/mcp/reload", {}),
  files: (path = "", conversationId?: string) => call<{ workspace: string; entries: { name: string; dir: boolean; path: string }[] }>("GET", `/api/files?path=${encodeURIComponent(path)}${conversationId ? `&conversationId=${conversationId}` : ""}`),
  file: (path: string, conversationId?: string) => call<{ path: string; content: string; mtime?: number }>("GET", `/api/file?path=${encodeURIComponent(path)}${conversationId ? `&conversationId=${conversationId}` : ""}`),
  saveFile: (path: string, content: string, conversationId?: string, expectedMtime?: number) => call<{ ok: boolean; mtime: number }>("PUT", "/api/file", { path, content, conversationId, expectedMtime }),
  symbols: (name: string, from?: string, conversationId?: string) => call<{ path: string; line: number; text: string; kind: string }[]>("GET", `/api/symbols?name=${encodeURIComponent(name)}&from=${encodeURIComponent(from ?? "")}${conversationId ? `&conversationId=${conversationId}` : ""}`),
  checkpoints: () => call<{ id: string; relPath: string; createdAt: number }[]>("GET", "/api/checkpoints"),
  runtime: () => call<{ gpu: string | false; model: string | null; loaded: boolean }>("GET", "/api/runtime"),
  projects: () => call<Project[]>("GET", "/api/projects"),
  createProject: (name: string, instructions = "", folder: string | null = null) => call<Project>("POST", "/api/projects", { name, instructions, folder }),
  updateProject: (id: string, patch: { name?: string; instructions?: string; folder?: string | null }) => call<Project>("PATCH", `/api/projects/${id}`, patch),
  deleteProject: (id: string) => call<{ ok: boolean }>("DELETE", `/api/projects/${id}`),
  projectFiles: (id: string) => call<{ id: string; name: string; size: number }[]>("GET", `/api/projects/${id}/files`),
  addProjectFile: (id: string, name: string, content: string) => call<{ ok: boolean }>("POST", `/api/projects/${id}/files`, { name, content }),
  deleteProjectFile: (fileId: string) => call<{ ok: boolean }>("DELETE", `/api/project-files/${fileId}`),
  branch: (conversationId: string, messageId: string) => call<Conversation>("POST", `/api/conversations/${conversationId}/branch`, { messageId }),
  truncate: (conversationId: string, messageId: string) => call<{ ok: boolean }>("POST", `/api/conversations/${conversationId}/truncate`, { messageId }),
  exportUrl: (conversationId: string, format: "md" | "json") => `/api/conversations/${conversationId}/export?format=${format}`,
  terminal: (command: string) => call<{ ok: boolean; output: string }>("POST", "/api/terminal", { command }),
};

export interface ChatRequest {
  conversationId: string;
  text: string;
  providerId: string;
  model: string;
  mode: Mode;
  toolFlags?: { web: boolean; mcp: boolean; skills: boolean; exec: boolean };
}

/** Envia uma mensagem e consome o fluxo de eventos (SSE). Use signal para interromper. */
export async function streamChat(req: ChatRequest, onEvent: (e: StreamEvent) => void, signal: AbortSignal): Promise<void> {
  const res = await fetch("/api/chat", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(req),
    signal,
  });
  if (!res.ok || !res.body) {
    const json = await res.json().catch(() => ({}));
    throw new Error(json.error ?? `Erro ${res.status}`);
  }
  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });
    let idx: number;
    while ((idx = buffer.indexOf("\n\n")) >= 0) {
      const chunk = buffer.slice(0, idx);
      buffer = buffer.slice(idx + 2);
      const line = chunk.split("\n").find((l) => l.startsWith("data:"));
      if (line) onEvent(JSON.parse(line.slice(5).trim()) as StreamEvent);
    }
  }
}
