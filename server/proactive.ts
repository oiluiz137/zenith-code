// Modo proativo: impede que o agente pare na primeira resposta quando o pedido era de trabalho.
// Modelos locais pequenos costumam responder curto, repetir o pedido ou dizer "pronto" sem ter feito nada.
// O loop do agente (agent.ts) usa as funções daqui para decidir se a resposta vale, se precisa de conferência
// e quando parar. Tudo aqui é determinístico e testável; quem fala com o modelo é o loop.
import fs from "node:fs";
import path from "node:path";
import type { Settings } from "./types.ts";

export type ProactiveLevel = "leve" | "normal" | "intensa";
export const PROACTIVE_LEVELS: ProactiveLevel[] = ["leve", "normal", "intensa"];
/** Texto com que o modelo confirma a conferência; a resposta que começa com ele encerra o ciclo. */
export const CONFIRMED_MARK = "✔ Conferido";
/** Marca com que o modelo avisa que o pedido não exige trabalho (conversa, pergunta simples): o ciclo não interfere. */
export const DIRECT_MARK = "[DIRETO]";
export interface ProactiveConfig {
  enabled: boolean;
  level: ProactiveLevel;
  /** Rodadas extras (rejeição ou conferência) permitidas num pedido. */
  rounds: number;
}

/** Configuração efetiva: o interruptor da conversa (`/proativo`, `/direto`) vence o das configurações. */
export function proactiveConfig(settings: Pick<Settings, "proactive" | "proactiveLevel" | "proactiveRounds">, override: "on" | "off" | null): ProactiveConfig {
  const level = PROACTIVE_LEVELS.includes(settings.proactiveLevel) ? settings.proactiveLevel : "normal";
  const rounds = Math.min(8, Math.max(0, Math.floor(Number(settings.proactiveRounds ?? 3))));
  const enabled = override ? override === "on" : settings.proactive !== false;
  return { enabled, level, rounds };
}

const norm = (s: string) => s.toLowerCase().normalize("NFD").replace(/[̀-ͯ]/g, "");
const WORK_VERBS = /\b(crie|criar|cria|faca|fazer|escreva|escrever|implemente|implementar|corrija|corrigir|conserte|consertar|analise|analisar|pesquise|pesquisar|gere|gerar|melhore|melhorar|construa|construir|desenvolva|desenvolver|refatore|refatorar|adicione|adicionar|monte|montar|programe|programar|elabore|redija|traduza|resuma|revise|otimize|instale|configure|planeje|projete|documente|create|build|make|write|implement|fix|add|refactor|generate|develop|analy[sz]e|research|improve|optimi[sz]e|translate|summari[sz]e|review|design|plan)\b/;
const FILE_WORDS = /\b(arquivo|arquivos|pasta|projeto|codigo|script|pagina|site|app|aplicativo|jogo|funcao|classe|teste|testes|readme|documento|relatorio|file|files|folder|project|code|page|game|function|class|test|tests|document|report)\b/;
const DONE_WORDS = /\b(pronto|feito|concluido|concluida|criei|criado|criada|implementei|implementado|terminei|finalizei|resolvido|done|created|finished|implemented|completed)\b/;

const GREETING = /^(oi+|ola|opa|e ai|eae|bom dia|boa tarde|boa noite|obrigad[oa]|valeu|vlw|ok|okay|beleza|certo|entendi|tchau|hi|hello|hey|thanks|thank you|thx)\b[\s!.,?]*$/;
const QUESTION_START = /^(qual|quais|quem|quando|onde|por ?que|porque|como|o que|oque|quanto|quantos|quantas|que |sera que|what|who|why|when|where|how|which|is |are |can |does |do )/;
/** Limite (em caracteres) de uma pergunta ainda considerada simples. */
const SIMPLE_QUESTION_MAX = 120;

/**
 * O app deve acionar o modo proativo para este pedido? Por padrão SIM: só ficam de fora
 * - comandos (`/...`), saudações e agradecimentos;
 * - mensagens muito curtas (até 4 palavras) que não pedem trabalho nem falam de arquivos;
 * - perguntas simples (curtas, sem falar de arquivos, código ou projeto, e que não começam com um verbo de trabalho).
 * Qualquer outra coisa, inclusive um pedido sem verbo de trabalho, é tratada como trabalho.
 */
export function wantsWork(text: string): boolean {
  const t = norm(text).replace(/\s+/g, " ").trim();
  if (!t || t.startsWith("/")) return false;
  if (GREETING.test(t)) return false;
  const first = t.split(" ")[0].replace(/[^a-z]/g, "");
  const startsWithVerb = WORK_VERBS.test(first);
  const hasFiles = FILE_WORDS.test(t);
  const hasWork = WORK_VERBS.test(t) || hasFiles;
  const words = t.split(" ").length;
  if (words <= 4 && !hasWork) return false;
  const isQuestion = t.endsWith("?") || QUESTION_START.test(t);
  if (isQuestion && t.length <= SIMPLE_QUESTION_MAX && !hasFiles && !startsWithVerb) return false;
  return true;
}

/** O pedido fala de arquivos, código ou projeto (então "feito" sem ferramenta é suspeito). */
export function mentionsFiles(text: string): boolean {
  return FILE_WORDS.test(norm(text));
}

const tokens = (s: string) => norm(s).replace(/[^a-z0-9\s]/g, " ").split(/\s+/).filter((w) => w.length > 2);

/** Parte das palavras da resposta que já estava no pedido (1 = a resposta só repete o pedido). */
export function overlapWithRequest(request: string, reply: string): number {
  const r = tokens(reply);
  if (r.length === 0) return 0;
  const q = new Set(tokens(request));
  return r.filter((w) => q.has(w)).length / r.length;
}

export interface Assessment {
  ok: boolean;
  reason?: string;
}

const FILE_NAME = /\b[\w-]+\.(js|jsx|ts|tsx|mjs|cjs|py|json|md|txt|html|css|java|c|cpp|h|cs|go|rs|rb|php|sh|ps1|yml|yaml|toml|sql|csv)\b/;

/** O pedido é de trabalho em arquivos (verbo de trabalho + arquivo/código): responder só com texto não resolve. */
export function needsTools(request: string): boolean {
  const t = norm(request);
  return WORK_VERBS.test(t) && (FILE_WORDS.test(t) || FILE_NAME.test(t));
}

// Afirmações de que algo foi executado ou testado (sem ter rodado nada, o modelo pequeno costuma inventar).
const RAN_CLAIM = /\b(testes? (\w+ )?(passaram|passou|rodaram|executados?|ok)|todos os testes|tests? (all )?pass(ed)?|executei|rodei|compilei|fiz o build|build (passou|ok)|ran the tests)\b/;

/** A resposta afirma que rodou/testou algo? */
export function claimsExecution(reply: string): boolean {
  return RAN_CLAIM.test(norm(reply));
}

/** Julga a resposta final de uma rodada. `toolsUsed` conta as chamadas de ferramenta; `commandsRun`, só as execuções de comando. */
export function assessReply(input: { request: string; reply: string; toolsUsed: number; commandsRun?: number; lastCommandFailed?: boolean }): Assessment {
  const reply = input.reply.replace(/<think>[\s\S]*?<\/think>/g, "").trim();
  if (!reply) return { ok: false, reason: "a resposta veio vazia" };
  if (input.lastCommandFailed) return { ok: false, reason: "o último comando que você rodou falhou (testes ou build com erro); corrija o código e rode de novo antes de responder" };
  if (claimsExecution(reply) && (input.commandsRun ?? input.toolsUsed) === 0) return { ok: false, reason: "a resposta afirma que testou ou executou algo, mas nenhum comando foi rodado (use run_command ou diga que não foi verificado)" };
  if (reply.startsWith(DIRECT_MARK)) {
    if (input.toolsUsed === 0 && needsTools(input.request)) return { ok: false, reason: "o pedido envolve arquivos ou código e você respondeu [DIRETO] sem usar ferramentas (não leu nem alterou nada)" };
    return { ok: true };
  }
  if (reply.startsWith(CONFIRMED_MARK)) return { ok: true };
  if (tokens(reply).length >= 3 && overlapWithRequest(input.request, reply) >= 0.85 && reply.length <= input.request.length * 1.5 + 40) {
    return { ok: false, reason: "a resposta só repete o pedido, sem entregar nada novo" };
  }
  if (input.toolsUsed === 0) {
    if (mentionsFiles(input.request) && DONE_WORDS.test(norm(reply))) return { ok: false, reason: "a resposta diz que concluiu, mas nenhuma ferramenta foi usada (nada foi criado nem alterado)" };
    if (reply.length < 120) return { ok: false, reason: "a resposta é curta demais para um pedido de trabalho" };
  }
  return { ok: true };
}

/** Confere se os arquivos gravados neste pedido existem e não estão vazios. Devolve o problema ou null. */
export function verifyWrites(workspace: string, written: Iterable<string>): string | null {
  const root = path.resolve(workspace);
  for (const rel of written) {
    const abs = path.resolve(root, rel);
    if (abs !== root && !abs.startsWith(root + path.sep)) continue;
    let size = -1;
    try {
      size = fs.statSync(abs).size;
    } catch {
      return `o arquivo ${rel} deveria existir e não foi encontrado`;
    }
    if (size === 0) return `o arquivo ${rel} está vazio`;
  }
  return null;
}

/** Instrução enviada ao modelo junto com o pedido de trabalho (modelo pequeno: curta e direta). */
export const PROACTIVE_SYSTEM = [
  "MODO PROATIVO: você deve trabalhar de verdade, não só responder.",
  "- Em pedidos de várias etapas, comece chamando update_tasks com as metas em ordem; faça uma meta por vez e marque cada uma como concluída.",
  "- Use as ferramentas para fazer o trabalho (criar e editar arquivos, ler, pesquisar, rodar comandos) e confira o resultado antes de dizer que terminou.",
  "- Nunca repita o pedido do usuário como resposta e nunca diga que terminou sem ter feito. Se algo falhar, tente outro caminho.",
  "- Ao final, resuma o que foi feito e o que não foi verificado.",
  `- Você decide quando NÃO usar este modo: se o pedido for só conversa, uma pergunta simples ou curta, ou uma explicação que não exige arquivos nem ferramentas, comece a resposta com ${DIRECT_MARK} e responda normalmente, sem plano e sem conferência.`,
].join("\n");

/** Mensagem que manda o modelo refazer depois de uma resposta rejeitada. */
export function rejectionMessage(reason: string): string {
  return `[Verificação automática] Sua resposta foi rejeitada: ${reason}. Faça o trabalho pedido usando as ferramentas e responda com o resultado real. Não repita o pedido.`;
}

/** Mensagem de conferência: o modelo compara o resultado com o pedido e confirma ou continua. */
export function reviewMessage(request: string, level: ProactiveLevel): string {
  const strict = level === "intensa" ? " Seja rigoroso: confira cada item pedido, leia os arquivos criados e rode testes ou o build se existirem." : "";
  return `[Conferência automática] Pedido original: "${request.slice(0, 600)}". Compare o que foi entregue com o pedido.${strict} Se faltar algo, estiver incompleto ou com erro, continue agora usando as ferramentas. Se estiver tudo certo, responda começando exatamente com "${CONFIRMED_MARK}" e uma linha dizendo o que foi conferido.`;
}
