import { useEffect, useRef, useState } from "react";
import { api } from "../api";
import { Icon } from "./Icons";

// A sessão e o texto ficam fora do componente: trocar de aba do painel não fecha o terminal.
const store: { key: string; id: string; text: string; next: number; alive: boolean; cwd: string; history: string[] } = { key: "", id: "", text: "", next: 0, alive: false, cwd: "", history: [] };

/** Terminal interativo na pasta de trabalho: o shell fica aberto, então cd, variáveis e processos longos continuam entre comandos. */
export function Terminal({ onClose, inline = false, conversationId = null }: { onClose: () => void; inline?: boolean; conversationId?: string | null }) {
  const key = conversationId ?? "";
  const [, tick] = useState(0);
  const [input, setInput] = useState("");
  const [err, setErr] = useState("");
  const [histPos, setHistPos] = useState(-1);
  const outRef = useRef<HTMLPreElement | null>(null);
  const rerender = () => tick((n) => n + 1);

  async function open() {
    setErr("");
    try {
      const r = await api.termStart(conversationId);
      Object.assign(store, { key, id: r.id, text: "", next: 0, alive: true, cwd: r.cwd });
      store.text = `Terminal aberto em ${r.cwd}\n`;
    } catch (e) {
      setErr((e as Error).message);
    }
    rerender();
  }

  // Abre uma sessão se não houver uma para esta conversa; depois busca a saída a cada 400 ms.
  useEffect(() => {
    if (store.key !== key || !store.id) open();
    let stop = false;
    const timer = setInterval(async () => {
      if (stop || !store.id) return;
      try {
        const r = await api.termOutput(store.id, store.next);
        if (r.text || r.alive !== store.alive) {
          store.text = (store.text + r.text).slice(-60000);
          store.next = r.next;
          store.alive = r.alive;
          rerender();
        }
      } catch {
        store.alive = false;
        rerender();
      }
    }, 400);
    return () => {
      stop = true;
      clearInterval(timer);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key]);

  useEffect(() => {
    outRef.current?.scrollTo({ top: outRef.current.scrollHeight });
  });

  async function send(command: string) {
    const c = command.trim();
    if (!c || !store.id) return;
    store.text += `PS> ${c}\n`;
    if (store.history[store.history.length - 1] !== c) store.history.push(c);
    setHistPos(-1);
    setInput("");
    try {
      await api.termInput(store.id, c);
    } catch (e) {
      store.text += `${(e as Error).message}\n`;
      store.alive = false;
    }
    rerender();
  }

  async function restart() {
    if (store.id) await api.termKill(store.id).catch(() => undefined);
    store.id = "";
    await open();
  }

  function onKey(e: React.KeyboardEvent<HTMLInputElement>) {
    if (e.key === "Enter") send(input);
    else if (e.key === "ArrowUp" && store.history.length) {
      const pos = histPos < 0 ? store.history.length - 1 : Math.max(0, histPos - 1);
      setHistPos(pos);
      setInput(store.history[pos]);
      e.preventDefault();
    } else if (e.key === "ArrowDown" && histPos >= 0) {
      const pos = histPos + 1;
      setHistPos(pos >= store.history.length ? -1 : pos);
      setInput(pos >= store.history.length ? "" : store.history[pos]);
      e.preventDefault();
    }
  }

  return (
    <section className={inline ? "terminal inline" : "terminal"}>
      {!inline && (
        <header>
          <strong>Terminal</strong>
          <button className="btn sm ghost" onClick={onClose} title="Fechar terminal">Fechar</button>
        </header>
      )}
      <pre className="term-output" ref={outRef}>{store.text}{!store.alive && store.id ? "\n[o terminal foi encerrado]\n" : ""}</pre>
      <div className="term-quick">
        {["git status --short", "git log --oneline -5", "npm test"].map((c) => (
          <button key={c} disabled={!store.alive} onClick={() => send(c)}>{c}</button>
        ))}
        <span className="grow" />
        <button onClick={() => { store.text = ""; rerender(); }} title="Limpar a tela">Limpar</button>
        <button onClick={restart} title="Encerra o terminal (e o que estiver rodando nele) e abre outro"><Icon name="refresh" size={12} /> Reiniciar</button>
      </div>
      {err && <div className="error">{err}</div>}
      <div className="term-input">
        <input value={input} placeholder={store.alive ? "comando (↑ ↓ para o histórico)" : "terminal encerrado"} onChange={(e) => setInput(e.target.value)} onKeyDown={onKey} disabled={!store.alive} aria-label="Comando" spellCheck={false} />
        <button className="btn sm" onClick={() => send(input)} disabled={!store.alive || !input.trim()}>Enviar</button>
      </div>
    </section>
  );
}
