// Git pelo app: ramos, commit, histórico, push e pull request (via gh). Usa execFile (sem shell).
import { execFile } from "node:child_process";
import fs from "node:fs";
import { resolveInside } from "./tools.ts";

export interface GitResult {
  ok: boolean;
  out: string;
}

export function git(folder: string, args: string[], timeout = 30_000): Promise<GitResult> {
  return new Promise((resolve) => {
    execFile("git", ["-C", folder, ...args], { timeout, maxBuffer: 4_000_000, env: { ...process.env, GIT_TERMINAL_PROMPT: "0" } }, (err, stdout, stderr) => {
      if (err) return resolve({ ok: false, out: (stderr || stdout || err.message).toString().trim() });
      resolve({ ok: true, out: stdout.toString().trim() });
    });
  });
}

/** Nome de ramo seguro: sem espaços, sem começar com "-", só caracteres comuns. */
export function validBranchName(name: string): boolean {
  return /^[A-Za-z0-9][A-Za-z0-9._\/-]{0,99}$/.test(name) && !name.includes("..") && !name.endsWith("/") && !name.endsWith(".lock");
}

export interface GitInfo {
  isRepo: boolean;
  branch?: string;
  branches: string[];
  remote?: string;
  ahead: number;
  behind: number;
  hasCommits: boolean;
  userName?: string;
  ghAvailable: boolean;
}

let ghCache: boolean | null = null;
export function ghAvailable(): Promise<boolean> {
  if (ghCache !== null) return Promise.resolve(ghCache);
  return new Promise((resolve) => {
    execFile("gh", ["--version"], { timeout: 8000 }, (err) => {
      ghCache = !err;
      resolve(ghCache);
    });
  });
}

export async function gitInfo(folder: string): Promise<GitInfo> {
  const empty: GitInfo = { isRepo: false, branches: [], ahead: 0, behind: 0, hasCommits: false, ghAvailable: false };
  if (!fs.existsSync(folder)) return empty;
  const inside = await git(folder, ["rev-parse", "--is-inside-work-tree"], 10_000);
  if (!inside.ok) return { ...empty, ghAvailable: await ghAvailable() };
  const [cur, list, remote, head, who, gh] = await Promise.all([
    git(folder, ["symbolic-ref", "--short", "-q", "HEAD"]),
    git(folder, ["for-each-ref", "--format=%(refname:short)", "refs/heads"]),
    git(folder, ["remote", "get-url", "origin"]),
    git(folder, ["rev-parse", "--verify", "-q", "HEAD"]),
    git(folder, ["config", "user.name"]),
    ghAvailable(),
  ]);
  let ahead = 0;
  let behind = 0;
  const counts = await git(folder, ["rev-list", "--left-right", "--count", "@{upstream}...HEAD"]);
  if (counts.ok) {
    const [b, a] = counts.out.split(/\s+/).map(Number);
    behind = b || 0;
    ahead = a || 0;
  }
  return {
    isRepo: true,
    branch: cur.ok ? cur.out : undefined,
    branches: list.ok ? list.out.split(/\r?\n/).filter(Boolean) : [],
    remote: remote.ok ? remote.out : undefined,
    ahead,
    behind,
    hasCommits: head.ok,
    userName: who.ok ? who.out : undefined,
    ghAvailable: gh,
  };
}

export async function gitLog(folder: string, limit = 15): Promise<{ hash: string; subject: string; author: string; when: string }[]> {
  const r = await git(folder, ["log", `-${limit}`, "--pretty=format:%h%x1f%s%x1f%an%x1f%cr"]);
  if (!r.ok) return [];
  return r.out.split(/\r?\n/).filter(Boolean).map((l) => {
    const [hash, subject, author, when] = l.split("\x1f");
    return { hash, subject, author, when };
  });
}

export async function gitInit(folder: string): Promise<GitResult> {
  return git(folder, ["init", "-b", "main"]);
}

export async function gitCreateBranch(folder: string, name: string): Promise<GitResult> {
  if (!validBranchName(name)) return { ok: false, out: "Nome de ramo inválido. Use letras, números, ponto, hífen, barra e sublinhado." };
  return git(folder, ["switch", "-c", name]);
}

export async function gitSwitch(folder: string, name: string): Promise<GitResult> {
  if (!validBranchName(name)) return { ok: false, out: "Nome de ramo inválido." };
  return git(folder, ["switch", name]);
}

/** Coloca os arquivos escolhidos (ou todos) na área de preparação e faz o commit. */
export async function gitCommit(folder: string, message: string, files?: string[]): Promise<GitResult> {
  const msg = message.trim();
  if (!msg) return { ok: false, out: "Escreva a mensagem do commit." };
  if (files && files.length) {
    for (const f of files) {
      try {
        resolveInside(folder, f);
      } catch (e) {
        return { ok: false, out: (e as Error).message };
      }
    }
    const add = await git(folder, ["add", "--", ...files]);
    if (!add.ok) return add;
  } else {
    const add = await git(folder, ["add", "-A"]);
    if (!add.ok) return add;
  }
  const staged = await git(folder, ["diff", "--cached", "--quiet"]);
  if (staged.ok) return { ok: false, out: "Nada para commitar: nenhum arquivo selecionado tem alterações." };
  return git(folder, ["commit", "-m", msg], 60_000);
}

export async function gitPush(folder: string): Promise<GitResult> {
  const cur = await git(folder, ["symbolic-ref", "--short", "-q", "HEAD"]);
  if (!cur.ok) return { ok: false, out: "Sem ramo ativo." };
  const hasUp = (await git(folder, ["rev-parse", "--abbrev-ref", "@{upstream}"])).ok;
  return git(folder, hasUp ? ["push"] : ["push", "-u", "origin", cur.out], 120_000);
}

/** Abre um pull request com a CLI do GitHub (gh). O chamador só chama depois de confirmação do usuário. */
export function gitPr(folder: string, title: string, body: string): Promise<GitResult> {
  return new Promise((resolve) => {
    if (!title.trim()) return resolve({ ok: false, out: "Escreva o título do pull request." });
    execFile("gh", ["pr", "create", "--title", title.trim(), "--body", body], { cwd: folder, timeout: 120_000 }, (err, stdout, stderr) => {
      if (err) return resolve({ ok: false, out: (stderr || err.message).toString().trim() });
      resolve({ ok: true, out: stdout.toString().trim() });
    });
  });
}

/** Resumo das alterações (git status + diff com tamanho limitado) usado para sugerir a mensagem do commit. */
export async function gitChangeSummary(folder: string, maxChars: number): Promise<string> {
  const stat = await git(folder, ["diff", "HEAD", "--stat"]);
  const diff = await git(folder, ["diff", "HEAD", "--unified=1", "--no-color"]);
  const untracked = await git(folder, ["ls-files", "--others", "--exclude-standard"]);
  const parts = [stat.ok ? stat.out : "", untracked.out ? `Arquivos novos:\n${untracked.out}` : "", diff.ok ? diff.out : ""].filter(Boolean).join("\n\n");
  return parts.length > maxChars ? parts.slice(0, maxChars) + "\n… (cortado)" : parts;
}
