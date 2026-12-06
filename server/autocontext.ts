// Contexto automático para modelos locais pequenos: eles inventam arquivos em vez de chamar list_dir/read_file.
// Antes do primeiro turno o app mostra a estrutura da pasta e o conteúdo dos arquivos citados no pedido.
import fs from "node:fs";
import path from "node:path";

const IGNORED = new Set(["node_modules", ".git", "dist", "build", ".zenith", "__pycache__", ".venv", "venv", ".next", "target", ".idea", ".vscode"]);
const MAX_TREE = 40;
const MAX_FILES = 3;
const MAX_FILE_CHARS = 6000;
const MAX_SCAN = 2000;

/** Lista (relativa, com "/") os arquivos da pasta até `depth` níveis, ignorando pastas de dependências e build. */
export function walkFiles(root: string, depth = 3, limit = MAX_SCAN): string[] {
  const out: string[] = [];
  const visit = (dir: string, rel: string, level: number) => {
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name));
    } catch {
      return;
    }
    for (const e of entries) {
      if (out.length >= limit) return;
      const r = rel ? `${rel}/${e.name}` : e.name;
      if (e.isDirectory()) {
        if (!IGNORED.has(e.name) && level < depth) visit(path.join(dir, e.name), r, level + 1);
      } else if (e.isFile()) out.push(r);
    }
  };
  visit(root, "", 1);
  return out;
}

/** Estrutura da pasta em linhas, no máximo MAX_TREE: pastas primeiro nível a nível, arquivos soltos primeiro. */
export function workspaceTree(root: string): string {
  let top: fs.Dirent[];
  try {
    top = fs.readdirSync(root, { withFileTypes: true }).filter((e) => !IGNORED.has(e.name)).sort((a, b) => Number(b.isFile()) - Number(a.isFile()) || a.name.localeCompare(b.name));
  } catch {
    return "";
  }
  if (!top.length) return "(a pasta está vazia)";
  const lines: string[] = [];
  for (const e of top) {
    if (lines.length >= MAX_TREE) break;
    if (e.isFile()) lines.push(`- ${e.name}`);
    else {
      const inner = walkFiles(path.join(root, e.name), 2, 6);
      lines.push(`- ${e.name}/${inner.length ? ` (${inner.slice(0, 5).join(", ")}${inner.length > 5 ? ", …" : ""})` : ""}`);
    }
  }
  if (top.length > lines.length) lines.push(`- … e mais ${top.length - lines.length} itens`);
  return lines.join("\n");
}

const FILE_TOKEN = /[\w@./\\-]+\.[A-Za-z0-9]{1,8}\b/g;

/** Arquivos da pasta citados no pedido (por caminho relativo ou só pelo nome), no máximo `max`. */
export function mentionedFiles(text: string, root: string, max = MAX_FILES): string[] {
  const tokens = [...new Set((text.match(FILE_TOKEN) ?? []).map((t) => t.replace(/\\/g, "/").replace(/^\.\//, "")))];
  if (!tokens.length) return [];
  const base = path.resolve(root);
  let all: string[] | null = null;
  const found: string[] = [];
  for (const t of tokens) {
    if (found.length >= max) break;
    const abs = path.resolve(base, t);
    if (abs.startsWith(base + path.sep) && fs.existsSync(abs) && fs.statSync(abs).isFile()) {
      found.push(path.relative(base, abs).replace(/\\/g, "/"));
      continue;
    }
    all ??= walkFiles(base);
    const hit = all.find((f) => f === t || f.endsWith(`/${t}`));
    if (hit) found.push(hit);
  }
  return [...new Set(found)];
}

function readText(abs: string): string | null {
  try {
    const buf = fs.readFileSync(abs);
    if (buf.subarray(0, 4000).includes(0)) return null; // binário
    return buf.toString("utf8");
  } catch {
    return null;
  }
}

export interface AutoContext {
  text: string;
  /** Arquivos cujo conteúdo foi incluído. */
  files: string[];
}

/** Monta a mensagem de contexto automático; `text` vem vazio se não há nada útil a mostrar. */
export function buildAutoContext(request: string, root: string): AutoContext {
  const tree = workspaceTree(root);
  if (!tree) return { text: "", files: [] };
  const files: string[] = [];
  const blocks: string[] = [];
  for (const rel of mentionedFiles(request, root)) {
    const content = readText(path.join(root, rel));
    if (content === null) continue;
    files.push(rel);
    const cut = content.length > MAX_FILE_CHARS;
    blocks.push(`Arquivo ${rel}${cut ? ` (primeiros ${MAX_FILE_CHARS} caracteres)` : ""}:\n\`\`\`\n${cut ? content.slice(0, MAX_FILE_CHARS) : content}\n\`\`\``);
  }
  const head = "Contexto automático (o app leu isto agora; é a realidade da pasta, não invente nada fora daqui):";
  const how = files.length ? "Use edit_file com trechos exatos destes arquivos para alterar; use write_file para criar arquivos novos." : "Para ver o conteúdo de um arquivo, chame read_file.";
  return { text: [head, "Estrutura da pasta de trabalho:", tree, ...blocks, how].join("\n\n"), files };
}
