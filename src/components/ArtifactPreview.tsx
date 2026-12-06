import { useMemo, useState } from "react";
import { Icon } from "./Icons";

interface Version {
  at: number;
  label: string;
  html: string;
}

/** Identificador estável do artefato (para guardar as versões): hash simples do texto original. */
function hashOf(text: string): string {
  let h = 5381;
  for (let i = 0; i < text.length; i++) h = ((h << 5) + h + text.charCodeAt(i)) | 0;
  return (h >>> 0).toString(36);
}

const loadVersions = (key: string): Version[] => {
  try {
    return JSON.parse(localStorage.getItem(`zenith-art:${key}`) ?? "[]");
  } catch {
    return [];
  }
};

/** Pré-visualização isolada de HTML ou SVG (artefato), com edição ao vivo e versões guardadas neste computador. */
export function ArtifactPreview({ html, onClose }: { html: string; onClose: () => void }) {
  const key = useMemo(() => hashOf(html), [html]);
  const [source, setSource] = useState(html);
  const [applied, setApplied] = useState(html);
  const [editing, setEditing] = useState(false);
  const [versions, setVersions] = useState<Version[]>(() => loadVersions(key));
  const title = /<title>(.*?)<\/title>/i.exec(applied)?.[1] ?? (/^\s*<svg/i.test(applied) ? "Imagem SVG" : "Pré-visualização");
  const dirty = source !== applied;
  // SVG solto é centralizado numa página branca; HTML completo vai como está.
  const doc = /^\s*<svg/i.test(applied) ? `<!doctype html><meta charset="utf-8"><body style="margin:0;min-height:100vh;display:grid;place-items:center;background:#fff">${applied}</body>` : applied;

  function saveVersion() {
    const label = `Versão ${versions.length + 1}`;
    const next = [...versions, { at: Date.now(), label, html: source }].slice(-20);
    localStorage.setItem(`zenith-art:${key}`, JSON.stringify(next));
    setVersions(next);
    setApplied(source);
  }

  function openTab() {
    const url = URL.createObjectURL(new Blob([doc], { type: "text/html" }));
    window.open(url, "_blank", "noopener");
    setTimeout(() => URL.revokeObjectURL(url), 60_000);
  }
  function download() {
    const isSvg = /^\s*<svg/i.test(applied);
    const a = document.createElement("a");
    a.href = URL.createObjectURL(new Blob([applied], { type: isSvg ? "image/svg+xml" : "text/html" }));
    a.download = `${title.replace(/[^\w\- ]+/g, "").trim() || "pagina"}.${isSvg ? "svg" : "html"}`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 10_000);
  }

  return (
    <div className="overlay" onClick={onClose}>
      <div className="modal artifact" onClick={(e) => e.stopPropagation()} role="dialog" aria-label={title}>
        <header>
          <strong className="ellipsis">{title}</strong>
          <span className="spacer" />
          {versions.length > 0 && (
            <select className="version-select" value="" onChange={(e) => { const v = versions[Number(e.target.value)]; if (v) { setSource(v.html); setApplied(v.html); setEditing(true); } }} aria-label="Versões guardadas">
              <option value="">Versões ({versions.length})</option>
              {versions.map((v, i) => <option key={v.at} value={i}>{v.label} · {new Date(v.at).toLocaleString("pt-BR", { day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit" })}</option>)}
            </select>
          )}
          <button className={`btn sm ${editing ? "" : "ghost"}`} onClick={() => setEditing((v) => !v)}>{editing ? "Ocultar código" : "Editar"}</button>
          {editing && <button className="btn sm" onClick={() => setApplied(source)} disabled={!dirty} title="Atualiza a pré-visualização com o código editado">Atualizar</button>}
          {editing && <button className="btn sm primary" onClick={saveVersion} title="Guarda esta versão neste computador">Salvar versão</button>}
          <button className="btn sm ghost" onClick={() => navigator.clipboard?.writeText(applied)}><Icon name="copy" size={14} /> Copiar código</button>
          <button className="btn sm ghost" onClick={download}><Icon name="down" size={14} /> Baixar</button>
          <button className="btn sm ghost" onClick={openTab}><Icon name="external" size={14} /> Nova aba</button>
          <button className="icon-btn" onClick={onClose} title="Fechar" aria-label="Fechar"><Icon name="x" size={16} /></button>
        </header>
        <div className={`artifact-body ${editing ? "split" : ""}`}>
          {editing && <textarea className="artifact-source" value={source} onChange={(e) => setSource(e.target.value)} spellCheck={false} aria-label="Código do artefato" />}
          <iframe title={title} sandbox="allow-scripts allow-forms allow-modals" srcDoc={doc} />
        </div>
      </div>
    </div>
  );
}

/** Extrai blocos ```html e ```svg de uma resposta. */
export function htmlBlocks(text: string): string[] {
  const out: string[] = [];
  const re = /```(?:html|svg)\s*\n([\s\S]*?)```/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(text))) out.push(m[1]);
  return out;
}
