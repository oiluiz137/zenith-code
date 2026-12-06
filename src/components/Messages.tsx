import { useState } from "react";
import type { StoredMessage, ToolCall } from "../../server/types";
import { Markdown } from "./Markdown";
import { PhaseLine, type PhaseInfo } from "./ModelStatus";
import { Icon } from "./Icons";
import { htmlBlocks } from "./ArtifactPreview";
import { EditsReview } from "./EditsReview";
import type { AgentEdit } from "../api";

export interface LiveTool {
  id: string;
  name: string;
  args: Record<string, unknown>;
  status: "running" | "ok" | "error";
  output?: string;
}

export interface LivePerm {
  id: string;
  name: string;
  risk: string;
  summary: string;
  answered?: "once" | "always" | "deny";
}

// Verbo, singular e plural de cada ferramenta, para a linha-resumo.
const VERBS: Record<string, [string, string, string]> = {
  read_file: ["leu", "arquivo", "arquivos"],
  write_file: ["editou", "arquivo", "arquivos"],
  edit_file: ["editou", "arquivo", "arquivos"],
  run_command: ["executou", "comando", "comandos"],
  web_search: ["pesquisou na web", "", ""],
  web_fetch: ["abriu", "página", "páginas"],
  list_dir: ["listou", "pasta", "pastas"],
  search_text: ["pesquisou código", "", ""],
  load_skill: ["carregou", "skill", "skills"],
  search_project: ["buscou no projeto", "", ""],
  analyze_csv: ["analisou", "tabela", "tabelas"],
  remember: ["guardou", "fato na memória", "fatos na memória"],
  delegate_task: ["delegou", "tarefa a um subagente", "tarefas a subagentes"],
  update_tasks: ["atualizou", "lista de tarefas", "listas de tarefas"],
};

/** "Leu 2 arquivos, executou 1 comando" a partir dos nomes das ferramentas usadas. */
export function toolSummary(names: string[]): string {
  const counts = new Map<string, number>();
  for (const n of names) {
    const v = VERBS[n] ?? ["usou", "ferramenta", "ferramentas"];
    const key = v.join("|");
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  const parts = [...counts.entries()].map(([key, n]) => {
    const [verb, one, many] = key.split("|");
    return one ? `${verb} ${n} ${n === 1 ? one : many}` : verb;
  });
  const text = parts.join(", ");
  return text.charAt(0).toUpperCase() + text.slice(1);
}

function argPreview(args: Record<string, unknown>): string {
  const main = args.path ?? args.command ?? args.query ?? args.url ?? args.name ?? args.pattern;
  return typeof main === "string" ? main : JSON.stringify(args).slice(0, 120);
}

/** Em relatórios de pesquisa, transforma [n] no texto em link para a fonte n da lista "## Fontes". */
export function linkCitations(text: string): string {
  const at = text.search(/^##\s+Fontes\s*$/m);
  if (at < 0) return text;
  const urls = new Map<string, string>();
  for (const m of text.slice(at).matchAll(/^\[(\d+)\]\s+\[[^\]]*\]\((https?:\/\/[^)\s]+)\)/gm)) urls.set(m[1], m[2]);
  if (urls.size === 0) return text;
  const body = text.slice(0, at).replace(/\[(\d+)\](?!\()/g, (all, n) => (urls.has(n) ? `[\\[${n}\\]](${urls.get(n)})` : all));
  return body + text.slice(at);
}

/** Separa o raciocínio guardado no começo da resposta (<think>…</think>) do texto final. */
export function splitThinking(content: string): { thinking: string; text: string } {
  const m = /^\s*<think>([\s\S]*?)<\/think>\s*/.exec(content);
  const out = m ? { thinking: m[1].trim(), text: content.slice(m[0].length) } : { thinking: "", text: content };
  // [DIRETO] é a marca com que o modelo avisa ao modo proativo que o pedido não exige trabalho; não é para o usuário.
  return { ...out, text: stripDirect(out.text) };
}

/** Tira a marca [DIRETO] do começo e o [/DIRETO] solto no fim (alguns modelos fecham a marca como uma tag). */
export const stripDirect = (text: string) => text.replace(/^\s*\[DIRETO\]\s*/, "").replace(/\s*\[\/DIRETO\]\s*$/, "");

function Thinking({ text, live = false }: { text: string; live?: boolean }) {
  const [open, setOpen] = useState(false);
  if (!text && !live) return null;
  return (
    <div className="thinking-block">
      <button className="tool-summary" onClick={() => setOpen((v) => !v)} aria-expanded={open}>
        {live && <span className="spinner" />}
        <span>{live ? "Pensando…" : "Raciocínio"}</span>
        <Icon name={open ? "chevron" : "right"} size={13} />
      </button>
      {open && <div className="thinking-text">{text || "…"}</div>}
    </div>
  );
}

function plainText(md: string): string {
  return md.replace(/```[\s\S]*?```/g, " bloco de código. ").replace(/[`*_#>|]/g, "").replace(/\[(.*?)\]\(.*?\)/g, "$1");
}

export function UserMessage({ m, onEdit, disabled }: { m: StoredMessage; onEdit: (m: StoredMessage) => void; disabled: boolean }) {
  const persisted = !m.id.startsWith("tmp-");
  return (
    <div className="msg user">
      <div className="bubble">{m.content}</div>
      {persisted && (
        <div className="msg-actions">
          <CopyButton text={m.content} />
          <button onClick={() => onEdit(m)} disabled={disabled} title="Editar e reenviar" aria-label="Editar"><Icon name="pencil" size={15} /></button>
        </div>
      )}
    </div>
  );
}

function CopyButton({ text }: { text: string }) {
  const [done, setDone] = useState(false);
  return (
    <button
      onClick={() => {
        navigator.clipboard?.writeText(text).then(() => {
          setDone(true);
          setTimeout(() => setDone(false), 1400);
        }).catch(() => undefined);
      }}
      title={done ? "Copiado" : "Copiar"}
      aria-label="Copiar"
    >
      <Icon name={done ? "check" : "copy"} size={15} />
    </button>
  );
}

function SpeakButton({ text }: { text: string }) {
  const [speaking, setSpeaking] = useState(false);
  if (typeof window === "undefined" || !("speechSynthesis" in window)) return null;
  return (
    <button
      className={speaking ? "on" : ""}
      onClick={() => {
        const synth = window.speechSynthesis;
        if (speaking) {
          synth.cancel();
          setSpeaking(false);
          return;
        }
        const u = new SpeechSynthesisUtterance(plainText(text));
        const chosen = synth.getVoices().find((v) => v.voiceURI === localStorage.getItem("zenith-voice"));
        if (chosen) u.voice = chosen;
        u.lang = chosen?.lang ?? "pt-BR";
        u.rate = Number(localStorage.getItem("zenith-rate") ?? "1") || 1;
        u.onend = () => setSpeaking(false);
        u.onerror = () => setSpeaking(false);
        synth.cancel();
        synth.speak(u);
        setSpeaking(true);
      }}
      title={speaking ? "Parar leitura" : "Ler em voz alta (voz do sistema)"}
      aria-label="Ler em voz alta"
    >
      <Icon name={speaking ? "stop" : "speaker"} size={15} />
    </button>
  );
}

/** Linha recolhida com as ferramentas usadas; abre para mostrar cada chamada e o resultado. */
type GoalItem = { content: string; status: "pending" | "in_progress" | "completed" };

/** Metas em ordem cronológica, um círculo por meta: vazio (a fazer), girando (em andamento) e marcado (concluída). */
function GoalList({ goals }: { goals: GoalItem[] }) {
  const done = goals.filter((g) => g.status === "completed").length;
  return (
    <div className="goal-list" aria-label="Metas do agente">
      <div className="goal-head">Metas · {done} de {goals.length}</div>
      {goals.map((g, i) => (
        <div key={i} className={`goal ${g.status}`}>
          <span className="goal-dot" aria-hidden="true">{g.status === "completed" ? "✓" : ""}</span>
          <span className="goal-text">{g.content}</span>
        </div>
      ))}
    </div>
  );
}

function goalsFrom(calls: { name: string; args: Record<string, unknown> }[]): GoalItem[] {
  const last = [...calls].reverse().find((c) => c.name === "update_tasks" && Array.isArray(c.args.tasks));
  if (!last) return [];
  return (last.args.tasks as { content?: unknown; status?: unknown }[])
    .map((t) => ({ content: String(t?.content ?? ""), status: (["pending", "in_progress", "completed"].includes(String(t?.status)) ? t.status : "pending") as GoalItem["status"] }))
    .filter((t) => t.content);
}

function ToolGroup({ calls: allCalls, results }: { calls: { id: string; name: string; args: Record<string, unknown>; status?: LiveTool["status"]; output?: string }[]; results?: Record<string, string> }) {
  const [open, setOpen] = useState(false);
  const goals = goalsFrom(allCalls);
  const calls = allCalls.filter((c) => c.name !== "update_tasks");
  if (!calls.length) return goals.length ? <GoalList goals={goals} /> : null;
  const running = calls.some((c) => c.status === "running");
  const failed = calls.some((c) => c.status === "error");
  return (
    <>
    {goals.length > 0 && <GoalList goals={goals} />}
    <div className={`tool-group ${open ? "open" : ""}`}>
      <button className="tool-summary" onClick={() => setOpen((v) => !v)} aria-expanded={open}>
        {running && <span className="spinner" />}
        <span>{toolSummary(calls.map((c) => c.name))}</span>
        {failed && <span className="tool-fail">com falha</span>}
        <Icon name={open ? "chevron" : "right"} size={13} />
      </button>
      {open && (
        <div className="tool-list">
          {calls.map((c) => {
            const out = c.output ?? results?.[c.id];
            return (
              <details key={c.id} className={`tool-item ${c.status ?? "ok"}`}>
                <summary>
                  <span className="tool-name">{c.name}</span>
                  <code>{argPreview(c.args)}</code>
                </summary>
                {out ? <pre>{out.slice(0, 4000)}</pre> : <pre className="muted">Sem saída registrada.</pre>}
              </details>
            );
          })}
        </div>
      )}
    </div>
    </>
  );
}

export function AssistantMessage({ m, results, edits = [], onEditsChanged, onNotice, onBranch, onPreview, onRegenerate, disabled, feedback, onFeedback, isLast }: { m: StoredMessage; results?: Record<string, string>; edits?: AgentEdit[]; onEditsChanged?: () => void; onNotice?: (msg: string) => void; onBranch?: () => void; onPreview: (html: string) => void; onRegenerate?: () => void; disabled: boolean; feedback?: string; onFeedback?: (v: "up" | "down" | null) => void; isLast?: boolean }) {
  const { thinking, text: answer } = splitThinking(m.content);
  const artifacts = htmlBlocks(answer);
  const calls: ToolCall[] = m.toolCalls ?? [];
  return (
    <div className={`msg assistant ${isLast ? "last" : ""}`}>
      {calls.length > 0 && <ToolGroup calls={calls} results={results} />}
      {edits.length > 0 && <EditsReview edits={edits} onChanged={() => onEditsChanged?.()} onNotice={(msg) => onNotice?.(msg)} />}
      {thinking && <Thinking text={thinking} />}
      {answer ? <div className="body"><Markdown text={linkCitations(answer)} /></div> : null}
      {artifacts.map((html, i) => {
        const isSvg = /^\s*<svg/i.test(html);
        const title = /<title>(.*?)<\/title>/i.exec(html)?.[1] ?? `${isSvg ? "Imagem SVG" : "Página HTML"}${artifacts.length > 1 ? " " + (i + 1) : ""}`;
        return (
          <button key={i} className="artifact-card" onClick={() => onPreview(html)}>
            <span className="artifact-icon"><Icon name="code" size={18} /></span>
            <span className="grow">
              <strong>{title}</strong>
              <small>{isSvg ? "SVG" : "HTML"} · clique para abrir, editar e guardar versões</small>
            </span>
            <span className="btn">Abrir</span>
          </button>
        );
      })}
      {answer && (
        <div className="msg-actions">
          <CopyButton text={answer} />
          <SpeakButton text={answer} />
          <button className={feedback === "up" ? "on" : ""} onClick={() => onFeedback?.(feedback === "up" ? null : "up")} title="Boa resposta (fica só neste computador)" aria-label="Boa resposta"><Icon name="thumbUp" size={15} /></button>
          <button className={feedback === "down" ? "on" : ""} onClick={() => onFeedback?.(feedback === "down" ? null : "down")} title="Resposta ruim (fica só neste computador)" aria-label="Resposta ruim"><Icon name="thumbDown" size={15} /></button>
          {onBranch && <button onClick={onBranch} disabled={disabled} title="Ramificar: nova conversa a partir daqui" aria-label="Ramificar"><Icon name="branch" size={15} /></button>}
          {onRegenerate && <button onClick={onRegenerate} disabled={disabled} title="Gerar de novo" aria-label="Gerar de novo"><Icon name="refresh" size={15} /></button>}
        </div>
      )}
    </div>
  );
}

export function LiveAssistant({ text, thinking = "", tools, perms, phase = null, onAnswer }: { text: string; thinking?: string; tools: LiveTool[]; perms: LivePerm[]; phase?: PhaseInfo | null; onAnswer: (id: string, d: "once" | "always" | "deny") => void }) {
  return (
    <div className="msg assistant">
      {tools.length > 0 && <ToolGroup calls={tools} />}
      {perms.map((p) => <PermissionCard key={p.id} p={p} onAnswer={onAnswer} />)}
      {thinking && !text && <Thinking text={thinking} live />}
      {stripDirect(text) ? <div className="body"><Markdown text={stripDirect(text)} /></div> : thinking || phase ? null : <div className="typing"><span /><span /><span /></div>}
      <PhaseLine phase={phase} />
    </div>
  );
}

export function PermissionCard({ p, onAnswer }: { p: LivePerm; onAnswer: (id: string, d: "once" | "always" | "deny") => void }) {
  const riskLabel: Record<string, string> = { write: "escrever arquivo", exec: "executar comando", network: "acessar a rede" };
  return (
    <div className="perm">
      <div className="perm-head"><Icon name="shield" size={15} /> Permitir {riskLabel[p.risk] ?? p.risk}?</div>
      <code className="perm-summary">{p.summary}</code>
      {p.answered ? (
        <div className="perm-done">{p.answered === "deny" ? "Negado" : p.answered === "always" ? "Permitido sempre para este padrão" : "Permitido uma vez"}</div>
      ) : (
        <div className="perm-actions">
          <button className="btn primary" onClick={() => onAnswer(p.id, "once")}>Permitir uma vez</button>
          <button className="btn" onClick={() => onAnswer(p.id, "always")}>Sempre permitir</button>
          <button className="btn ghost" onClick={() => onAnswer(p.id, "deny")}>Negar</button>
        </div>
      )}
    </div>
  );
}
