import { useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent } from "react";
import type { Mode, ProviderConfig } from "../../server/types";
import { Icon } from "./Icons";
import { api } from "../api";

export const MODE_LABELS: Record<Mode, string> = {
  ask: "Perguntar",
  accept_edits: "Aceitar edições",
  plan: "Plano",
  bypass: "Sem aprovação",
};

const MODE_HINTS: Record<Mode, string> = {
  ask: "Pede aprovação antes de editar arquivos ou rodar comandos",
  accept_edits: "Edita arquivos sem perguntar; comandos ainda pedem aprovação",
  plan: "Só lê e planeja; não altera nada",
  bypass: "Roda tudo sem perguntar. Use com cuidado",
};

export interface Attachment {
  name: string;
  content: string;
}

interface Props {
  value: string;
  onChange: (v: string) => void;
  onSend: () => void;
  onStop: () => void;
  streaming: boolean;
  attachments: Attachment[];
  onAttachFiles: (files: FileList | null) => void;
  onRemoveAttachment: (i: number) => void;
  providers: ProviderConfig[];
  providerId: string;
  onProvider: (id: string) => void;
  models: string[];
  /** Categoria de preço de cada modelo (OpenRouter); vazio nos demais provedores. */
  modelTiers?: Record<string, "gratuito" | "limitado" | "pago">;
  model: string;
  onModel: (m: string) => void;
  mode: Mode;
  onMode: (m: Mode) => void;
  editing: boolean;
  onCancelEdit: () => void;
  onOpenView: (v: "projects" | "settings") => void;
  onToast: (msg: string) => void;
  folder?: string;
  onPickFolder?: () => void;
  toolFlags: { web: boolean; mcp: boolean; skills: boolean; exec: boolean };
  onToolFlags: (f: { web: boolean; mcp: boolean; skills: boolean; exec: boolean }) => void;
  skills?: { name: string; description: string }[];
  big?: boolean;
  placeholder?: string;
  /** Porcentagem do contexto usada nesta conversa (círculo ao lado do modo). */
  contextPct?: number | null;
  onContext?: () => void;
  /** Conversa atual (para achar arquivos nas menções @). */
  conversationId?: string | null;
  /** Estilo de resposta da conversa; "" = usar o das Configurações. */
  style?: string;
  onStyle?: (s: string) => void;
}

const STYLE_LABELS: [string, string][] = [
  ["", "Padrão das Configurações"],
  ["normal", "Equilibrado"],
  ["conciso", "Conciso"],
  ["detalhado", "Detalhado"],
  ["didatico", "Didático"],
];

type Pop = "attach" | "tools" | "model" | "mode" | null;

/** Nome curto do modelo para o rodapé do compositor (sem extensão e sem quantização). */
function shortModel(m: string): string {
  return m.replace(/\.gguf$/i, "").replace(/[-_.]?Q\d.*$/i, "") || m;
}

export function Composer(p: Props) {
  const [pop, setPop] = useState<Pop>(null);
  const [modelQuery, setModelQuery] = useState("");
  const [openTiers, setOpenTiers] = useState<Record<string, boolean>>({ limitado: true, gratuito: true, pago: false });
  const tools = p.toolFlags;
  const fileRef = useRef<HTMLInputElement | null>(null);
  const boxRef = useRef<HTMLDivElement | null>(null);
  const taRef = useRef<HTMLTextAreaElement | null>(null);

  useEffect(() => {
    if (!pop) return;
    const close = (e: MouseEvent) => {
      if (boxRef.current && !boxRef.current.contains(e.target as Node)) setPop(null);
    };
    const esc = (e: globalThis.KeyboardEvent) => e.key === "Escape" && setPop(null);
    document.addEventListener("mousedown", close);
    document.addEventListener("keydown", esc);
    return () => {
      document.removeEventListener("mousedown", close);
      document.removeEventListener("keydown", esc);
    };
  }, [pop]);

  // A caixa cresce com o texto até um limite.
  useLayoutEffect(() => {
    const ta = taRef.current;
    if (!ta) return;
    ta.style.height = "auto";
    ta.style.height = `${Math.min(ta.scrollHeight, 280)}px`;
  }, [p.value]);

  useEffect(() => {
    if (p.editing) taRef.current?.focus();
  }, [p.editing]);

  // Sugestões de skills ao digitar "/" no início.
  const slash = p.value.startsWith("/") && !p.value.includes(" ") ? p.value.slice(1).toLowerCase() : null;
  const builtins = [
    { name: "pesquisa", description: "Pesquisa profunda na web, com relatório e citações" },
    { name: "compact", description: "Resume a conversa para liberar contexto" },
    { name: "init", description: "Cria um ZENITH.md com o contexto do projeto" },
    { name: "memory", description: "Mostra a memória persistente" },
    { name: "skills", description: "Lista as skills disponíveis" },
    { name: "agents", description: "Lista os subagentes disponíveis" },
    { name: "proativo", description: "Liga o modo proativo nesta conversa (metas, conferência, continua até ficar bom)" },
    { name: "direto", description: "Desliga o modo proativo nesta conversa (responde direto)" },
    { name: "doctor", description: "Diagnostica o ambiente (terminal, git, modelos, MCP)" },
    { name: "permissions", description: "Mostra as regras de permissão" },
  ];
  const suggestions = slash === null ? [] : [...builtins, ...(p.skills ?? [])].filter((s) => s.name.toLowerCase().includes(slash)).slice(0, 7);

  // Menções: "@parte-do-nome" no fim do texto sugere arquivos e pastas da pasta de trabalho.
  const mentionQuery = /(?:^|\s)@([^\s@]*)$/.exec(p.value)?.[1] ?? null;
  const [files, setFiles] = useState<string[]>([]);
  const [fileIdx, setFileIdx] = useState(0);
  useEffect(() => {
    if (mentionQuery === null) {
      setFiles([]);
      return;
    }
    let live = true;
    const t = setTimeout(() => {
      api.mentionSearch(mentionQuery, p.conversationId ?? undefined).then((r) => live && (setFiles(r), setFileIdx(0))).catch(() => live && setFiles([]));
    }, 120);
    return () => {
      live = false;
      clearTimeout(t);
    };
  }, [mentionQuery, p.conversationId]);
  const pickFile = (f: string) => {
    p.onChange(p.value.replace(/@[^\s@]*$/, `@${f}${f.endsWith("/") ? "" : " "}`));
    taRef.current?.focus();
  };

  function onKey(e: KeyboardEvent<HTMLTextAreaElement>) {
    if (files.length > 0 && mentionQuery !== null) {
      if (e.key === "ArrowDown" || e.key === "ArrowUp") {
        e.preventDefault();
        setFileIdx((i) => (i + (e.key === "ArrowDown" ? 1 : files.length - 1)) % files.length);
        return;
      }
      if (e.key === "Enter" || e.key === "Tab") {
        e.preventDefault();
        pickFile(files[fileIdx] ?? files[0]);
        return;
      }
    }
    if (e.key === "Enter" && !e.shiftKey) {
      e.preventDefault();
      if (suggestions.length > 0 && slash !== null && !suggestions.some((s) => s.name === slash)) {
        p.onChange(`/${suggestions[0].name} `);
        return;
      }
      if (!p.streaming) p.onSend();
    } else if (e.key === "Escape" && p.editing) {
      p.onCancelEdit();
    }
  }

  const canSend = p.value.trim().length > 0 || p.attachments.length > 0;
  const providerName = p.providers.find((x) => x.id === p.providerId)?.name ?? "Modelo";
  const toolsOn = Object.values(tools).filter(Boolean).length;

  return (
    <div className={`composer-wrap ${p.big ? "big" : ""}`} ref={boxRef}>
      {p.editing && (
        <div className="edit-note">
          Editando uma mensagem. Ao enviar, as respostas seguintes são substituídas.
          <button className="link" onClick={p.onCancelEdit}>Cancelar (Esc)</button>
        </div>
      )}
      {suggestions.length > 0 && (
        <div className="slash-menu" role="listbox">
          {suggestions.map((s) => (
            <button key={s.name} onClick={() => { p.onChange(`/${s.name} `); taRef.current?.focus(); }}>
              <span className="slash-name">/{s.name}</span>
              <span className="slash-desc">{s.description}</span>
            </button>
          ))}
        </div>
      )}
      {files.length > 0 && mentionQuery !== null && (
        <div className="slash-menu files" role="listbox" aria-label="Arquivos para mencionar">
          {files.map((f, i) => (
            <button key={f} className={i === fileIdx ? "on" : ""} onMouseDown={(e) => e.preventDefault()} onClick={() => pickFile(f)}>
              <span className="slash-name">@{f.split("/").filter(Boolean).pop()}{f.endsWith("/") ? "/" : ""}</span>
              <span className="slash-desc">{f}</span>
            </button>
          ))}
        </div>
      )}
      <div className="composer">
        {p.attachments.length > 0 && (
          <div className="file-chips">
            {p.attachments.map((a, i) => (
              <span key={i} className="file-chip">
                <Icon name="doc" size={14} /> {a.name}
                <button onClick={() => p.onRemoveAttachment(i)} aria-label={`Remover ${a.name}`}><Icon name="x" size={12} /></button>
              </span>
            ))}
          </div>
        )}
        <textarea
          ref={taRef}
          value={p.value}
          onChange={(e) => p.onChange(e.target.value)}
          onKeyDown={onKey}
          placeholder={p.placeholder ?? (p.big ? "Como posso ajudar?" : "Responder")}
          rows={1}
          disabled={p.streaming}
          aria-label="Mensagem"
        />
        <div className="composer-row">
          <div className="popover-wrap">
            <button className="icon-btn" onClick={() => setPop(pop === "attach" ? null : "attach")} title="Adicionar arquivos, pasta, projeto ou skill" aria-label="Adicionar">
              <Icon name="plus" size={18} />
            </button>
            {pop === "attach" && (
              <div className="popover up">
                <button onClick={() => { setPop(null); fileRef.current?.click(); }}><Icon name="clip" size={15} /> Anexar arquivo (texto, PDF, DOCX, XLSX)</button>
                {p.onPickFolder && <button onClick={() => { setPop(null); p.onPickFolder?.(); }}><Icon name="folder" size={15} /> Escolher pasta de trabalho</button>}
                <button onClick={() => { setPop(null); p.onOpenView("projects"); }}><Icon name="layers" size={15} /> Usar um projeto</button>
                <button onClick={() => { setPop(null); p.onChange("/"); taRef.current?.focus(); }}><Icon name="spark" size={15} /> Usar uma skill</button>
              </div>
            )}
          </div>
          <input ref={fileRef} type="file" multiple hidden onChange={(e) => { p.onAttachFiles(e.target.files); if (fileRef.current) fileRef.current.value = ""; }} />

          <div className="popover-wrap">
            <button className={`icon-btn ${toolsOn < 4 ? "dim" : ""}`} onClick={() => setPop(pop === "tools" ? null : "tools")} title={`Ferramentas desta conversa (${toolsOn} de 4 ligadas)`} aria-label="Ferramentas desta conversa">
              <Icon name="sliders" size={17} />
            </button>
            {pop === "tools" && (
              <div className="popover up">
                <div className="menu-label">Ferramentas desta conversa</div>
                {([["web", "Pesquisa na web", "globe"], ["mcp", "Servidores MCP", "plug"], ["skills", "Skills", "spark"], ["exec", "Executar comandos", "terminal"]] as const).map(([k, label, icon]) => (
                  <button key={k} onClick={() => p.onToolFlags({ ...tools, [k]: !tools[k] })} role="switch" aria-checked={tools[k]}>
                    <Icon name={icon} size={15} /> <span className="grow">{label}</span>
                    <span className={`switch sm ${tools[k] ? "on" : ""}`} />
                  </button>
                ))}
                {p.onStyle && (
                  <>
                    <div className="menu-label">Estilo de resposta desta conversa</div>
                    {STYLE_LABELS.map(([k, label]) => (
                      <button key={k} onClick={() => { p.onStyle?.(k); setPop(null); }}>
                        <span className="grow">{label}</span>
                        {(p.style ?? "") === k ? <span className="check"><Icon name="check" size={14} /></span> : null}
                      </button>
                    ))}
                  </>
                )}
              </div>
            )}
          </div>

          <span className="spacer" />

          {p.streaming ? (
            <button className="send stop" onClick={p.onStop} title="Parar" aria-label="Parar"><Icon name="stop" size={13} /></button>
          ) : (
            <button className="send" onClick={p.onSend} disabled={!canSend} title={p.editing ? "Reenviar (Enter)" : "Enviar (Enter)"} aria-label="Enviar"><Icon name="enter" size={17} /></button>
          )}
        </div>
      </div>

      <div className="composer-under">
        <span className="disclaimer">O Zenith é uma IA e pode cometer erros.</span>

        <div className="popover-wrap">
          <button className="text-btn strong" onClick={() => setPop(pop === "model" ? null : "model")} title={`Provedor: ${providerName}`}>
            {p.model ? shortModel(p.model) : "Escolher modelo"}
          </button>
          {pop === "model" && (
            <div className="popover up right wide">
              <div className="menu-label">Provedor</div>
              {p.providers.filter((x) => x.enabled || x.id === p.providerId).map((x) => (
                <button key={x.id} onClick={() => p.onProvider(x.id)}>
                  <span className="grow">{x.name}</span> {x.id === p.providerId ? <span className="check"><Icon name="check" size={14} /></span> : null}
                </button>
              ))}
              <div className="menu-label">Modelo</div>
              {p.models.length === 0 && <div className="menu-label">Nenhum modelo encontrado em {providerName}.</div>}
              {p.models.length > 12 && (
                <input className="model-search" value={modelQuery} onChange={(e) => setModelQuery(e.target.value)} placeholder={`Filtrar ${p.models.length} modelos`} aria-label="Filtrar modelos" autoFocus />
              )}
              {(() => {
                const q = modelQuery.trim().toLowerCase();
                const shown = p.models.filter((m) => !q || m.toLowerCase().includes(q));
                const hasTiers = !!p.modelTiers && Object.keys(p.modelTiers).length > 0;
                const row = (m: string) => (
                  <button key={m} onClick={() => { p.onModel(m); setPop(null); }}>
                    <span className="grow ellipsis">{m}</span>
                    {p.model === m ? <span className="check"><Icon name="check" size={14} /></span> : null}
                  </button>
                );
                if (!hasTiers) return shown.map(row);
                const groups: { id: "limitado" | "gratuito" | "pago"; label: string; hint: string }[] = [
                  { id: "limitado", label: "Gratuitos com limites", hint: "Sem custo, mas com limite de pedidos por minuto e por dia" },
                  { id: "gratuito", label: "Gratuitos", hint: "Preço zero informado pelo provedor" },
                  { id: "pago", label: "Pagos", hint: "Cobram por uso e precisam de saldo" },
                ];
                return groups.map((g) => {
                  const list = shown.filter((m) => (p.modelTiers![m] ?? "pago") === g.id);
                  if (list.length === 0) return null;
                  const open = q ? true : openTiers[g.id];
                  return (
                    <div key={g.id} className="tier-group">
                      <button className="tier-head" title={g.hint} onClick={() => setOpenTiers({ ...openTiers, [g.id]: !openTiers[g.id] })} aria-expanded={open}>
                        <Icon name={open ? "chevron" : "right"} size={12} />
                        <span className="grow">{g.label}</span>
                        <span className="muted small">{list.length}</span>
                      </button>
                      {open && list.map(row)}
                    </div>
                  );
                });
              })()}
            </div>
          )}
        </div>

        <div className="popover-wrap">
          <button className={`text-btn ${p.mode === "bypass" ? "warn" : ""}`} onClick={() => setPop(pop === "mode" ? null : "mode")} aria-label={`Modo de permissão: ${MODE_LABELS[p.mode]}`} title="Quando o agente pede aprovação">
            {MODE_LABELS[p.mode]}
          </button>
          {pop === "mode" && (
            <div className="popover up right wide">
              <div className="menu-label">Modo de permissão</div>
              {(Object.keys(MODE_LABELS) as Mode[]).map((m) => (
                <button key={m} onClick={() => { p.onMode(m); setPop(null); }} className="two-line">
                  <span className="grow">
                    <span>{MODE_LABELS[m]}</span>
                    <small>{MODE_HINTS[m]}</small>
                  </span>
                  {p.mode === m ? <span className="check"><Icon name="check" size={14} /></span> : null}
                </button>
              ))}
            </div>
          )}
        </div>
        {p.contextPct !== undefined && p.contextPct !== null && (
          <button className="ctx-ring" onClick={p.onContext} title={`${Math.round(p.contextPct)}% do contexto usado. Clique para ver detalhes.`} aria-label={`${Math.round(p.contextPct)}% do contexto usado`}>
            <svg width="18" height="18" viewBox="0 0 20 20" aria-hidden="true">
              <circle cx="10" cy="10" r="7.5" className="ring-track" />
              <circle cx="10" cy="10" r="7.5" className={`ring-fill ${p.contextPct >= 90 ? "full" : ""}`} strokeDasharray={`${(Math.min(100, Math.max(0, p.contextPct)) / 100) * 47.12} 47.12`} transform="rotate(-90 10 10)" />
            </svg>
          </button>
        )}
      </div>
    </div>
  );
}