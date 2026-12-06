// Tipos compartilhados entre servidor e interface do Zenith Code 1.0.

export type Role = "system" | "user" | "assistant" | "tool";

export interface ToolCall {
  id: string;
  name: string;
  args: Record<string, unknown>;
}

/** Formato neutro de mensagem; cada provedor converte para o seu formato. */
export interface ChatMessage {
  role: Role;
  content: string;
  toolCalls?: ToolCall[];
  toolCallId?: string;
  toolName?: string;
}

export interface ToolSpec {
  name: string;
  description: string;
  parameters: Record<string, unknown>;
}

export type ProviderKind = "native" | "openai" | "anthropic";

export interface ProviderConfig {
  id: string;
  kind: ProviderKind;
  name: string;
  baseUrl: string;
  apiKey?: string;
  enabled: boolean;
}

export type Mode = "ask" | "accept_edits" | "plan" | "bypass";

export const RESPONSE_STYLES = ["normal", "conciso", "detalhado", "didatico"] as const;
export type ResponseStyle = (typeof RESPONSE_STYLES)[number];
export const isStyle = (v: unknown): v is ResponseStyle => typeof v === "string" && (RESPONSE_STYLES as readonly string[]).includes(v);

export interface Settings {
  providers: ProviderConfig[];
  defaultProvider: string;
  defaultModel: string;
  workspace: string;
  mode: Mode;
  searxngUrl: string;
  alwaysAllow: string[];
  temperature: number;
  topP: number;
  responseStyle: ResponseStyle;
  maxTokens: number;
  customPrompt: string;
  /** Liga o prompt "jailbreak" (prompts/jailbreak.md), lido pelo modelo no prompt de sistema. */
  jailbreak: boolean;
  /** Deixa o modelo local (Qwen3) pensar antes de responder; o raciocínio aparece recolhido. */
  reasoning: boolean;
  /** Janela de contexto dos modelos de nuvem, em tokens (o modelo local usa a do próprio servidor). */
  contextWindow: number;
  /** Resume a conversa sozinho quando o contexto entra na reserva de compactação. */
  autoCompact: boolean;
  /** Modo proativo: o agente continua trabalhando até o resultado passar na conferência (ligado por padrão). */
  proactive: boolean;
  proactiveLevel: "leve" | "normal" | "intensa";
  /** Rodadas extras de correção e conferência por pedido. */
  proactiveRounds: number;
}

export interface Conversation {
  id: string;
  title: string;
  pinned: boolean;
  archived?: boolean;
  projectId?: string | null;
  kind?: "chat" | "cowork" | "code";
  folder?: string | null;
  /** Estilo de resposta desta conversa (sobrepõe o das Configurações); nulo = usar o global. */
  style?: ResponseStyle | null;
  messageCount?: number;
  createdAt: number;
  updatedAt: number;
}

export interface StoredMessage {
  id: string;
  role: Role;
  content: string;
  toolCalls?: ToolCall[];
  toolCallId?: string;
  toolName?: string;
  createdAt: number;
}

/** O que o modelo está fazendo agora: carregando na memória, lendo o prompt, pensando, escrevendo ou executando uma ferramenta. */
export type ModelPhase = "loading" | "reading" | "thinking" | "writing" | "tool";

/** Eventos enviados ao navegador por SSE durante um turno do agente. */
export type StreamEvent =
  | { type: "phase"; phase: ModelPhase; /** só em "loading": % da carga */ percent?: number; /** a % é estimativa (Flux); no modelo local ela vem do próprio motor */ estimated?: boolean; /** etapa em texto, ex.: "lendo o modelo do disco" */ detail?: string; /** só em "tool": nome da ferramenta */ tool?: string }
  | { type: "delta"; text: string }
  | { type: "thinking"; text: string }
  | { type: "tool_start"; id: string; name: string; args: Record<string, unknown> }
  | { type: "tool_result"; id: string; name: string; ok: boolean; output: string }
  | { type: "permission"; id: string; name: string; risk: "read" | "write" | "exec" | "network"; summary: string; args: Record<string, unknown> }
  | { type: "status"; text: string }
  | { type: "error"; message: string }
  | { type: "done" };
