import { useEffect, useState } from "react";
import { api, type PluginInfo, type PluginInspection } from "../api";
import { Icon } from "./Icons";
import { askConfirm } from "./Dialogs";

/** Plugins: instalar de uma pasta ou de um repositório Git (com relatório de verificação antes), ligar, desligar e remover. */
export function PluginsPanel() {
  const [list, setList] = useState<PluginInfo[] | null>(null);
  const [source, setSource] = useState("");
  const [busy, setBusy] = useState(false);
  const [report, setReport] = useState<PluginInspection | null>(null);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const load = () => api.plugins().then(setList).catch((e) => setMsg({ ok: false, text: (e as Error).message }));
  useEffect(() => { void load(); }, []);
  // Se o usuário sair com um pacote em espera, a cópia temporária é descartada.
  useEffect(() => () => { if (report) void api.cancelPlugin(report.stageId).catch(() => undefined); }, [report]);

  async function inspect() {
    setBusy(true);
    setMsg(null);
    try {
      setReport(await api.inspectPlugin(source.trim()));
    } catch (e) {
      setMsg({ ok: false, text: (e as Error).message });
    } finally {
      setBusy(false);
    }
  }
  async function install() {
    if (!report) return;
    const warns = report.findings.filter((f) => f.level === "warn").length;
    if (warns > 0 && !(await askConfirm({ title: `Instalar ${report.manifest.name}?`, message: `A verificação achou ${warns} ponto(s) de atenção. Instale só se você confia na origem deste pacote.`, confirm: "Instalar mesmo assim", danger: true }))) return;
    setBusy(true);
    try {
      const id = report.stageId;
      setReport(null);
      await api.installPlugin(id);
      setSource("");
      setMsg({ ok: true, text: `Plugin ${report.manifest.name} instalado e ligado. Abra uma conversa nova para usar.` });
      void load();
    } catch (e) {
      setMsg({ ok: false, text: (e as Error).message });
    } finally {
      setBusy(false);
    }
  }
  async function discard() {
    if (report) await api.cancelPlugin(report.stageId).catch(() => undefined);
    setReport(null);
  }
  async function remove(p: PluginInfo) {
    if (!(await askConfirm({ title: "Remover plugin", message: `Remover o plugin "${p.name}" e seus arquivos?`, confirm: "Remover", danger: true }))) return;
    await api.removePlugin(p.name).catch(() => undefined);
    void load();
  }

  return (
    <>
      <p className="lead">Um plugin é um pacote com skills, subagentes e servidores MCP. Tudo roda no seu computador. Antes de instalar, o Zenith copia o pacote para uma área de espera e mostra um relatório de verificação; plugins não instalam hooks.</p>
      <div className="rrow">
        <input className="grow" value={source} onChange={(e) => setSource(e.target.value)} placeholder="Pasta do pacote (C:\...) ou URL https de um repositório Git" aria-label="Origem do plugin" onKeyDown={(e) => e.key === "Enter" && source.trim() && !busy && void inspect()} />
        <button className="btn" onClick={() => void inspect()} disabled={busy || !source.trim() || !!report}>{busy && !report ? "Verificando…" : "Verificar"}</button>
      </div>
      {msg && <div className={`banner ${msg.ok ? "info" : "danger"}`} role="status">{msg.text}</div>}

      {report && (
        <div className="card plugin-report">
          <h3><span><Icon name="puzzle" size={16} /> {report.manifest.name} <span className="muted small">v{report.manifest.version}</span></span></h3>
          <p>{report.manifest.description}</p>
          <p className="muted small">
            {report.skills.length} skill(s), {report.agents.length} subagente(s), {report.mcpServers.length} servidor(es) MCP · {report.files} arquivos, {(report.bytes / 1024).toFixed(0)} KB
          </p>
          <ul className="findings">
            {report.findings.map((f, i) => <li key={i} className={f.level}>{f.level === "warn" ? "⚠ " : "ℹ "}{f.text}</li>)}
          </ul>
          <div className="actions">
            <button className="btn primary" onClick={() => void install()} disabled={busy}>Instalar</button>
            <button className="btn" onClick={() => void discard()} disabled={busy}>Descartar</button>
          </div>
        </div>
      )}

      {list === null && <p className="hint">Carregando…</p>}
      {list?.length === 0 && !report && <p className="hint">Nenhum plugin instalado.</p>}
      {list && list.length > 0 && (
        <div className="row-list">
          {list.map((p) => (
            <div key={p.name} className="row">
              <div className="grow">
                <strong>{p.name}</strong> <span className="muted small">v{p.version}</span>
                <div className="muted small">{p.description}</div>
                <div className="muted small">{p.skills.length} skills · {p.agents.length} subagentes · {p.mcpServers.length} MCP</div>
              </div>
              <button className={`switch ${p.enabled ? "on" : ""}`} role="switch" aria-checked={p.enabled} aria-label={`${p.enabled ? "Desligar" : "Ligar"} ${p.name}`} onClick={() => api.setPlugin(p.name, !p.enabled).then(load)} />
              <button className="btn sm danger" onClick={() => void remove(p)}>Remover</button>
            </div>
          ))}
        </div>
      )}
    </>
  );
}
