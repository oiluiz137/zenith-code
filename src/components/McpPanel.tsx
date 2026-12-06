import { useEffect, useState } from "react";
import { api, type McpServerStatus, type McpServerConfig } from "../api";
import { askConfirm } from "./Dialogs";

interface Draft { name: string; remote: boolean; command: string; args: string; env: string; url: string; headers: string; isNew: boolean }
const EMPTY: Draft = { name: "", remote: true, command: "", args: "", env: "", url: "", headers: "", isNew: true };

const toLines = (o?: Record<string, string>, sep = "=") => Object.entries(o ?? {}).map(([k, v]) => `${k}${sep}${v}`).join("\n");
function fromLines(text: string, sep: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const line of text.split(/\r?\n/)) {
    const i = line.indexOf(sep);
    if (i > 0) out[line.slice(0, i).trim()] = line.slice(i + sep.length).trim();
  }
  return out;
}

/** Servidores MCP do projeto: local (comando) ou remoto (URL), com estado da conexão e edição. */
export function McpPanel() {
  const [status, setStatus] = useState<McpServerStatus[] | null>(null);
  const [config, setConfig] = useState<Record<string, McpServerConfig>>({});
  const [draft, setDraft] = useState<Draft | null>(null);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);

  const load = () => Promise.all([api.mcp(), api.mcpConfig()]).then(([s, c]) => { setStatus(s); setConfig(c); }).catch((e) => { setStatus([]); setMsg({ ok: false, text: (e as Error).message }); });
  useEffect(() => { void load(); }, []);

  function edit(name: string) {
    const c = config[name];
    if (!c) return;
    setDraft({ name, isNew: false, remote: !!c.url, command: c.command ?? "", args: (c.args ?? []).join("\n"), env: toLines(c.env), url: c.url ?? "", headers: toLines(c.headers, ": ") });
  }

  async function save() {
    if (!draft) return;
    setBusy(true);
    setMsg(null);
    try {
      const body: McpServerConfig = draft.remote
        ? { url: draft.url.trim(), headers: fromLines(draft.headers, ":") }
        : { command: draft.command.trim(), args: draft.args.split(/\r?\n/).map((a) => a.trim()).filter(Boolean), env: fromLines(draft.env, "=") };
      const result = await api.saveMcp(draft.name.trim(), body);
      setStatus(result);
      setConfig(await api.mcpConfig());
      const st = result.find((s) => s.name === draft.name.trim());
      setMsg(st?.error ? { ok: false, text: `Salvo, mas a conexão falhou: ${st.error}` } : { ok: true, text: `Servidor ${draft.name.trim()} conectado (${st?.tools.length ?? 0} ferramenta(s)).` });
      setDraft(null);
    } catch (e) {
      setMsg({ ok: false, text: (e as Error).message });
    } finally {
      setBusy(false);
    }
  }

  async function remove(name: string) {
    if (!(await askConfirm({ title: "Remover servidor MCP", message: `Remover "${name}" do arquivo .zenith/mcp.json?`, confirm: "Remover", danger: true }))) return;
    setBusy(true);
    try {
      setStatus(await api.deleteMcp(name));
      setConfig(await api.mcpConfig());
    } catch (e) {
      setMsg({ ok: false, text: (e as Error).message });
    } finally {
      setBusy(false);
    }
  }

  async function reconnect() {
    setBusy(true);
    setMsg(null);
    try {
      setStatus(await api.reloadMcp());
    } catch (e) {
      setMsg({ ok: false, text: (e as Error).message });
    } finally {
      setBusy(false);
    }
  }

  return (
    <>
      <p className="lead">Servidores MCP dão ferramentas extras ao agente. Locais rodam um programa no seu computador; remotos usam uma URL (HTTP). A configuração fica em <code>.zenith/mcp.json</code> da pasta de trabalho. Toda ferramenta MCP pede permissão antes de rodar.</p>
      <div className="rrow">
        <button className="btn primary" onClick={() => setDraft({ ...EMPTY })} disabled={busy || !!draft}>Adicionar servidor</button>
        <button className="btn" onClick={() => void reconnect()} disabled={busy}>{busy && !draft ? "Conectando…" : "Reconectar todos"}</button>
      </div>
      {msg && <div className={`banner ${msg.ok ? "info" : "danger"}`} role="status">{msg.text}</div>}

      {draft && (
        <div className="card">
          <h3><span>{draft.isNew ? "Novo servidor" : `Editar ${draft.name}`}</span></h3>
          <label className="field"><span>Nome</span>
            <input value={draft.name} disabled={!draft.isNew} onChange={(e) => setDraft({ ...draft, name: e.target.value })} placeholder="letras, números, - e _" aria-label="Nome do servidor" />
          </label>
          <div className="rrow">
            <button className={`btn sm ${draft.remote ? "primary" : ""}`} onClick={() => setDraft({ ...draft, remote: true })}>Remoto (URL)</button>
            <button className={`btn sm ${!draft.remote ? "primary" : ""}`} onClick={() => setDraft({ ...draft, remote: false })}>Local (comando)</button>
          </div>
          {draft.remote ? (
            <>
              <label className="field"><span>URL</span>
                <input value={draft.url} onChange={(e) => setDraft({ ...draft, url: e.target.value })} placeholder="https://servidor.exemplo.com/mcp" aria-label="URL do servidor" />
              </label>
              <label className="field"><span>Cabeçalhos (um por linha, <code>Nome: valor</code>) — ex.: Authorization: Bearer ...</span>
                <textarea rows={3} value={draft.headers} onChange={(e) => setDraft({ ...draft, headers: e.target.value })} aria-label="Cabeçalhos" spellCheck={false} />
              </label>
              <p className="hint">Servidores que exigem login pelo navegador (OAuth) ainda não são suportados; use um token no cabeçalho. Os valores ficam gravados em texto no arquivo do projeto.</p>
            </>
          ) : (
            <>
              <label className="field"><span>Comando</span>
                <input value={draft.command} onChange={(e) => setDraft({ ...draft, command: e.target.value })} placeholder="node" aria-label="Comando" />
              </label>
              <label className="field"><span>Argumentos (um por linha)</span>
                <textarea rows={3} value={draft.args} onChange={(e) => setDraft({ ...draft, args: e.target.value })} aria-label="Argumentos" spellCheck={false} />
              </label>
              <label className="field"><span>Variáveis de ambiente (uma por linha, <code>NOME=valor</code>)</span>
                <textarea rows={2} value={draft.env} onChange={(e) => setDraft({ ...draft, env: e.target.value })} aria-label="Variáveis de ambiente" spellCheck={false} />
              </label>
            </>
          )}
          <div className="actions">
            <button className="btn primary" onClick={() => void save()} disabled={busy || !draft.name.trim() || (draft.remote ? !draft.url.trim() : !draft.command.trim())}>{busy ? "Conectando…" : "Salvar e conectar"}</button>
            <button className="btn" onClick={() => setDraft(null)} disabled={busy}>Cancelar</button>
          </div>
        </div>
      )}

      {status === null && <p className="hint">Carregando…</p>}
      {status?.length === 0 && !draft && <p className="hint">Nenhum servidor configurado.</p>}
      {status && status.length > 0 && (
        <div className="row-list">
          {status.map((s) => (
            <div key={s.name} className="row">
              <span className={`dot ${s.error ? "err" : "ok"}`} />
              <div className="grow">
                <div className="row-title">{s.name} <span className="muted small">{s.kind === "http" ? "remoto" : "local"} · {s.origin}</span></div>
                <small>{s.error ? s.error : `${s.tools.length} ferramenta(s): ${s.tools.slice(0, 6).map((t) => t.replace(/^mcp__[^_]+(?:_[^_]+)*?__/, "")).join(", ")}${s.tools.length > 6 ? "…" : ""}`}</small>
              </div>
              {s.origin === "projeto" && (
                <>
                  <button className="btn sm" onClick={() => edit(s.name)} disabled={busy || !!draft}>Editar</button>
                  <button className="btn sm danger" onClick={() => void remove(s.name)} disabled={busy}>Remover</button>
                </>
              )}
            </div>
          ))}
        </div>
      )}
    </>
  );
}
