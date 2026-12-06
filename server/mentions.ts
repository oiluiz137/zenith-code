// Menções com @: o usuário escreve @caminho/do/arquivo (ou @pasta/) e o conteúdo vai junto para o modelo.
import fs from "node:fs";
import path from "node:path";
import { isDocument, extractDocumentFile } from "./documents.ts";

const SKIP = new Set(["node_modules", ".git", "dist", "dist-server", "build", "out", "target", "release", "__pycache__", ".venv", "venv", "temporario", ".zenith-data", "models"]);
const MAX_FILE = 60_000;
const MAX_TOTAL = 120_000;
const MAX_MENTIONS = 8;

/** Arquivos da pasta cujo caminho contém a busca (sem acentos, sem diferenciar maiúsculas); os que começam pelo nome vêm primeiro. */
export function findFiles(root: string, query: string, limit = 12): string[] {
  const norm = (s: string) => s.toLowerCase().normalize("NFD").replace(/[̀-ͯ]/g, "");
  const q = norm(query.replace(/\\/g, "/"));
  const out: { rel: string; score: number }[] = [];
  let seen = 0;
  const walk = (dir: string) => {
    if (seen > 6000) return;
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const e of entries) {
      if (e.name.startsWith(".") || SKIP.has(e.name)) continue;
      const full = path.join(dir, e.name);
      const rel = path.relative(root, full).replace(/\\/g, "/");
      seen++;
      const n = norm(rel);
      if (!q || n.includes(q)) {
        const name = norm(e.name);
        // Nome que começa com a busca, depois nome que contém, depois só o caminho; arquivos antes de pastas em cada grupo.
        const tier = name.startsWith(q) ? 0 : name.includes(q) ? 1 : 2;
        out.push({ rel: e.isDirectory() ? rel + "/" : rel, score: tier * 10 + (e.isDirectory() ? 0.5 : 0) + rel.length / 1000 });
      }
      if (e.isDirectory()) walk(full);
    }
  };
  walk(root);
  return out.sort((a, b) => a.score - b.score).slice(0, limit).map((x) => x.rel);
}

export interface MentionResult {
  /** Texto de contexto com o conteúdo das menções (vazio se não houve nenhuma válida). */
  context: string;
  /** Caminhos que foram lidos. */
  used: string[];
  /** Menções que não puderam ser lidas, com o motivo. */
  skipped: { path: string; reason: string }[];
}

/** Acha @menções válidas no texto e lê os arquivos (ou lista as pastas) dentro da pasta de trabalho. */
export async function expandMentions(text: string, workspace: string): Promise<MentionResult> {
  const result: MentionResult = { context: "", used: [], skipped: [] };
  const re = /(?:^|\s)@([^\s@"'`<>|*?]+)/g;
  const found = new Set<string>();
  let m: RegExpExecArray | null;
  while ((m = re.exec(text)) && found.size < MAX_MENTIONS) found.add(m[1].replace(/[.,;:!?)]+$/, "").replace(/\\/g, "/"));
  const root = path.resolve(workspace);
  const parts: string[] = [];
  let total = 0;
  for (const rel of found) {
    const abs = path.resolve(root, rel);
    if (abs !== root && !abs.startsWith(root + path.sep)) {
      result.skipped.push({ path: rel, reason: "fora da pasta de trabalho" });
      continue;
    }
    let stat: fs.Stats;
    try {
      stat = fs.statSync(abs);
    } catch {
      continue; // "@fulano" sem arquivo com esse nome: é só uma arroba no texto
    }
    if (stat.isDirectory()) {
      const names = fs.readdirSync(abs, { withFileTypes: true }).filter((e) => !e.name.startsWith(".") && !SKIP.has(e.name)).slice(0, 80).map((e) => (e.isDirectory() ? e.name + "/" : e.name));
      parts.push(`Pasta @${rel}:\n${names.join("\n")}`);
      result.used.push(rel);
      continue;
    }
    if (stat.size > 1_000_000) {
      result.skipped.push({ path: rel, reason: "arquivo grande demais (mais de 1 MB)" });
      continue;
    }
    let body: string;
    if (isDocument(abs)) {
      try {
        body = await extractDocumentFile(abs);
      } catch (e) {
        result.skipped.push({ path: rel, reason: (e as Error).message });
        continue;
      }
    } else {
      const buf = fs.readFileSync(abs);
      if (buf.subarray(0, 4000).includes(0)) {
        result.skipped.push({ path: rel, reason: "arquivo binário" });
        continue;
      }
      body = buf.toString("utf8");
    }
    const room = Math.min(MAX_FILE, MAX_TOTAL - total);
    if (room <= 0) {
      result.skipped.push({ path: rel, reason: "limite total de menções atingido" });
      continue;
    }
    const cut = body.length > room;
    if (cut) body = body.slice(0, room);
    total += body.length;
    parts.push(`Arquivo @${rel}${cut ? " (cortado, use read_file para o resto)" : ""}:\n\`\`\`\n${body}\n\`\`\``);
    result.used.push(rel);
  }
  if (parts.length) result.context = `O usuário mencionou estes itens com @; o conteúdo está abaixo.\n\n${parts.join("\n\n")}`;
  return result;
}
