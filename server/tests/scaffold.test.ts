// Andaime para modelos locais pequenos: contexto automático, skills por relevância, [DIRETO] e afirmações sem execução.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { buildAutoContext, mentionedFiles, workspaceTree } from "../autocontext.ts";
import { relevantSkills, skillScore, leanShown } from "../skills.ts";
import { assessReply, claimsExecution, needsTools, DIRECT_MARK } from "../proactive.ts";
import { localSampling } from "../providers.ts";

function tmpProject(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "zenith-scaffold-"));
  fs.writeFileSync(path.join(dir, "util.js"), "function soma(a, b) {\n  return a - b;\n}\n");
  fs.writeFileSync(path.join(dir, "README.md"), "# Teste\n");
  fs.mkdirSync(path.join(dir, "src"));
  fs.writeFileSync(path.join(dir, "src", "app.ts"), "export const x = 1;\n");
  fs.mkdirSync(path.join(dir, "node_modules"));
  fs.writeFileSync(path.join(dir, "node_modules", "lixo.js"), "x");
  fs.writeFileSync(path.join(dir, "img.bin"), Buffer.from([1, 2, 0, 3]));
  return dir;
}

test("estrutura da pasta: arquivos primeiro, pastas com amostra, ignora node_modules", () => {
  const dir = tmpProject();
  const tree = workspaceTree(dir);
  assert.match(tree, /- README\.md/);
  assert.match(tree, /- src\/ \(app\.ts\)/);
  assert.ok(!tree.includes("node_modules"));
  assert.equal(workspaceTree(fs.mkdtempSync(path.join(os.tmpdir(), "zenith-vazia-"))), "(a pasta está vazia)");
});

test("arquivos citados: por caminho, só pelo nome (em subpasta) e nunca fora da pasta", () => {
  const dir = tmpProject();
  assert.deepEqual(mentionedFiles("corrija o util.js", dir), ["util.js"]);
  assert.deepEqual(mentionedFiles("veja app.ts e README.md", dir), ["src/app.ts", "README.md"]);
  assert.deepEqual(mentionedFiles("leia ../../etc/passwd.txt", dir), []);
  assert.deepEqual(mentionedFiles("sem arquivo nenhum aqui", dir), []);
});

test("contexto automático: inclui o conteúdo real dos arquivos citados e pula binários", () => {
  const dir = tmpProject();
  const auto = buildAutoContext("Corrija a soma do util.js e veja img.bin", dir);
  assert.deepEqual(auto.files, ["util.js"]);
  assert.match(auto.text, /return a - b;/);
  assert.match(auto.text, /Estrutura da pasta/);
  assert.match(auto.text, /edit_file/);
  const none = buildAutoContext("oi", dir);
  assert.deepEqual(none.files, []);
  assert.match(none.text, /read_file/);
});

test("skills por relevância: nome citado vence, só as que o índice enxuto escondeu", () => {
  const mk = (name: string, description: string) => ({ name, description, body: "", dir: "" });
  const skills = [...Array.from({ length: 20 }, (_, i) => mk(`aaa-${i}`, "Algo sem relação")), mk("systematic-debugging", "Use ao depurar falhas, bugs e testes intermitentes"), mk("test-driven-development", "Escrever testes antes do código")];
  const shown = leanShown(skills, 20);
  assert.equal(shown.length, 20);
  const hit = relevantSkills(skills, "meu teste falha de forma intermitente, preciso depurar", shown);
  assert.equal(hit[0].name, "systematic-debugging");
  assert.equal(relevantSkills(skills, "use a skill test-driven-development", shown)[0].name, "test-driven-development");
  assert.deepEqual(relevantSkills(skills, "receita de bolo", shown), []);
  assert.ok(skillScore(skills[20], "systematic-debugging agora") >= 20);
});

test("[DIRETO] em pedido de trabalho com arquivos sem ferramenta é rejeitado; conversa continua aceita", () => {
  assert.equal(needsTools("Corrija o bug da função soma no util.js"), true);
  assert.equal(needsTools("Explique o que é uma closure"), false);
  const bad = assessReply({ request: "Corrija o bug da soma no util.js", reply: `${DIRECT_MARK} function soma(a,b){return a+b}`, toolsUsed: 0 });
  assert.equal(bad.ok, false);
  assert.match(bad.reason ?? "", /DIRETO/);
  assert.equal(assessReply({ request: "Corrija o bug da soma no util.js", reply: `${DIRECT_MARK} Corrigido.`, toolsUsed: 2 }).ok, true);
  assert.equal(assessReply({ request: "Oi, tudo bem com você hoje?", reply: `${DIRECT_MARK} Tudo ótimo!`, toolsUsed: 0 }).ok, true);
});

test("afirmar que testou/executou sem ter rodado comando é rejeitado", () => {
  assert.equal(claimsExecution("Todos os testes passaram com sucesso."), true);
  assert.equal(claimsExecution("Eu executei o script e deu certo."), true);
  assert.equal(claimsExecution("Aqui está a função; não rodei os testes."), true, "o detector é simples: 'rodei' aparece (a rodada extra só pede conferência)");
  assert.equal(claimsExecution("Aqui está a função pedida."), false);
  const r = assessReply({ request: "Crie um script de soma", reply: "Pronto, criei o arquivo e os testes passaram.", toolsUsed: 1, commandsRun: 0 });
  assert.equal(r.ok, false);
  assert.match(r.reason ?? "", /nenhum comando/);
  assert.equal(assessReply({ request: "Crie um script de soma", reply: "Criei e os testes passaram, rodei com node.", toolsUsed: 2, commandsRun: 1 }).ok, true);
});

test("pastas extras de modelos: recusa caminho relativo e pasta inexistente; extra vence a padrão", async () => {
  const { setFluxModelDirs, fluxModelDirs, fluxModelNames } = await import("../flux.ts");
  const { getKv } = await import("../store.ts");
  const previous = getKv<string[]>("flux:modelDirs", []); // os testes usam o mesmo banco do app: devolve o valor no fim
  assert.throws(() => setFluxModelDirs("x"), /lista/);
  assert.throws(() => setFluxModelDirs(["relativa"]), /caminho completo/);
  assert.throws(() => setFluxModelDirs([path.join(os.tmpdir(), "zenith-nao-existe-123")]), /não existe/);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "zenith-models-"));
  fs.writeFileSync(path.join(dir, "extra-modelo.gguf"), "x");
  assert.deepEqual(setFluxModelDirs([dir, dir]), [dir]);
  assert.ok(fluxModelDirs().includes(dir));
  assert.ok(fluxModelNames().includes("extra-modelo.gguf"));
  const { setKv } = await import("../store.ts");
  setKv("flux:modelDirs", previous);
});

test("comando que falhou impede '✔ Conferido' até rodar de novo com sucesso", () => {
  const r = assessReply({ request: "Crie palindromo.js e rode os testes", reply: "✔ Conferido: tudo certo.", toolsUsed: 3, commandsRun: 1, lastCommandFailed: true });
  assert.equal(r.ok, false);
  assert.match(r.reason ?? "", /falhou/);
  assert.equal(assessReply({ request: "Crie palindromo.js e rode os testes", reply: "✔ Conferido: tudo certo.", toolsUsed: 4, commandsRun: 2, lastCommandFailed: false }).ok, true);
});

test("modelo local: ferramentas por pedido, saída longa cortada e estouro de contexto reconhecido", async () => {
  const { leanToolSet, capOutput, isContextOverflow, shrinkToolMessages } = await import("../agent.ts");
  const names = ["list_dir", "read_file", "edit_file", "web_search", "web_fetch", "analyze_csv", "delegate_task", "remember", "run_command"].map((name) => ({ name }));
  const base = leanToolSet(names, "Corrija o bug da soma no util.js").map((t) => t.name);
  assert.deepEqual(base, ["list_dir", "read_file", "edit_file", "run_command"]);
  assert.ok(leanToolSet(names, "pesquise na internet sobre closures").some((t) => t.name === "web_search"));
  assert.ok(leanToolSet(names, "analise a planilha vendas.csv").some((t) => t.name === "analyze_csv"));
  assert.ok(capOutput("x".repeat(5000)).length < 4200);
  assert.equal(capOutput("curto"), "curto");
  assert.equal(isContextOverflow(new Error('erro 400: {"type":"exceed_context_size_error"}')), true);
  assert.equal(isContextOverflow(new Error("fetch failed")), false);
  const msgs = [{ role: "tool", content: "a".repeat(2000) }, { role: "tool", content: "b".repeat(2000) }, { role: "tool", content: "c".repeat(2000) }] as never[];
  shrinkToolMessages(msgs);
  assert.ok((msgs[0] as { content: string }).content.length < 400);
  assert.equal((msgs[2] as { content: string }).content.length, 2000, "o resultado mais recente fica inteiro");
});

test("amostragem do Flux: limite de saída, min_p e penalidade; nuvem não muda", () => {
  assert.deepEqual(localSampling("zenith-flux", 2048), { max_tokens: 2048, min_p: 0.05, repeat_penalty: 1.05 });
  assert.deepEqual(localSampling("zenith-flux"), { min_p: 0.05, repeat_penalty: 1.05 });
  assert.deepEqual(localSampling("openai", 2048), {});
});
