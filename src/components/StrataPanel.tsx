import { useEffect, useState } from "react";
import { api, type StrataStatus } from "../api";

const SUPPORT = { compativel: ["ok-text", "Compatível"], experimental: ["warn-text", "Experimental"], nao_compativel: ["error-text", "Não compatível"] } as const;
const FIT = { cabe: ["ok-text", "cabe"], apertado: ["warn-text", "apertado"], nao_cabe: ["error-text", "não cabe"] } as const;

/** Modo Strata: motor externo de inferência. O Zenith só diagnostica, estima o que cabe e liga o servidor local como provedor. */
export function StrataPanel({ onChanged }: { onChanged: () => void }) {
  const [st, setSt] = useState<StrataStatus | null>(null);
  const [url, setUrl] = useState("");
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [busy, setBusy] = useState(false);

  const load = () => api.strata().then((s) => { setSt(s); setUrl((u) => u || s.baseUrl); }).catch((e) => setMsg({ ok: false, text: (e as Error).message }));
  useEffect(() => { void load(); }, []);

  async function toggle(enabled: boolean) {
    setBusy(true);
    setMsg(null);
    try {
      await api.setStrata(enabled, url.trim() || undefined);
      onChanged();
      await load();
      setMsg({ ok: true, text: enabled ? "Modo Strata ligado: o provedor \"Strata (local)\" já aparece na lista de modelos." : "Modo Strata desligado." });
    } catch (e) {
      setMsg({ ok: false, text: (e as Error).message });
    } finally {
      setBusy(false);
    }
  }

  if (!st) return <div className="card"><p className="muted">{msg?.text ?? "Lendo o hardware…"}</p></div>;
  const [cls, label] = SUPPORT[st.diagnosis.support];
  return (
    <div className="card">
      <h3><span>Modo Strata</span></h3>
      <p className="hint">O <a href="https://github.com/Niko1221/Strata" target="_blank" rel="noreferrer">Strata</a> é um motor de inferência externo para GPUs de consumo (NVIDIA RTX, AMD Radeon, Intel Arc no Linux e Apple Silicon). Ele roda como servidor neste computador e o Zenith conversa com ele como com qualquer provedor. Nada é instalado ou executado por aqui.</p>

      <div className="row">
        <div className="grow">
          <div className="row-title">Seu hardware: <span className={cls}>{label}</span></div>
          <small>{st.hardware.gpus.length ? st.hardware.gpus.join(", ") : "nenhuma GPU detectada"} · {st.hardware.ramGb} GB de RAM{st.hardware.vramGb ? ` · ${st.hardware.vramGb} GB de VRAM` : ""} · {st.hardware.platform}/{st.hardware.arch}</small>
          <div className="muted small">{st.diagnosis.reason}</div>
        </div>
      </div>

      <p className="muted small">O que cabe neste computador ({st.fit[0]?.where}) — {st.fitSource.source}; atualizado em {st.fitSource.updated}. É só uma estimativa e não bloqueia nada.</p>
      <div className="row-list">
        {st.fit.map((f) => (
          <div key={f.label} className="row">
            <div className="grow"><div className="row-title">{f.label}</div><small>≈ {f.needGb} GB · {f.note}</small></div>
            <span className={FIT[f.fit][0]}>{FIT[f.fit][1]}</span>
          </div>
        ))}
      </div>

      <div className="row">
        <div className="grow">
          <div className="row-title">Servidor do Strata</div>
          <small className={st.probe.reachable ? "ok-text" : "muted"}>
            {st.probe.reachable ? `respondendo em ${st.baseUrl} · ${st.probe.models.length} modelo(s)${st.probe.models.length ? ": " + st.probe.models.slice(0, 4).join(", ") : ""}` : `não encontrado em ${st.baseUrl}${st.probe.error ? " (" + st.probe.error + ")" : ""}`}
          </small>
        </div>
        <button className="btn sm" onClick={() => void load()}>Testar de novo</button>
      </div>
      <label className="field"><span>Endereço do servidor (só local)</span>
        <input value={url} onChange={(e) => setUrl(e.target.value)} placeholder="http://127.0.0.1:8080/v1" />
      </label>
      <div className="actions">
        {st.enabled
          ? <button className="btn" disabled={busy} onClick={() => void toggle(false)}>Desligar o modo Strata</button>
          : <button className="btn primary" disabled={busy} onClick={() => void toggle(true)}>Ligar o modo Strata</button>}
      </div>
      {!st.probe.reachable && <p className="hint">{st.install}</p>}
      {msg && <div className={`banner ${msg.ok ? "info" : "danger"}`} role="status">{msg.text}</div>}
    </div>
  );
}
