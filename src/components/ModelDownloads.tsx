import { useEffect, useRef, useState } from "react";
import { api, type DownloadJob, type ModelInspection } from "../api";
import { askConfirm } from "./Dialogs";

const gb = (b: number) => (b / 1024 ** 3).toFixed(b >= 1024 ** 3 ? 1 : 2) + " GB";
const mbps = (b: number) => (b / 1024 ** 2).toFixed(1) + " MB/s";
const eta = (j: DownloadJob) => {
  if (!j.speed || !j.total) return "";
  const s = Math.round((j.total - j.received) / j.speed);
  return s >= 3600 ? `${Math.floor(s / 3600)} h ${Math.round((s % 3600) / 60)} min` : s >= 60 ? `${Math.round(s / 60)} min` : `${s} s`;
};

/** Baixar modelos .gguf do Hugging Face: cole o endereço do modelo, escolha o arquivo e acompanhe o progresso. */
export function ModelDownloads({ onFinished }: { onFinished?: () => void }) {
  const [source, setSource] = useState("");
  const [busy, setBusy] = useState(false);
  const [found, setFound] = useState<ModelInspection | null>(null);
  const [jobs, setJobs] = useState<DownloadJob[]>([]);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const done = useRef(new Set<string>());
  const [installed, setInstalled] = useState<{ name: string; size: number; loaded: boolean }[]>([]);
  const loadInstalled = () => api.localModels().then(setInstalled).catch(() => undefined);
  useEffect(() => { void loadInstalled(); }, [jobs.filter((j) => j.status === "done").length]);

  async function remove(m: { name: string; size: number; loaded: boolean }) {
    const ok = await askConfirm({ title: "Remover modelo", message: `Apagar "${m.name}" (${gb(m.size)}) do disco? Para usar de novo será preciso baixar outra vez.${m.loaded ? " Ele está carregado na memória e será descarregado." : ""}`, confirm: "Apagar", danger: true });
    if (!ok) return;
    try {
      await api.removeLocalModel(m.name);
      setMsg({ ok: true, text: `Modelo removido: ${m.name}` });
      onFinished?.();
    } catch (e) {
      setMsg({ ok: false, text: (e as Error).message });
    }
    void loadInstalled();
  }

  // Acompanha os downloads: a cada segundo enquanto houver algum em andamento.
  useEffect(() => {
    let stop = false;
    const tick = async () => {
      try {
        const list = await api.modelDownloads();
        if (stop) return;
        setJobs(list);
        for (const j of list) if (j.status === "done" && !done.current.has(j.id)) { done.current.add(j.id); onFinished?.(); }
      } catch {
        // servidor indisponível: tenta de novo
      }
    };
    void tick();
    const t = setInterval(tick, 1000);
    return () => { stop = true; clearInterval(t); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  async function inspect() {
    setBusy(true);
    setMsg(null);
    setFound(null);
    try {
      const r = await api.inspectModel(source.trim());
      setFound(r);
      if (r.files.length === 0) setMsg({ ok: false, text: "Esse repositório não tem arquivos .gguf. Procure uma versão \"GGUF\" do modelo." });
    } catch (e) {
      setMsg({ ok: false, text: (e as Error).message });
    } finally {
      setBusy(false);
    }
  }

  async function start(file: string) {
    if (!found) return;
    setMsg(null);
    try {
      await api.startModelDownload(found.repo, file);
      setJobs(await api.modelDownloads());
    } catch (e) {
      setMsg({ ok: false, text: (e as Error).message });
    }
  }

  const running = jobs.some((j) => j.status === "running");
  return (
    <div className="card">
      <h3><span>Baixar modelo (Hugging Face)</span></h3>
      <p className="hint">Cole o endereço da página do modelo (ex.: <code>https://huggingface.co/Qwen/Qwen3-8B-GGUF</code>) ou <code>dono/repositório</code>. Só repositórios públicos e arquivos .gguf; nada seu é enviado.</p>
      <div className="rrow">
        <input className="grow" value={source} onChange={(e) => setSource(e.target.value)} placeholder="https://huggingface.co/dono/repositorio-GGUF" aria-label="Endereço do modelo" onKeyDown={(e) => e.key === "Enter" && source.trim() && !busy && void inspect()} />
        <button className="btn" onClick={() => void inspect()} disabled={busy || !source.trim()}>{busy ? "Buscando…" : "Buscar arquivos"}</button>
      </div>
      {msg && <div className={`banner ${msg.ok ? "info" : "danger"}`} role="status">{msg.text}</div>}

      {installed.length > 0 && (
        <>
          <p className="muted small">Instalados em models/ ({installed.length})</p>
          <div className="row-list">
            {installed.map((m) => (
              <div key={m.name} className="row">
                <div className="grow">
                  <div className="row-title ellipsis" title={m.name}>{m.name}</div>
                  <small>{gb(m.size)}{m.loaded ? " · carregado na memória" : ""}</small>
                </div>
                <button className="btn sm danger" onClick={() => void remove(m)} aria-label={`Remover ${m.name}`}>Remover</button>
              </div>
            ))}
          </div>
        </>
      )}

      {found && found.files.length > 0 && (
        <>
          <p className="muted small">Este computador: {found.fit.ramGb.toFixed(1)} GB de RAM, {found.fit.freeDiskGb.toFixed(0)} GB livres em disco.</p>
          <div className="row-list">
            {found.files.map((f) => {
              const name = f.path.split("/").pop() ?? f.path;
              const have = found.installed.includes(name);
              const tooBig = f.size > found.fit.ramGb * 1024 ** 3 * 0.9;
              const noDisk = found.fit.freeDiskGb > 0 && f.size > (found.fit.freeDiskGb - 1) * 1024 ** 3;
              const active = jobs.some((j) => j.name === name && j.status === "running");
              return (
                <div key={f.path} className="row">
                  <div className="grow">
                    <div className="row-title ellipsis" title={f.path}>{f.path}{found.file === f.path ? " ← do endereço" : ""}</div>
                    <small>
                      {gb(f.size)}
                      {tooBig && <span className="warn-text"> · maior que a sua RAM: vai rodar lento, lendo do disco</span>}
                      {noDisk && <span className="warn-text"> · não cabe no disco livre</span>}
                    </small>
                  </div>
                  <button className="btn sm" disabled={have || active || noDisk} onClick={() => void start(f.path)}>{have ? "Já instalado" : active ? "Baixando…" : "Baixar"}</button>
                </div>
              );
            })}
          </div>
        </>
      )}

      {jobs.length > 0 && (
        <div className="row-list">
          {jobs.map((j) => {
            const pct = j.total ? Math.min(100, (j.received / j.total) * 100) : 0;
            return (
              <div key={j.id} className="row dl-row">
                <div className="grow">
                  <div className="row-title ellipsis" title={j.name}>{j.name}</div>
                  {j.status === "running" && (
                    <>
                      <div className="dl-bar" role="progressbar" aria-valuenow={Math.round(pct)} aria-valuemin={0} aria-valuemax={100} aria-label={`Download de ${j.name}`}><div style={{ width: `${pct}%` }} /></div>
                      <small>{gb(j.received)} de {j.total ? gb(j.total) : "?"} · {pct.toFixed(0)}%{j.speed ? ` · ${mbps(j.speed)}` : ""}{eta(j) ? ` · faltam ${eta(j)}` : ""}</small>
                    </>
                  )}
                  {j.status === "done" && <small className="ok-text">Pronto: {gb(j.total || j.received)}. Já aparece na lista de modelos locais.</small>}
                  {j.status === "error" && <small className="error-text">{j.error}</small>}
                  {j.status === "canceled" && <small>Cancelado em {gb(j.received)}. Baixe de novo para retomar de onde parou.</small>}
                </div>
                {j.status === "running" ? (
                  <button className="btn sm" onClick={() => api.cancelModelDownload(j.id).then(() => api.modelDownloads().then(setJobs))}>Parar</button>
                ) : (
                  <button className="btn sm" onClick={() => api.cancelModelDownload(j.id, true).then(() => api.modelDownloads().then(setJobs))} title={j.status === "done" ? "Tirar da lista" : "Tirar da lista e apagar o arquivo parcial"}>{j.status === "done" ? "Ok" : "Descartar"}</button>
                )}
              </div>
            );
          })}
        </div>
      )}
      {running && <p className="hint">Pode fechar esta janela: o download continua enquanto o Zenith estiver aberto, e pode ser retomado se for interrompido.</p>}
    </div>
  );
}
