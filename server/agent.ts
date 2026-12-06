// Loop do agente: envia o histórico ao modelo, executa ferramentas com permissão e repete até a resposta final.
import { randomUUID } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import type { ChatMessage, Mode, ProviderConfig, Settings, StreamEvent, ToolSpec } from "./types.ts";
import { expandMentions } from "./mentions.ts";
import { loadAgents, agentTools, agentCanWrite, type AgentDef } from "./subagents.ts";
import { addCheckpoint, appendMessage, conversationFolder, getConversation, conversationProjectId, getKv, getProject, getSettings, listMessages, listProjectFiles, saveSettings, setKv } from "./store.ts";
import { streamChat } from "./providers.ts";
import { APP_ROOT } from "./paths.ts";
import { deepResearch, sourcesMarkdown } from "./research.ts";

import { TOOLS, executeTool, describeAction, permissionKey, resolveInside, type Risk } from "./tools.ts";
import { requestPermission, type Decision } from "./permissions.ts";
import { loadSkills, skillsIndex, relevantSkills, leanShown, type Skill } from "./skills.ts";
import { buildAutoContext } from "./autocontext.ts";
import { runHooks } from "./hooks.ts";
import { callMcpTool, ensureServers, mcpTools, mcpInstructions } from "./mcp.ts";
import { contextBreakdown, type ContextParts, type ContextBreakdown } from "./workspace.ts";
import { doctorReport } from "./doctor.ts";
import { proactiveConfig, wantsWork, assessReply, verifyWrites, rejectionMessage, reviewMessage, PROACTIVE_SYSTEM, CONFIRMED_MARK, DIRECT_MARK } from "./proactive.ts";
import { activeContextSize, countTokens, nativeNeedsLoad, setNativeLoadListener, stripThinking } from "./native.ts";
import { ensureFlux, FLUX_PROVIDER_ID, promptProgress } from "./flux.ts";
import { revealSecret } from "./secrets.ts";

const MAX_STEPS = 15;
/** Skills já carregadas em cada pedido em andamento (por turno). */
const loadedSkills = new WeakMap<object, Set<string>>();
const HISTORY_LIMIT = 80;

const LOAD_SKILL_TOOL: ToolSpec = {
  name: "load_skill",
  description: "Load the full instructions of an installed skill by name.",
  parameters: { type: "object", properties: { name: { type: "string" } }, required: ["name"] },
};

function delegateTool(agents: AgentDef[]): ToolSpec {
  return {
    name: "delegate_task",
    description: `Delegate a task to a subagent with its own fresh context. By default it is read-only (list/read files, search, web). Use it to explore large parts of a project without filling your own context. Call it several times in the same turn to run subagents in parallel. Returns the subagent's summary. Available agents: ${agents.map((a) => `${a.name} (${a.description})`).join("; ") || "none"}.`,
    parameters: {
      type: "object",
      properties: {
        task: { type: "string", description: "Complete, self-contained instructions for the subagent." },
        agent: { type: "string", description: "Optional name of a defined agent; omit for the generic read-only subagent." },
      },
      required: ["task"],
    },
  };
}

const TASKS_TOOL: ToolSpec = {
  name: "update_tasks",
  description: "Keep a visible task list for the user on multi-step work. Send the WHOLE list each time (it replaces the previous one). Keep one item in_progress at a time; mark items completed as you finish them.",
  parameters: {
    type: "object",
    properties: {
      tasks: {
        type: "array",
        items: { type: "object", properties: { content: { type: "string" }, status: { type: "string", enum: ["pending", "in_progress", "completed"] } }, required: ["content", "status"] },
      },
    },
    required: ["tasks"],
  },
};

const REMEMBER_TOOL: ToolSpec = {
  name: "remember",
  description: "Save one short, durable fact or preference about the user or project to persistent memory (shown in every future conversation). Use only when the user asks you to remember something or states a lasting preference. Never save secrets.",
  parameters: { type: "object", properties: { fact: { type: "string", description: "One short sentence." } }, required: ["fact"] },
};

const SUBAGENT_STEPS = 8;

export interface ToolFlags {

  web: boolean;
  mcp: boolean;
  skills: boolean;
  exec: boolean;
}

export interface TurnParams {
  conversationId: string;
  text: string;
  providerId?: string;
  model?: string;
  mode?: Mode;
  toolFlags?: ToolFlags;
  signal: AbortSignal;
  emit: (event: StreamEvent) => void;
  /** Preenchido durante o turno: roda um subagente de leitura e devolve o resumo. */
  delegate?: (task: string, agent?: string) => Promise<string>;
}

const ALL_FLAGS: ToolFlags = { web: true, mcp: true, skills: true, exec: true };

/** Ferramentas desligadas nesta conversa não aparecem para o modelo e não podem ser chamadas. */
function flagFor(name: string): keyof ToolFlags | null {
  if (name === "web_search" || name === "web_fetch") return "web";
  if (name === "run_command") return "exec";
  if (name.startsWith("mcp__")) return "mcp";
  if (name === "load_skill") return "skills";
  return null;
}

/** Ferramentas que o modelo recebe: internas e MCP, já filtradas pelos interruptores da conversa. */
export function availableTools(flags: ToolFlags, agents: AgentDef[]): { builtin: ToolSpec[]; mcp: ToolSpec[] } {
  const on = (t: ToolSpec) => {
    const f = flagFor(t.name);
    return !f || flags[f];
  };
  return {
    builtin: [...TOOLS.map(({ risk: _r, ...spec }) => spec), LOAD_SKILL_TOOL, delegateTool(agents), TASKS_TOOL, REMEMBER_TOOL].filter(on),
    mcp: mcpTools().filter(on),
  };
}

/** Janela de contexto do provedor: a do servidor local, ou a configurada para a nuvem. */
export const contextLimitFor = (settings: Settings, provider?: ProviderConfig) => (provider?.kind === "native" ? activeContextSize() : Math.max(4096, settings.contextWindow || 128000));

/** Tudo o que ocupa a janela de contexto desta conversa, separado por categoria (mesma montagem do turno). */
export async function contextParts(conversationId: string, settings: Settings, mode: Mode, skills: Skill[], flags: ToolFlags, agents: AgentDef[], query: string, lean = false): Promise<ContextParts> {
  const sys = systemParts(settings, mode, skills, getConversation(conversationId)?.style, lean);
  const compact = getKv<{ count: number; summary: string } | null>(`compact:${conversationId}`, null);
  const history = toChat(listMessages(conversationId)).slice(compact ? compact.count : 0).slice(-HISTORY_LIMIT);
  const { builtin, mcp } = availableTools(flags, agents);
  const proj = projectContext(conversationId, query);
  return {
    instructions: sys.instructions,
    builtinTools: JSON.stringify(builtin),
    mcpTools: mcp.length ? JSON.stringify(mcp) : "",
    serverInstructions: flags.mcp ? mcpInstructions() : "",
    skills: flags.skills ? sys.skills : "",
    memory: [sys.memory, proj].filter(Boolean).join("\n\n"),
    summary: compact?.summary ?? "",
    messages: history.filter((m) => m.role === "user" || m.role === "assistant").map((m) => m.content + (m.toolCalls?.length ? JSON.stringify(m.toolCalls) : "")),
    toolResults: history.filter((m) => m.role === "tool").map((m) => m.content),
  };
}

/** Uso do contexto de uma conversa, por categoria, para a barra da interface e para decidir a compactação. */
export async function contextReport(conversationId: string, opts: { providerId?: string; mode?: Mode; toolFlags?: Partial<ToolFlags> } = {}): Promise<ContextBreakdown & { provider: string; autoCompact: boolean }> {
  const settings = getSettings();
  const folder = conversationId ? conversationFolder(conversationId) : null;
  if (folder && fs.existsSync(folder)) settings.workspace = folder;
  const provider = settings.providers.find((x) => x.id === (opts.providerId ?? settings.defaultProvider));
  const disabledSkills = getKv<string[]>("disabledSkills", []);
  const skills = loadSkills(settings.workspace).filter((s) => !disabledSkills.includes(s.name));
  // Não conecta servidores MCP aqui (isso inicia processos): conta só os que já estão conectados por um turno anterior.
  const rows = conversationId ? listMessages(conversationId) : [];
  const lastUser = [...rows].reverse().find((m) => m.role === "user")?.content ?? "";
  const parts = await contextParts(conversationId, settings, opts.mode ?? settings.mode, skills, { ...ALL_FLAGS, ...(opts.toolFlags ?? {}) }, loadAgents(settings.workspace), lastUser, leanPromptFor(provider));
  const useExact = provider?.kind === "native";
  const report = contextBreakdown(parts, useExact ? countTokens : undefined, contextLimitFor(settings, provider));
  return { ...report, provider: provider?.name ?? "", autoCompact: settings.autoCompact !== false };
}

export async function runTurn(p: TurnParams): Promise<void> {
  const settings = getSettings();
  // Pasta da conversa (ou do projeto) vira a pasta de trabalho deste turno.
  const folder = conversationFolder(p.conversationId);
  if (folder && fs.existsSync(folder)) settings.workspace = folder;
  const mode: Mode = p.mode ?? settings.mode;
  const disabledSkills = getKv<string[]>("disabledSkills", []);
  const skills = loadSkills(settings.workspace).filter((s) => !disabledSkills.includes(s.name));

  const storedProvider = settings.providers.find((x) => x.id === (p.providerId ?? settings.defaultProvider));
  const provider = storedProvider ? { ...storedProvider, apiKey: revealSecret(storedProvider.apiKey ?? "") } : undefined;
  const model = p.model || settings.defaultModel;
  try {
    if (!provider || !provider.enabled) throw new Error("Provedor não configurado ou desativado. Abra Configurações.");
    if (!model) throw new Error("Escolha um modelo antes de enviar a mensagem.");

    // Comando de skill: "/nome-da-skill texto" injeta as instruções da skill neste turno.
    const { text: userText, skillContext } = applySkillCommand(p.text, skills);
    if (userText.trim() === "/skills") {
      appendMessage(p.conversationId, { role: "user", content: p.text });
      const reply = skills.length ? skills.map((s) => `- **${s.name}** — ${s.description}`).join("\n") : "Nenhuma skill encontrada em `.zenith/skills/` da pasta de trabalho.";
      appendMessage(p.conversationId, { role: "assistant", content: reply });
      p.emit({ type: "delta", text: reply });
      p.emit({ type: "done" });
      return;
    }

    // /doctor: diagnóstico do ambiente (programas, pastas, modelos, terminal, MCP).
    if (userText.trim() === "/doctor") {
      appendMessage(p.conversationId, { role: "user", content: p.text });
      const reply = await doctorReport(settings);
      appendMessage(p.conversationId, { role: "assistant", content: reply });
      p.emit({ type: "delta", text: reply });
      p.emit({ type: "done" });
      return;
    }

    // /proativo e /direto: ligam ou desligam o modo proativo só nesta conversa (vence o interruptor das configurações).
    if (userText.trim() === "/proativo" || userText.trim() === "/direto") {
      appendMessage(p.conversationId, { role: "user", content: p.text });
      const on = userText.trim() === "/proativo";
      setKv(`proactive:${p.conversationId}`, on ? "on" : "off");
      const reply = on
        ? "Modo proativo **ligado** nesta conversa: em pedidos de trabalho, o agente continua até o resultado passar na conferência (ou o orçamento de rodadas acabar)."
        : "Modo proativo **desligado** nesta conversa: o agente responde direto, como antes. Use `/proativo` para ligar de novo.";
      appendMessage(p.conversationId, { role: "assistant", content: reply });
      p.emit({ type: "delta", text: reply });
      p.emit({ type: "done" });
      return;
    }

    // /agents: lista os subagentes disponíveis (definidos em .zenith/agents/*.md e os que vêm com o app).
    if (userText.trim() === "/agents") {
      appendMessage(p.conversationId, { role: "user", content: p.text });
      const reply = loadAgents(settings.workspace).map((a) => `- **${a.name}** (${a.origin}${agentCanWrite(a) ? ", pode editar" : ", só lê"}) — ${a.description}`).join("\n") + "\n\nPeça ao Zenith para usar um deles (ex.: \"peça ao revisor para olhar src/\") ou crie o seu na tela Agentes.";
      appendMessage(p.conversationId, { role: "assistant", content: reply });
      p.emit({ type: "delta", text: reply });
      p.emit({ type: "done" });
      return;
    }

    // Comandos de consulta: /memory mostra a memória do usuário; /permissions mostra o modo e as regras "sempre permitir".
    if (userText.trim() === "/memory" || userText.trim() === "/permissions") {
      appendMessage(p.conversationId, { role: "user", content: p.text });
      const reply = userText.trim() === "/memory"
        ? (memoryText(settings.workspace) ? `Memória do usuário:\n\n${memoryText(settings.workspace)}` : "A memória do usuário está vazia. Edite em Configurações > Memória.")
        : `Modo atual: **${mode}**.\n\nRegras "sempre permitir":\n${settings.alwaysAllow.length ? settings.alwaysAllow.map((a) => `- \`${a}\``).join("\n") : "- nenhuma"}`;
      appendMessage(p.conversationId, { role: "assistant", content: reply });
      p.emit({ type: "delta", text: reply });
      p.emit({ type: "done" });
      return;
    }

    // Comando /pesquisa <tema>: pesquisa profunda com várias buscas, leitura das páginas e relatório com citações.
    const research = /^\/pesquisa(?:-profunda)?\s+([\s\S]+)$/.exec(userText.trim());
    if (research || /^\/pesquisa(?:-profunda)?$/.test(userText.trim())) {
      appendMessage(p.conversationId, { role: "user", content: p.text });
      const finish = (reply: string) => {
        appendMessage(p.conversationId, { role: "assistant", content: reply });
        p.emit({ type: "delta", text: reply });
        p.emit({ type: "done" });
      };
      if (!research) return finish("Use assim: `/pesquisa <tema>`. O Zenith faz várias buscas na web, lê as páginas e escreve um relatório com citações numeradas e a lista de fontes.");
      if (p.toolFlags && p.toolFlags.web === false) return finish("A pesquisa na web está desligada nesta conversa. Ligue em Ferramentas (ícone abaixo da caixa de texto).");
      const ask = async (sys: string, user: string, onDelta?: (t: string) => void): Promise<string> => {
        const r = await streamChat({ provider, model, messages: [{ role: "system", content: sys }, { role: "user", content: user }], tools: [], signal: p.signal, onDelta: onDelta ?? (() => undefined), temperature: Math.min(settings.temperature, 0.5), topP: settings.topP, maxTokens: Math.max(settings.maxTokens, 2048) });
        return r.content;
      };
      const out = await deepResearch({ topic: research[1].trim(), settings, compact: provider.kind === "native", signal: p.signal, emit: p.emit, ask });
      const tail = sourcesMarkdown(out.sources);
      if (tail) p.emit({ type: "delta", text: tail });
      // Guarda as buscas e leituras como chamadas de ferramenta (aparecem recolhidas) e depois o relatório.
      if (out.steps.length) {
        appendMessage(p.conversationId, { role: "assistant", content: "", toolCalls: out.steps.map((s) => s.call) });
        for (const s of out.steps) appendMessage(p.conversationId, { role: "tool", content: s.output, toolCallId: s.call.id, toolName: s.call.name });
      }
      appendMessage(p.conversationId, { role: "assistant", content: out.report + tail });
      p.emit({ type: "done" });
      return;
    }
    // Comando /compact: resume a conversa antiga e guarda o resumo para os próximos turnos.
    if (userText.trim() === "/compact") {
      appendMessage(p.conversationId, { role: "user", content: p.text });
      const reply = await compactConversation(p.conversationId, provider, model, p.signal, (t) => p.emit({ type: "delta", text: t }));
      appendMessage(p.conversationId, { role: "assistant", content: reply });
      p.emit({ type: "delta", text: `\n\n${reply}` });
      p.emit({ type: "done" });
      return;
    }

    const firstTurn = listMessages(p.conversationId).length === 0;
    if (firstTurn) await runHooks("SessionStart", "", {}, settings.workspace);
    // Comando /init: pede ao agente que crie o arquivo de instruções do projeto.
    const effectiveText = userText.trim() === "/init"
      ? "Analise a pasta de trabalho (estrutura, README, scripts) e crie o arquivo ZENITH.md com: o que é o projeto, como rodar, como testar e convenções. Use list_dir e read_file antes de escrever."
      : p.text;

    appendMessage(p.conversationId, { role: "user", content: p.text });
    await ensureServers(settings.workspace);
    const agents = loadAgents(settings.workspace);
    const flags = { ...ALL_FLAGS, ...(p.toolFlags ?? {}) };
    // Compactação automática: se o contexto entrou na reserva do fim da janela, resume o começo da conversa antes de responder.
    if (settings.autoCompact !== false) {
      const before = contextBreakdown(await contextParts(p.conversationId, settings, mode, skills, flags, agents, p.text, leanPromptFor(provider)), provider.kind === "native" ? countTokens : undefined, contextLimitFor(settings, provider));
      if (before.used >= before.compactAt) {
        p.emit({ type: "status", text: "Contexto quase cheio: compactando a conversa" });
        const note = await compactConversation(p.conversationId, provider, model, p.signal, () => undefined);
        p.emit({ type: "delta", text: `> ${note.startsWith("Contexto compactado") ? "Compactei o começo da conversa automaticamente para liberar contexto." : note}\n\n` });
      }
    }
    const compact = getKv<{ count: number; summary: string } | null>(`compact:${p.conversationId}`, null);
    const all = toChat(listMessages(p.conversationId));
    const history = all.slice(compact ? compact.count : 0).slice(-HISTORY_LIMIT).map((m) => (leanPromptFor(provider) && m.role === "tool" ? { ...m, content: capOutput(m.content) } : m));
    const system = systemPrompt(settings, mode, skills, getConversation(p.conversationId)?.style, leanPromptFor(provider));
    const messages: ChatMessage[] = [{ role: "system", content: system }, ...history];
    if (compact) messages.splice(1, 0, { role: "system", content: `Resumo da conversa anterior:\n${compact.summary}` });
    if (effectiveText !== p.text) messages[messages.length - 1] = { role: "user", content: effectiveText };
    const projectCtx = projectContext(p.conversationId, p.text);
    if (projectCtx) messages.splice(1, 0, { role: "system", content: projectCtx });
    if (skillContext) messages.push({ role: "system", content: `Skill acionada pelo usuário:\n${skillContext}` });
    const mentions = await expandMentions(p.text, settings.workspace);
    if (mentions.context) messages.push({ role: "system", content: mentions.context });
    // Modelos locais pequenos inventam arquivos em vez de chamar ferramentas: o app mostra a pasta e lê os arquivos citados antes do turno.
    if (leanPromptFor(provider) && !mentions.context) {
      const auto = buildAutoContext(effectiveText, settings.workspace);
      if (auto.text) {
        messages.push({ role: "system", content: auto.text });
        if (auto.files.length) p.emit({ type: "status", text: `Li automaticamente: ${auto.files.join(", ")}` });
      }
    }
    // O índice enxuto de skills mostra só as primeiras; as mais relevantes ao pedido entram aqui (depois do histórico, para não invalidar o cache do prompt).
    if (leanPromptFor(provider) && flags.skills) {
      const extra = relevantSkills(skills, effectiveText, leanShown(skills, LEAN_SKILLS.maxItems));
      if (extra.length) messages.push({ role: "system", content: `Skills que combinam com este pedido (use load_skill com o nome):\n${extra.map((s) => `- ${s.name}: ${s.description.slice(0, LEAN_SKILLS.maxDesc)}`).join("\n")}` });
    }
    for (const s of mentions.skipped) p.emit({ type: "delta", text: `> Não li @${s.path}: ${s.reason}.\n\n` });
    const avail = availableTools(flags, agents);
    const lean = leanPromptFor(provider);
    // Modelo local pequeno se perde com ferramentas demais (web, planilhas, subagentes): só entram as que o pedido sugere.
    const tools: ToolSpec[] = lean ? leanToolSet([...avail.builtin, ...avail.mcp], effectiveText) : [...avail.builtin, ...avail.mcp];
    // Instruções que os servidores MCP pedem para o modelo seguir.
    const mcpNotes = flags.mcp ? mcpInstructions() : "";
    if (mcpNotes) messages.splice(1, 0, { role: "system", content: `Instruções dos servidores MCP:\n${mcpNotes}` });

    // Modo proativo: só em pedidos de trabalho (criar, corrigir, analisar...); perguntas e conversa respondem direto.
    const pro = proactiveConfig(settings, getKv<"on" | "off" | null>(`proactive:${p.conversationId}`, null));
    const proActive = pro.enabled && wantsWork(effectiveText);
    if (proActive) messages.splice(1, 0, { role: "system", content: PROACTIVE_SYSTEM });
    let proRounds = 0;
    let proReviews = 0;
    let toolsUsed = 0;
    let commandsRun = 0;
    let lastCommandFailed = false;
    let shrunk = false;
    const written = new Set<string>();
    const maxSteps = MAX_STEPS + (proActive ? pro.rounds * 4 : 0);

    const useThinking = !!settings.reasoning && provider?.kind === "native";
    p.delegate = (task, agent) => runSubagent(task, agents.find((a) => a.name === agent), mode, provider, model, settings, skills, flags, p);
    for (let step = 0; step < maxSteps; step++) {
      if (p.signal.aborted) break;
      // Modelo fora da memória: carrega agora e mostra a % (Flux: sobe o motor na primeira mensagem; modelo local: progresso do próprio motor).
      if (provider.id === FLUX_PROVIDER_ID) {
        const r = await ensureFlux((s) => { if (s.status === "loading") p.emit({ type: "phase", phase: "loading", percent: s.percent, detail: s.stage, estimated: true }); });
        provider.baseUrl = `http://127.0.0.1:${r.port}/v1`;
      }
      const nativeLoading = provider.kind === "native" && nativeNeedsLoad(model);
      if (nativeLoading) {
        p.emit({ type: "phase", phase: "loading", percent: 0, detail: "lendo o modelo" });
        setNativeLoadListener((f) => p.emit(f >= 1 ? { type: "phase", phase: "reading" } : { type: "phase", phase: "loading", percent: Math.round(f * 100), detail: "lendo o modelo" }));
      } else {
        p.emit({ type: "phase", phase: "reading" });
      }
      let seenThinking = false;
      let seenText = false;
      let result;
      // Flux: enquanto lê o prompt, mostra quanto já foi lido (o servidor informa; para quando o primeiro token chega).
      let readTimer: ReturnType<typeof setInterval> | null = null;
      const stopReadTimer = () => { if (readTimer) { clearInterval(readTimer); readTimer = null; } };
      if (provider.id === FLUX_PROVIDER_ID) {
        let last = -1;
        readTimer = setInterval(() => {
          void promptProgress().then((pr) => {
            if (!pr || !readTimer) return;
            const pct = Math.floor((pr.done / pr.total) * 100);
            if (pct !== last) { last = pct; p.emit({ type: "phase", phase: "reading", percent: pct, detail: `${pr.done} de ${pr.total} tokens` }); }
          });
        }, 700);
      }
      let overflow = false;
      try {
        result = await streamChat({
          provider,
          model,
          messages,
          tools,
          signal: p.signal,
          onDelta: (text) => {
            stopReadTimer();
            if (!seenText) { seenText = true; p.emit({ type: "phase", phase: "writing" }); }
            p.emit({ type: "delta", text });
          },
          onThinking: (text) => {
            stopReadTimer();
            if (!seenThinking && !seenText) { seenThinking = true; p.emit({ type: "phase", phase: "thinking" }); }
            p.emit({ type: "thinking", text });
          },
          thinking: useThinking,
          temperature: settings.temperature,
          topP: settings.topP,
          // O raciocínio gasta tokens antes da resposta: dá mais espaço quando está ligado.
          maxTokens: useThinking ? Math.max(settings.maxTokens, 4096) : settings.maxTokens,
        });
      } catch (err) {
        // Janela de contexto cheia no meio do trabalho (comum em modelo local com 8k): encurta resultados antigos de ferramenta e tenta de novo, uma vez.
        if (isContextOverflow(err) && !shrunk) overflow = true;
        else throw err;
      } finally {
        stopReadTimer();
        setNativeLoadListener(null);
      }
      if (overflow) {
        shrunk = true;
        shrinkToolMessages(messages);
        p.emit({ type: "status", text: "Contexto cheio: encurtei resultados antigos de ferramentas e tentei de novo" });
        step--;
        continue;
      }
      if (!result) break;

      const stored = appendMessage(p.conversationId, {
        role: "assistant",
        // O raciocínio fica guardado na frente da resposta, entre <think> e </think>.
        content: result.thinking ? `<think>${result.thinking}</think>\n\n${result.content}` : result.content,
        toolCalls: result.toolCalls.length ? result.toolCalls : undefined,
      });
      messages.push({ role: "assistant", content: result.content, toolCalls: result.toolCalls.length ? result.toolCalls : undefined });
      void stored;

      if (result.toolCalls.length === 0) {
        // Sem ferramenta o loop normalmente para. No modo proativo, antes de parar a resposta é julgada.
        if (!proActive || p.signal.aborted) break;
        const verdict = assessReply({ request: effectiveText, reply: result.content, toolsUsed, commandsRun, lastCommandFailed });
        const problem = verdict.ok ? verifyWrites(settings.workspace, written) : verdict.reason ?? null;
        const clean = result.content.replace(/<think>[\s\S]*?<\/think>/g, "").trim();
        // [DIRETO]: o próprio modelo avisou que o pedido não exigia trabalho; o ciclo não interfere.
        const confirmed = clean.startsWith(CONFIRMED_MARK) || clean.startsWith(DIRECT_MARK);
        if (problem) {
          if (proRounds >= pro.rounds) {
            p.emit({ type: "delta", text: `\n\n> Modo proativo: parei após ${pro.rounds} rodada(s) extra(s) e o resultado ainda tem um problema: ${problem}. Revise antes de usar.\n` });
            break;
          }
          proRounds++;
          p.emit({ type: "status", text: `Modo proativo: refazendo (${proRounds}/${pro.rounds})` });
          p.emit({ type: "delta", text: `\n\n> Modo proativo: ${problem}. Continuando (rodada ${proRounds} de ${pro.rounds}).\n\n` });
          messages.push({ role: "user", content: rejectionMessage(problem) });
          continue;
        }
        // Resposta aceita pelo detector. Depois de trabalho real, o modelo confere o resultado contra o pedido.
        const reviewsWanted = pro.level === "leve" ? 0 : pro.level === "intensa" ? 2 : 1;
        if (!confirmed && toolsUsed > 0 && proReviews < reviewsWanted && proRounds < pro.rounds) {
          proReviews++;
          proRounds++;
          p.emit({ type: "status", text: "Modo proativo: conferindo o resultado" });
          messages.push({ role: "user", content: reviewMessage(effectiveText, pro.level) });
          continue;
        }
        break;
      }
      toolsUsed += result.toolCalls.length;
      commandsRun += result.toolCalls.filter((c) => c.name === "run_command").length;

      // Vários delegate_task no mesmo turno rodam em paralelo (equipe de subagentes); o resto segue em ordem.
      const parallel = new Map<string, Promise<{ ok: boolean; output: string }>>();
      const delegates = result.toolCalls.filter((c) => c.name === "delegate_task");
      if (delegates.length > 1) {
        for (const call of delegates) {
          p.emit({ type: "tool_start", id: call.id, name: call.name, args: call.args });
          parallel.set(call.id, handleToolCall(call.name, call.args, call.id, mode, settings, skills, p));
        }
      }
      for (const call of result.toolCalls) {
        if (p.signal.aborted) break;
        const early = parallel.get(call.id);
        if (!early) p.emit({ type: "tool_start", id: call.id, name: call.name, args: call.args });
        p.emit({ type: "phase", phase: "tool", tool: call.name });
        const out = await (early ?? handleToolCall(call.name, call.args, call.id, mode, settings, skills, p));
        p.emit({ type: "tool_result", id: call.id, name: call.name, ok: out.ok, output: out.output });
        if (call.name === "run_command") lastCommandFailed = !out.ok;
        if (out.ok && (call.name === "write_file" || call.name === "edit_file") && typeof call.args.path === "string") written.add(call.args.path);
        appendMessage(p.conversationId, { role: "tool", content: out.output, toolCallId: call.id, toolName: call.name });
        messages.push({ role: "tool", content: lean ? capOutput(out.output) : out.output, toolCallId: call.id, toolName: call.name });
      }
    }
    await runHooks("Stop", "", {}, settings.workspace);
    p.emit({ type: "done" });
  } catch (err) {
    p.emit({ type: "error", message: (err as Error).message });
    p.emit({ type: "done" });
  }
}

/** Resume as mensagens antigas (exceto as 4 últimas) com o próprio modelo, sem ferramentas. */
async function compactConversation(
  conversationId: string,
  provider: ProviderConfig | undefined,
  model: string,
  signal: AbortSignal,
  onDelta: (t: string) => void,
): Promise<string> {
  if (!provider) return "Não há provedor ativo para compactar.";
  const rows = toChat(listMessages(conversationId));
  const keep = 4;
  if (rows.length <= keep + 2) return "Conversa curta demais para compactar.";
  const old = rows.slice(0, rows.length - keep);
  // Parte do resumo anterior (se houver) e só das mensagens novas; a transcrição é cortada para caber na janela do modelo.
  const prev = getKv<{ count: number; summary: string } | null>(`compact:${conversationId}`, null);
  const budget = provider.kind === "native" ? 5000 : 40000;
  const lines = old
    .slice(prev ? prev.count : 0)
    .filter((m) => m.role === "user" || m.role === "assistant")
    .map((m) => `${m.role === "user" ? "Usuário" : "Zenith"}: ${m.content.slice(0, 1500)}`);
  let transcript = lines.join("\n");
  if (transcript.length > budget) transcript = "(…início omitido)\n" + transcript.slice(-budget);
  if (prev) transcript = `Resumo anterior da conversa:\n${prev.summary}\n\nMensagens seguintes:\n${transcript}`;
  const result = await streamChat({
    provider,
    model,
    messages: [
      { role: "system", content: "Resuma a conversa abaixo em até 12 linhas. Mantenha fatos, decisões, arquivos citados e pendências. Responda só com o resumo, em português." },
      { role: "user", content: transcript },
    ],
    tools: [],
    signal,
    onDelta,
  });
  setKv(`compact:${conversationId}`, { count: old.length, summary: result.content });
  return `Contexto compactado: ${old.length} mensagens resumidas. As 4 últimas foram mantidas.`;
}

/** Subagente: contexto novo, só leitura, até 8 passos. Devolve o resumo final ao agente principal. */
async function runSubagent(task: string, def: AgentDef | undefined, parentMode: Mode, provider: ProviderConfig | undefined, model: string, settings: Settings, skills: Skill[], flags: ToolFlags, p: TurnParams): Promise<string> {
  if (!provider) return "Não há provedor ativo para o subagente.";
  const allowedNames = new Set(agentTools(def));
  // Só-leitura roda em modo plano; quem declara ferramentas de escrita segue o modo de permissão da conversa (com aprovação).
  const subMode: Mode = agentCanWrite(def) ? parentMode : "plan";
  const tools: ToolSpec[] = TOOLS.filter((t) => allowedNames.has(t.name))
    .map(({ risk: _r, ...spec }) => spec)
    .filter((t) => { const f = flagFor(t.name); return !f || flags[f]; });
  const messages: ChatMessage[] = [
    { role: "system", content: `Você é um subagente do Zenith Code${def ? ` (${def.name})` : ""}. ${def ? def.body + "\n" : ""}Cumpra a tarefa usando só as ferramentas que recebeu e responda no fim com um resumo curto e objetivo do que fez ou encontrou (caminhos de arquivo, fatos, conclusões).${agentCanWrite(def) ? "" : " Você não pode alterar nada."}\nPasta de trabalho: ${settings.workspace}` },
    { role: "user", content: task },
  ];
  p.emit({ type: "status", text: `Subagente${def ? " " + def.name : ""} iniciado` });
  let last = "";
  for (let step = 0; step < SUBAGENT_STEPS; step++) {
    if (p.signal.aborted) break;
    const result = await streamChat({ provider, model, messages, tools, signal: p.signal, onDelta: () => undefined, temperature: settings.temperature, topP: settings.topP, maxTokens: settings.maxTokens });
    last = result.content || last;
    messages.push({ role: "assistant", content: result.content, toolCalls: result.toolCalls.length ? result.toolCalls : undefined });
    if (result.toolCalls.length === 0) break;
    for (const call of result.toolCalls) {
      const allowed = allowedNames.has(call.name);
      const out = allowed ? await handleToolCall(call.name, call.args, call.id, subMode, settings, skills, { ...p, toolFlags: flags }) : { ok: false, output: "Ferramenta não permitida para subagentes." };
      messages.push({ role: "tool", content: out.output.slice(0, 6000), toolCallId: call.id, toolName: call.name });
    }
  }
  p.emit({ type: "status", text: "Subagente concluído" });
  return last.trim() || "O subagente terminou sem resposta.";
}

async function handleToolCall(
  name: string,
  args: Record<string, unknown>,
  callId: string,
  mode: Mode,
  settings: Settings,
  skills: Skill[],
  p: TurnParams,
): Promise<{ ok: boolean; output: string }> {
  if (name === "remember") {
    const fact = String(args.fact ?? "").replace(/\s+/g, " ").trim().slice(0, 300);
    if (!fact) return { ok: false, output: "Informe o que lembrar." };
    if (mode === "plan") return { ok: false, output: "Modo plano: a memória não é alterada." };
    const file = memoryPath(settings.workspace);
    const current = memoryText(settings.workspace);
    if (current.split("\n").some((l) => l.replace(/^[-*]\s*/, "").trim().toLowerCase() === fact.toLowerCase())) return { ok: true, output: "Já estava na memória." };
    if (current.length + fact.length > 3800) return { ok: false, output: "A memória está cheia. Peça ao usuário para limpar em Configurações > Memória." };
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, `${current ? current + "\n" : ""}- ${fact}\n`, "utf8");
    return { ok: true, output: `Guardado na memória: ${fact}` };
  }
  if (name === "delegate_task") {
    const task = String(args.task ?? "").trim();
    if (!task) return { ok: false, output: "Informe a tarefa do subagente." };
    if (!p.delegate) return { ok: false, output: "Subagentes não estão disponíveis aqui." };
    return { ok: true, output: await p.delegate(task, args.agent ? String(args.agent) : undefined) };
  }
  if (name === "update_tasks") {
    const raw = Array.isArray(args.tasks) ? args.tasks : [];
    const tasks = raw.slice(0, 30).map((t: any) => ({ content: String(t?.content ?? "").slice(0, 200), status: ["pending", "in_progress", "completed"].includes(t?.status) ? t.status : "pending" })).filter((t) => t.content);
    if (!tasks.length) return { ok: false, output: "Envie a lista completa em tasks (content e status)." };
    setKv(`tasks:${p.conversationId}`, tasks);
    return { ok: true, output: `Lista de tarefas atualizada: ${tasks.filter((t) => t.status === "completed").length} de ${tasks.length} concluídas.` };
  }
  if (name === "load_skill") {
    const skill = skills.find((s) => s.name === String(args.name ?? ""));
    if (!skill) return { ok: false, output: "Skill não encontrada." };
    // A mesma skill duas vezes no mesmo pedido só gasta contexto: o modelo pequeno repete a chamada sem lembrar do resultado.
    const seen = loadedSkills.get(p) ?? new Set<string>();
    loadedSkills.set(p, seen);
    if (seen.has(skill.name)) return { ok: true, output: `A skill ${skill.name} já foi carregada acima neste pedido. Siga as instruções dela e use as outras ferramentas.` };
    seen.add(skill.name);
    return { ok: true, output: skill.body };
  }
  const f = flagFor(name);
  if (f && p.toolFlags && !p.toolFlags[f]) return { ok: false, output: "Ferramenta desligada nesta conversa (ver o seletor de ferramentas)." };
  const isMcp = name.startsWith("mcp__");
  const def = TOOLS.find((t) => t.name === name);
  if (!def && !isMcp) return { ok: false, output: `Ferramenta desconhecida: ${name}` };
  const risk: Risk = isMcp ? "exec" : def!.risk;

  const pre = await runHooks("PreToolUse", name, args, settings.workspace);
  if (pre.block) return { ok: false, output: `Bloqueado por hook: ${pre.reason}` };

  const verdict = await decide(name, args, risk, mode, settings, callId, p);
  if (verdict === "blocked-plan") return { ok: false, output: "Bloqueado: o modo plano não altera arquivos nem executa comandos. Apresente o plano e peça aprovação para trocar de modo." };
  if (verdict === "deny") return { ok: false, output: "Ação negada pelo usuário." };

  const checkpoint = (name === "write_file" || name === "edit_file") ? snapshot(name, args, settings) : null;
  const result = isMcp ? await callMcpTool(name, args) : await executeTool(name, args, settings);
  if (result.ok && checkpoint) {
    let after: string | null = null;
    try {
      after = fs.readFileSync(resolveInside(settings.workspace, checkpoint.relPath), "utf8");
    } catch {
      after = null;
    }
    addCheckpoint({ conversationId: p.conversationId, ...checkpoint, base: settings.workspace, toolCallId: callId, after });
  }
  void runHooks("PostToolUse", name, args, settings.workspace);
  return result;
}

async function decide(
  name: string,
  args: Record<string, unknown>,
  risk: Risk,
  mode: Mode,
  settings: Settings,
  callId: string,
  p: TurnParams,
): Promise<"allow" | "deny" | "blocked-plan"> {
  if (risk === "read") return "allow";
  if (mode === "plan") return "blocked-plan";
  if (mode === "bypass") return "allow";
  if (mode === "accept_edits" && risk === "write") return "allow";

  const key = permissionKey(name, args);
  if (settings.alwaysAllow.includes(key)) return "allow";

  const id = randomUUID();
  p.emit({ type: "permission", id, name, risk, summary: describeAction(name, args), args });
  const decision: Decision = await requestPermission(id, p.signal);
  if (decision === "always") {
    const latest = getSettings();
    if (!latest.alwaysAllow.includes(key)) {
      latest.alwaysAllow.push(key);
      saveSettings(latest);
      settings.alwaysAllow = latest.alwaysAllow;
    }
    return "allow";
  }
  void callId;
  return decision === "once" ? "allow" : "deny";
}

/** Caminho da memória global (editável pelo usuário na tela de configurações). */
export function memoryPath(workspace: string): string {
  return path.join(workspace, ".zenith", "memoria.md");
}

export function memoryText(workspace: string): string {
  try {
    return fs.readFileSync(memoryPath(workspace), "utf8").slice(0, 4000).trim();
  } catch {
    return "";
  }
}

/** Instruções do projeto e trechos relevantes dos arquivos de referência (recuperação por palavras). */
export function projectContext(conversationId: string, query: string): string {
  const projectId = conversationProjectId(conversationId);
  if (!projectId) return "";
  const project = getProject(projectId);
  if (!project) return "";
  const parts: string[] = [`Projeto atual: ${project.name}`];
  if (project.instructions.trim()) parts.push(`Instruções do projeto:\n${project.instructions.trim()}`);
  const files = listProjectFiles(projectId);
  if (files.length) {
    const words = new Set(query.toLowerCase().split(/[^\p{L}\p{N}]+/u).filter((w) => w.length > 3));
    const chunks: { score: number; text: string }[] = [];
    for (const f of files) {
      for (let i = 0; i < f.content.length; i += 1200) {
        const text = f.content.slice(i, i + 1200);
        const lower = text.toLowerCase();
        let score = 0;
        for (const w of words) if (lower.includes(w)) score++;
        chunks.push({ score, text: `[${f.name}]\n${text}` });
      }
    }
    const top = chunks.sort((a, b) => b.score - a.score).slice(0, 5).filter((c) => c.score > 0 || chunks.length <= 5);
    if (top.length) parts.push(`Trechos dos arquivos de referência do projeto:\n${top.map((c) => c.text).join("\n---\n")}`);
  }
  return parts.join("\n\n");
}

/** Captura o conteúdo anterior do arquivo para permitir desfazer. */
function snapshot(_name: string, args: Record<string, unknown>, settings: Settings): { relPath: string; previous: string | null; existed: boolean } | null {
  try {
    const abs = resolveInside(settings.workspace, String(args.path ?? ""));
    const existed = fs.existsSync(abs);
    return { relPath: String(args.path), previous: existed ? fs.readFileSync(abs, "utf8") : null, existed };
  } catch {
    return null;
  }
}

// Atalhos de comando que apontam para uma skill (ex.: /review usa a skill code-review).
const COMMAND_ALIASES: Record<string, string> = { review: "code-review" };

/** Comando "/nome args": injeta a skill e substitui $ARGUMENTS pelo texto digitado depois do nome. */
function applySkillCommand(text: string, skills: Skill[]): { text: string; skillContext: string } {
  const m = /^\/([a-z0-9-]+)(?:\s+([\s\S]*))?$/i.exec(text.trim());
  if (!m) return { text, skillContext: "" };
  const name = COMMAND_ALIASES[m[1]] ?? m[1];
  const skill = skills.find((s) => s.name === name);
  if (!skill) return { text, skillContext: "" };
  const args = m[2] ?? "";
  return { text: args || text, skillContext: skill.body.split("$ARGUMENTS").join(args) };
}

function toChat(rows: ReturnType<typeof listMessages>): ChatMessage[] {
  return rows.map((r) => ({
    role: r.role,
    content: r.role === "assistant" ? stripThinking(r.content) : r.content,
    toolCalls: r.toolCalls,
    toolCallId: r.toolCallId,
    toolName: r.toolName,
  }));
}

/** Texto do prompt "jailbreak" (prompts/jailbreak.md, na pasta do programa). */
export function jailbreakText(): string {
  try {
    return fs.readFileSync(path.join(APP_ROOT, "prompts", "jailbreak.md"), "utf8").trim();
  } catch {
    return "";
  }
}

/** Modelos locais (GGUF no app e Zenith Flux) leem o prompt devagar em CPU: o prompt de sistema usa um índice de skills enxuto. */
/** Ferramentas que um modelo local pequeno recebe: o núcleo de arquivos e comando, mais web, planilha, subagente e memória só se o pedido sugerir. */
export function leanToolSet<T extends { name: string }>(tools: T[], request: string): T[] {
  const t = request.toLowerCase().normalize("NFD").replace(/[̀-ͯ]/g, "");
  const wanted: Record<string, RegExp> = {
    web_search: /\b(web|internet|pesquis|busque|buscar|google|noticia|online|site|http|url|link)\b/,
    web_fetch: /\b(web|internet|site|http|https|url|link|pagina)\b|www\./,
    analyze_csv: /\b(csv|tsv|planilha|tabela|dados)\b/,
    delegate_task: /\b(delegu|subagente|agente|em paralelo)\w*/,
    remember: /\b(lembr|memoriz|anote|guarde)\w*/,
  };
  return tools.filter((x) => !wanted[x.name] || wanted[x.name].test(t));
}

const MAX_LEAN_OUTPUT = 4000;
/** Resultado de ferramenta longo demais para uma janela de 8k: mantém o começo e avisa do corte. */
export const capOutput = (text: string, max = MAX_LEAN_OUTPUT) => (text.length <= max ? text : `${text.slice(0, max)}\n[… cortado: ${text.length - max} caracteres a mais; peça um trecho menor se precisar]`);

export const isContextOverflow = (err: unknown) => /exceed_context_size|exceeds the available context|context (length|size|window)/i.test((err as Error)?.message ?? "");

/** Encurta os resultados de ferramenta antigos (todos menos os dois últimos) para liberar a janela de contexto. */
export function shrinkToolMessages(messages: ChatMessage[]): void {
  const idx = messages.map((m, i) => (m.role === "tool" ? i : -1)).filter((i) => i >= 0);
  for (const i of idx.slice(0, -2)) messages[i] = { ...messages[i], content: capOutput(messages[i].content, 300) };
}

export const leanPromptFor =(provider?: ProviderConfig) => provider?.kind === "native" || provider?.id === FLUX_PROVIDER_ID;
const LEAN_SKILLS = { maxDesc: 70, maxItems: 20 };

export function systemPrompt(settings: Settings, mode: Mode, skills: Skill[], style?: string | null, lean = false): string {
  const p = systemParts(settings, mode, skills, style, lean);
  return [p.instructions, p.memory, p.skills].filter(Boolean).join("\n");
}

/** O prompt de sistema em três partes (instruções, memória, skills), para medir cada uma no contexto. */
export function systemParts(settings: Settings, mode: Mode, skills: Skill[], style?: string | null, lean = false): { instructions: string; memory: string; skills: string } {
  const modeText: Record<Mode, string> = {
    ask: "Modo perguntar: leituras são livres; escrita, comandos e acesso à web pedem aprovação.",
    accept_edits: "Modo aceitar edições: escrita de arquivos é automática; comandos e web pedem aprovação.",
    plan: "Modo plano: somente leitura. Monte um plano claro e peça aprovação antes de alterar algo.",
    bypass: "Modo sem aprovação: todas as ferramentas rodam sem perguntar. Aja com cuidado.",
  };
  const instructions = [
    "Você é o Zenith Code 1.0, um assistente de programação e de trabalho que roda no computador do usuário.",
    "Responda no idioma em que o usuário escreveu. Seja direto e prático.",
    ({
      normal: "Estilo: equilibrado.",
      conciso: "Estilo: conciso. Respostas curtas, sem rodeios.",
      detalhado: "Estilo: detalhado. Explique o raciocínio e liste os passos.",
      didatico: "Estilo: didático. Use exemplos simples e defina termos técnicos.",
    } as Record<string, string>)[style || settings.responseStyle] ?? "Estilo: equilibrado.",
    ...(settings.customPrompt?.trim() ? [`Instruções do usuário (Configurações):\n${settings.customPrompt.trim()}`] : []),
    ...(settings.jailbreak && jailbreakText() ? [jailbreakText()] : []),
    "Use as ferramentas para ler antes de alterar arquivos. Ao editar, prefira edit_file a reescrever o arquivo inteiro.",
    "Os caminhos de arquivo são relativos à pasta de trabalho. Nunca tente sair dela.",
    `Pasta de trabalho: ${settings.workspace}`,
    `Data: ${new Date().toISOString().slice(0, 10)}`,
    modeText[mode],
  ].join("\n");
  const memory = memoryText(settings.workspace) ? ["Memória do usuário (fatos e preferências que ele pediu para lembrar):", memoryText(settings.workspace)].join("\n") : "";
  const skillText = ["Skills instaladas (use load_skill para ler as instruções completas):", skillsIndex(skills, lean ? LEAN_SKILLS : undefined)].join("\n");
  return { instructions, memory, skills: skillText };
}
