// Testes do modo proativo: unidades (detector) e o loop do agente contra um modelo simulado (servidor OpenAI-compatível local).
// Roda com os dados num diretório temporário (ZENITH_HOME) para não mexer nas conversas reais. Rodar com: npm test
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { AddressInfo } from "node:net";

const home = fs.mkdtempSync(path.join(os.tmpdir(), "zenith-agent-"));
process.env.ZENITH_HOME = home;
const pro = await import("../proactive.ts");
const store = await import("../store.ts");
const { runTurn } = await import("../agent.ts");

type Step = { content?: string; tool?: { name: string; args: Record<string, unknown> } };
let script: Step[] = [];
let requests: { messages: { role: string; content: string | null }[] }[] = [];
let server: http.Server;

before(async () => {
  server = http.createServer((req, res) => {
    let body = "";
    req.on("data", (c) => (body += c));
    req.on("end", () => {
      const json = JSON.parse(body || "{}");
      requests.push({ messages: json.messages });
      // Depois do fim do roteiro, o modelo repete a última resposta (modelo teimoso).
      const step = script[Math.min(requests.length - 1, script.length - 1)];
      res.writeHead(200, { "content-type": "text/event-stream" });
      if (step.content) res.write(`data: ${JSON.stringify({ choices: [{ delta: { content: step.content } }] })}\n\n`);
      if (step.tool) res.write(`data: ${JSON.stringify({ choices: [{ delta: { tool_calls: [{ index: 0, id: `c${requests.length}`, function: { name: step.tool.name, arguments: JSON.stringify(step.tool.args) } }] } }] })}\n\n`);
      res.end("data: [DONE]\n\n");
    });
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", () => r()));
  const port = (server.address() as AddressInfo).port;
  const s = store.getSettings();
  store.saveSettings({
    ...s,
    providers: [...s.providers, { id: "mock", kind: "openai", name: "Mock", baseUrl: `http://127.0.0.1:${port}/v1`, enabled: true }],
    defaultProvider: "mock",
    defaultModel: "modelo-teste",
    workspace: path.join(home, "ws"),
    mode: "bypass",
  });
});
after(() => {
  server.closeAllConnections();
  server.close();
});

async function ask(text: string, conv?: string) {
  const c = conv ?? store.createConversation("teste").id;
  const events: { type: string; text?: string; message?: string }[] = [];
  await runTurn({ conversationId: c, text, signal: new AbortController().signal, emit: (e) => events.push(e as never), mode: "bypass" });
  const delta = events.filter((e) => e.type === "delta").map((e) => e.text).join("");
  return { id: c, events, delta, error: events.find((e) => e.type === "error")?.message };
}
const reset = (steps: Step[]) => { script = steps; requests = []; };
const lastText = (req: (typeof requests)[number]) => req.messages.map((m) => m.content ?? "").join("\n");

test("wantsWork separa pedido de trabalho de conversa e pergunta curta", () => {
  for (const t of ["Crie um site de receitas", "corrija o bug no login", "Analise o arquivo data.csv", "implement a todo list", "Escreva um resumo do texto"]) assert.equal(pro.wantsWork(t), true, t);
  for (const t of ["oi", "Quem é você?", "qual a capital da França?", "obrigado!", "/compact", "", "ok", "bom dia!", "Qual a diferença entre TCP e UDP?", "o que é uma API?", "me explica isso"]) assert.equal(pro.wantsWork(t), false, t);
});

test("wantsWork: por padrão ativa; só pergunta simples, conversa muito curta e saudação ficam de fora", () => {
  // Pedidos sem verbo de trabalho, mas longos ou sobre arquivos, agora ativam.
  for (const t of ["Preciso de um site de receitas com três páginas e login", "Quero uma ferramenta para renomear fotos em lote por data", "Crie um site", "o projeto precisa de testes", "Como faço para criar um site de receitas completo com login, banco de dados e painel administrativo para o usuário?", "Explique o código do arquivo server.ts"]) assert.equal(pro.wantsWork(t), true, t);
});

test("assessReply aceita a resposta marcada [DIRETO] pelo modelo, mesmo curta", () => {
  assert.equal(pro.assessReply({ request: "Preciso de ajuda com o meu dia hoje, pode conversar?", reply: `${pro.DIRECT_MARK} Claro! Sobre o que quer falar?`, toolsUsed: 0 }).ok, true);
  assert.match(pro.PROACTIVE_SYSTEM, /\[DIRETO\]/);
});

test("assessReply rejeita vazia, eco do pedido, curta demais e 'pronto' sem ferramenta", () => {
  const request = "Crie um arquivo hello.txt com a palavra olá";
  assert.equal(pro.assessReply({ request, reply: "  ", toolsUsed: 0 }).ok, false);
  assert.match(pro.assessReply({ request, reply: "Crie um arquivo hello.txt com a palavra olá", toolsUsed: 0 }).reason ?? "", /repete o pedido/);
  assert.match(pro.assessReply({ request, reply: "Ok, vou criar o arquivo.", toolsUsed: 0 }).reason ?? "", /curta demais/);
  assert.match(pro.assessReply({ request, reply: "Pronto! Criei o arquivo hello.txt com a palavra olá dentro, exatamente como você pediu, sem erros.", toolsUsed: 0 }).reason ?? "", /nenhuma ferramenta/);
  // Depois de trabalhar com ferramentas, uma resposta curta é aceita.
  assert.equal(pro.assessReply({ request, reply: "Criei hello.txt.", toolsUsed: 1 }).ok, true);
  assert.equal(pro.assessReply({ request, reply: `${pro.CONFIRMED_MARK}: arquivo existe`, toolsUsed: 1 }).ok, true);
});

test("verifyWrites acusa arquivo ausente ou vazio e ignora caminhos fora da pasta", () => {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), "zenith-vw-"));
  try {
    fs.writeFileSync(path.join(d, "ok.txt"), "x");
    fs.writeFileSync(path.join(d, "vazio.txt"), "");
    assert.equal(pro.verifyWrites(d, ["ok.txt"]), null);
    assert.match(pro.verifyWrites(d, ["vazio.txt"]) ?? "", /vazio/);
    assert.match(pro.verifyWrites(d, ["sumiu.txt"]) ?? "", /não foi encontrado/);
    assert.equal(pro.verifyWrites(d, ["../fora.txt"]), null);
  } finally {
    fs.rmSync(d, { recursive: true, force: true });
  }
});

test("proactiveConfig: ligado por padrão; o interruptor da conversa vence", () => {
  const base = { proactive: true, proactiveLevel: "normal" as const, proactiveRounds: 3 };
  assert.equal(pro.proactiveConfig(base, null).enabled, true);
  assert.equal(pro.proactiveConfig(base, "off").enabled, false);
  assert.equal(pro.proactiveConfig({ ...base, proactive: false }, "on").enabled, true);
  assert.equal(pro.proactiveConfig({ ...base, proactiveRounds: 99 }, null).rounds, 8);
  assert.equal(store.getSettings().proactive, true, "o padrão salvo deve ser ligado");
});

test("loop: modelo que repete o pedido é rejeitado, faz o trabalho e a conferência encerra", async () => {
  reset([
    { content: "Crie um arquivo hello.txt com a palavra olá" },
    { tool: { name: "write_file", args: { path: "hello.txt", content: "olá" } } },
    { content: "Criei o hello.txt." },
    { content: `${pro.CONFIRMED_MARK}: hello.txt existe e contém "olá".` },
  ]);
  const r = await ask("Crie um arquivo hello.txt com a palavra olá");
  assert.equal(r.error, undefined);
  assert.equal(requests.length, 4);
  assert.equal(fs.readFileSync(path.join(home, "ws", "hello.txt"), "utf8"), "olá");
  assert.match(lastText(requests[1]), /\[Verificação automática\].*repete o pedido/s);
  assert.match(lastText(requests[3]), /\[Conferência automática\]/);
  const msgs = store.listMessages(r.id).filter((m) => m.role === "assistant" && m.content);
  assert.ok(msgs[msgs.length - 1].content.startsWith(pro.CONFIRMED_MARK));
  assert.match(r.delta, /Modo proativo/);
});

test("loop: modelo teimoso para no orçamento de rodadas, avisa e não entra em laço infinito", async () => {
  reset([{ content: "Crie um arquivo teimoso.txt com texto" }]);
  const r = await ask("Crie um arquivo teimoso.txt com texto");
  assert.equal(requests.length, 4, "1 tentativa + 3 rodadas extras");
  assert.match(r.delta, /parei após 3 rodada/);
  assert.ok(!fs.existsSync(path.join(home, "ws", "teimoso.txt")));
});

test("loop: arquivo gravado vazio é pego pela conferência real", async () => {
  reset([
    { tool: { name: "write_file", args: { path: "vazio.txt", content: "" } } },
    { content: "Pronto, arquivo criado." },
    { tool: { name: "write_file", args: { path: "vazio.txt", content: "conteúdo" } } },
    { content: `${pro.CONFIRMED_MARK}: ok` },
  ]);
  const r = await ask("Crie o arquivo vazio.txt com algum conteúdo");
  assert.equal(r.error, undefined);
  assert.match(lastText(requests[2]), /está vazio/);
  assert.equal(fs.readFileSync(path.join(home, "ws", "vazio.txt"), "utf8"), "conteúdo");
});

test("loop: conversa e perguntas respondem direto, sem rodadas extras", async () => {
  reset([{ content: "Olá!" }]);
  await ask("oi");
  assert.equal(requests.length, 1);
  reset([{ content: "Brasília." }]);
  await ask("Qual é a capital do Brasil?");
  assert.equal(requests.length, 1);
});

test("fases do modelo: lendo o prompt, escrevendo, ferramenta e de novo lendo e escrevendo", async () => {
  reset([{ content: "Vou ler o arquivo.", tool: { name: "list_dir", args: { path: "." } } }, { content: "Listei a pasta." }]);
  const r = await ask("liste a pasta de trabalho");
  const phases = r.events.filter((e) => e.type === "phase").map((e) => `${(e as { phase?: string }).phase}${(e as { tool?: string }).tool ? ":" + (e as { tool?: string }).tool : ""}`);
  assert.deepEqual(phases.slice(0, 5), ["reading", "writing", "tool:list_dir", "reading", "writing"]);
  assert.ok(!phases.includes("loading"), "provedor de nuvem não tem carga de modelo");
});

test("prompt enxuto para modelo local: índice de skills com descrição curta e limite de itens", async () => {
  const { skillsIndex } = await import("../skills.ts");
  const skills = Array.from({ length: 30 }, (_, i) => ({ name: `skill-${i}`, description: "Use quando precisar fazer uma tarefa muito específica com um texto de descrição bem comprido que gasta tokens à toa", body: "", dir: "" }));
  const full = skillsIndex(skills);
  const lean = skillsIndex(skills, { maxDesc: 70, maxItems: 20 });
  assert.ok(lean.length < full.length / 2, "o índice enxuto é bem menor");
  assert.equal(lean.split("\n").filter((l) => l.startsWith("- ")).length, 20);
  assert.match(lean, /\+10 skills/);
  assert.ok(!lean.includes("gasta tokens à toa"), "descrição cortada");
  const { leanPromptFor } = await import("../agent.ts");
  assert.equal(leanPromptFor({ id: "zenith-flux", kind: "openai" } as never), true);
  assert.equal(leanPromptFor({ id: "local", kind: "native" } as never), true);
  assert.equal(leanPromptFor({ id: "openai", kind: "openai" } as never), false);
});

test("arquivar conversa: o campo persiste, volta ao desarquivar e não mexe no resto", () => {
  const c = store.createConversation("para arquivar");
  assert.equal(store.getConversation(c.id)!.archived, false);
  store.updateConversation(c.id, { archived: true });
  assert.equal(store.getConversation(c.id)!.archived, true);
  assert.equal(store.listConversations().find((x) => x.id === c.id)!.archived, true);
  store.updateConversation(c.id, { archived: false, pinned: true });
  const back = store.getConversation(c.id)!;
  assert.equal(back.archived, false);
  assert.equal(back.pinned, true);
});

test("remover modelo local: apaga só .gguf de models/ e recusa caminhos", async () => {
  const native = await import("../native.ts");
  fs.mkdirSync(native.MODELS_DIR, { recursive: true });
  const f = path.join(native.MODELS_DIR, "teste-remover.gguf");
  fs.writeFileSync(f, "x".repeat(10));
  const listed = native.listLocalModelsDetailed().find((m) => m.name === "teste-remover.gguf");
  assert.equal(listed?.size, 10);
  assert.equal(listed?.loaded, false);
  for (const bad of ["../fora.gguf", "sub/x.gguf", "x.txt", ""]) assert.equal((await native.removeLocalModel(bad)).ok, false, bad);
  assert.ok(fs.existsSync(f));
  assert.equal((await native.removeLocalModel("teste-remover.gguf")).ok, true);
  assert.ok(!fs.existsSync(f));
  assert.equal((await native.removeLocalModel("teste-remover.gguf")).ok, false);
});

test("loop: o modelo escolhe não ativar com [DIRETO] e a resposta é aceita sem rodadas extras", async () => {
  reset([{ content: `${pro.DIRECT_MARK} Claro, vamos conversar.` }]);
  const r = await ask("Estou com muita coisa na cabeça hoje e queria conversar um pouco com você sobre o meu dia");
  assert.equal(r.error, undefined);
  assert.equal(requests.length, 1);
  assert.match(lastText(requests[0]), /\[DIRETO\]/, "o modelo recebe a regra de quando não ativar");
});

test("/direto desliga o modo na conversa e /proativo liga de novo", async () => {
  reset([{ content: "Crie um arquivo x.txt com texto" }]);
  const first = await ask("/direto");
  assert.match(first.delta, /desligado/);
  const off = await ask("Crie um arquivo x.txt com texto", first.id);
  assert.equal(requests.length, 1, "desligado: aceita a primeira resposta");
  assert.equal(off.error, undefined);
  const on = await ask("/proativo", first.id);
  assert.match(on.delta, /ligado/);
  reset([{ content: "Crie um arquivo x.txt com texto" }]);
  await ask("Crie um arquivo x.txt com texto", first.id);
  assert.equal(requests.length, 4, "ligado de novo: tenta de novo até o orçamento");
});
