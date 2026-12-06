// Subagentes definidos em Markdown: <workspace>/.zenith/agents/<nome>.md, com frontmatter (name, description, tools)
// e o corpo como instruções do subagente. O agente principal chama delegate_task com agent: "<nome>".
// Sem o campo tools, o subagente só lê (listar, ler, buscar, web). Para poder editar ou rodar comandos ele precisa declarar
// write_file, edit_file ou run_command, e essas ações passam pelo mesmo pedido de aprovação do modo de permissão da conversa.
import fs from "node:fs";
import path from "node:path";
import { pluginSubdirs } from "./plugins.ts";

export interface AgentDef {
  name: string;
  description: string;
  /** Ferramentas permitidas; nulo = só leitura (padrão). */
  tools: string[] | null;
  body: string;
  origin: "projeto" | "app" | "plugin";
}

export const READ_TOOLS = ["list_dir", "read_file", "search_text", "search_project", "analyze_csv", "web_search", "web_fetch"];
export const WRITE_TOOLS = ["write_file", "edit_file", "run_command"];
export const AGENT_ALLOWED_TOOLS = new Set([...READ_TOOLS, ...WRITE_TOOLS]);

export const BUILTIN_AGENTS: AgentDef[] = [
  {
    name: "explorador",
    description: "Explora o projeto e responde perguntas sobre onde as coisas estão e como funcionam. Só lê.",
    tools: null,
    body: "Você explora o código e os documentos da pasta de trabalho. Procure com search_project e search_text, leia os trechos relevantes e responda com caminhos de arquivo e números de linha. Não invente: se não achar, diga.",
    origin: "app",
  },
  {
    name: "revisor",
    description: "Revisa código procurando bugs, riscos e testes faltando. Só lê.",
    tools: null,
    body: "Você é um revisor de código criterioso. Leia os arquivos indicados e liste problemas reais em ordem de gravidade, cada um com arquivo, linha e por que é um problema. Não elogie por educação e não proponha refatorações sem ganho claro.",
    origin: "app",
  },
];

export const validAgentName = (n: string) => /^[a-z0-9][a-z0-9-]{0,62}$/.test(n);

export function parseAgent(text: string, origin: AgentDef["origin"] = "projeto"): AgentDef | null {
  const m = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?([\s\S]*)$/.exec(text);
  if (!m) return null;
  const meta: Record<string, string> = {};
  for (const line of m[1].split(/\r?\n/)) {
    const i = line.indexOf(":");
    if (i > 0) meta[line.slice(0, i).trim()] = line.slice(i + 1).trim().replace(/^["']|["']$/g, "");
  }
  if (!meta.name || !meta.description) return null;
  const tools = meta.tools ? meta.tools.split(/[,\s]+/).filter(Boolean) : null;
  return { name: meta.name, description: meta.description, tools, body: m[2].trim(), origin };
}

/** Ferramentas que o subagente de fato recebe: as declaradas que existem, ou só as de leitura. */
export function agentTools(def: AgentDef | undefined): string[] {
  if (!def?.tools) return READ_TOOLS;
  const list = def.tools.filter((t) => AGENT_ALLOWED_TOOLS.has(t));
  return list.length ? list : READ_TOOLS;
}

export const agentCanWrite = (def: AgentDef | undefined) => agentTools(def).some((t) => WRITE_TOOLS.includes(t));

const agentsDir = (workspace: string) => path.join(workspace, ".zenith", "agents");

export function loadAgents(workspace: string): AgentDef[] {
  const found: AgentDef[] = [];
  const dir = agentsDir(workspace);
  if (fs.existsSync(dir)) {
    for (const f of fs.readdirSync(dir)) {
      if (!f.endsWith(".md")) continue;
      const def = parseAgent(fs.readFileSync(path.join(dir, f), "utf8"));
      if (def && validAgentName(def.name) && !found.some((a) => a.name === def.name)) found.push(def);
    }
  }
  for (const pd of pluginSubdirs("agents")) {
    for (const f of fs.readdirSync(pd)) {
      if (!f.endsWith(".md")) continue;
      const def = parseAgent(fs.readFileSync(path.join(pd, f), "utf8"), "plugin");
      if (def && validAgentName(def.name) && !found.some((a) => a.name === def.name)) found.push(def);
    }
  }
  for (const b of BUILTIN_AGENTS) if (!found.some((a) => a.name === b.name)) found.push(b);
  return found;
}

export function readAgentFile(workspace: string, name: string): { content: string; origin: "projeto" | "app" } | null {
  if (!validAgentName(name)) return null;
  const file = path.join(agentsDir(workspace), `${name}.md`);
  if (fs.existsSync(file)) return { content: fs.readFileSync(file, "utf8"), origin: "projeto" };
  const b = BUILTIN_AGENTS.find((a) => a.name === name);
  if (!b) return null;
  return { content: `---\nname: ${b.name}\ndescription: ${b.description}\n---\n${b.body}\n`, origin: "app" };
}

/** Grava o subagente no projeto. Retorna uma mensagem de erro se o texto não for válido. */
export function writeAgent(workspace: string, name: string, content: string): string | null {
  if (!validAgentName(name)) return "Nome inválido: use letras minúsculas, números e hífens (ex.: revisor-de-testes).";
  const def = parseAgent(content);
  if (!def) return "O texto precisa começar com um bloco --- com name: e description: e depois as instruções do subagente.";
  if (def.name !== name) return `O campo name (${def.name}) precisa ser igual ao nome do subagente (${name}).`;
  if (def.tools) {
    const bad = def.tools.filter((t) => !AGENT_ALLOWED_TOOLS.has(t));
    if (bad.length) return `Ferramentas desconhecidas em tools: ${bad.join(", ")}. Permitidas: ${[...AGENT_ALLOWED_TOOLS].join(", ")}.`;
  }
  fs.mkdirSync(agentsDir(workspace), { recursive: true });
  fs.writeFileSync(path.join(agentsDir(workspace), `${name}.md`), content, "utf8");
  return null;
}

export function deleteAgent(workspace: string, name: string): boolean {
  const file = path.join(agentsDir(workspace), `${name}.md`);
  if (!validAgentName(name) || !fs.existsSync(file)) return false;
  fs.rmSync(file);
  return true;
}
