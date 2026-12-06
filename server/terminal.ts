// Terminal interativo com PTY de verdade (ConPTY no Windows): o shell enxerga um terminal, então programas que
// desenham a tela inteira (vim, top, htop), cores, Ctrl+C, setas e autocompletar funcionam como num terminal comum.
// O servidor guarda a saída bruta (com sequências de escape) e a interface a desenha com o xterm.js.
import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import type { IPty } from "@lydell/node-pty";

interface Session {
  id: string;
  cwd: string;
  shell: string;
  pty: IPty;
  chunks: string[];
  base: number; // índice absoluto do primeiro pedaço guardado
  alive: boolean;
  code: number | null;
  startedAt: number;
}

const sessions = new Map<string, Session>();
const MAX_CHUNKS = 6000;
const MAX_SESSIONS = 8;

/** Carrega o PTY só quando o primeiro terminal é aberto (é um módulo nativo; a falta dele não derruba o app). */
async function loadPty(): Promise<typeof import("@lydell/node-pty")> {
  try {
    return await import("@lydell/node-pty");
  } catch (e) {
    throw new Error(`O módulo de terminal (node-pty) não está disponível neste pacote: ${(e as Error).message}`);
  }
}

/** Shell padrão: PowerShell no Windows; $SHELL (ou /bin/sh) nos demais. */
export function defaultShell(): { file: string; args: string[] } {
  if (process.platform === "win32") return { file: "powershell.exe", args: ["-NoLogo", "-ExecutionPolicy", "Bypass"] };
  return { file: process.env.SHELL || "/bin/sh", args: [] };
}

/** Ambiente do shell: o do app, sem a senha de sessão do servidor local. */
function shellEnv(): Record<string, string> {
  const env: Record<string, string> = {};
  for (const [k, v] of Object.entries(process.env)) if (v !== undefined && k !== "ZENITH_TOKEN") env[k] = v;
  env.TERM = "xterm-256color";
  env.COLORTERM = "truecolor";
  return env;
}

export async function startTerminal(cwd: string, cols = 100, rows = 28): Promise<{ id: string; shell: string }> {
  if (sessions.size >= MAX_SESSIONS) {
    const oldest = [...sessions.values()].filter((s) => !s.alive).sort((a, b) => a.startedAt - b.startedAt)[0];
    if (oldest) sessions.delete(oldest.id);
    else throw new Error(`Limite de ${MAX_SESSIONS} terminais abertos. Feche algum antes de abrir outro.`);
  }
  const nodePty = await loadPty();
  const { file, args } = defaultShell();
  const pty = nodePty.spawn(file, args, { name: "xterm-256color", cols: clamp(cols, 20, 500), rows: clamp(rows, 5, 200), cwd, env: shellEnv() });
  const s: Session = { id: randomUUID().slice(0, 8), cwd, shell: file, pty, chunks: [], base: 0, alive: true, code: null, startedAt: Date.now() };
  pty.onData((d) => {
    s.chunks.push(d);
    if (s.chunks.length > MAX_CHUNKS) {
      const drop = s.chunks.length - MAX_CHUNKS;
      s.chunks.splice(0, drop);
      s.base += drop;
    }
  });
  pty.onExit(({ exitCode }) => {
    s.alive = false;
    s.code = exitCode;
  });
  sessions.set(s.id, s);
  return { id: s.id, shell: file };
}

const clamp = (n: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, Math.floor(Number(n) || lo)));

/** Saída desde o pedaço `since` (índice absoluto). Devolve o próximo índice a pedir. */
export function readTerminal(id: string, since: number): { text: string; next: number; alive: boolean; code: number | null } | null {
  const s = sessions.get(id);
  if (!s) return null;
  const total = s.base + s.chunks.length;
  const from = Math.max(since, s.base);
  const text = s.chunks.slice(from - s.base).join("");
  return { text, next: total, alive: s.alive, code: s.code };
}

/** Envia teclas ao shell, exatamente como o xterm as produziu (inclui Enter, setas e Ctrl+C). */
export function writeTerminal(id: string, text: string): boolean {
  const s = sessions.get(id);
  if (!s || !s.alive) return false;
  s.pty.write(text);
  return true;
}

export function resizeTerminal(id: string, cols: number, rows: number): boolean {
  const s = sessions.get(id);
  if (!s || !s.alive) return false;
  try {
    s.pty.resize(clamp(cols, 20, 500), clamp(rows, 5, 200));
    return true;
  } catch {
    return false;
  }
}

/** Terminais abertos (para reabrir as abas depois de recarregar a interface). */
export function listTerminals(): { id: string; cwd: string; shell: string; alive: boolean }[] {
  return [...sessions.values()].map((s) => ({ id: s.id, cwd: s.cwd, shell: s.shell, alive: s.alive }));
}

/** Encerra o terminal e os processos que ele iniciou (servidores, builds). */
export function killTerminal(id: string): boolean {
  const s = sessions.get(id);
  if (!s) return false;
  if (s.alive) {
    if (process.platform === "win32" && s.pty.pid) execFile("taskkill", ["/pid", String(s.pty.pid), "/t", "/f"], () => undefined);
    try {
      s.pty.kill();
    } catch {
      // já encerrado
    }
  }
  sessions.delete(id);
  return true;
}

export function killAllTerminals(): void {
  for (const id of [...sessions.keys()]) killTerminal(id);
}
