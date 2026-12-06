import { useEffect, useState } from "react";
import { api, type FluxStatus } from "../api";
import { FluxMemory } from "./FluxMemory";

const mb = (b: number) => (b / 1048576).toFixed(0) + " MB";

/** Zenith Flux: motor próprio para CPU, gráficos integrados e RAM. Instala o motor, mede, escolhe o perfil e liga o servidor local. */
export function FluxPanel({ onChanged }: { onChanged: () => void }) {
  const [st, setSt] = useState<FluxStatus | null>(null);
  const [model, setModel] = useState("");
  const [profile, setProfile] = useState("equilibrado");
  const [busy, setBusy] = useState(false);
  const [dirDraft, setDirDraft] = useState<string | null>(null);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);

  const load = () => api.flux().then((s) => {
    setSt(s);
    setModel((m) => m || (s.models.some((x) => x.name === s.prefs.model) ? s.prefs.model : s.models[0]?.name) || "");
    setProfile((p) => (p === "equilibrado" && s.prefs.profile ? s.prefs.profile : p));
  }).catch((e) => setMsg({ ok: false, text: (e as Error).message }));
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
  const enabled = st.prefs.enabled;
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

      <label className="field"><span>Pasta extra de modelos (opcional)</span>
        <div className="row">
          <input value={dirDraft ?? st.modelDirs.join("; ")} placeholder="Ex.: C:\ZenithModels (um SSD)" onChange={(e) => setDirDraft(e.target.value)} disabled={busy} />
          <button className="btn sm" disabled={busy || dirDraft === null} onClick={() => void act("Salvar pasta", () => api.fluxModelDirs(dirDraft!.split(";").map((d) => d.trim()).filter(Boolean)), "Pasta salva. Modelos nela têm prioridade sobre os de mesmo nome na pasta padrão.").then(() => setDirDraft(null))}>Salvar</button>
        </div>
        <small>Pasta padrão: {st.defaultModelsDir}. Separe várias pastas com ponto e vírgula. Se o mesmo arquivo existir nas duas, vale a da pasta extra (use isso para o modelo ficar num SSD).</small>
      </label>

      {st.models.length === 0 ? (
        <p className="hint">Nenhum modelo .gguf em models/. Baixe um em Modelos e provedores.</p>
      ) : (
        <>
          <label className="field"><span>Modelo</span>
            <select value={model} onChange={(e) => { setModel(e.target.value); if (enabled) void act("Trocar de modelo", () => api.fluxEnable(true, e.target.value, profile), "Modelo trocado. Ele carrega na próxima mensagem."); }} disabled={busy}>
              {st.models.map((m) => <option key={m.name} value={m.name}>{m.name} · {m.sizeGb} GB{m.moe ? ` · MoE (${m.experts} especialistas)` : ""}</option>)}
            </select>
          </label>
          {cur && cur.coldLoadSeconds >= 20 && (
            <p className="warn-text small">O disco da pasta de modelos lê cerca de {cur.readMBs} MB/s: o primeiro carregamento deste modelo leva uns {cur.coldLoadSeconds >= 90 ? `${Math.round(cur.coldLoadSeconds / 60)} min` : `${cur.coldLoadSeconds} s`} (depois, com o arquivo em cache e o motor ligado, é rápido). Num SSD interno seria muitas vezes mais rápido: mova a pasta de modelos para o SSD.</p>
          )}
          {cur && cur.sizeGb > st.ramGb * 0.75 && !st.memoryConfig.unified && <p className="warn-text small">Este modelo é maior que a RAM útil ({st.ramGb} GB): ele será lido do disco sob demanda e tende a ser bem lento. Nada foi medido para esse caso ainda.</p>}
          <label className="field"><span>Perfil</span>
            <select value={profile} onChange={(e) => { setProfile(e.target.value); if (enabled) void act("Trocar de perfil", () => api.fluxEnable(true, model, e.target.value), "Perfil trocado. Ele vale na próxima mensagem."); }} disabled={busy}>
              {st.profiles.map((p) => <option key={p.id} value={p.id}>{p.label}</option>)}
            </select>
            <small>{st.profiles.find((p) => p.id === profile)?.note}</small>
          </label>

          <FluxMemory st={st} model={model} profile={profile} onChange={() => void load()} onMsg={setMsg} />

          <label className="switch-row">
            <input type="checkbox" role="switch" aria-label="Zenith Flux ligado" checked={enabled} disabled={busy || tuning || (!enabled && (!model || !ready))}
              onChange={(e) => void act(e.target.checked ? "Ligar" : "Desligar", () => api.fluxEnable(e.target.checked, model, profile), e.target.checked ? "Zenith Flux ligado. Escolha \"Zenith Flux (local)\" no seletor de provedor do chat: o modelo carrega na primeira mensagem." : "Zenith Flux desligado. O motor foi encerrado e a memória foi liberada.")} />
            <span className="switch" aria-hidden="true" />
            <span><strong>{enabled ? "Ligado" : "Desligado"}</strong> · {st.engine === "off" ? "o motor não usa memória" : st.engine === "idle" ? "o modelo carrega quando você enviar a primeira mensagem" : st.engine === "loading" ? "carregando o modelo…" : "modelo carregado na memória"}</span>
          </label>
          {st.engine === "loading" && (
            <div className="phase-line loading" role="status">
              <span className="phase-dot" aria-hidden="true" />
              <span>Carregando o modelo… ~{st.load.percent}%</span><small className="muted"> · {st.load.stage} (estimativa pelo tempo e pela velocidade do disco)</small>
              <div className="dl-bar" role="progressbar" aria-label="Carga do modelo" aria-valuenow={st.load.percent} aria-valuemin={0} aria-valuemax={100}><div style={{ width: `${st.load.percent}%` }} /></div>
            </div>
          )}
          {st.load.status === "error" && st.engine !== "off" && <p className="error-text small">Não foi possível carregar o modelo: {st.load.error}</p>}
          <div className="actions">
            <button className="btn" disabled={busy || tuning || st.engine === "ready" || st.engine === "loading" || !model || !st.builds.cpu.installed} onClick={() => void act("Medir", () => api.fluxTune(model))}>{tuning ? `Medindo: ${st.tune?.step}…` : "Medir este modelo"}</button>
            {st.engine === "ready" && <small className="muted">Para medir, desligue a chave (a medição precisa da memória livre).</small>}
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
