// Skills no formato SKILL.md: pasta com um arquivo SKILL.md (frontmatter com name e description) e recursos opcionais.
// Procuradas em <workspace>/.zenith/skills/ e em <app>/skills/.
import fs from "node:fs";
import path from "node:path";
import { BUNDLED_SKILLS } from "./paths.ts";
import { pluginSubdirs } from "./plugins.ts";

export interface Skill {
  name: string;
  description: string;
  body: string;
  dir: string;
}

export function loadSkills(workspace: string): Skill[] {
  const roots = [path.join(workspace, ".zenith", "skills"), BUNDLED_SKILLS, ...pluginSubdirs("skills")];
  const found: Skill[] = [];
  for (const root of roots) {
    if (!fs.existsSync(root)) continue;
    for (const entry of fs.readdirSync(root, { withFileTypes: true })) {
      if (!entry.isDirectory()) continue;
      const file = path.join(root, entry.name, "SKILL.md");
      if (!fs.existsSync(file)) continue;
      const skill = parseSkill(fs.readFileSync(file, "utf8"), path.join(root, entry.name));
      if (skill && !found.some((s) => s.name === skill.name)) found.push(skill);
    }
  }
  return found;
}

export function parseSkill(text: string, dir: string): Skill | null {
  const match = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?([\s\S]*)$/.exec(text);
  if (!match) return null;
  const meta: Record<string, string> = {};
  for (const line of match[1].split(/\r?\n/)) {
    const idx = line.indexOf(":");
    if (idx > 0) meta[line.slice(0, idx).trim()] = line.slice(idx + 1).trim().replace(/^["']|["']$/g, "");
  }
  if (!meta.name || !meta.description) return null;
  return { name: meta.name, description: meta.description, body: match[2].trim(), dir };
}

/** Índice das skills para o prompt. `lean` (modelos locais, que leem o prompt devagar): descrições curtas e no máximo `maxItems` skills; o resto se acessa pelo nome em load_skill. */
export function skillsIndex(skills: Skill[], lean?: { maxDesc: number; maxItems: number }): string {
  if (!skills.length) return "Nenhuma skill instalada.";
  if (!lean) return skills.map((s) => `- ${s.name}: ${s.description}`).join("\n");
  const cut = (t: string) => (t.length <= lean.maxDesc ? t : `${t.slice(0, lean.maxDesc).replace(/\s+\S*$/, "")}…`);
  const shown = skills.slice(0, lean.maxItems).map((s) => `- ${s.name}: ${cut(s.description)}`);
  const hidden = skills.length - shown.length;
  return [...shown, ...(hidden > 0 ? [`(+${hidden} skills: use load_skill com o nome, ou /skills para listar)`] : [])].join("\n");
}

const plain = (s: string) => s.toLowerCase().normalize("NFD").replace(/[̀-ͯ]/g, "");
const STOP = new Set(["para", "como", "com", "uma", "que", "the", "and", "use", "usar", "this", "when", "from", "pelo", "pela", "meu", "minha"]);
// Plural simples ("testes" ~ "teste", "falhas" ~ "falha") para casar palavras do pedido com a descrição.
const stem = (w: string) => (w.length > 4 ? w.replace(/(es|s)$/, "") : w);
const words = (s: string) => plain(s).split(/[^a-z0-9]+/).filter((w) => w.length > 3 && !STOP.has(w)).map(stem);

/** Relevância (0 = nenhuma) de uma skill para o pedido: nome citado vale muito; palavras em comum com nome e descrição somam. */
export function skillScore(skill: Skill, query: string): number {
  const q = plain(query);
  let score = q.includes(plain(skill.name)) ? 20 : 0;
  const nameWords = new Set(words(skill.name));
  const descWords = new Set(words(skill.description));
  for (const w of new Set(words(query))) {
    if (nameWords.has(w)) score += 3;
    else if (descWords.has(w)) score += 1;
  }
  return score;
}

/** As skills mais relevantes ao pedido que ainda não estão no índice do prompt (o índice enxuto corta o resto). */
export function relevantSkills(skills: Skill[], query: string, exclude: Iterable<string> = [], max = 3): Skill[] {
  const skip = new Set(exclude);
  return skills
    .filter((s) => !skip.has(s.name))
    .map((s) => ({ s, score: skillScore(s, query) }))
    .filter((x) => x.score >= 2)
    .sort((a, b) => b.score - a.score)
    .slice(0, max)
    .map((x) => x.s);
}

/** Nomes das skills que o índice enxuto mostra (as `maxItems` primeiras). */
export const leanShown = (skills: Skill[], maxItems: number) => skills.slice(0, maxItems).map((s) => s.name);

const NAME_RE =/^[a-z0-9][a-z0-9-]{0,62}$/;

export function validSkillName(name: string): boolean {
  return NAME_RE.test(name);
}

/** Pasta de uma skill do projeto (editável): <workspace>/.zenith/skills/<nome>. */
export function projectSkillDir(workspace: string, name: string): string {
  return path.join(workspace, ".zenith", "skills", name);
}

/** Texto completo do SKILL.md e de onde ele vem ("projeto" = editável, "app" = vem com o Zenith). */
export function readSkillFile(workspace: string, name: string): { content: string; origin: "projeto" | "app" } | null {
  for (const [dir, origin] of [[projectSkillDir(workspace, name), "projeto"], [path.join(BUNDLED_SKILLS, name), "app"]] as const) {
    const file = path.join(dir, "SKILL.md");
    if (validSkillName(name) && fs.existsSync(file)) return { content: fs.readFileSync(file, "utf8"), origin };
  }
  return null;
}

/** Grava a skill no projeto (cria ou substitui). Retorna uma mensagem de erro se o texto não for uma skill válida. */
export function writeProjectSkill(workspace: string, name: string, content: string): string | null {
  if (!validSkillName(name)) return "Nome inválido: use letras minúsculas, números e hífens (ex.: revisar-codigo).";
  const skill = parseSkill(content, "");
  if (!skill) return "O texto precisa começar com um bloco --- com name: e description: e depois as instruções.";
  if (skill.name !== name) return `O campo name (${skill.name}) precisa ser igual ao nome da skill (${name}).`;
  const dir = projectSkillDir(workspace, name);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, "SKILL.md"), content, "utf8");
  return null;
}

export function deleteProjectSkill(workspace: string, name: string): boolean {
  const dir = projectSkillDir(workspace, name);
  if (!validSkillName(name) || !fs.existsSync(dir)) return false;
  fs.rmSync(dir, { recursive: true, force: true });
  return true;
}