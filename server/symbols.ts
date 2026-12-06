// "Ir para a definição" sem servidor de linguagem: procura onde um nome é declarado nos arquivos da pasta,
// com padrões por linguagem (TS/JS, Python, C/C++/C#/Java, Go, Rust, Lua, PHP, Ruby). É uma aproximação por texto:
// acerta declarações comuns, mas não resolve sobrecargas nem tipos como um LSP de verdade.
import fs from "node:fs";
import path from "node:path";

export interface SymbolHit {
  path: string;
  line: number;
  text: string;
  kind: string;
}

const SKIP_DIRS = new Set(["node_modules", ".git", "dist", "dist-server", "build", "out", "target", "release", "__pycache__", ".venv", "venv", "temporario", ".zenith-data"]);
const MAX_FILE = 400_000;
const MAX_FILES = 4000;

const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** Padrões de declaração do nome `n` por extensão; o grupo "kind" indica o tipo. */
function patterns(ext: string, n: string): { re: RegExp; kind: string }[] {
  const id = esc(n);
  const ts = [
    { re: new RegExp(`^\\s*(?:export\\s+)?(?:default\\s+)?(?:declare\\s+)?(?:abstract\\s+)?(class|interface|enum|namespace)\\s+${id}\\b`), kind: "tipo" },
    { re: new RegExp(`^\\s*(?:export\\s+)?type\\s+${id}\\b`), kind: "tipo" },
    { re: new RegExp(`^\\s*(?:export\\s+)?(?:default\\s+)?(?:async\\s+)?function\\*?\\s+${id}\\b`), kind: "função" },
    { re: new RegExp(`^\\s*(?:export\\s+)?(?:const|let|var)\\s+${id}\\b`), kind: "variável" },
    { re: new RegExp(`^\\s*(?:public\\s+|private\\s+|protected\\s+|static\\s+|readonly\\s+|async\\s+|get\\s+|set\\s+)*${id}\\s*(?:<[^>]*>)?\\s*\\([^)]*\\)\\s*(?::[^={]+)?\\s*\\{`), kind: "método" },
  ];
  switch (ext) {
    case ".ts": case ".tsx": case ".js": case ".jsx": case ".mjs": case ".cjs": return ts;
    case ".py": return [{ re: new RegExp(`^\\s*(?:async\\s+)?def\\s+${id}\\b`), kind: "função" }, { re: new RegExp(`^\\s*class\\s+${id}\\b`), kind: "tipo" }, { re: new RegExp(`^${id}\\s*=`), kind: "variável" }];
    case ".go": return [{ re: new RegExp(`^\\s*func\\s+(?:\\([^)]*\\)\\s*)?${id}\\b`), kind: "função" }, { re: new RegExp(`^\\s*type\\s+${id}\\b`), kind: "tipo" }, { re: new RegExp(`^\\s*(?:var|const)\\s+${id}\\b`), kind: "variável" }];
    case ".rs": return [{ re: new RegExp(`^\\s*(?:pub(?:\\([^)]*\\))?\\s+)?(?:async\\s+)?fn\\s+${id}\\b`), kind: "função" }, { re: new RegExp(`^\\s*(?:pub\\s+)?(?:struct|enum|trait|type|mod|const|static)\\s+${id}\\b`), kind: "tipo" }];
    case ".lua": return [{ re: new RegExp(`^\\s*(?:local\\s+)?function\\s+(?:[\\w.:]*[.:])?${id}\\b`), kind: "função" }, { re: new RegExp(`^\\s*(?:local\\s+)?${id}\\s*=`), kind: "variável" }];
    case ".rb": return [{ re: new RegExp(`^\\s*def\\s+(?:self\\.)?${id}\\b`), kind: "função" }, { re: new RegExp(`^\\s*(?:class|module)\\s+${id}\\b`), kind: "tipo" }];
    case ".php": return [{ re: new RegExp(`^\\s*(?:public\\s+|private\\s+|protected\\s+|static\\s+)*function\\s+${id}\\b`), kind: "função" }, { re: new RegExp(`^\\s*(?:abstract\\s+|final\\s+)?(?:class|interface|trait)\\s+${id}\\b`), kind: "tipo" }];
    case ".c": case ".h": case ".cpp": case ".hpp": case ".cc": case ".cxx": case ".cs": case ".java": case ".kt": case ".swift": case ".gd":
      return [
        { re: new RegExp(`^\\s*(?:template\\s*<[^>]*>\\s*)?(?:public\\s+|private\\s+|protected\\s+|internal\\s+|static\\s+|final\\s+|abstract\\s+|partial\\s+|sealed\\s+|struct\\s+|class\\s+|enum\\s+|interface\\s+|typedef\\s+)+${id}\\b`), kind: "tipo" },
        { re: new RegExp(`^\\s*(?:func|fun|def)\\s+${id}\\b`), kind: "função" },
        { re: new RegExp(`^\\s*(?:[\\w:<>,*&\\[\\]~]+[\\s*&]+)+(?:\\w+::)?${id}\\s*\\([^;]*$`), kind: "função" },
        { re: new RegExp(`^\\s*#define\\s+${id}\\b`), kind: "macro" },
      ];
    default: return [];
  }
}

const EXTS = new Set([".ts", ".tsx", ".js", ".jsx", ".mjs", ".cjs", ".py", ".go", ".rs", ".lua", ".rb", ".php", ".c", ".h", ".cpp", ".hpp", ".cc", ".cxx", ".cs", ".java", ".kt", ".swift", ".gd"]);

function* walk(dir: string, budget: { n: number }): Generator<string> {
  let entries: fs.Dirent[];
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    return;
  }
  for (const e of entries) {
    if (budget.n <= 0) return;
    if (e.name.startsWith(".") && e.isDirectory()) continue;
    const full = path.join(dir, e.name);
    if (e.isDirectory()) {
      if (!SKIP_DIRS.has(e.name)) yield* walk(full, budget);
    } else if (EXTS.has(path.extname(e.name).toLowerCase())) {
      budget.n--;
      yield full;
    }
  }
}

/** Declarações de `name` na pasta, com o arquivo de origem (`from`, opcional) primeiro. */
export function findDefinitions(root: string, name: string, from?: string, limit = 20): SymbolHit[] {
  if (!/^[A-Za-z_$][\w$]*$/.test(name)) return [];
  const hits: SymbolHit[] = [];
  for (const file of walk(root, { n: MAX_FILES })) {
    let text: string;
    try {
      if (fs.statSync(file).size > MAX_FILE) continue;
      text = fs.readFileSync(file, "utf8");
    } catch {
      continue;
    }
    if (!text.includes(name)) continue;
    const pats = patterns(path.extname(file).toLowerCase(), name);
    const lines = text.split(/\r?\n/);
    for (let i = 0; i < lines.length; i++) {
      if (!lines[i].includes(name)) continue;
      const hit = pats.find((p) => p.re.test(lines[i]));
      if (hit) hits.push({ path: path.relative(root, file).replace(/\\/g, "/"), line: i + 1, text: lines[i].trim().slice(0, 160), kind: hit.kind });
    }
  }
  const origin = (from ?? "").replace(/\\/g, "/");
  return hits.sort((a, b) => Number(b.path === origin) - Number(a.path === origin) || a.path.localeCompare(b.path) || a.line - b.line).slice(0, limit);
}
