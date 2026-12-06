// Servidor do Zenith Code 1.0: API HTTP local (127.0.0.1), eventos em streaming (SSE) e interface estática.
import http from "node:http";
import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import {
  getKv, setKv,
  createConversation, deleteConversation, getConversation, getSettings, listConversations,
  listMessages, listCheckpoints, popCheckpoint, saveSettings, searchConversations, updateConversation,
  listProjects, createProject, getProject, updateProject, deleteProject, listProjectFiles, addProjectFile,
  deleteProjectFile, setConversationProject, truncateMessages, messageSeq, listArtifactMessages,
  listConversationCheckpoints, getCheckpoint, setCheckpointStatus, branchConversation,
} from "./store.ts";
import { lineDiff, toHunks, revertHunks } from "./diff.ts";
import { findDefinitions } from "./symbols.ts";
import { startTerminal, readTerminal, writeTerminal, resizeTerminal, listTerminals, killTerminal, killAllTerminals } from "./terminal.ts";
import { runTurn, memoryPath, memoryText, jailbreakText, contextReport } from "./agent.ts";
import { conversationFolder } from "./store.ts";
import { listModels, getModelTiers, streamChat } from "./providers.ts";
import { gitInfo, gitLog, gitInit, gitCreateBranch, gitSwitch, gitCommit, gitPush, gitPr, gitChangeSummary } from "./git.ts";
import { resolvePermission, type Decision } from "./permissions.ts";
import { resolveInside, runCommand } from "./tools.ts";
import fsSync from "node:fs";
import { listHooks } from "./hooks.ts";
import { runtimeInfo, listLocalModels, listLocalModelsDetailed, removeLocalModel, gpuInfo } from "./native.ts";
import { strataStatus, setStrataMode } from "./strata.ts";
import { fluxStatus, fluxState, startInstall, startTune, startFlux, stopFlux, setFluxProvider, setFluxEnabled, setFluxModelDirs, fluxRunningPort, fluxSetMemory, fluxApplySwap, fluxAutoSwap } from "./flux.ts";
import { parseModelSource, listGguf, machineFit, listDownloads, startDownload, cancelDownload, clearFinished } from "./downloads.ts";
import { ensureServers, reloadServers, mcpStatus, mcpConfigForUi, mergeMasked, saveProjectServer, deleteProjectServer, readProjectConfig, type ServerConfig } from "./mcp.ts";
import { pickFolder, gitStatus, gitDiff, startJob, listJobs, stopJob } from "./workspace.ts";
import { protectSecret, revealSecret } from "./secrets.ts";
import { startBatch, getBatch, listBatches } from "./batch.ts";
import { loadSkills, readSkillFile, writeProjectSkill, deleteProjectSkill } from "./skills.ts";
import { listTasks, createTask, updateTask, deleteTask, runTask, startScheduler } from "./schedule.ts";
import type { Mode, ProviderConfig, Settings } from "./types.ts";
import { isStyle } from "./types.ts";
import { findFiles } from "./mentions.ts";
import { isDocument, extractDocument } from "./documents.ts";
import { listPlugins, inspectSource, installStaged, cancelStaged, setPluginEnabled, removePlugin } from "./plugins.ts";
import { loadAgents, readAgentFile, writeAgent, deleteAgent, agentTools, agentCanWrite } from "./subagents.ts";

const PORT = Number(process.env.ZENITH_PORT ?? 5178);
const HOST = "127.0.0.1";
import { APP_ROOT, MODELS_DIR } from "./paths.ts";
const DIST = path.join(APP_ROOT, "dist");
const VERSION: string = (() => {
  try {
    return JSON.parse(fs.readFileSync(path.join(APP_ROOT, "package.json"), "utf8")).version ?? "1.0.0";
  } catch {
    return "1.0.0";
  }
})();
const MASK = "********";

const MIME: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".ico": "image/x-icon",
  ".woff2": "font/woff2",
  ".ttf": "font/ttf",
  ".woff": "font/woff",
};

function maskSettings(s: Settings) {
  return { ...s, providers: s.providers.map((p) => ({ ...p, apiKey: p.apiKey ? MASK : "" })) };
}

function send(res: http.ServerResponse, status: number, body: unknown): void {
  res.writeHead(status, { "content-type": "application/json; charset=utf-8" });
  res.end(JSON.stringify(body));
}

function readBody(req: http.IncomingMessage): Promise<any> {
  // Junta os pedaços em bytes antes de decodificar: decodificar cada pedaço separado quebra acentos (UTF-8).
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    req.on("data", (c: Buffer) => chunks.push(c));
    req.on("end", () => {
      const data = Buffer.concat(chunks).toString("utf8");
      try {
        resolve(data ? JSON.parse(data) : {});
      } catch {
        reject(new Error("JSON inválido"));
      }
    });
    req.on("error", reject);
  });
}

async function handleApi(req: http.IncomingMessage, res: http.ServerResponse, url: URL): Promise<void> {
  const method = req.method ?? "GET";
  const p = url.pathname;

  if (method === "GET" && p === "/api/bootstrap") {
    const settings = getSettings();
    return send(res, 200, {
      name: "Zenith Code",
      version: VERSION,
      settings: maskSettings(settings),
      conversations: listConversations(),
      skills: loadSkills(settings.workspace).map((s) => ({ name: s.name, description: s.description })),
      hooks: listHooks(settings.workspace),
    });
  }

  if (method === "GET" && p === "/api/conversations") return send(res, 200, listConversations());

  if (method === "POST" && p === "/api/conversations") {
    const body = await readBody(req);
    const kind = ["chat", "cowork", "code"].includes(body.kind) ? body.kind : "chat";
    return send(res, 201, createConversation(body.title || "Nova conversa", kind, body.folder || null));
  }

  const convMatch = /^\/api\/conversations\/([^/]+)$/.exec(p);
  if (convMatch) {
    const id = convMatch[1];
    const conv = getConversation(id);
    if (!conv) return send(res, 404, { error: "Conversa não encontrada" });
    if (method === "GET") return send(res, 200, { conversation: conv, messages: listMessages(id) });
    if (method === "PATCH") {
      const body = await readBody(req);
      updateConversation(id, { title: body.title, pinned: body.pinned, archived: typeof body.archived === "boolean" ? body.archived : undefined, folder: body.folder !== undefined ? body.folder || null : undefined, style: body.style !== undefined ? (isStyle(body.style) ? body.style : null) : undefined });
      if (body.projectId !== undefined) setConversationProject(id, body.projectId || null);
      return send(res, 200, getConversation(id));
    }
    if (method === "DELETE") {
      deleteConversation(id);
      return send(res, 200, { ok: true });
    }
  }

  const branchMatch = /^\/api\/conversations\/([^/]+)\/branch$/.exec(p);
  if (branchMatch && method === "POST") {
    const body = await readBody(req);
    const branch = branchConversation(branchMatch[1], String(body.messageId ?? ""));
    return branch ? send(res, 201, branch) : send(res, 404, { error: "Mensagem não encontrada." });
  }

  const skillMatch = /^\/api\/skills\/([^/]+)$/.exec(p);
  if (skillMatch) {
    const name = decodeURIComponent(skillMatch[1]);
    const ws = getSettings().workspace;
    if (method === "GET") {
      const s = readSkillFile(ws, name);
      return s ? send(res, 200, s) : send(res, 404, { error: "Skill não encontrada." });
    }
    if (method === "PUT") {
      const body = await readBody(req);
      const err = writeProjectSkill(ws, name, String(body.content ?? ""));
      return err ? send(res, 400, { error: err }) : send(res, 200, { ok: true });
    }
    if (method === "DELETE") return send(res, deleteProjectSkill(ws, name) ? 200 : 404, { ok: true });
  }
  // Plugins: inspecionar (gera o relatório), instalar o pacote inspecionado, ligar/desligar e remover.
  if (method === "GET" && p === "/api/plugins") return send(res, 200, listPlugins());
  if (method === "POST" && p === "/api/plugins/inspect") {
    try {
      return send(res, 200, await inspectSource(String((await readBody(req)).source ?? "")));
    } catch (err) {
      return send(res, 400, { error: (err as Error).message });
    }
  }
  if (method === "POST" && p === "/api/plugins/install") {
    try {
      return send(res, 201, installStaged(String((await readBody(req)).stageId ?? "")));
    } catch (err) {
      return send(res, 400, { error: (err as Error).message });
    }
  }
  const stageMatch = /^\/api\/plugins\/stage\/([0-9a-f-]{36})$/.exec(p);
  if (stageMatch && method === "DELETE") {
    cancelStaged(stageMatch[1]);
    return send(res, 200, { ok: true });
  }
  const pluginMatch = /^\/api\/plugins\/([a-z0-9-]+)$/.exec(p);
  if (pluginMatch) {
    if (method === "PATCH") return send(res, 200, { ok: setPluginEnabled(pluginMatch[1], !!(await readBody(req)).enabled) });
    if (method === "DELETE") return send(res, removePlugin(pluginMatch[1]) ? 200 : 404, { ok: true });
  }
  // Subagentes em Markdown (.zenith/agents/<nome>.md no projeto, mais os que vêm com o app).
  if (method === "GET" && p === "/api/agents") {
    return send(res, 200, loadAgents(getSettings().workspace).map((a) => ({ name: a.name, description: a.description, tools: agentTools(a), canWrite: agentCanWrite(a), origin: a.origin })));
  }
  const agentMatch = /^\/api\/agents\/([^/]+)$/.exec(p);
  if (agentMatch) {
    const name = decodeURIComponent(agentMatch[1]);
    const ws = getSettings().workspace;
    if (method === "GET") {
      const a = readAgentFile(ws, name);
      return a ? send(res, 200, a) : send(res, 404, { error: "Subagente não encontrado." });
    }
    if (method === "PUT") {
      const err = writeAgent(ws, name, String((await readBody(req)).content ?? ""));
      return err ? send(res, 400, { error: err }) : send(res, 200, { ok: true });
    }
    if (method === "DELETE") return send(res, deleteAgent(ws, name) ? 200 : 404, { ok: true });
  }
  // Lista de tarefas que o agente mantém na conversa (ferramenta update_tasks).
  if (method === "GET" && p === "/api/tasks") {
    return send(res, 200, getKv(`tasks:${url.searchParams.get("conversationId") ?? ""}`, []));
  }
  if (method === "GET" && p === "/api/artifacts") return send(res, 200, listArtifactMessages());

  if (method === "GET" && p === "/api/jailbreak") return send(res, 200, { text: jailbreakText() });

  // Pasta onde ficam os modelos .gguf (abre no Explorer quando pedido).
  if (p === "/api/models-dir") {
    if (method === "POST" && process.platform === "win32") spawn("explorer.exe", [MODELS_DIR], { detached: true, stdio: "ignore" }).unref();
    return send(res, 200, { path: MODELS_DIR });
  }

  // Download de modelos GGUF do Hugging Face: inspecionar repositório, iniciar, acompanhar e cancelar.
  if (method === "POST" && p === "/api/model-downloads/inspect") {
    try {
      const src = parseModelSource(String((await readBody(req)).source ?? ""));
      return send(res, 200, { repo: src.repo, file: src.file ?? null, files: await listGguf(src.repo), fit: machineFit(), installed: listLocalModels() });
    } catch (e) {
      return send(res, 400, { error: (e as Error).message });
    }
  }
  if (p === "/api/model-downloads") {
    if (method === "GET") return send(res, 200, listDownloads());
    if (method === "POST") {
      try {
        const body = await readBody(req);
        return send(res, 201, startDownload(String(body.repo ?? ""), String(body.file ?? "")));
      } catch (e) {
        return send(res, 400, { error: (e as Error).message });
      }
    }
    if (method === "DELETE") {
      clearFinished();
      return send(res, 200, listDownloads());
    }
  }
  const dlMatch = /^\/api\/model-downloads\/([^/]+)$/.exec(p);
  if (dlMatch && method === "DELETE") return send(res, 200, { ok: cancelDownload(dlMatch[1], url.searchParams.get("discard") === "1") });

  // Modo Strata: diagnóstico de hardware, "o que cabe", detecção do servidor e ligar/desligar o provedor.
  if (p === "/api/strata") {
    if (method === "GET") {
      const gpu = await gpuInfo().catch(() => ({ type: false as const, names: [] as string[], vramBytes: 0 }));
      return send(res, 200, await strataStatus(getSettings(), { gpuTypeNames: gpu.names, vramBytes: gpu.vramBytes, freeDiskBytes: machineFit().freeDiskGb * 1024 ** 3 }));
    }
    if (method === "POST") {
      const body = await readBody(req);
      const r = setStrataMode(getSettings(), !!body.enabled, typeof body.baseUrl === "string" ? body.baseUrl : undefined);
      if (r.error) return send(res, 400, { error: r.error });
      saveSettings(r.settings);
      return send(res, 200, { ok: true });
    }
  }
  // Zenith Flux: motor local para CPU, gráficos integrados e RAM (gerencia um llama-server do llama.cpp).
  if (p === "/api/flux" && method === "GET") return send(res, 200, fluxStatus());
  if (p === "/api/flux/state" && method === "GET") return send(res, 200, fluxState());
  if (p.startsWith("/api/flux/") && method === "POST") {
    const body = await readBody(req);
    try {
      if (p === "/api/flux/install") return send(res, 200, startInstall(body.kind === "vulkan" ? "vulkan" : "cpu"));
      if (p === "/api/flux/tune") return send(res, 200, startTune(String(body.model ?? "")));
      if (p === "/api/flux/start") {
        const r = await startFlux(String(body.model ?? ""), String(body.profile ?? "equilibrado"));
        saveSettings(setFluxProvider(getSettings(), r.port));
        return send(res, 200, r);
      }
      // Chave liga/desliga: ligada, o motor sobe na primeira mensagem; desligada, encerra o processo e libera a memória.
      if (p === "/api/flux/enable") {
        const enabled = body.enabled === true;
        const prefs = setFluxEnabled(enabled, typeof body.model === "string" ? body.model : undefined, typeof body.profile === "string" ? body.profile : undefined);
        saveSettings(setFluxProvider(getSettings(), enabled ? (fluxRunningPort() ?? 8091) : null));
        return send(res, 200, prefs);
      }
      if (p === "/api/flux/model-dirs") return send(res, 200, { dirs: setFluxModelDirs(body.dirs) });
      if (p === "/api/flux/memory")return send(res, 200, fluxSetMemory({ swapGb: body.swapGb, unified: body.unified }));
      // Mexe no Windows (administrador + reinício): só com a confirmação explícita vinda da tela.
      if (p === "/api/flux/swap") {
        if (body.confirm !== true) throw new Error("Falta a confirmação para alterar o swap do Windows.");
        return send(res, 200, await fluxApplySwap(Number(body.sizeGb)));
      }
      if (p === "/api/flux/swap-auto") {
        if (body.confirm !== true) throw new Error("Falta a confirmação para devolver o swap ao Windows.");
        return send(res, 200, await fluxAutoSwap());
      }
      if (p === "/api/flux/stop") {
        stopFlux();
        saveSettings(setFluxProvider(getSettings(), null));
        return send(res, 200, { ok: true });
      }
    } catch (e) {
      return send(res, 400, { error: (e as Error).message });
    }
  }
  // Modelos locais instalados: listar com tamanho e remover (apaga o .gguf de models/).
  if (method === "GET" && p === "/api/local-models") return send(res, 200, listLocalModelsDetailed());
  const lmMatch = /^\/api\/local-models\/([^/]+)$/.exec(p);
  if (lmMatch && method === "DELETE") {
    const r = await removeLocalModel(decodeURIComponent(lmMatch[1]));
    return send(res, r.ok ? 200 : 400, r);
  }

  if (p === "/api/skills-disabled") {
    if (method === "GET") return send(res, 200, getKv<string[]>("disabledSkills", []));
    if (method === "PUT") {
      const body = await readBody(req);
      const list = Array.isArray(body.names) ? body.names.map(String) : [];
      setKv("disabledSkills", list);
      return send(res, 200, list);
    }
  }

  if (method === "GET" && p === "/api/export-all") {
    const all = listConversations().map((c) => ({ ...c, messages: listMessages(c.id) }));
    res.writeHead(200, {
      "content-type": "application/json; charset=utf-8",
      "content-disposition": `attachment; filename="zenith-conversas-${new Date().toISOString().slice(0, 10)}.json"`,
    });
    res.end(JSON.stringify({ exportedAt: Date.now(), conversations: all }, null, 2));
    return;
  }

  if (p === "/api/schedules") {
    if (method === "GET") return send(res, 200, listTasks());
    if (method === "POST") {
      const body = await readBody(req);
      if (!body.prompt || !String(body.prompt).trim()) return send(res, 400, { error: "Escreva o pedido da tarefa." });
      return send(res, 200, createTask(body));
    }
  }
  const schedMatch = /^\/api\/schedules\/([^/]+)(\/run)?$/.exec(p);
  if (schedMatch) {
    const id = schedMatch[1];
    if (schedMatch[2] && method === "POST") {
      void runTask(id);
      return send(res, 200, { ok: true });
    }
    if (method === "PATCH") return send(res, 200, updateTask(id, await readBody(req)));
    if (method === "DELETE") {
      deleteTask(id);
      return send(res, 200, { ok: true });
    }
  }

  if (method === "GET" && p === "/api/search") {
    return send(res, 200, searchConversations(url.searchParams.get("q") ?? ""));
  }

  if (method === "GET" && p === "/api/settings") return send(res, 200, maskSettings(getSettings()));

  if (method === "PUT" && p === "/api/settings") {
    const body = (await readBody(req)) as Partial<Settings>;
    const current = getSettings();
    const next: Settings = { ...current, ...body, providers: current.providers };
    if (body.providers) {
      // Mescla por id: provedores enviados substituem os atuais; os demais são mantidos.
      const merged = new Map(current.providers.map((p) => [p.id, p] as const));
      for (const incoming of body.providers as ProviderConfig[]) {
        const old = merged.get(incoming.id);
        const apiKey = incoming.apiKey === MASK ? old?.apiKey : protectSecret(incoming.apiKey ?? "");
        merged.set(incoming.id, { ...old, ...incoming, apiKey });
      }
      next.providers = [...merged.values()];
    }
    if (body.mode && !["ask", "accept_edits", "plan", "bypass"].includes(body.mode)) return send(res, 400, { error: "Modo inválido" });
    saveSettings(next);
    return send(res, 200, maskSettings(getSettings()));
  }

  if (method === "GET" && p === "/api/models") {
    const settings = getSettings();
    const provider = settings.providers.find((x) => x.id === url.searchParams.get("provider"));
    if (!provider) return send(res, 404, { error: "Provedor não encontrado" });
    try {
      const models = await listModels({ ...provider, apiKey: revealSecret(provider.apiKey ?? "") });
      return send(res, 200, { models, tiers: getModelTiers(provider.id) });
    } catch (err) {
      return send(res, 502, { error: (err as Error).message, models: [] });
    }
  }

  if (method === "POST" && p === "/api/chat") {
    const body = await readBody(req);
    if (!getConversation(body.conversationId)) return send(res, 404, { error: "Conversa não encontrada" });
    res.writeHead(200, {
      "content-type": "text/event-stream; charset=utf-8",
      "cache-control": "no-cache",
      connection: "keep-alive",
    });
    res.flushHeaders(); // o cliente recebe os cabeçalhos já; o modelo local pode levar minutos para o primeiro trecho
    const controller = new AbortController();
    res.on("close", () => {
      if (!res.writableEnded) controller.abort();
    });
    await runTurn({
      conversationId: body.conversationId,
      text: String(body.text ?? ""),
      providerId: body.providerId,
      model: body.model,
      mode: body.mode as Mode | undefined,
      toolFlags: body.toolFlags,
      signal: controller.signal,
      emit: (event) => {
        if (!res.writableEnded) res.write(`data: ${JSON.stringify(event)}\n\n`);
      },
    });
    res.end();
    return;
  }

  const permMatch = /^\/api\/permissions\/([^/]+)$/.exec(p);
  if (method === "POST" && permMatch) {
    const body = await readBody(req);
    const decision = (body.decision ?? "deny") as Decision;
    const ok = resolvePermission(permMatch[1], decision);
    return send(res, ok ? 200 : 404, { ok });
  }

  // Projetos
  if (method === "GET" && p === "/api/projects") return send(res, 200, listProjects());
  if (method === "POST" && p === "/api/projects") {
    const body = await readBody(req);
    if (body.folder && !fsSync.existsSync(String(body.folder))) return send(res, 400, { error: `A pasta não existe: ${body.folder}` });
    return send(res, 201, createProject(String(body.name || "Novo projeto"), String(body.instructions ?? ""), body.folder || null));
  }
  const projMatch = /^\/api\/projects\/([^/]+)$/.exec(p);
  if (projMatch) {
    const id = projMatch[1];
    if (!getProject(id)) return send(res, 404, { error: "Projeto não encontrado" });
    if (method === "PATCH") {
      const body = await readBody(req);
      if (body.folder && !fsSync.existsSync(String(body.folder))) return send(res, 400, { error: `A pasta não existe: ${body.folder}` });
      updateProject(id, { name: body.name, instructions: body.instructions, folder: body.folder !== undefined ? body.folder || null : undefined });
      return send(res, 200, getProject(id));
    }
    if (method === "DELETE") {
      deleteProject(id);
      return send(res, 200, { ok: true });
    }
  }
  const projFilesMatch = /^\/api\/projects\/([^/]+)\/files$/.exec(p);
  if (projFilesMatch && method === "GET") {
    return send(res, 200, listProjectFiles(projFilesMatch[1]).map(({ content: _c, ...f }) => f));
  }
  if (projFilesMatch && method === "POST") {
    const body = await readBody(req);
    const text = String(body.content ?? "");
    if (text.length > 2_000_000) return send(res, 413, { error: "Arquivo grande demais (limite de 2 MB de texto)." });
    addProjectFile(projFilesMatch[1], String(body.name ?? "arquivo.txt"), text);
    return send(res, 201, { ok: true });
  }
  const projFileDel = /^\/api\/project-files\/([^/]+)$/.exec(p);
  if (projFileDel && method === "DELETE") {
    deleteProjectFile(projFileDel[1]);
    return send(res, 200, { ok: true });
  }

  // Exportação e edição com reenvio
  const exportMatch = /^\/api\/conversations\/([^/]+)\/export$/.exec(p);
  if (exportMatch && method === "GET") {
    const conv = getConversation(exportMatch[1]);
    if (!conv) return send(res, 404, { error: "Conversa não encontrada" });
    const msgs = listMessages(conv.id).filter((m) => m.role === "user" || m.role === "assistant");
    const format = url.searchParams.get("format") === "json" ? "json" : "md";
    const safeName = conv.title.replace(/[^\p{L}\p{N}_-]+/gu, "-").slice(0, 60) || "conversa";
    if (format === "json") {
      res.writeHead(200, { "content-type": "application/json; charset=utf-8", "content-disposition": `attachment; filename="${safeName}.json"` });
      res.end(JSON.stringify({ title: conv.title, messages: msgs }, null, 2));
      return;
    }
    const md = `# ${conv.title}\n\n` + msgs.map((m) => `## ${m.role === "user" ? "Você" : "Zenith"}\n\n${m.content}\n`).join("\n");
    res.writeHead(200, { "content-type": "text/markdown; charset=utf-8", "content-disposition": `attachment; filename="${safeName}.md"` });
    res.end(md);
    return;
  }
  const truncMatch = /^\/api\/conversations\/([^/]+)\/truncate$/.exec(p);
  if (truncMatch && method === "POST") {
    const body = await readBody(req);
    const seq = messageSeq(String(body.messageId ?? ""));
    if (seq === undefined) return send(res, 404, { error: "Mensagem não encontrada" });
    truncateMessages(truncMatch[1], seq);
    return send(res, 200, { ok: true });
  }

  if (method === "GET" && p === "/api/runtime") return send(res, 200, await runtimeInfo());

  if (method === "POST" && p === "/api/pick-folder") return send(res, 200, await pickFolder());

  // Feedback local: polegar para cima/baixo nas respostas, guardado só neste computador.
  if (p === "/api/feedback") {
    if (method === "GET") return send(res, 200, getKv<Record<string, string>>("feedback", {}));
    if (method === "POST") {
      const body = await readBody(req);
      const map = getKv<Record<string, string>>("feedback", {});
      if (body.value === "up" || body.value === "down") map[String(body.messageId)] = body.value;
      else delete map[String(body.messageId)];
      setKv("feedback", map);
      return send(res, 200, map);
    }
  }

  if (method === "POST" && p === "/api/batch") {
    const body = await readBody(req);
    const prompts = (Array.isArray(body.prompts) ? body.prompts : []).map((x: unknown) => String(x).trim()).filter(Boolean).slice(0, 50);
    if (prompts.length === 0) return send(res, 400, { error: "Envie ao menos um pedido em prompts." });
    const mode = ["ask", "accept_edits", "plan", "bypass"].includes(body.mode) ? body.mode : "plan";
    return send(res, 202, startBatch(prompts, { providerId: body.providerId, model: body.model, mode, folder: body.folder || null }));
  }
  if (method === "GET" && p === "/api/batch") return send(res, 200, listBatches());
  const batchMatch = /^\/api\/batch\/([^/]+)$/.exec(p);
  if (batchMatch && method === "GET") {
    const b = getBatch(batchMatch[1]);
    return b ? send(res, 200, b) : send(res, 404, { error: "Lote não encontrado" });
  }

  // ---- Git pelo app ----
  if (p.startsWith("/api/git/") && !["/api/git/status", "/api/git/diff"].includes(p)) {
    const convId = (method === "GET" ? url.searchParams.get("conversationId") : null) ?? null;
    const body = method === "GET" ? {} : await readBody(req);
    const conv = convId ?? (body.conversationId ? String(body.conversationId) : null);
    const folder = (conv ? conversationFolder(conv) : null) ?? getSettings().workspace;
    if (method === "GET" && p === "/api/git/info") return send(res, 200, await gitInfo(folder));
    if (method === "GET" && p === "/api/git/log") return send(res, 200, await gitLog(folder));
    const reply = (r: { ok: boolean; out: string }) => send(res, r.ok ? 200 : 400, r.ok ? { ok: true, message: r.out } : { error: r.out });
    if (method === "POST" && p === "/api/git/init") return reply(await gitInit(folder));
    if (method === "POST" && p === "/api/git/branch") return reply(await gitCreateBranch(folder, String(body.name ?? "")));
    if (method === "POST" && p === "/api/git/switch") return reply(await gitSwitch(folder, String(body.name ?? "")));
    if (method === "POST" && p === "/api/git/commit") return reply(await gitCommit(folder, String(body.message ?? ""), Array.isArray(body.files) ? body.files.map(String) : undefined));
    if (method === "POST" && p === "/api/git/push") return reply(await gitPush(folder));
    if (method === "POST" && p === "/api/git/pr") return reply(await gitPr(folder, String(body.title ?? ""), String(body.body ?? "")));
    if (method === "POST" && p === "/api/git/suggest") {
      const settings = getSettings();
      const stored = settings.providers.find((x) => x.id === (body.providerId ?? settings.defaultProvider));
      const model = String(body.model || settings.defaultModel || "");
      if (!stored || !model) return send(res, 400, { error: "Escolha um provedor e um modelo." });
      const summary = await gitChangeSummary(folder, stored.kind === "native" ? 3000 : 12000);
      if (!summary.trim()) return send(res, 400, { error: "Não há alterações para descrever." });
      try {
        const r = await streamChat({
          provider: { ...stored, apiKey: revealSecret(stored.apiKey ?? "") },
          model,
          messages: [
            { role: "system", content: "Escreva a mensagem de um commit git para as alterações abaixo. Responda SÓ com a mensagem: uma primeira linha de até 72 caracteres, no imperativo, no idioma pt-BR; se necessário, uma linha em branco e até 3 linhas de detalhe. Sem aspas, sem crases, sem explicações." },
            { role: "user", content: summary },
          ],
          tools: [],
          signal: new AbortController().signal,
          onDelta: () => undefined,
          temperature: 0.3,
          maxTokens: 300,
        });
        return send(res, 200, { message: r.content.replace(/^```\w*\n?|```$/g, "").trim() });
      } catch (e) {
        return send(res, 502, { error: (e as Error).message });
      }
    }
  }
  if (method === "GET" && p === "/api/git/diff") {
    const conv = url.searchParams.get("conversationId");
    const folder = (conv ? conversationFolder(conv) : null) ?? getSettings().workspace;
    const file = url.searchParams.get("path") ?? "";
    if (!file) return send(res, 400, { error: "Informe o arquivo." });
    try {
      resolveInside(folder, file);
    } catch (err) {
      return send(res, 400, { error: (err as Error).message });
    }
    return send(res, 200, await gitDiff(folder, file));
  }

  if (method === "GET" && p === "/api/git/status") {
    const conv = url.searchParams.get("conversationId");
    const folder = (conv ? conversationFolder(conv) : null) ?? getSettings().workspace;
    return send(res, 200, { folder, ...(await gitStatus(folder)) });
  }

  if (method === "GET" && p === "/api/context") {
    let toolFlags: Record<string, boolean> | undefined;
    try {
      toolFlags = JSON.parse(url.searchParams.get("flags") ?? "null") ?? undefined;
    } catch {
      /* sem filtros */
    }
    return send(res, 200, await contextReport(url.searchParams.get("conversationId") ?? "", { providerId: url.searchParams.get("providerId") ?? undefined, toolFlags: toolFlags as any }));
  }

  if (method === "GET" && p === "/api/jobs") return send(res, 200, listJobs());
  if (method === "POST" && p === "/api/jobs") {
    const body = await readBody(req);
    const cwd = (body.conversationId ? conversationFolder(body.conversationId) : null) ?? getSettings().workspace;
    return send(res, 201, startJob(String(body.command ?? ""), cwd));
  }
  const jobStop = /^\/api\/jobs\/([^/]+)\/stop$/.exec(p);
  if (jobStop && method === "POST") return send(res, 200, { ok: stopJob(jobStop[1]) });

  // Servidores MCP: estado das conexões + configuração do projeto (cabeçalhos e variáveis aparecem mascarados).
  if (method === "GET" && p === "/api/mcp") {
    const ws = getSettings().workspace;
    await ensureServers(ws);
    return send(res, 200, mcpStatus());
  }
  if (method === "GET" && p === "/api/mcp/config") return send(res, 200, mcpConfigForUi(getSettings().workspace, MASK));
  if (method === "POST" && p === "/api/mcp/reload") {
    await reloadServers(getSettings().workspace);
    return send(res, 200, mcpStatus());
  }
  const mcpMatch = /^\/api\/mcp\/([^/]+)$/.exec(p);
  if (mcpMatch && mcpMatch[1] !== "config" && mcpMatch[1] !== "reload") {
    const name = decodeURIComponent(mcpMatch[1]);
    const ws = getSettings().workspace;
    if (method === "PUT") {
      try {
        const body = (await readBody(req)) as ServerConfig;
        saveProjectServer(ws, name, mergeMasked(readProjectConfig(ws)[name], body, MASK));
        await reloadServers(ws);
        return send(res, 200, mcpStatus());
      } catch (e) {
        return send(res, 400, { error: (e as Error).message });
      }
    }
    if (method === "DELETE") {
      if (!deleteProjectServer(ws, name)) return send(res, 404, { error: "Servidor não encontrado no projeto." });
      await reloadServers(ws);
      return send(res, 200, mcpStatus());
    }
  }

  // Arquivos da pasta de trabalho da conversa (ou a pasta padrão): listar, ler, gravar e achar definições.
  // Extrai o texto de um PDF, DOCX ou XLSX enviado (em base64) para virar anexo da mensagem.
  if (method === "POST" && p === "/api/extract") {
    const body = await readBody(req);
    try {
      const name = String(body.name ?? "");
      if (!isDocument(name)) return send(res, 400, { error: "Só PDF, DOCX e XLSX." });
      return send(res, 200, { text: await extractDocument(name, Buffer.from(String(body.data ?? ""), "base64")) });
    } catch (err) {
      return send(res, 400, { error: (err as Error).message });
    }
  }
  if (method === "GET" && p === "/api/mention-search") {
    const conv = url.searchParams.get("conversationId");
    const ws = (conv ? conversationFolder(conv) : null) ?? getSettings().workspace;
    return send(res, 200, findFiles(ws, url.searchParams.get("q") ?? ""));
  }
  if (p === "/api/file" || p === "/api/files" || p === "/api/symbols") {
    const body = method === "PUT" ? await readBody(req) : {};
    const convId = url.searchParams.get("conversationId") ?? (body.conversationId ? String(body.conversationId) : null);
    const ws = (convId ? conversationFolder(convId) : null) ?? getSettings().workspace;
    try {
      if (method === "GET" && p === "/api/file") {
        const rel = url.searchParams.get("path") ?? "";
        const file = resolveInside(ws, rel);
        const stat = fsSync.statSync(file);
        if (stat.isDirectory() || stat.size > 1_000_000) return send(res, 400, { error: "Arquivo grande demais (limite de 1 MB) ou é uma pasta." });
        const buf = fsSync.readFileSync(file);
        if (buf.subarray(0, 4000).includes(0)) return send(res, 400, { error: "Este arquivo é binário e não pode ser aberto como texto." });
        return send(res, 200, { path: rel, content: buf.toString("utf8"), mtime: stat.mtimeMs });
      }
      if (method === "PUT" && p === "/api/file") {
        const rel = String(body.path ?? "");
        const file = resolveInside(ws, rel);
        if (typeof body.content !== "string") return send(res, 400, { error: "Conteúdo ausente." });
        if (body.expectedMtime && fsSync.existsSync(file) && Math.abs(fsSync.statSync(file).mtimeMs - Number(body.expectedMtime)) > 1) {
          return send(res, 409, { error: "O arquivo mudou no disco depois de aberto (talvez o agente o tenha editado). Recarregue antes de salvar." });
        }
        fsSync.mkdirSync(path.dirname(file), { recursive: true });
        fsSync.writeFileSync(file, body.content, "utf8");
        return send(res, 200, { ok: true, mtime: fsSync.statSync(file).mtimeMs });
      }
      if (method === "GET" && p === "/api/files") {
        const dir = resolveInside(ws, url.searchParams.get("path") ?? "");
        const entries = fs.readdirSync(dir, { withFileTypes: true })
          .filter((e) => !e.name.startsWith(".") && e.name !== "node_modules")
          .map((e) => ({ name: e.name, dir: e.isDirectory(), path: path.relative(ws, path.join(dir, e.name)) }))
          .sort((a, b) => Number(b.dir) - Number(a.dir) || a.name.localeCompare(b.name));
        return send(res, 200, { workspace: ws, entries });
      }
      if (method === "GET" && p === "/api/symbols") {
        return send(res, 200, findDefinitions(ws, url.searchParams.get("name") ?? "", url.searchParams.get("from") ?? undefined));
      }
    } catch (err) {
      return send(res, 400, { error: (err as Error).message });
    }
  }
  if (p === "/api/memory") {
    const ws = getSettings().workspace;
    const file = memoryPath(ws);
    if (method === "GET") return send(res, 200, { content: memoryText(ws) });
    if (method === "PUT") {
      const body = await readBody(req);
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(file, String(body.content ?? "").slice(0, 20000), "utf8");
      return send(res, 200, { ok: true });
    }
  }

  if (method === "GET" && p === "/api/checkpoints") return send(res, 200, listCheckpoints());

  // Edições do agente nesta conversa, com os trechos alterados, para revisar, aceitar ou reverter.
  if (method === "GET" && p === "/api/edits") {
    const conv = url.searchParams.get("conversationId") ?? "";
    const fallback = getSettings().workspace;
    const list = listConversationCheckpoints(conv).map((cp) => {
      const abs = resolveInside(cp.base ?? fallback, cp.relPath);
      const current = fs.existsSync(abs) ? fs.readFileSync(abs, "utf8") : null;
      const reviewable = cp.after !== null;
      const hunks = reviewable && (cp.previous ?? "").length + (cp.after ?? "").length < 400_000 ? toHunks(lineDiff(cp.previous ?? "", cp.after ?? "")) : [];
      const added = hunks.reduce((n, h) => n + h.lines.filter((l) => l.startsWith("+")).length, 0);
      const removed = hunks.reduce((n, h) => n + h.lines.filter((l) => l.startsWith("-")).length, 0);
      return {
        id: cp.id,
        relPath: cp.relPath,
        toolCallId: cp.toolCallId,
        status: cp.status,
        existed: cp.existed,
        createdAt: cp.createdAt,
        reviewable,
        stale: reviewable && current !== cp.after,
        added,
        removed,
        hunks,
      };
    });
    return send(res, 200, list);
  }

  const editMatch = /^\/api\/edits\/([^/]+)\/(revert|accept)$/.exec(p);
  if (editMatch && method === "POST") {
    const cp = getCheckpoint(editMatch[1]);
    if (!cp) return send(res, 404, { error: "Edição não encontrada." });
    if (editMatch[2] === "accept") {
      setCheckpointStatus(cp.id, "accepted");
      return send(res, 200, { ok: true, message: `Alteração mantida: ${cp.relPath}` });
    }
    if (cp.after === null) return send(res, 409, { error: "Esta edição é anterior à revisão por trecho. Use Desfazer." });
    const abs = resolveInside(cp.base ?? getSettings().workspace, cp.relPath);
    const current = fs.existsSync(abs) ? fs.readFileSync(abs, "utf8") : null;
    if (current !== cp.after) return send(res, 409, { error: `${cp.relPath} mudou depois desta edição. Reverta as edições mais novas primeiro.` });
    const body = await readBody(req);
    const chosen: number[] | undefined = Array.isArray(body.hunks) ? body.hunks.map(Number) : undefined;
    const total = toHunks(lineDiff(cp.previous ?? "", cp.after)).length;
    if (!chosen || chosen.length >= total) {
      if (cp.existed) fs.writeFileSync(abs, cp.previous ?? "", "utf8");
      else if (fs.existsSync(abs)) fs.unlinkSync(abs);
      setCheckpointStatus(cp.id, "reverted");
      return send(res, 200, { ok: true, message: `Revertido: ${cp.relPath}${cp.existed ? "" : " (arquivo removido)"}` });
    }
    const next = revertHunks(cp.previous ?? "", cp.after, chosen);
    fs.writeFileSync(abs, next, "utf8");
    // O "depois" passa a ser o texto parcial; o "antes" continua o original, então dá para reverter o resto depois.
    setCheckpointStatus(cp.id, "partial", next);
    return send(res, 200, { ok: true, message: `${chosen.length} trecho(s) revertido(s) em ${cp.relPath}` });
  }

  if (method === "POST" && p === "/api/checkpoints/undo") {
    const cp = popCheckpoint();
    if (!cp) return send(res, 404, { ok: false, message: "Nada para desfazer." });
    const settings = getSettings();
    const abs = resolveInside(cp.base ?? settings.workspace, cp.relPath);
    if (cp.existed) fs.writeFileSync(abs, cp.previous ?? "", "utf8");
    else if (fs.existsSync(abs)) fs.unlinkSync(abs);
    return send(res, 200, { ok: true, message: `Desfeito: ${cp.relPath}${cp.existed ? "" : " (arquivo removido)"}` });
  }

  // ---- Terminal interativo (sessão que fica aberta) ----
  if (method === "POST" && p === "/api/term/start") {
    const body = await readBody(req);
    const conv = body.conversationId ? String(body.conversationId) : null;
    const cwd = (conv ? conversationFolder(conv) : null) ?? getSettings().workspace;
    if (!fsSync.existsSync(cwd)) return send(res, 400, { error: `Pasta não existe: ${cwd}` });
    try {
      return send(res, 200, { ...(await startTerminal(cwd, Number(body.cols) || 100, Number(body.rows) || 28)), cwd });
    } catch (e) {
      return send(res, 429, { error: (e as Error).message });
    }
  }
  if (method === "GET" && p === "/api/term") return send(res, 200, listTerminals());
  const termMatch = /^\/api\/term\/([^/]+)\/(output|input|kill|resize)$/.exec(p);
  if (termMatch) {
    const [, id, action] = termMatch;
    if (action === "output" && method === "GET") {
      const r = readTerminal(id, Number(url.searchParams.get("since") ?? 0));
      return r ? send(res, 200, r) : send(res, 404, { error: "Terminal não encontrado." });
    }
    if (action === "input" && method === "POST") {
      const body = await readBody(req);
      return writeTerminal(id, String(body.text ?? "")) ? send(res, 200, { ok: true }) : send(res, 409, { error: "O terminal já foi encerrado." });
    }
    if (action === "resize" && method === "POST") {
      const body = await readBody(req);
      return send(res, 200, { ok: resizeTerminal(id, Number(body.cols), Number(body.rows)) });
    }
    if (action === "kill" && method === "POST") return send(res, 200, { ok: killTerminal(id) });
  }
  if (method === "POST" && p === "/api/terminal") {
    const body = await readBody(req);
    const settings = getSettings();
    const result = await runCommand(String(body.command ?? ""), settings.workspace, 120_000);
    return send(res, 200, result);
  }

  return send(res, 404, { error: "Rota não encontrada" });
}

function serveStatic(req: http.IncomingMessage, res: http.ServerResponse, url: URL): void {
  if (!fs.existsSync(DIST)) {
    res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
    res.end("<h1>Zenith Code 1.0</h1><p>A interface ainda não foi compilada. Rode <code>npm run build</code> ou use <code>npm run dev</code>.</p>");
    return;
  }
  const rel = url.pathname === "/" ? "index.html" : decodeURIComponent(url.pathname.slice(1));
  let file = path.join(DIST, rel);
  if (!file.startsWith(DIST) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) file = path.join(DIST, "index.html");
  res.writeHead(200, { "content-type": MIME[path.extname(file)] ?? "application/octet-stream" });
  fs.createReadStream(file).pipe(res);
  void req;
}

// No app de desktop, o Electron passa uma senha por sessão (ZENITH_TOKEN) e a envia em todo pedido
// da janela. Outros programas do computador não conseguem usar o servidor sem ela.
const TOKEN = process.env.ZENITH_TOKEN ?? "";

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url ?? "/", `http://${HOST}:${PORT}`);
  // Só aceita pedidos endereçados a este computador (evita ataques de DNS rebinding).
  const host = (req.headers.host ?? "").replace(/:\d+$/, "");
  if (host !== "127.0.0.1" && host !== "localhost") {
    res.writeHead(403).end("Host não permitido");
    return;
  }
  if (TOKEN && req.headers["x-zenith-token"] !== TOKEN) {
    res.writeHead(403).end("Acesso negado");
    return;
  }
  try {
    if (url.pathname.startsWith("/api/")) await handleApi(req, res, url);
    else serveStatic(req, res, url);
  } catch (err) {
    if (!res.headersSent) send(res, 500, { error: (err as Error).message });
    else res.end();
  }
});

server.listen(PORT, HOST, () => {
  startScheduler();
  const address = server.address();
  const port = typeof address === "object" && address ? address.port : PORT;
  console.log(`Zenith Code 1.0 em http://${HOST}:${port}`);
  // Rodando dentro do app de desktop (utilityProcess do Electron): avisa a janela que está pronto.
  const parentPort = (process as unknown as { parentPort?: { postMessage: (m: unknown) => void } }).parentPort;
  parentPort?.postMessage({ type: "ready", port });
  // O app de desktop avisa antes de fechar: encerra os terminais abertos (e o que rodava neles) junto.
  (parentPort as unknown as { on?: (e: string, cb: (m: { data?: { type?: string } }) => void) => void } | undefined)?.on?.("message", (m) => {
    if (m?.data?.type === "shutdown") {
      killAllTerminals();
      setTimeout(() => process.exit(0), 300);
    }
  });
});

server.on("error", (err) => {
  console.error(`Falha ao iniciar o servidor: ${err.message}`);
  process.exit(1);
});

process.on("exit", killAllTerminals);
