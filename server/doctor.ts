// /doctor: confere o ambiente (programas, pastas, modelos, terminal, servidores MCP) e diz o que está faltando.
import fs from "node:fs";
import { execFile } from "node:child_process";
import type { Settings } from "./types.ts";
import { MODELS_DIR, listLocalModels, runtimeInfo } from "./native.ts";
import { mcpStatus } from "./mcp.ts";
import { defaultShell } from "./terminal.ts";

type Level = "ok" | "warn" | "fail";
export interface Check { level: Level; name: string; detail: string }

function version(cmd: string, args: string[]): Promise<string | null> {
  return new Promise((resolve) => {
    execFile(cmd, args, { timeout: 8000, windowsHide: true, shell: process.platform === "win32" }, (err, out) => resolve(err ? null : String(out).trim().split(/\r?\n/)[0]));
  });
}

/** Faz as verificações. Não altera nada e não envia dados para fora. */
export async function doctorChecks(settings: Settings): Promise<Check[]> {
  const out: Check[] = [];
  out.push({ level: "ok", name: "Sistema", detail: `${process.platform} ${process.arch}, Node ${process.versions.node}` });

  const shell = defaultShell().file;
  const shellVer = await version(shell, process.platform === "win32" ? ["-NoProfile", "-Command", "$PSVersionTable.PSVersion.ToString()"] : ["--version"]);
  out.push(shellVer ? { level: "ok", name: "Shell do terminal", detail: `${shell} ${shellVer}` } : { level: "fail", name: "Shell do terminal", detail: `${shell} não respondeu` });

  try {
    await import("@lydell/node-pty");
    out.push({ level: "ok", name: "Terminal (PTY)", detail: "módulo nativo carregado" });
  } catch (e) {
    out.push({ level: "fail", name: "Terminal (PTY)", detail: `não carregou: ${(e as Error).message}` });
  }

  for (const [cmd, why, level] of [["git", "ramos, commit e diff", "warn"], ["gh", "abrir pull requests", "warn"], ["npm", "rodar scripts de projetos Node", "warn"]] as const) {
    const v = await version(cmd, ["--version"]);
    out.push(v ? { level: "ok", name: cmd, detail: v } : { level, name: cmd, detail: `não encontrado no PATH (usado para ${why})` });
  }

  const ws = settings.workspace;
  let wsOk = false;
  try {
    fs.accessSync(ws, fs.constants.R_OK | fs.constants.W_OK);
    wsOk = true;
  } catch {
    // tratado abaixo
  }
  out.push(wsOk ? { level: "ok", name: "Pasta de trabalho", detail: ws } : { level: "fail", name: "Pasta de trabalho", detail: `sem acesso de leitura e escrita: ${ws}` });

  const models = listLocalModels();
  out.push(models.length ? { level: "ok", name: "Modelos locais", detail: `${models.length} em ${MODELS_DIR}` } : { level: "warn", name: "Modelos locais", detail: `nenhum .gguf em ${MODELS_DIR}` });
  try {
    const info = await runtimeInfo();
    out.push({ level: "ok", name: "Motor local (llama.cpp)", detail: info.gpu ? `aceleração ${info.gpu}` : "somente CPU" });
  } catch (e) {
    out.push({ level: "warn", name: "Motor local (llama.cpp)", detail: `não iniciou: ${(e as Error).message}` });
  }

  const cloud = settings.providers.filter((p) => p.kind !== "native");
  const withKey = cloud.filter((p) => p.apiKey).map((p) => p.name ?? p.id);
  out.push(withKey.length ? { level: "ok", name: "Provedores na nuvem", detail: `com chave: ${withKey.join(", ")}` } : { level: "warn", name: "Provedores na nuvem", detail: "nenhuma chave salva (só o modelo local funciona)" });

  const mcp = mcpStatus();
  if (mcp.length) for (const s of mcp) out.push(s.error ? { level: "fail", name: `MCP ${s.name}`, detail: s.error } : { level: "ok", name: `MCP ${s.name}`, detail: `${s.tools.length} ferramenta(s)` });
  else out.push({ level: "ok", name: "Servidores MCP", detail: "nenhum configurado (ou ainda não iniciado nesta sessão)" });
  return out;
}

export async function doctorReport(settings: Settings): Promise<string> {
  const checks = await doctorChecks(settings);
  const icon: Record<Level, string> = { ok: "✅", warn: "⚠️", fail: "❌" };
  const bad = checks.filter((c) => c.level !== "ok").length;
  return `**Diagnóstico do Zenith Code**\n\n${checks.map((c) => `${icon[c.level]} **${c.name}** — ${c.detail}`).join("\n")}\n\n${bad ? `${bad} ponto(s) pedem atenção.` : "Tudo certo."}`;
}
