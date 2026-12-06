import { useEffect, useRef, useState } from "react";
import { Terminal as XTerm } from "@xterm/xterm";
import { FitAddon } from "@xterm/addon-fit";
import "@xterm/xterm/css/xterm.css";
import { api } from "../api";
import { Icon } from "./Icons";

interface Tab {
  id: string;
  title: string;
  term: XTerm;
  fit: FitAddon;
  next: number;
  alive: boolean;
  code: number | null;
  /** Entradas pendentes: mantém a ordem das teclas enviadas ao servidor. */
  sending: Promise<unknown>;
}
interface Group { tabs: Tab[]; active: string; cwd: string; counter: number }

// Os terminais ficam fora do componente: trocar de aba do painel não fecha o shell nem apaga a tela.
const groups = new Map<string, Group>();

function themeFromCss() {
  const css = getComputedStyle(document.documentElement);
  const v = (name: string, fallback: string) => css.getPropertyValue(name).trim() || fallback;
  return { background: v("--bg", "#111"), foreground: v("--ink", "#ddd"), cursor: v("--accent", "#ddd"), selectionBackground: v("--hover", "#444") };
}

function createTab(id: string, title: string): Tab {
  const term = new XTerm({ fontFamily: 'Consolas, "Cascadia Mono", monospace', fontSize: 13, cursorBlink: true, scrollback: 5000, allowProposedApi: true, theme: themeFromCss() });
  const fit = new FitAddon();
  term.loadAddon(fit);
  const tab: Tab = { id, title, term, fit, next: 0, alive: true, code: null, sending: Promise.resolve() };
  // Cada tecla vai ao shell do servidor, na ordem em que foi digitada.
  term.onData((data) => {
    tab.sending = tab.sending.then(() => api.termInput(id, data)).catch(() => { tab.alive = false; });
  });
  term.onResize(({ cols, rows }) => { void api.termResize(id, cols, rows).catch(() => undefined); });
  // Ctrl+C com texto selecionado copia; Ctrl+V cola (sem seleção, Ctrl+C continua sendo interrupção).
  term.attachCustomKeyEventHandler((e) => {
    if (e.type !== "keydown" || !e.ctrlKey) return true;
    if (e.key.toLowerCase() === "c" && term.hasSelection()) {
      void navigator.clipboard.writeText(term.getSelection());
      return false;
    }
    if (e.key.toLowerCase() === "v") {
      void navigator.clipboard.readText().then((t) => term.paste(t)).catch(() => undefined);
      return false;
    }
    return true;
  });
  return tab;
}

/** Terminal de verdade (PTY): abas, cores, vim/top, Ctrl+C. A tela é desenhada pelo xterm.js. */
export function Terminal({ onClose, inline = false, conversationId = null }: { onClose: () => void; inline?: boolean; conversationId?: string | null }) {
  const key = conversationId ?? "";
  const [, tick] = useState(0);
  const [err, setErr] = useState("");
  const host = useRef<HTMLDivElement | null>(null);
  const rerender = () => tick((n) => n + 1);

  const group = (): Group => {
    let g = groups.get(key);
    if (!g) {
      g = { tabs: [], active: "", cwd: "", counter: 0 };
      groups.set(key, g);
    }
    return g;
  };

  async function openTab() {
    setErr("");
    const g = group();
    try {
      const r = await api.termStart(conversationId);
      g.cwd = r.cwd;
      g.counter++;
      const tab = createTab(r.id, `${shellName(r.shell)} ${g.counter}`);
      g.tabs.push(tab);
      g.active = tab.id;
    } catch (e) {
      setErr((e as Error).message);
    }
    rerender();
  }

  // Abre a primeira aba se não houver nenhuma para esta conversa.
  useEffect(() => {
    const g = group();
    if (g.tabs.length === 0) void openTab();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key]);

  // Busca a saída de todas as abas (a ativa e as demais), 8 vezes por segundo.
  useEffect(() => {
    let stop = false;
    let busy = false;
    const timer = setInterval(async () => {
      if (stop || busy) return;
      busy = true;
      for (const t of group().tabs) {
        try {
          const r = await api.termOutput(t.id, t.next);
          if (r.text) t.term.write(r.text);
          t.next = r.next;
          if (r.alive !== t.alive || r.code !== t.code) {
            t.alive = r.alive;
            t.code = r.code;
            if (!r.alive) t.term.write(`\r\n\x1b[2m[shell encerrado${r.code != null ? ` com código ${r.code}` : ""}]\x1b[0m\r\n`);
            rerender();
          }
        } catch {
          if (t.alive) {
            t.alive = false;
            rerender();
          }
        }
      }
      busy = false;
    }, 120);
    return () => {
      stop = true;
      clearInterval(timer);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key]);

  // Encaixa a aba ativa no contêiner e acompanha o redimensionamento do painel.
  const active = group().tabs.find((t) => t.id === group().active) ?? null;
  useEffect(() => {
    const el = host.current;
    if (!el || !active) return;
    el.replaceChildren();
    if (active.term.element) el.appendChild(active.term.element);
    else active.term.open(el);
    const refit = () => {
      try {
        if (el.clientWidth > 40 && el.clientHeight > 40) active.fit.fit();
      } catch {
        // contêiner oculto: tenta de novo no próximo redimensionamento
      }
    };
    refit();
    active.term.focus();
    const ro = new ResizeObserver(refit);
    ro.observe(el);
    return () => ro.disconnect();
  }, [active, key]);

  async function closeTab(id: string) {
    const g = group();
    const t = g.tabs.find((x) => x.id === id);
    if (!t) return;
    await api.termKill(id).catch(() => undefined);
    t.term.dispose();
    g.tabs = g.tabs.filter((x) => x.id !== id);
    if (g.active === id) g.active = g.tabs[g.tabs.length - 1]?.id ?? "";
    if (g.tabs.length === 0) await openTab();
    else rerender();
  }

  const g = group();
  return (
    <section className={inline ? "terminal inline" : "terminal"}>
      <header className="term-tabs" role="tablist" aria-label="Abas do terminal">
        {g.tabs.map((t) => (
          <span key={t.id} className={`term-tab ${t.id === g.active ? "on" : ""} ${t.alive ? "" : "dead"}`}>
            <button role="tab" aria-selected={t.id === g.active} onClick={() => { g.active = t.id; rerender(); }}>{t.title}{t.alive ? "" : " (encerrado)"}</button>
            <button className="x" aria-label={`Fechar ${t.title}`} title="Fechar esta aba (encerra o shell)" onClick={() => void closeTab(t.id)}>×</button>
          </span>
        ))}
        <button className="btn sm ghost" onClick={() => void openTab()} title="Nova aba" aria-label="Nova aba"><Icon name="plus" size={12} /></button>
        <span className="grow" />
        {!inline && <button className="btn sm ghost" onClick={onClose} title="Fechar terminal">Fechar</button>}
      </header>
      {err && <div className="error">{err}</div>}
      <div className="term-host" ref={host} />
      <div className="term-quick">
        {["git status --short", "git log --oneline -5", "npm test"].map((c) => (
          <button key={c} disabled={!active?.alive} onClick={() => { if (active) { void api.termInput(active.id, c + "\r"); active.term.focus(); } }}>{c}</button>
        ))}
        <span className="grow" />
        <span className="muted small">{g.cwd}</span>
      </div>
    </section>
  );
}

const shellName = (file: string) => file.replace(/\.exe$/i, "").split(/[\\/]/).pop() ?? "shell";
