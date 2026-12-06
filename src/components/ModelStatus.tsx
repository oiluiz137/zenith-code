import { useEffect, useState } from "react";
import { api, type FluxState } from "../api";

/** O que o modelo está fazendo agora. Vem do evento "phase" do servidor durante uma resposta. */
export interface PhaseInfo { phase: "loading" | "reading" | "thinking" | "writing" | "tool"; percent?: number; detail?: string; estimated?: boolean; tool?: string }

const TOOL_LABEL: Record<string, string> = {
  list_dir: "Listando a pasta",
  read_file: "Lendo um arquivo",
  search_text: "Procurando no texto",
  search_project: "Procurando no projeto",
  analyze_csv: "Analisando a planilha",
  write_file: "Escrevendo um arquivo",
  edit_file: "Editando um arquivo",
  run_command: "Executando um comando",
  web_search: "Pesquisando na web",
  web_fetch: "Abrindo uma página",
  delegate_task: "Delegando a um subagente",
};

export function phaseLabel(p: PhaseInfo): string {
  switch (p.phase) {
    case "loading": return `Carregando o modelo${p.percent != null ? `… ${p.estimated ? "~" : ""}${p.percent}%` : "…"}`;
    case "reading": return `Lendo o prompt…${p.percent != null ? ` ${p.percent}%` : ""}`;
    case "thinking": return "Pensando…";
    case "writing": return "Escrevendo…";
    case "tool": return `${TOOL_LABEL[p.tool ?? ""] ?? (p.tool?.startsWith("mcp__") ? "Usando uma ferramenta MCP" : `Usando a ferramenta ${p.tool ?? ""}`)}…`;
  }
}

/** Linha de status durante a resposta, com barra de progresso enquanto o modelo carrega. */
export function PhaseLine({ phase }: { phase: PhaseInfo | null }) {
  if (!phase) return null;
  const loading = phase.phase === "loading";
  const bar = (loading || phase.phase === "reading") && phase.percent != null;
  return (
    <div className={`phase-line ${loading ? "loading" : ""}`} role="status" aria-live="polite">
      <span className="phase-dot" aria-hidden="true" />
      <span>{phaseLabel(phase)}</span>
      {bar && phase.detail && <small className="muted"> · {phase.detail}{phase.estimated ? " (estimativa)" : ""}</small>}
      {bar && <div className="dl-bar" role="progressbar" aria-label={loading ? "Carga do modelo" : "Leitura do prompt"} aria-valuenow={phase.percent} aria-valuemin={0} aria-valuemax={100}><div style={{ width: `${phase.percent}%` }} /></div>}
    </div>
  );
}

/** Aviso fora de uma resposta: o modelo ainda não está na memória (ele carrega ao enviar a primeira mensagem). Só para o Zenith Flux e o modelo local. */
export function ModelIdle({ providerId, kind, streaming }: { providerId: string; kind: string | undefined; streaming: boolean }) {
  const [flux, setFlux] = useState<FluxState | null>(null);
  const [local, setLocal] = useState<{ loaded: boolean; model: string | null } | null>(null);
  const isFlux = providerId === "zenith-flux";
  const isNative = kind === "native";
  useEffect(() => {
    if (streaming || (!isFlux && !isNative)) return;
    let alive = true;
    const tick = () => {
      if (isFlux) void api.fluxState().then((s) => alive && setFlux(s)).catch(() => undefined);
      else void api.runtime().then((r) => alive && setLocal(r)).catch(() => undefined);
    };
    tick();
    const t = setInterval(tick, 2000);
    return () => { alive = false; clearInterval(t); };
  }, [streaming, isFlux, isNative]);

  if (streaming) return null;
  if (isFlux && flux) {
    if (flux.engine === "ready") return null;
    if (flux.engine === "loading") return <PhaseLine phase={{ phase: "loading", percent: flux.load.percent, detail: flux.load.stage, estimated: true }} />;
    if (flux.engine === "off") return <div className="phase-line idle" role="status">Zenith Flux desligado. Ligue a chave em Configurações → Modo Strata para usar este provedor.</div>;
    return <div className="phase-line idle" role="status"><span className="phase-dot off" aria-hidden="true" />Modelo não carregado{flux.prefs.model ? ` (${flux.prefs.model.replace(/\.gguf$/i, "")})` : ""}: ele carrega quando você enviar a primeira mensagem.</div>;
  }
  if (isNative && local && !local.loaded) return <div className="phase-line idle" role="status"><span className="phase-dot off" aria-hidden="true" />Modelo local não carregado: ele carrega quando você enviar a primeira mensagem.</div>;
  return null;
}
