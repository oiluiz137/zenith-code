// Terminal interativo: um PowerShell (ou sh) que fica aberto, recebe comandos pela entrada e devolve a saída em tempo real.
// Não é um PTY de verdade: programas que desenham a tela inteira (vim, top) não funcionam; servidores, builds,
// REPLs simples e sequências de comandos (cd, variáveis) funcionam, e o diretório atual é mantido entre comandos.
import { spawn, execFile, type ChildProcessWithoutNullStreams } from "node:child_process";
import { randomUUID } from "node:crypto";

interface Session {
  id: string;
  cwd: string;
  proc: ChildProcessWithoutNullStreams;
  chunks: string[];
  base: number; // índice absoluto do primeiro pedaço guardado
  alive: boolean;
  code: number | null;
  startedAt: number;
}

const sessions = new Map<string, Session>();
const MAX_CHUNKS = 4000;
const MAX_SESSIONS = 5;

export function startTerminal(cwd: string): { id: string } {
  if (sessions.size >= MAX_SESSIONS) {
    const oldest = [...sessions.values()].filter((s) => !s.alive).sort((a, b) => a.startedAt - b.startedAt)[0];
    if (oldest) sessions.delete(oldest.id);
    else throw new Error(`Limite de ${MAX_SESSIONS} terminais abertos. Feche algum antes de abrir outro.`);
  }
  const isWin = process.platform === "win32";
  const proc = isWin
    ? spawn("powershell.exe", ["-NoLogo", "-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-Command", "-"], { cwd, windowsHide: true })
    : spawn("/bin/sh", [], { cwd });
  const s: Session = { id: randomUUID().slice(0, 8), cwd, proc, chunks: [], base: 0, alive: true, code: null, startedAt: Date.now() };
  const push = (d: Buffer) => {
    s.chunks.push(d.toString("utf8"));
    if (s.chunks.length > MAX_CHUNKS) {
      const drop = s.chunks.length - MAX_CHUNKS;
      s.chunks.splice(0, drop);
      s.base += drop;
    }
  };
  proc.stdout.on("data", push);
  proc.stderr.on("data", push);
  proc.on("exit", (code) => {
    s.alive = false;
    s.code = code;
  });
  proc.on("error", (e) => {
    s.alive = false;
    s.chunks.push(`Falha ao abrir o terminal: ${e.message}\n`);
  });
  if (isWin) proc.stdin.write("[Console]::OutputEncoding = [Text.Encoding]::UTF8; $ProgressPreference = 'SilentlyContinue'\n");
  sessions.set(s.id, s);
  return { id: s.id };
}

/** Saída desde o pedaço `since` (índice absoluto). Devolve o próximo índice a pedir. */
export function readTerminal(id: string, since: number): { text: string; next: number; alive: boolean; code: number | null } | null {
  const s = sessions.get(id);
  if (!s) return null;
  const total = s.base + s.chunks.length;
  const from = Math.max(since, s.base);
  const text = s.chunks.slice(from - s.base).join("");
  return { text, next: total, alive: s.alive, code: s.code };
}

export function writeTerminal(id: string, text: string): boolean {
  const s = sessions.get(id);
  if (!s || !s.alive) return false;
  // No Windows o PowerShell lê a entrada na página de código do sistema; enviar em base64 mantém acentos e emojis.
  if (process.platform === "win32") {
    const b64 = Buffer.from(text, "utf8").toString("base64");
    s.proc.stdin.write(`Invoke-Expression ([Text.Encoding]::UTF8.GetString([Convert]::FromBase64String('${b64}')))\n`);
  } else s.proc.stdin.write(text.endsWith("\n") ? text : text + "\n");
  return true;
}

/** Encerra o terminal e os processos que ele iniciou (servidores, builds). */
export function killTerminal(id: string): boolean {
  const s = sessions.get(id);
  if (!s) return false;
  if (s.alive) {
    if (process.platform === "win32" && s.proc.pid) execFile("taskkill", ["/pid", String(s.proc.pid), "/t", "/f"], () => undefined);
    else s.proc.kill("SIGKILL");
  }
  sessions.delete(id);
  return true;
}

export function killAllTerminals(): void {
  for (const id of [...sessions.keys()]) killTerminal(id);
}
