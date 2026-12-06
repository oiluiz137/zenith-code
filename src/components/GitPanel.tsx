import { useEffect, useState } from "react";
import { api, type GitInfoData } from "../api";
import { Icon } from "./Icons";
import { askConfirm, askText } from "./Dialogs";

type Status = Awaited<ReturnType<typeof api.gitStatus>>;

/** Git pelo app: ramo, arquivos, commit (com sugestão de mensagem), histórico, push e pull request. */
export function GitPanel({ conversationId, streaming, providerId, model, onNotice }: { conversationId: string | null; streaming: boolean; providerId: string; model: string; onNotice: (m: string) => void }) {
  const conv = conversationId ?? undefined;
  const [info, setInfo] = useState<GitInfoData | null>(null);
  const [status, setStatus] = useState<Status | null>(null);
  const [log, setLog] = useState<{ hash: string; subject: string; author: string; when: string }[]>([]);
  const [picked, setPicked] = useState<Record<string, boolean>>({});
  const [message, setMessage] = useState("");
  const [diff, setDiff] = useState<{ path: string; text: string } | null>(null);
  const [busy, setBusy] = useState("");
  const [err, setErr] = useState("");

  async function load() {
    const [i, s, l] = await Promise.all([
      api.gitInfo(conv).catch(() => null),
      api.gitStatus(conv).catch(() => null),
      api.gitLog(conv).catch(() => []),
    ]);
    setInfo(i);
    setStatus(s);
    setLog(l);
    if (s) setPicked((prev) => Object.fromEntries(s.files.map((f) => [f.path, prev[f.path] ?? true])));
  }
  useEffect(() => {
    load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [conversationId, streaming]);

  async function run(label: string, fn: () => Promise<{ message: string }>, done?: (m: string) => void) {
    setBusy(label);
    setErr("");
    try {
      const r = await fn();
      onNotice(r.message?.split("\n")[0] || "Pronto.");
      done?.(r.message);
    } catch (e) {
      setErr((e as Error).message);
    } finally {
      setBusy("");
      load();
    }
  }

  if (!info || !status) return <p className="hint">Carregando…</p>;

  if (!info.isRepo) {
    return (
      <>
        <p className="hint">Esta pasta ainda não é um repositório git.</p>
        <button className="btn sm" disabled={!!busy} onClick={() => run("init", () => api.gitAction("init", { conversationId }))}>Iniciar repositório git</button>
        {err && <div className="error">{err}</div>}
      </>
    );
  }

  const files = status.files;
  const chosen = files.filter((f) => picked[f.path]).map((f) => f.path);

  return (
    <>
      <div className="rrow">
        <Icon name="branch" size={15} />
        <select className="git-branch" value={info.branch ?? ""} onChange={(e) => run("switch", () => api.gitAction("switch", { conversationId, name: e.target.value }))} disabled={!!busy || info.branches.length === 0} aria-label="Ramo">
          {!info.branch && <option value="">(sem ramo)</option>}
          {info.branches.map((b) => <option key={b} value={b}>{b}</option>)}
        </select>
        <button className="link" disabled={!!busy || !info.hasCommits} title={info.hasCommits ? "Criar um ramo novo a partir daqui" : "Faça o primeiro commit antes de criar ramos"} onClick={async () => {
          const name = await askText({ title: "Novo ramo", label: "Nome do ramo", placeholder: "ex.: feat/minha-ideia", confirm: "Criar" });
          if (name) run("branch", () => api.gitAction("branch", { conversationId, name }));
        }}>+ Novo ramo</button>
      </div>

      <div className="rrow small muted">
        <span className="grow ellipsis" title={info.remote ?? ""}>{info.remote ? `origin: ${info.remote.replace(/^https?:\/\//, "")}` : "sem repositório remoto (origin)"}</span>
        {info.ahead > 0 && <span title="Commits ainda não enviados">↑{info.ahead}</span>}
        {info.behind > 0 && <span title="Commits novos no remoto">↓{info.behind}</span>}
      </div>

      <div className="rrow">
        <strong className="grow">Alterações ({files.length})</strong>
        <button className="link" onClick={load}>Atualizar</button>
      </div>
      {files.length === 0 && <p className="hint">Nenhuma alteração.</p>}
      {files.map((f) => (
        <div key={f.path + f.status} className="rrow git-file">
          <input type="checkbox" checked={!!picked[f.path]} onChange={(e) => setPicked({ ...picked, [f.path]: e.target.checked })} aria-label={`Incluir ${f.path}`} />
          <span className={`git-st st-${f.status.charAt(0)}`}>{f.status}</span>
          <button className="grow ellipsis link-plain" title={f.path} onClick={() => api.gitDiff(f.path, conv).then((r) => setDiff({ path: f.path, text: r.diff })).catch(() => setDiff({ path: f.path, text: "Não foi possível ler a diferença." }))}>{f.path}</button>
        </div>
      ))}
      {diff && (
        <div className="diff-box">
          <div className="rrow"><strong className="grow ellipsis">{diff.path}</strong><button className="link" onClick={() => setDiff(null)}>Fechar</button></div>
          <pre className="diff">
            {diff.text.split("\n").map((l, i) => (
              <span key={i} className={l.startsWith("+") && !l.startsWith("+++") ? "add" : l.startsWith("-") && !l.startsWith("---") ? "del" : l.startsWith("@@") ? "hunk" : ""}>{l}{"\n"}</span>
            ))}
          </pre>
        </div>
      )}

      {files.length > 0 && (
        <div className="git-commit">
          <textarea rows={3} value={message} onChange={(e) => setMessage(e.target.value)} placeholder="Mensagem do commit" aria-label="Mensagem do commit" />
          <div className="rrow">
            <button className="btn sm ghost" disabled={!!busy} onClick={() => run("suggest", () => api.gitAction("suggest", { conversationId, providerId, model }), (m) => setMessage(m))} title="O modelo escolhido descreve as alterações">
              {busy === "suggest" ? "Pensando…" : "Sugerir mensagem"}
            </button>
            <span className="grow" />
            <button className="btn sm primary" disabled={!!busy || !message.trim() || chosen.length === 0} onClick={() => run("commit", () => api.gitAction("commit", { conversationId, message, files: chosen }), () => setMessage(""))}>
              Commit ({chosen.length})
            </button>
          </div>
          {!info.userName && <p className="hint">O git ainda não sabe quem você é. Se o commit falhar, rode no terminal: <code>git config --global user.name "Seu Nome"</code> e <code>git config --global user.email voce@exemplo.com</code>.</p>}
        </div>
      )}

      {info.hasCommits && (
        <div className="rrow">
          <button className="btn sm" disabled={!!busy || !info.remote} title={info.remote ? "Enviar os commits deste ramo para o origin" : "Este repositório não tem remoto (origin)"} onClick={async () => {
            if (await askConfirm({ title: "Enviar ao remoto", message: `Enviar o ramo "${info.branch}" para ${info.remote}? Isso publica os commits no repositório remoto.`, confirm: "Enviar" })) run("push", () => api.gitAction("push", { conversationId }));
          }}>{busy === "push" ? "Enviando…" : "Push"}</button>
          {info.ghAvailable && info.remote && info.branch && info.branch !== "main" && info.branch !== "master" && (
            <button className="btn sm" disabled={!!busy} onClick={async () => {
              const title = await askText({ title: "Abrir pull request", label: "Título", initial: log[0]?.subject ?? "", confirm: "Criar PR" });
              if (!title) return;
              if (await askConfirm({ title: "Criar pull request", message: `Criar o pull request "${title}" a partir de "${info.branch}" no GitHub? O ramo precisa ter sido enviado com Push.`, confirm: "Criar" }))
                run("pr", () => api.gitAction("pr", { conversationId, title, body: "" }), (m) => onNotice(m));
            }}>Abrir PR</button>
          )}
        </div>
      )}
      {err && <div className="error">{err}</div>}

      {log.length > 0 && (
        <>
          <strong className="rsub">Histórico</strong>
          {log.map((c) => (
            <div key={c.hash} className="rrow git-log" title={`${c.author}, ${c.when}`}>
              <code>{c.hash}</code>
              <span className="grow ellipsis">{c.subject}</span>
              <span className="muted small">{c.when}</span>
            </div>
          ))}
        </>
      )}
    </>
  );
}
