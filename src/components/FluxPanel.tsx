import { useEffect, useState } from "react";
import { api, type FluxStatus } from "../api";

const mb = (b: number) => (b / 1048576).toFixed(0) + " MB";

/** Zenith Flux: motor próprio para CPU, gráficos integrados e RAM. Instala o motor, mede, escolhe o perfil e liga o servidor local. */
export function FluxPanel({ onChanged }: { onChanged: () => void }) {
  const [st, setSt] = useState<FluxStatus | null>(null);
  const [model, setModel] = useState("");
  const [profile, setProfile] = useState("equilibrado");
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);

  const load = () => api.flux().then((s) => { setSt(s); setModel((m) => m || s.models[0]?.name || ""); }).catch((e) => setMsg({ ok: false, text: (e as Error).message }));
  useEffect(() => {
    void load();
    const t = setInterval(() => void load(), 1500);
    return () => clearInterval(t);
  }, []);

  async function act(label: string, fn: () => Promise<unknown>, done?: string) {
    setBusy(true);
    setMsg(null);
    try {
      await fn();
      if (done) setMsg({ ok: true, text: done });
      onChanged();
    } catch (e) {
      setMsg({ ok: false, text: `${label}: ${(e as Error).message}` });
    } finally {
      setBusy(false);
      void load();
    }
  }

  if (!st) return <div className="card"><p className="muted">{msg?.text ?? "Lendo o estado do motor…"}</p></div>;
  const cur = st.models.find((m) => m.name === model);
  const installing = st.install?.status === "running";
  const tuning = st.tune?.status === "running";
  const tune = (st.tune?.model === model && st.tune.status !== "running" ? st.tune : null)?.rows ?? cur?.tune?.rows ?? [];
  const best = (st.tune?.model === model ? st.tune.best : undefined) ?? cur?.tune?.best;
  const needsBackend = st.profiles.find((p) => p.id === profile)?.backend ?? "cpu";
  const ready = st.builds[needsBackend].installed;

  return (
    <div className="card">
      <h3><span>Zenith Flux</span></h3>
      <p className="hint">Motor para <strong>CPU, gráficos integrados e RAM</strong>. Usa o llama.cpp oficial (versão {st.tag}, SHA-256 conferido antes de rodar), escolhe os parâmetros para este computador e liga um servidor local só neste PC. Os números abaixo são <strong>medidos aqui</strong>, não promessas.</p>

      <div className="row-list">
        {(["cpu", "vulkan"] as const).map((k) => (
          <div key={k} className="row">
            <div className="grow">
              <div className="row-title">{k === "cpu" ? "Motor de CPU" : "Motor para gráficos integrados (Vulkan)"}</div>
              <small>{st.builds[k].installed ? "instalado" : `não instalado · download de ${st.builds[k].mb} MB do GitHub oficial do llama.cpp`}</small>
              {st.install?.kind === k && st.install.status === "running" && <div className="dl-bar" role="progressbar" aria-label="Instalação"><div style={{ width: `${Math.min(100, (st.install.received / st.install.total) * 100)}%` }} /></div>}
              {st.install?.kind === k && st.install.status === "running" && <small>{mb(st.install.received)} de {mb(st.install.total)}</small>}
              {st.install?.kind === k && st.install.status === "error" && <small className="error-text">{st.install.error}</small>}
            </div>
            {!st.builds[k].installed && <button className="btn sm" disabled={busy || installing || !st.downloadSupported} onClick={() => void act("Instalar", () => api.fluxInstall(k))}>{installing && st.install?.kind === k ? "Baixando…" : "Instalar"}</button>}
          </div>
        ))}
        {!st.downloadSupported && <p className="hint">O download automático só existe para Windows x64. Nos outros sistemas, instale o llama.cpp e deixe o <code>llama-server</code> no PATH.</p>}
      </div>

      {st.models.length === 0 ? (
        <p className="hint">Nenhum modelo .gguf em models/. Baixe um em Modelos e provedores.</p>
      ) : (
        <>
          <label className="field"><span>Modelo</span>
            <select value={model} onChange={(e) => setModel(e.target.value)} disabled={!!st.running}>
              {st.models.map((m) => <option key={m.name} value={m.name}>{m.name} · {m.sizeGb} GB{m.moe ? ` · MoE (${m.experts} especialistas)` : ""}</option>)}
            </select>
          </label>
          {cur && cur.coldLoadSeconds >= 20 && (
            <p className="warn-text small">O disco da pasta de modelos lê cerca de {cur.readMBs} MB/s: o primeiro carregamento deste modelo leva uns {cur.coldLoadSeconds >= 90 ? `${Math.round(cur.coldLoadSeconds / 60)} min` : `${cur.coldLoadSeconds} s`} (depois, com o arquivo em cache e o motor ligado, é rápido). Num SSD interno seria muitas vezes mais rápido: mova a pasta de modelos para o SSD.</p>
          )}
          {cur && cur.sizeGb > st.ramGb * 0.75 &&<p className="warn-text small">Este modelo é maior que a RAM útil ({st.ramGb} GB): ele será lido do disco sob demanda e tende a ser bem lento. Nada foi medido para esse caso ainda.</p>}
          <label className="field"><span>Perfil</span>
            <select value={profile} onChange={(e) => setProfile(e.target.value)} disabled={!!st.running}>
              {st.profiles.map((p) => <option key={p.id} value={p.id}>{p.label}</option>)}
            </select>
            <small>{st.profiles.find((p) => p.id === profile)?.note}</small>
          </label>

          <div className="actions">
            {st.running ? (
              <button className="btn" disabled={busy} onClick={() => void act("Parar", () => api.fluxStop(), "Motor parado.")}>Parar o motor</button>
            ) : (
              <button className="btn primary" disabled={busy || !model || !ready || tuning} onClick={() => void act("Iniciar", () => api.fluxStart(model, profile), "Motor ligado. Escolha \"Zenith Flux (local)\" no seletor de provedor do chat.")}>{busy ? "Carregando o modelo…" : "Iniciar o motor"}</button>
            )}
            <button className="btn" disabled={busy || tuning || !!st.running || !model || !st.builds.cpu.installed} onClick={() => void act("Medir", () => api.fluxTune(model))}>{tuning ? `Medindo: ${st.tune?.step}…` : "Medir este modelo"}</button>
          </div>
          {!ready && <p className="hint">Instale o motor {needsBackend === "cpu" ? "de CPU" : "Vulkan"} acima para usar este perfil.</p>}
          {st.running && <p className="ok-text small">Rodando: {st.running.model} · perfil {st.running.profile} · porta {st.running.port}</p>}

          {tune.length > 0 && (
            <>
              <p className="muted small">Medido neste computador (prompt em tokens/s, geração em tokens/s, e tempo estimado para 1000 tokens de prompt + 200 de resposta):</p>
              <div className="row-list">
                {tune.map((r) => (
                  <div key={r.id} className="row">
                    <div className="grow"><div className="row-title">{r.label}{best === r.id ? " · mais rápido no total" : ""}</div><small>prompt {r.ppTps} · geração {r.tgTps} tokens/s</small></div>
                    <span className={best === r.id ? "ok-text" : "muted"}>{r.seconds} s</span>
                  </div>
                ))}
              </div>
            </>
          )}
          {st.tune?.status === "error" && <p className="error-text small">{st.tune.error}</p>}
        </>
      )}
      {msg && <div className={`banner ${msg.ok ? "info" : "danger"}`} role="status">{msg.text}</div>}
    </div>
  );
}
