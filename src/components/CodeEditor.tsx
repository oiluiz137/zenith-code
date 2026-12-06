import { useEffect, useRef, useState } from "react";
import type * as Monaco from "monaco-editor";
import { api } from "../api";
import { Icon } from "./Icons";
import { askConfirm } from "./Dialogs";

type M = typeof Monaco;
let monacoPromise: Promise<M> | null = null;
let providerRegistered = false;
// O provedor de definições é global; estes valores dizem de qual conversa e arquivo vem o pedido.
const ctx = { conversationId: null as string | null, from: "" };
const meta = new Map<string, { mtime: number; savedVersion: number }>();

function load(): Promise<M> {
  monacoPromise ??= import("../monacoSetup").then((m) => m.monaco as unknown as M);
  return monacoPromise;
}

const uriFor = (m: M, path: string) => m.Uri.from({ scheme: "zenith", path: "/" + path.replace(/\\/g, "/") });
const pathOf = (uri: Monaco.Uri) => uri.path.replace(/^\//, "");

function languageFor(m: M, path: string): string {
  const ext = "." + (path.split(".").pop() ?? "").toLowerCase();
  const found = m.languages.getLanguages().find((l) => l.extensions?.includes(ext));
  return found?.id ?? "plaintext";
}

async function ensureModel(m: M, conversationId: string | null, path: string): Promise<Monaco.editor.ITextModel> {
  const uri = uriFor(m, path);
  const existing = m.editor.getModel(uri);
  if (existing) return existing;
  const f = await api.file(path, conversationId ?? undefined);
  const model = m.editor.createModel(f.content, languageFor(m, path), uri);
  meta.set(path, { mtime: f.mtime ?? 0, savedVersion: model.getAlternativeVersionId() });
  return model;
}

function registerDefinitions(m: M) {
  if (providerRegistered) return;
  providerRegistered = true;
  m.languages.registerDefinitionProvider("*", {
    async provideDefinition(model, position) {
      const word = model.getWordAtPosition(position);
      if (!word) return null;
      try {
        const hits = await api.symbols(word.word, ctx.from, ctx.conversationId ?? undefined);
        const out: Monaco.languages.Location[] = [];
        for (const h of hits.slice(0, 8)) {
          const target = await ensureModel(m, ctx.conversationId, h.path);
          out.push({ uri: target.uri, range: new m.Range(h.line, 1, h.line, target.getLineMaxColumn(h.line)) });
        }
        return out;
      } catch {
        return null;
      }
    },
  });
}

/** Editor de código (Monaco) em tela cheia: abas, salvar com Ctrl+S, ir para a definição com F12 ou Ctrl+clique. */
export function CodeEditor({ conversationId, initialPath, theme, onClose, onNotice }: { conversationId: string | null; initialPath: string; theme: "claro" | "escuro"; onClose: () => void; onNotice: (m: string) => void }) {
  const host = useRef<HTMLDivElement | null>(null);
  const editorRef = useRef<Monaco.editor.IStandaloneCodeEditor | null>(null);
  const monacoRef = useRef<M | null>(null);
  const opener = useRef<Monaco.IDisposable | null>(null);
  const [tabs, setTabs] = useState<string[]>([]);
  const [current, setCurrent] = useState(initialPath.replace(/\\/g, "/"));
  const [dirty, setDirty] = useState<Record<string, boolean>>({});
  const [status, setStatus] = useState("Carregando o editor…");
  const [conflict, setConflict] = useState(false);

  ctx.conversationId = conversationId;
  ctx.from = current;

  function refreshDirty(m: M) {
    const next: Record<string, boolean> = {};
    for (const model of m.editor.getModels()) {
      const p = pathOf(model.uri);
      const info = meta.get(p);
      if (info) next[p] = model.getAlternativeVersionId() !== info.savedVersion;
    }
    setDirty(next);
  }

  async function show(rawPath: string) {
    const path = rawPath.replace(/\\/g, "/");
    const m = monacoRef.current;
    const ed = editorRef.current;
    if (!m || !ed) return;
    try {
      const model = await ensureModel(m, conversationId, path);
      ed.setModel(model);
      setCurrent(path);
      setTabs((t) => (t.includes(path) ? t : [...t, path]));
      setStatus("");
      setConflict(false);
    } catch (e) {
      setStatus((e as Error).message);
    }
  }

  async function save() {
    const m = monacoRef.current;
    const model = editorRef.current?.getModel();
    if (!m || !model) return;
    const p = pathOf(model.uri);
    try {
      const r = await api.saveFile(p, model.getValue(), conversationId ?? undefined, meta.get(p)?.mtime);
      meta.set(p, { mtime: r.mtime, savedVersion: model.getAlternativeVersionId() });
      refreshDirty(m);
      setConflict(false);
      onNotice(`Salvo: ${p}`);
    } catch (e) {
      const msg = (e as Error).message;
      setStatus(msg);
      setConflict(/mudou no disco/.test(msg));
    }
  }

  async function reload() {
    const m = monacoRef.current;
    const model = editorRef.current?.getModel();
    if (!m || !model) return;
    const p = pathOf(model.uri);
    const f = await api.file(p, conversationId ?? undefined);
    model.setValue(f.content);
    meta.set(p, { mtime: f.mtime ?? 0, savedVersion: model.getAlternativeVersionId() });
    refreshDirty(m);
    setStatus("");
    setConflict(false);
  }

  useEffect(() => {
    let disposed = false;
    load().then(async (m) => {
      if (disposed || !host.current) return;
      monacoRef.current = m;
      registerDefinitions(m);
      const ed = m.editor.create(host.current, {
        theme: theme === "escuro" ? "zenith-dark" : "zenith-light",
        automaticLayout: true,
        fontFamily: "Cascadia Code, Consolas, monospace",
        fontSize: 13.5,
        minimap: { enabled: true },
        scrollBeyondLastLine: false,
        tabSize: 2,
        wordWrap: "off",
        renderWhitespace: "selection",
        smoothScrolling: true,
      });
      editorRef.current = ed;
      ed.addCommand(m.KeyMod.CtrlCmd | m.KeyCode.KeyS, () => void save());
      ed.onDidChangeModel((e) => {
        if (e.newModelUrl) {
          const p = pathOf(e.newModelUrl);
          setCurrent(p);
          setTabs((t) => (t.includes(p) ? t : [...t, p]));
        }
      });
      ed.onDidChangeModelContent(() => refreshDirty(m));
      // F12 / Ctrl+clique em outro arquivo: abre o arquivo numa aba e leva o cursor até a linha.
      opener.current = m.editor.registerEditorOpener({
        openCodeEditor: (_src, resource, sel) => {
          if (resource.scheme !== "zenith") return false;
          const line = sel ? ("startLineNumber" in sel ? sel.startLineNumber : sel.lineNumber) : 1;
          void show(pathOf(resource)).then(() => {
            editorRef.current?.revealLineInCenter(line);
            editorRef.current?.setPosition({ lineNumber: line, column: 1 });
            editorRef.current?.focus();
          });
          return true;
        },
      });
      await show(initialPath);
    });
    return () => {
      disposed = true;
      const ed = editorRef.current;
      editorRef.current = null;
      opener.current?.dispose();
      ed?.dispose();
      // Os modelos ficam guardados entre aberturas; ao fechar o editor eles são descartados.
      monacoRef.current?.editor.getModels().forEach((md) => md.dispose());
      meta.clear();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    monacoRef.current?.editor.setTheme(theme === "escuro" ? "zenith-dark" : "zenith-light");
  }, [theme]);

  const anyDirty = Object.values(dirty).some(Boolean);

  async function requestClose() {
    if (anyDirty && !(await askConfirm({ title: "Fechar o editor", message: "Há alterações não salvas. Fechar mesmo assim?", confirm: "Fechar sem salvar", danger: true }))) return;
    onClose();
  }

  return (
    <div className="overlay" onMouseDown={(e) => e.target === e.currentTarget && void requestClose()}>
      <div className="modal code-editor" role="dialog" aria-label="Editor de código">
        <header>
          <div className="editor-tabs" role="tablist">
            {tabs.map((p) => (
              <button key={p} role="tab" aria-selected={p === current} className={p === current ? "on" : ""} onClick={() => void show(p)} title={p}>
                <span className="ellipsis">{p.split("/").pop()}</span>
                {dirty[p] && <span className="dot-dirty" title="Alterações não salvas" />}
              </button>
            ))}
          </div>
          <span className="spacer" />
          <button className="btn sm" onClick={() => void save()} disabled={!dirty[current]} title="Salvar (Ctrl+S)">Salvar</button>
          <button className="icon-btn" onClick={() => void requestClose()} title="Fechar o editor" aria-label="Fechar o editor"><Icon name="x" size={16} /></button>
        </header>
        {(status || conflict) && (
          <div className="editor-status">
            <span className="grow">{status}</span>
            {conflict && <button className="btn sm" onClick={() => void reload()}>Recarregar do disco</button>}
          </div>
        )}
        <div className="editor-host" ref={host} />
        <footer className="editor-foot">
          <span className="grow ellipsis" title={current}>{current}</span>
          <span className="muted small">F12 ou Ctrl+clique: ir para a definição · Ctrl+S: salvar</span>
        </footer>
      </div>
    </div>
  );
}
