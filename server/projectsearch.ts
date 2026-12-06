// Busca no projeto por relevância (BM25) em trechos de arquivos de texto e código.
// Funciona sem modelo e sem internet. Não é busca semântica por embeddings: acha trechos que usam as mesmas
// palavras da pergunta (com acentos e camelCase tratados), ordenados por relevância.
import fs from "node:fs";
import path from "node:path";

export interface Chunk {
  path: string;
  start: number;
  end: number;
  text: string;
  terms: Map<string, number>;
  len: number;
}

export interface SearchResult {
  path: string;
  start: number;
  end: number;
  score: number;
  text: string;
}

const SKIP_DIRS = new Set(["node_modules", ".git", "dist", "dist-server", "build", "out", "target", "release", "__pycache__", ".venv", "venv", "temporario", ".zenith-data", "models"]);
const TEXT_EXT = new Set([".md", ".txt", ".ts", ".tsx", ".js", ".jsx", ".mjs", ".cjs", ".json", ".py", ".go", ".rs", ".lua", ".rb", ".php", ".c", ".h", ".cpp", ".hpp", ".cc", ".cs", ".java", ".kt", ".swift", ".html", ".css", ".scss", ".yml", ".yaml", ".toml", ".xml", ".sql", ".sh", ".ps1", ".csv", ".ini", ".cfg", ".gd", ".log"]);
const MAX_FILES = 2500;
const MAX_FILE = 300_000;
const CHUNK_LINES = 40;
const STEP = 30;

const STOP = new Set(["the", "and", "for", "que", "uma", "com", "dos", "das", "para", "por", "como", "isso", "este", "esta", "nao", "mais", "sao", "foi", "ser", "tem", "are", "was", "with", "this", "that", "from"]);

export function tokenize(text: string): string[] {
  const spaced = text.replace(/([a-z0-9])([A-Z])/g, "$1 $2").replace(/_/g, " ");
  return spaced
    .toLowerCase()
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .split(/[^a-z0-9]+/)
    .filter((t) => t.length >= 2 && !STOP.has(t));
}

function* walk(dir: string, budget: { n: number }): Generator<string> {
  let entries: fs.Dirent[];
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    return;
  }
  for (const e of entries) {
    if (budget.n <= 0) return;
    const full = path.join(dir, e.name);
    if (e.isDirectory()) {
      if (!SKIP_DIRS.has(e.name) && !e.name.startsWith(".")) yield* walk(full, budget);
    } else if (TEXT_EXT.has(path.extname(e.name).toLowerCase())) {
      budget.n--;
      yield full;
    }
  }
}

export function chunkText(rel: string, text: string): Chunk[] {
  const lines = text.split(/\r?\n/);
  const chunks: Chunk[] = [];
  for (let s = 0; s < lines.length; s += STEP) {
    const slice = lines.slice(s, s + CHUNK_LINES);
    const body = slice.join("\n");
    if (!body.trim()) continue;
    const toks = tokenize(rel + " " + body);
    const terms = new Map<string, number>();
    for (const t of toks) terms.set(t, (terms.get(t) ?? 0) + 1);
    chunks.push({ path: rel, start: s + 1, end: s + slice.length, text: body, terms, len: toks.length || 1 });
    if (s + CHUNK_LINES >= lines.length) break;
  }
  return chunks;
}

interface Index {
  chunks: Chunk[];
  df: Map<string, number>;
  avgLen: number;
  stamp: Map<string, number>;
}

const cache = new Map<string, Index>();

function build(root: string): Index {
  const prev = cache.get(root);
  const stamp = new Map<string, number>();
  const files: string[] = [...walk(root, { n: MAX_FILES })];
  for (const f of files) {
    try {
      stamp.set(f, fs.statSync(f).mtimeMs);
    } catch {
      /* some arquivo some */
    }
  }
  // Reaproveita o índice se nenhum arquivo mudou.
  if (prev && prev.stamp.size === stamp.size && [...stamp].every(([f, m]) => prev.stamp.get(f) === m)) return prev;
  const chunks: Chunk[] = [];
  for (const f of files) {
    try {
      if ((stamp.get(f) ?? 0) === 0 || fs.statSync(f).size > MAX_FILE) continue;
      chunks.push(...chunkText(path.relative(root, f).replace(/\\/g, "/"), fs.readFileSync(f, "utf8")));
    } catch {
      /* ignora */
    }
  }
  const df = new Map<string, number>();
  for (const c of chunks) for (const t of c.terms.keys()) df.set(t, (df.get(t) ?? 0) + 1);
  const idx: Index = { chunks, df, avgLen: chunks.reduce((n, c) => n + c.len, 0) / (chunks.length || 1), stamp };
  cache.set(root, idx);
  return idx;
}

export function rank(idx: Pick<Index, "chunks" | "df" | "avgLen">, query: string, limit: number): SearchResult[] {
  const q = [...new Set(tokenize(query))];
  if (q.length === 0) return [];
  const N = idx.chunks.length;
  const k1 = 1.4;
  const b = 0.75;
  const scored: SearchResult[] = [];
  for (const c of idx.chunks) {
    let score = 0;
    for (const t of q) {
      const f = c.terms.get(t);
      if (!f) continue;
      const n = idx.df.get(t) ?? 0;
      const idf = Math.log(1 + (N - n + 0.5) / (n + 0.5));
      score += idf * ((f * (k1 + 1)) / (f + k1 * (1 - b + (b * c.len) / idx.avgLen)));
    }
    if (score > 0) scored.push({ path: c.path, start: c.start, end: c.end, score, text: c.text });
  }
  scored.sort((a, b2) => b2.score - a.score);
  // No máximo 2 trechos por arquivo, para a lista cobrir mais do projeto.
  const perFile = new Map<string, number>();
  const out: SearchResult[] = [];
  for (const r of scored) {
    const n = perFile.get(r.path) ?? 0;
    if (n >= 2) continue;
    perFile.set(r.path, n + 1);
    out.push(r);
    if (out.length >= limit) break;
  }
  return out;
}

export function searchProject(root: string, query: string, limit = 6): string {
  const idx = build(root);
  if (idx.chunks.length === 0) return "Nenhum arquivo de texto encontrado na pasta de trabalho.";
  const hits = rank(idx, query, limit);
  if (hits.length === 0) return `Nada relevante para "${query}" em ${idx.chunks.length} trechos. Tente outras palavras.`;
  return hits
    .map((h, i) => `${i + 1}. ${h.path}:${h.start}-${h.end}\n${h.text.split("\n").slice(0, 14).join("\n")}${h.text.split("\n").length > 14 ? "\n…" : ""}`)
    .join("\n\n");
}
