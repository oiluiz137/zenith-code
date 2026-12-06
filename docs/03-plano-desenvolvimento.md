# 03 — Plano de desenvolvimento do Zenith (30 passos, escopo de paridade)

Objetivo: um aplicativo próprio com a **mesma capacidade** do Claude (app, Claude Code e Cowork) para o escopo definido no documento 01 (126 funções ativas), rodando modelos locais e de nuvem.

Os 30 passos foram mantidos conforme o pedido inicial. Para cobrir 95% ou mais da paridade, **cada passo ganhou mais entregáveis** e a maioria é de tamanho **G** ou **G+**. Isso aumenta o risco de prazo; a crítica está no documento 04.

Cada passo lista os IDs de função que entrega (`F...`) e os itens de interface (`UI-...`) do documento 02, quando houver.

## Princípios de escopo

- **Sem conta, sem login de usuário, sem telemetria, sem envio de conversas.** Nenhum dado sai do computador, exceto para os provedores e serviços que o usuário configurar.
- **Credenciais locais:** chaves de API e tokens de conectores ficam no cofre do sistema.
- **Pareamento local:** o acesso remoto (passo 30) usa código de uso único na rede local, sem conta.
- **Um só núcleo:** desktop, web, CLI e extensões usam o mesmo núcleo de agente. Nada é reimplementado por interface.

## Decisões técnicas reais (ADR-000, revisado)

O plano original previa Ollama, monorepo pnpm, Tailwind e Radix, node-pty, sqlite-vec, Vitest e Playwright. A implementação tomou outro caminho em vários pontos; esta tabela é o que **existe**, e a coluna "Plano original" é o que mudou.

| Área | Escolha real | Plano original | Motivo da mudança |
|---|---|---|---|
| Shell desktop | **Electron 45** (Node 24 embutido), servidor em `utilityProcess`, porta aleatória e senha por sessão | Electron + Vite | Igual; a 1.0.0 usava um lançador que abria o navegador e foi descartada |
| Linguagem | **TypeScript** em todo o projeto | igual | — |
| UI | **React 18 + Vite 5**, CSS próprio | React + Tailwind + Radix | Menos dependências; temas e tokens em um só `styles.css` |
| Editor | **Monaco 0.58** com workers locais | igual | — |
| Terminal | **PTY real** (`@lydell/node-pty`, ConPTY no Windows) + **xterm.js 6**, abas, polling de 120 ms | xterm.js + node-pty | Usei o fork `@lydell/node-pty`, que traz binários prontos (N-API) e dispensa compilar no instalador; só Windows x64 testado |
| Persistência | **`node:sqlite`** (embutido no Node 24) | better-sqlite3 + FTS5 | Zero dependência nativa |
| Busca no projeto | **BM25** local sobre trechos de arquivos | sqlite-vec (embeddings) | Funciona sem modelo; embeddings continuam pendentes |
| Modelos locais | **node-llama-cpp 3.22** (GGUF direto, dentro do app), contexto automático por modelo e memória, download do Hugging Face pelo app | Ollama, llama.cpp server, LM Studio | O usuário não precisa instalar nada além do `.gguf`; arquiteturas novas dependem do llama.cpp embutido |
| Modo Strata (planejado) | **Integração** com o motor externo Strata (MIT) por API HTTP e CLI, sem embutir o motor | Não previsto | O motor é C++ com binários por placa e tabelas de dezenas de GB; embutir não cabe no instalador. Só vale em NVIDIA, AMD, Apple e poucas outras placas (ver passo 7B) |
| MCP | Cliente próprio: **stdio e HTTP** (Streamable HTTP, com reserva para SSE antigo) | SDK oficial, conectores | Sem dependência extra; OAuth e conectores prontos pendentes |
| Modelos de nuvem | OpenRouter, OpenAI, Anthropic e compatíveis | igual | — |
| Documentos | **PDF** (unpdf/pdf.js), **DOCX** e **XLSX** (leitor de ZIP próprio) | OCR e extração ampla | Sem OCR: PDF escaneado é recusado com mensagem clara |
| Voz | **não implementada** | whisper.cpp | Pendente |
| Contratos | Validação manual nos limites HTTP | Zod | Pendente |
| Testes | **`node:test`** via tsx (**60 testes** em 5 arquivos: núcleo, MCP/terminal, downloads, modo proativo e Modo Strata, com servidores locais de teste) | Vitest + Playwright | Sem E2E automatizado; interface verificada à mão no navegador do app |
| Qualidade | **ESLint 9** (typescript-eslint, react-hooks) e Prettier configurados; `npm run check` | ESLint + Prettier | Prettier ainda não foi aplicado em todo o código (`format:check` falharia) |
| CI | **GitHub Actions** (`.github/workflows/ci.yml`: tsc, ESLint, testes, builds) em Windows | CI multiplataforma | Ainda não rodou no GitHub; só Windows |
| Empacotamento | **Instalador próprio** em C# (ZIP anexado ao `.exe`, por usuário, com desinstalador) | electron-builder (NSIS, MSIX, DMG, AppImage) | Só Windows |
| Repositório | Pasta única (sem workspaces) | pnpm workspaces com `apps/` e `packages/` | O núcleo é `server/`, a interface é `src/` |

Estrutura real:

```
zenith code/
  electron/      janela, bandeja, atalho global, preload
  server/        núcleo: agente, provedores, ferramentas, permissões, MCP, hooks,
                 skills, subagentes, plugins, documentos, menções, Git, pesquisa,
                 terminal (PTY), downloads de modelos, /doctor, testes em tests/
  src/           interface React (chat, editor, terminal, painéis, configurações)
  skills/        skills que vêm com o app
  prompts/       prompt "jailbreak" (opcional, ligado nas configurações)
  installer/     instalador e desinstalador em C#
  scripts/       build do servidor
  docs/          estes documentos
```

## Estado atual por passo

Legenda: **feito**, **parcial** (o que falta está na coluna da direita), **não iniciado**. Levantado na 1.0.4 em desenvolvimento; os itens "feito" têm teste automatizado ou foram vistos funcionando no app, e os que dependem do Windows (bandeja, atalho global) só foram conferidos pelo log.

| Passo | Situação | O que existe | O que falta |
|---|---|---|---|
| 1 Escopo e matriz | não iniciado | Documentos 01 a 08 | Matriz formal das 126 funções com critério de aceite |
| 2 Qualidade e CI | parcial | `npm run check` (tsc + ESLint + testes), workflow do GitHub Actions | Testes E2E, Prettier aplicado, CI multiplataforma, monorepo |
| 3 Shell e sistema | parcial | Janela, bandeja, atalho global com alternativas, temas, paleta de comandos | Inglês, notificações, barra de status, acessibilidade testada |
| 4 Armazenamento | parcial | SQLite local, chaves protegidas (DPAPI), exportar tudo | Configuração em 3 camadas, modo seguro, apagar tudo |
| 5 Provedores | feito | Nativo, OpenAI-compatível, Anthropic, tentativas em 429/502/503 | — |
| 6 Capacidades | parcial | Raciocínio ligado/desligado, contexto detalhado, compactação automática | Orçamento de raciocínio, esforço, edição de contexto |
| 7 Modelos | feito | Lista por categoria de preço (OpenRouter), pasta de modelos, **download de GGUF do Hugging Face com progresso, retomada e aviso de RAM/disco**, contexto local automático por modelo e memória | Remover modelo pelo app |
| 7B Modo Strata (extensão) | **não iniciado** (planejado em 2026-12-06) | Base pronta: provedor OpenAI-compatível, `machineFit`, `/doctor`, download de modelos, contexto automático | Aba nas configurações, diagnóstico de hardware, conselheiro "o que cabe", conexão e teste do servidor Strata, controle com confirmação, perfil de memória do motor embutido (ver passo 7B) |
| 8 Parâmetros | parcial | Contagem exata (modelo local), **estilo por conversa**, janela de contexto configurável | Presets |
| 9 Chat e entrada | parcial | Markdown, anexos (texto, **PDF, DOCX, XLSX**), `/` comandos, **menções `@arquivo`** | Colar imagens, ditado, conversa falada, modo Vim |
| 10 Conversas | feito | Busca, fixar, renomear, ramificar | Destaque na busca, arquivar |
| 11 Ramificação e exportação | parcial | Ramificar a partir de uma resposta, exportar tudo | Navegar entre versões, PDF, compartilhar HTML |
| 12 Projetos | feito | Pasta, instruções, arquivos de referência | — |
| 13 Conhecimento | parcial | BM25, leitura de PDF/DOCX/XLSX com marcação de página | Embeddings, OCR, citações clicáveis por página, reuniões |
| 14 Artefatos | parcial | HTML e SVG, edição ao vivo, versões | React, Mermaid, ponte para o modelo, publicar |
| 15B Modo Proativo (extensão) | **não iniciado** (planejado em 2026-12-06; **ligado por padrão** quando existir) | Base pronta: loop de 15 passos, `update_tasks` com lista no painel Tarefas, `delegate_task`, subagente revisor, hooks | Orquestrador do ciclo (planejar, executar, conferir, avaliar, continuar), detector de resposta vazia, verificadores, orçamento, intensidade, `/proativo` e `/direto` (ver passo 15B). Hoje o loop para quando a resposta vem sem ferramenta |
| 15 Agente | feito | Loop de 15 passos, ferramentas, subagente | Suíte de avaliação, SDK público |
| 16 Permissões | parcial | Quatro modos, "sempre permitir", hooks | Auditoria exportável, regras por projeto |
| 17 Arquivos e checkpoints | parcial | Diff por trecho, aceitar/reverter, desfazer | Rewind de conversa, diretórios adicionais |
| 18 Terminal | parcial | **Terminal com PTY real (ConPTY) e xterm.js**: cores, vim/top, Ctrl+C, redimensionamento, **abas**, tarefas em segundo plano, **`/doctor`** | Sandbox, link de arquivo clicável na saída |
| 19 Editor e IDE | parcial | Monaco, abas, salvar, ir para a definição por padrões de texto | LSP real, extensões VS Code e JetBrains |
| 20 Git | parcial | Ramos, commit com mensagem sugerida, push, PR (`gh`) | Worktrees, PR por menção em CI |
| 21 Subagentes | parcial | **Subagentes em Markdown** (`.zenith/agents`), tela Subagentes, `/agents`, execução em paralelo, **lista de tarefas** (`update_tasks`) | Equipes com mensagens entre agentes, `/agents` interativo |
| 22 Skills | feito | `SKILL.md`, editor, ligar/desligar | — |
| 23 Plugins | parcial | **Plugins** (skills, subagentes, MCP) instalados de pasta ou Git, com relatório de verificação, ligar/desligar/remover | Marketplace, assinatura, extensões de desktop, complemento do Office |
| 24 Hooks | parcial | PreToolUse, PostToolUse, SessionStart, Stop | Mais eventos, log de execução |
| 25 MCP | parcial | Cliente **stdio e HTTP (Streamable HTTP, com reserva para SSE antigo)**, instruções do servidor no contexto, **tela de servidores** (adicionar, editar, remover, reconectar; segredos mascarados), conexão em paralelo | OAuth, conectores prontos, recursos e prompts MCP |
| 26 Pesquisa | parcial | `/pesquisa` com relatório e fontes, 3 buscadores | Sessão proativa |
| 27 Preview e dados | parcial | `analyze_csv`, gráficos em texto | Preview de app rodando, Python em sandbox, gráficos reais |
| 28 Memória | parcial | `remember`, arquivo de memória, resumo da conversa | Usar conversas antigas, pausar memória, importar |
| 29 Automação | não iniciado | Agendamento (só com o app aberto) | Cowork, controle de tela, extensão de navegador |
| 30 Release | parcial | Instalador Windows, atualização manual | Modo web e PWA, atualização automática, onboarding, macOS e Linux |

### Mudanças da 1.0.4 (em desenvolvimento, sem release)

- **Estilo de resposta por conversa** (menu de ferramentas) e **menções `@arquivo`** com busca no campo de texto.
- **Leitura de PDF, DOCX e XLSX** como anexo, em `@menção` e na ferramenta `read_file`.
- **Subagentes em Markdown**, tela Subagentes, comando `/agents`, vários subagentes ao mesmo tempo, ferramenta `update_tasks` com lista visível no painel Tarefas.
- **Plugins instaláveis** com verificação estática antes da instalação.
- **Barra de contexto detalhada** (mensagens, resultados de ferramentas, resumo, ferramentas do sistema, ferramentas MCP, instruções do sistema, skills, instruções dos servidores MCP, memória e projeto, reserva de compactação e espaço livre), para o modelo local e para a nuvem, e **compactação automática** ao entrar na reserva (12% do fim da janela).
- Editor Monaco, busca por relevância no projeto, bandeja e atalho global (da rodada anterior, também sem release).
- ESLint, Prettier e CI no GitHub.
- **Terminal de verdade** (PTY + xterm.js) com abas e `/doctor`; **MCP remoto por HTTP** com tela de servidores; **download de modelos** do Hugging Face com progresso.
- **Modelo local**: `node-llama-cpp` 3.22.4; contexto calculado conforme o modelo e a memória (4096 a 32768); formato de ferramentas XML do Qwen4 (pelo template publicado; **não testado com o modelo real**, que não foi baixado por não caber nesta máquina).

### Limites conhecidos (declarados, não escondidos)

- Contagem de tokens **exata só no modelo local carregado**; na nuvem é estimativa por caracteres ÷ 4.
- Ferramentas MCP só entram na barra de contexto depois do primeiro turno da conversa (a consulta não inicia servidores).
- A verificação de plugins é por padrões de texto: avisa, mas não prova segurança. Servidores MCP de plugins rodam programas no computador.
- PDF escaneado não é lido (sem OCR). Fórmulas do XLSX mostram o valor guardado.
- "Ir para a definição" usa padrões de texto, não um servidor de linguagem.
- MCP remoto: só token em cabeçalho (sem OAuth); os valores ficam em texto no `.zenith/mcp.json` do projeto.
- Terminal: o PTY vem do pacote `@lydell/node-pty` (binários prontos para Windows x64 neste ambiente); macOS e Linux não foram testados. Sem sandbox.
- Download de modelos: só repositórios públicos do Hugging Face; testado contra um servidor local imitando a API, não com um download real de vários GB.
- Modelos MoE grandes (ex.: Qwen4-35B-A3B, 33 GB em Q4) só cabem na RAM se houver memória suficiente: com 16 GB eles leem do disco e ficam muito lentos. Se o llama.cpp embutido reconhece a arquitetura `qwen4exp` ainda não foi verificado.
- Release 1.0.4 **não feita**: `package.json` ainda está em 1.0.3, o instalador não foi reconstruído com o `@lydell/node-pty` e nada foi enviado ao GitHub desde o commit `882dc5e` (os commits `4d32be4` e `15aa34a` estão só locais).

### Próximos passos sugeridos

1. **Fechar a 1.0.4**: subir a versão, reconstruir o instalador e conferir que o terminal PTY e o node-llama-cpp 3.22 funcionam no app instalado; só então push e release.
2. **Passo 2**: rodar o CI no GitHub pela primeira vez e aplicar o Prettier; depois, testes E2E da interface.
3. **Passo 25**: OAuth para MCP remoto, recursos e prompts MCP.
4. **Passo 13**: embeddings e OCR.
5. **Passo 9**: colar imagens e ditado.
6. **Passo 15B (Modo Proativo)**: o de maior efeito no dia a dia com modelos locais pequenos; começar pelo detector de resposta vazia e pelo ciclo com conferência real, medindo com e sem o modo.
7. **Passo 7B (Modo Strata)**: começar por diagnóstico de hardware, conselheiro e conexão testada contra servidor imitado; a validação com o Strata real depende de máquina com NVIDIA, AMD ou Apple.

---
## Fase 0 — Fundação (passos 1–4)

### Passo 1 — Escopo, matriz de paridade e critérios
- **Objetivo:** congelar a definição de paridade e medir o progresso.
- **Entregáveis:**
  - Matriz com as 126 funções ativas do documento 01, cada uma com passo, critério de aceite e nível (completo ou parcial com limitação declarada).
  - Lista de itens removidos (documento 01, seção "Removidos do escopo").
  - ADR-000 e ADRs próprios para electron, núcleo embutido e modo web.
  - Regra de identidade: nome, paleta, textos e prompts são próprios; nada copiado do Claude.
  - Lista de limitações assumidas por plataforma.
- **Aceite:** toda função ativa tem passo; limitações revisadas e aprovadas pelo dono do projeto.
- **Tamanho:** P.

### Passo 2 — Monorepo, qualidade e CI
- **Objetivo:** base verificável desde o início.
- **Entregáveis:** pnpm workspaces; TypeScript strict; ESLint; Prettier; Vitest; Playwright; scripts `dev`, `build`, `test`, `lint`, `e2e`; pipeline de CI que roda em Windows, macOS e Linux.
- **Aceite:** build e testes verdes nos três sistemas com um teste por pacote.
- **Tamanho:** M.

### Passo 3 — Shell, interface base e experiência de sistema
- **Objetivo:** janela, tema, idioma, acessibilidade, atalhos e presença no sistema.
- **Entregáveis:**
  - Janela Electron com React, menu nativo, persistência de janela.
  - Temas claro e escuro (F097); idiomas português e inglês com estrutura para outros (F098); acessibilidade WCAG 2.2 AA com teste automático de contraste e foco (F099).
  - Atalhos configuráveis (F086, F096) e paleta de comandos (UI-081).
  - Janela rápida global por atalho do sistema (F114, UI-069).
  - Bandeja do sistema e execução em segundo plano (F115, UI-070).
  - Notificações locais de tarefa concluída (F100).
  - Ajuda e documentação dentro do app (F120).
  - Barra de status personalizável (F085, UI-043 base).
- **Aceite:** trocar idioma e tema persiste; atalho global abre a janela rápida mesmo com o app minimizado; navegação completa por teclado.
- **Tamanho:** G.

### Passo 4 — Armazenamento, configuração em camadas e segurança de base
- **Objetivo:** dados locais, configuração e cofre de credenciais.
- **Entregáveis:**
  - SQLite com migrações versionadas; FTS5.
  - Cofre de chaves e tokens de conectores com o armazenamento seguro do sistema.
  - Configuração em três camadas: usuário, projeto e local (F084).
  - Instruções globais (F044, UI-006).
  - Modo seguro: iniciar sem plugins, hooks, MCP e skills (F087).
  - Tela de dados locais: pasta de armazenamento, exportar tudo, apagar tudo (UI-006, aba dados locais).
- **Aceite:** chaves não aparecem em texto no banco nem em logs; modo seguro inicia sem nenhuma extensão; apagar tudo remove todos os dados locais.
- **Tamanho:** M.

---

## Fase 1 — Modelos (passos 5–8)

### Passo 5 — Camada de provedores e API
- **Objetivo:** uma interface para todos os modelos, com o mesmo conjunto de capacidades da API do Claude.
- **Entregáveis:**
  - Interface `ModelProvider` com streaming por eventos (F101, F102).
  - Adaptadores: Ollama (API nativa), OpenAI-compatível (LM Studio, llama.cpp, vLLM), Anthropic, OpenAI, OpenRouter.
  - Cache de prompt quando o provedor suportar (F105).
  - Processamento em lote com fila e reexecução de falhas (F106).
  - Upload e reuso de arquivos quando o provedor suportar (F110).
- **Aceite:** teste de conversa com streaming e cache passa em todos os adaptadores; lote de 50 requisições conclui com reexecução de falhas.
- **Tamanho:** G.

### Passo 6 — Capacidades, raciocínio e edição de contexto
- **Objetivo:** usar cada modelo conforme o que ele faz.
- **Entregáveis:**
  - Registro de capacidades: contexto, visão, ferramentas, raciocínio (F112).
  - Raciocínio estendido com orçamento (F003).
  - Esforço e modo rápido quando o modelo oferecer (F004).
  - Edição de contexto: remover ou substituir trechos antigos (F111).
- **Aceite:** modelo sem ferramentas entra no fallback do passo 15 sem erro; orçamento de raciocínio muda a resposta e o uso reportado.
- **Tamanho:** M.

### Passo 7 — Gestão de provedores e seleção de modelo
- **Objetivo:** configurar e escolher modelos sem editar arquivos.
- **Entregáveis:**
  - Tela de provedores com URL base, chave e teste de conexão (UI-006, aba provedores).
  - Seletor de modelo com selo local ou nuvem e capacidades (F002, UI-020).
  - Baixar modelo do Ollama com progresso real; remover modelo.
- **Aceite:** baixar um modelo pequeno mostra progresso e aparece na lista; chave inválida gera erro claro.
- **Estado (2026-12-06):** *remover modelo* **feito**: Configurações > Modelos lista os `.gguf` instalados com tamanho e botão Remover com confirmação (`GET/DELETE /api/local-models`; só nome simples de `.gguf`, descarrega o modelo da memória antes; teste automatizado, interface vista no navegador do app; a remoção em si só foi exercitada no teste, não em um modelo real do usuário). Download do Hugging Face já estava feito; o do Ollama continua pendente.
- **Tamanho:** M.

### Passo 7B — Modo Strata (extensão do passo 7; fora dos 30 passos e das 126 funções originais)
- **Estado (2026-12-06): parcial.** Feitos (`server/strata.ts`, `src/components/StrataPanel.tsx`, 6 testes com servidor simulado): aba **Modo Strata** com interruptor (cria/desliga o provedor "Strata (local)", OpenAI-compatível, só endereço local); **diagnóstico** compatível / experimental / não compatível com o motivo (nesta máquina, Intel Iris Xe: **não compatível**, visto na interface); **"o que cabe"** como *estimativa do Zenith* por tamanho de modelo (≈ 0,6 GB por bilhão de parâmetros Q4 + 1,5 GB), **não** o catálogo fechado do Strata, que não foi copiado; **detecção** do servidor por `/v1/models`. **Faltam:** instalação guiada com comando confirmado, `strata launch --plan/--status/--stop`, botão Testar com chamada de ferramenta, métricas, janela de contexto do servidor e perfis de memória do motor embutido. **Não verificado contra um Strata real** (a máquina não é elegível): o formato de `/v1/models` e a lista de hardware seguem o README lido, não uma execução.
- **Objetivo:** levar ao Zenith o resultado que o projeto [Strata](https://github.com/Niko1221/Strata) promete: **modelos grandes rodando bem em hardware de consumo**, com instalação simples e sem conta. O Zenith **não embute nem reescreve o motor do Strata**; ele **detecta, orienta, conecta e controla** um Strata instalado, e aplica ao motor próprio só o que for possível medir.
- **O que o Strata é (lido no README e nos guias, versão 0.2.28, licença MIT, em 2026-12-06; nada foi instalado, executado nem medido por nós):**
  - Motor de inferência próprio (C++/ggml) para modelos **MoE**: a placa de vídeo guarda atenção, roteadores e um cache dos especialistas mais usados; a **RAM guarda todos os especialistas** e a CPU calcula os que não estão na placa, ao mesmo tempo; o **SSD** guarda uma tabela grande lida por linhas.
  - **Decodificação especulativa** (camada MTP do próprio modelo, DFlash2, busca no prompt): o projeto afirma resposta 1,6 a 1,8 vez mais rápida com a mesma qualidade. Leitura de prompts longos em blocos de até 8192 tokens e reaproveitamento da conversa.
  - **Instalação por um clique** por sistema (Windows, Linux, Mac) e **Terminal** (`strata launch`, `--plan`, `--status`, `--stop`, `--output json`), com o motor certo baixado para a placa e assinatura conferida.
  - **Servidor local** compatível com as APIs da OpenAI e da Anthropic, por padrão em `http://127.0.0.1:8080`, só neste computador, com chave de API opcional; `strata connect` configura apps de código.
  - **Hardware suportado:** NVIDIA GeForce RTX 20 a 50, AMD Radeon RX 7700/7800/7900 e 9060/9070 (RX 6800/6900 experimental), Intel Arc **só no Linux**, Apple Silicon (M1 em diante, macOS 15+), Ryzen AI Max e DGX Spark. **Gráficos integrados Intel e PC sem placa dedicada não estão na lista.**
  - **Catálogo próprio e fechado** de modelos: Qwen4-35B-A3B (pacotes de 11,5, 22,6 e 28,1 GB), Qwen3.8-Flash-Next, Tencent Hy4-Flash, Qwen3.6-35B-A3B/Ornith e Inkling 2 Mini. Variações dos modelos suportados entram por `--model-path`; **não roda qualquer GGUF**.
- **Entregáveis (adaptação ao Zenith):**
  1. **Aba "Modo Strata" em Configurações**, com interruptor. Desligado, nada muda e nada é detectado.
  2. **Diagnóstico de hardware** (fabricante e modelo da GPU, VRAM, RAM, disco livre, sistema), reaproveitando `machineFit` e o `/doctor`, com veredito **compatível / experimental / não compatível** conforme a tabela de hardware do Strata e o motivo em palavras simples.
  3. **Conselheiro "o que cabe"**: tabela de pacotes (modelo, tamanho, RAM + VRAM necessárias) guardada em um JSON versionado, com data e fonte, e marcação **cabe / apertado / não cabe** para esta máquina. Só avisa, nunca bloqueia. Atualização manual: o app não baixa o catálogo sozinho.
  4. **Instalação guiada**: abre a página oficial de releases e mostra o comando oficial de uma linha. **O Zenith não baixa nem executa o instalador por conta própria**; o comando só roda no terminal do Zenith se o usuário clicar e confirmar vendo o texto exato (o próprio projeto discute o risco de instalador por pipe).
  5. **Conexão**: procura um servidor Strata (`127.0.0.1:8080/v1/models` e, se `strata` estiver no PATH, `strata launch --status --output json`); cria o provedor **"Strata (local)"** do tipo OpenAI-compatível, com a chave no cofre; lista os modelos; botão **Testar** (um prompt e uma chamada de ferramenta, como o `strata connect --check`); mostra modelo carregado, contexto e velocidade lendo `/metrics` quando houver.
  6. **Controle opcional** (com confirmação): `strata launch --plan` para mostrar o que seria baixado, depois `--yes --no-tui`; `--stop` para liberar a memória. Nunca reinicia um modelo em uso sem perguntar.
  7. **Contexto**: com o provedor Strata, a janela da barra de contexto passa a ser a do servidor (a que foi escolhida no `launch`), não os 128 mil padrão da nuvem.
  8. **Perfil de memória do motor embutido** (Equilibrado, Economia, Máximo contexto), mapeado só para o que o node-llama-cpp 3.22 expõe e foi conferido nos tipos da biblioteca: `useMmap`, `flashAttention`, quantização do cache KV (`experimentalKvCacheKeyType/ValueType`, experimental), camadas na GPU e contexto automático. **Fica de fora** o que só o motor do Strata faz (especialistas MoE no cache da GPU, MTP, DFlash2): o node-llama-cpp não oferece essas opções. Cada perfil só é anunciado com medida (tokens por segundo e memória) numa máquina real.
- **Aceite:**
  - Em máquina sem GPU suportada, como a de desenvolvimento (Intel Iris Xe, 15,8 GB de RAM), a aba mostra **não compatível** com o motivo e o resto do app funciona igual (teste automatizado).
  - Com um servidor local de teste que imita as APIs na porta do Strata (como já se faz com MCP e downloads), o modo detecta, cria o provedor, conversa com streaming e executa uma chamada de ferramenta; desligar o modo remove o provedor criado e não deixa processo nem arquivo.
  - O conselheiro marca corretamente cabe/apertado/não cabe em casos de teste (6 GB de VRAM, 12 GB, Mac de 16 GB, PC sem GPU).
  - **Com o Strata real, em NVIDIA, AMD ou Apple: não verificável nesta máquina.** Vira pendência para quem tiver o hardware; nenhum ganho de velocidade ou de memória é afirmado sem medida.
- **Limites e riscos declarados:**
  - O Strata é um projeto de terceiros em evolução rápida (0.2.x): a linha de comando pode mudar. O Zenith usa só a API HTTP `/v1` e a saída `--output json`, atrás de um adaptador fino, com versão mínima testada registrada.
  - As promessas de velocidade e de "qualquer hardware" são do projeto; o próprio README restringe às placas listadas. O Zenith não as repete como suas.
  - O catálogo é fechado e os modelos têm licenças próprias; o JSON do conselheiro cita a origem e o Strata (MIT) nos créditos.
  - Segurança: o servidor do Strata escuta só em `127.0.0.1` por padrão. O Zenith não abre acesso à rede nem a túneis; se o endereço configurado não for local, exige `https` ou avisa e pede chave.
  - Esta máquina de desenvolvimento não é elegível, então a parte de controle (item 6) só terá teste contra servidor imitado.
- **Tamanho:** M (itens 1 a 7); P e exploratório (item 8).

### Passo 7C — Zenith Flux, motor próprio para CPU e gráficos integrados (extensão do 7B; **motor implementado e medido em 2026-12-06, ver "Resultados medidos" abaixo**)
- **Objetivo:** rodar **modelos grandes (MoE) em máquinas comuns** (CPU + gráficos integrados, 16 GB de RAM, SSD) com velocidade que dê para usar. Fica **na mesma aba "Modo Strata"**, como segundo motor ao lado do Strata externo, com as mesmas funções (diagnóstico, "o que cabe", conexão, teste, controle). O Strata externo não atende esta máquina (exige RTX, Radeon, Arc no Linux ou Apple Silicon); o Zenith Flux cobre o resto. **Não é afiliado ao projeto Strata**; as ideias públicas dele (MIT) são citadas. O nome é próprio (Zenith Flux) justamente para não se passar pelo Strata.
- **Ponto de partida honesto (pesquisado em 2026-12-06, nada medido por nós):**
  - O llama.cpp principal já tem o que o conceito pede: `--n-cpu-moe N` / `--cpu-moe` / `-ot "exps=CPU"` (especialistas na CPU, o resto na placa), `mmap` (modelo maior que a RAM lido do SSD sob demanda), decodificação especulativa com modelo rascunho, backend **Vulkan** com binário pronto para Windows x64, e um `llama-server` compatível com a API da OpenAI.
  - Um cache de especialistas na GPU (`--moe-cache-mib`) e um "residency" de especialistas quentes em RAM aparecem só em PR/fork recentes; **não confirmados** no principal. Os números publicados são de placas NVIDIA, **não de Intel integrada**.
  - O node-llama-cpp 3.22 (motor atual do Zenith) **não expõe** esses controles de MoE.
  - Relatos de Vulkan em Intel integrada têm instabilidade (saída corrompida em alguns modelos e drivers). Tem de ser testado, não suposto.
  - Gráficos integrados **usam a mesma RAM** do sistema: não existe "VRAM extra". O ganho possível é de **cálculo** (a iGPU ajuda na leitura do prompt), não de capacidade. O limite de velocidade na geração é a **largura de banda da RAM**.
- **Hipótese de velocidade a validar (conta de bolso, não promessa):** num MoE com ~3B de parâmetros ativos em Q4 (~1,7 GB lidos por token) e RAM de ~40 GB/s, o teto teórico é ~20 tokens/s; o real tende a ficar bem abaixo. Se o modelo (ex.: 35B-A3B, ~20 GB em Q4) é maior que a RAM, parte dos especialistas vem do SSD e a velocidade cai conforme a taxa de acerto do cache. **Só a medição na máquina diz se passa de "aceitável".**
- **Definição de "aceitável" (proposta, ajustável):** geração ≥ 5 tokens/s e leitura de prompt ≥ 30 tokens/s num modelo MoE grande, nesta máquina (Iris Xe, 15,8 GB). Abaixo de 2 tokens/s o motor não é anunciado para esse modelo.
- **Decisão de arquitetura (recomendada):** **não escrever um motor de inferência do zero** (anos de trabalho e risco alto). O Zenith Flux é um **gerenciador de um `llama-server` do llama.cpp** (sidecar), com:
  1. perfis de execução prontos e medidos (nº de camadas de especialistas na CPU, threads, lote, tamanho do contexto, `mmap`, quantização do cache KV, Vulkan ligado/desligado, modelo rascunho);
  2. **auto-ajuste**: um benchmark curto na primeira vez que roda um modelo, testando poucas combinações e guardando a melhor por máquina e modelo;
  3. o provedor "Zenith Flux (local)" é OpenAI-compatível, igual ao do Strata externo, então chat, agente, ferramentas e modo proativo funcionam sem mudança.
  Alternativas descartadas: esperar o node-llama-cpp expor MoE (sem prazo); fork próprio do llama.cpp agora (custo de manter); motor C++ novo (fora de escala).
- **Fases e critério de saída de cada uma:**
  1. **Medir primeiro (sem código do app):** baixar o `llama-server` (build Vulkan e build só CPU) numa pasta de teste e medir, nesta máquina, Qwen3-8B, um MoE pequeno e um MoE grande, com e sem `--n-cpu-moe`, Vulkan e `mmap`. Entregável: tabela de tokens/s e memória, e **decisão go/no-go** se alguma combinação passa do "aceitável". *Se nada passar, o plano é revisto antes de investir.*
  2. **Sidecar:** módulo `server/zenithflux.ts` que baixa o binário (versão e hash fixos, conferidos; nunca executa algo sem conferir), inicia/para o processo em porta local, lê a saída, expõe estado; encerra junto com o app; testes com um servidor simulado.
  3. **Aba Modo Strata com dois motores:** seletor "Strata (externo)" / "Zenith Flux"; o diagnóstico do 7B passa a indicar qual motor serve esta máquina (iGPU e CPU: Zenith Flux). "O que cabe" ganha estimativa baseada em RAM, SSD e largura de banda, **com a medição real substituindo a estimativa** depois do benchmark.
  4. **Auto-ajuste e perfis:** benchmark curto, perfis Equilibrado / Economia / Máximo contexto, cache dos resultados por máquina e modelo, botão "Reotimizar".
  5. **Decodificação especulativa e cache de especialistas:** só se a fase 1 mostrar ganho; usar o que existir no llama.cpp principal; qualquer coisa de fork entra como opcional e marcada experimental.
  6. **Empacotamento:** binário baixado sob demanda (não vai no instalador, que já tem ~330 MB), com tela de progresso e retomada, como o download de modelos.
- **Riscos:** Vulkan integrado instável (mitigação: modo só CPU como padrão seguro e teste de sanidade com resposta conhecida antes de liberar a GPU); SSD lento ou cheio e desgaste por leitura constante; superaquecimento em notebook; versões do llama.cpp que mudam flags (mitigação: versão fixa e teste de fumaça); modelos com licença própria (o app não distribui modelos); confusão com o Strata (por isso o nome próprio e a nota de não afiliação).
- **Aceite:** (a) tabela de medidas reais da fase 1 publicada no repositório, com o comando e a máquina; (b) com o motor ligado, um MoE grande responde no chat e chama uma ferramenta nesta máquina, na velocidade definida como aceitável, ou o app mostra claramente que não alcança; (c) desligar o motor devolve a memória; (d) testes automatizados do sidecar e do auto-ajuste passam; (e) nenhuma alegação de velocidade na documentação sem medida.
- **Resultados medidos (2026-12-06; i5-1135G7, 4C/8T, 15,8 GB DDR4-3200, Iris Xe, Windows 11; llama.cpp b13033, `llama-bench`, Q4_K_M):**

  | Modelo | Motor | Leitura do prompt (tok/s) | Geração (tok/s) |
  |---|---|---:|---:|
  | Qwen3-4B (denso) | CPU 8 threads | 76 | 12,9 |
  | Qwen3-8B (denso) | CPU 4 threads | 30–42 | 6,9–7,7 |
  | Qwen3-8B (denso) | Vulkan | 54 | 3,3 |
  | LFM2-8B-A1B (MoE, 8,3B total, ~1B ativo) | CPU 4 threads | 84 | 30,5 |
  | LFM2-8B-A1B | **CPU 8 threads** | **116** | **34,7** |
  | LFM2-8B-A1B | Vulkan | 86 | 23,8 |

  - Pelo servidor do Flux (perfil Equilibrado, CPU), o LFM2-8B-A1B deu **30,8 tok/s** de geração e 64,6 de leitura do prompt, com carga de 12,3 s a partir do SSD. Meta do usuário: **30 a 60 tok/s** de geração (sem contar a carga inicial). **A faixa baixa foi atingida; 60 não.**
  - A geração é limitada pela largura de banda da RAM (~35–38 GB/s efetivos de 51,2 de pico): o teto é aproximadamente essa banda dividida pelos bytes lidos por token. Por isso o MoE com poucos parâmetros ativos é muitas vezes mais rápido que um denso do mesmo tamanho em disco. A iGPU acelera a leitura do prompt nos densos, mas **piora a geração** (aqui, nos dois tipos de modelo); o padrão seguro é a CPU.
  - **Carga lenta tem causa de disco, não de flag:** a pasta de modelos em `E:` é um HD USB de 5400 rpm (~62 MB/s medidos); o `C:` é NVMe. Com o arquivo em cache o Qwen3-4B sobe em ~3 s, e `-fit`, `--no-warmup` e `-lm mmap` não mudaram isso. O painel agora mede a leitura do disco do modelo e avisa quando o primeiro carregamento passa de ~20 s. A variável `ZENITH_MODELS_EXTRA` deixa o Flux ler uma pasta extra (ex.: no SSD) sem mover os modelos existentes.
  - **Qualidade não avaliada:** só velocidade foi medida. Numa pergunta de teste o LFM2 errou o significado de "MoE", sinal de que ~1B ativo pode ser fraco para agente e ferramentas; precisa de teste de tarefa antes de ser recomendado.
  - **Ainda não medido:** `--n-cpu-moe`/`--cpu-moe` com offload parcial, KV em q8_0, decodificação especulativa, quantizações menores (Q4_0, Q3), modelos MoE maiores (gpt-oss-20b, Qwen3-30B-A3B; estimativas em ~18–20 tok/s por conta de banda, **sem medição**), o caminho de modelo maior que a RAM, e um segundo carregamento com cache.
  - **Swap e memória unificada (implementados, `server/memory.ts`, `FluxMemory.tsx`):**
    - **Swap** de 4, 8, 16, 32 ou 64 GB (arquivo de paginação do Windows) com alerta fixo recomendando SSD NVMe; o painel lê o swap atual, o tipo do disco e o espaço livre. Aplicar pede administrador (janela do Windows) e **reinício**; o botão só roda depois de confirmar na tela, recusa unidade USB e exige 10 GB de folga. Há também "Deixar o Windows gerenciar" para voltar ao automático. Fora do Windows o Zenith só mostra o swap existente.
    - **Memória unificada** soma RAM útil (80%) + swap + VRAM de placa **dedicada**; gráficos integrados não somam (usam a própria RAM). Ligada, o Flux sobe o modelo com `-lm mmap`; passando da RAM útil, reduz o contexto para 4096, comprime o cache (q8_0) e usa `--no-warmup`; com placa dedicada deixa o `--fit` do llama.cpp escolher as camadas. Recusa subir se nem a soma comporta o modelo.
    - **Honestidade técnica:** com `mmap` os pesos já são lidos do arquivo do modelo sob demanda, sem usar o swap; o swap cobre cache de contexto, buffers e picos. O tamanho necessário é uma **estimativa** (pesos + cache + 0,8 GB). O pior caso de velocidade para modelo denso é calculado pela leitura do disco e não foi medido.
    - **Não verificado:** aplicar o swap de verdade (não foi executado, para não mexer no Windows do desenvolvedor; só a sintaxe do script foi validada), reinício, e o caminho com placa dedicada (esta máquina só tem Iris Xe). Rodar um modelo maior que a RAM com a memória unificada ainda não foi medido.
  - **Chave liga/desliga e estado do modelo (implementados):** "Iniciar o motor" virou uma chave. Ligada, o motor **sobe na primeira mensagem** (`ensureFlux`); desligada, encerra o processo e libera a memória. O chat mostra uma linha de status por resposta (evento SSE `phase`): *carregando o modelo* (com barra e %), *lendo o prompt* (com %), *pensando*, *escrevendo* e *ferramenta* (editando arquivo, executando comando, lendo arquivo, pesquisando na web...). Fora de uma resposta, um aviso diz que o modelo ainda não está carregado (Flux e modelo local).
  - **De onde vem cada %:** a do modelo local (node-llama-cpp) vem do próprio motor. A do **Flux é estimativa**: o llama-server não informa progresso de carga (conferido: nenhum progresso no log, nem em modo verbose, e o working set do processo não cresce com `mmap`), então o app usa o tempo previsto pelo tamanho do arquivo e a velocidade medida do disco, sobe até 90% no tempo previsto, depois devagar, e vai a 100% quando o `/health` responde. A % de **leitura do prompt** é real (`/slots`: `n_prompt_tokens_processed` / `n_prompt_tokens`), mas avança em blocos de 2048 tokens.
  - **Achado de desempenho:** o prompt do agente (instruções + ferramentas) tem ~3,3 mil tokens; a ~65 tok/s de leitura isso custa **~45–50 s na primeira mensagem** (nas seguintes o cache de prompt do servidor reaproveita o começo). É hoje a maior latência percebida, maior que a carga do modelo. Reduzir esse prompt para modelos locais é o próximo ganho.
  - **Teste de agente com o LFM2 (2026-12-06):** pelo app, **0 chamadas de ferramenta** em todos os turnos (e 0 em ~130 amostras diretas no servidor com o prompt real): o modelo inventava a lista de arquivos, escrevia `read_file('x')` como texto e afirmava "testes passaram" sem rodar nada. Sem mudar o modelo, nada de prompt resolveu (regra explícita, exemplos, descrições em português, `tool_choice: required` é ignorado pelo servidor com esse template). Serve para conversa e velocidade, **não** como agente.
  - **Andaime para modelo local pequeno (implementado, `server/autocontext.ts`, `proactive.ts`, `agent.ts`, `skills.ts`, `providers.ts`):** (1) o app mostra a estrutura da pasta e lê sozinho os arquivos citados no pedido antes do primeiro turno; (2) `[DIRETO]` é rejeitado se o pedido é de trabalho em arquivos e nenhuma ferramenta foi usada; (3) skills que combinam com o pedido (palavras do nome e da descrição) entram numa mensagem depois do histórico, sem quebrar o cache do prompt; (4) o Flux recebe `max_tokens`, `min_p` 0.05 e `repeat_penalty` 1.05; (5) respostas que afirmam ter testado/executado sem `run_command` são rejeitadas, e "✔ Conferido" é recusado se o último comando falhou; (6) ferramentas por pedido (web, planilha, subagente e memória só se o pedido sugerir), saída de ferramenta cortada em 4000 caracteres, skill repetida não recarrega e estouro de contexto encurta resultados antigos e tenta de novo. Também: **pasta extra de modelos** configurável no painel (vence a pasta padrão em nomes repetidos; serve para manter o modelo num SSD).
  - **Granite 4.0 H Tiny Q4_K_M (IBM, MoE 7B com 1B ativo, 3,96 GB; baixado de huggingface.co/unsloth/granite-4.0-h-tiny-GGUF):** chamadas de ferramenta nativas **6/6** em listar, ler e corrigir (LFM2: 0). Pelo app corrigiu o bug do `util.js` com `edit_file` e adicionou a função, sem inventar nada (27 s). Mede 20,8 tok/s de geração e 70 tok/s de leitura (LFM2: ~31 e ~85). Fraquezas medidas: a `valida_cpf` gerada rejeita CPFs válidos (como a do LFM2), e numa tarefa com teste falhando (import ESM sem extensão) refez o arquivo errado 3 vezes sem ler o erro e o modo proativo parou após 3 rodadas avisando o problema (328 s). Indicado como modelo de agente para tarefas curtas; depuração não é confiável.
  - **Próximas fases:** testar as otimizações acima buscando 60 tok/s; manter o motor residente entre conversas e pré-aquecer o cache de arquivo para reduzir a carga; avaliar qualidade em tarefas de agente.
- **Tamanho:** G (a fase 1 sozinha é P e decide se o resto vale).

### Passo 8 — Parâmetros, contagem de tokens e estilos
- **Objetivo:** controle fino da geração e do formato das respostas.
- **Entregáveis:**
  - Temperatura, top-p, máximo de tokens, janela de contexto, prompt de sistema.
  - Contagem exata de tokens por família de modelo (F107) e contador de contexto (UI-025).
  - Estilos de resposta por conversa (F025) e presets globais (F045).
  - Estilos de saída do agente de código (F133, UI-053).
- **Aceite:** contador não passa do limite sem aviso; trocar estilo muda o formato da resposta em teste de referência.
- **Tamanho:** P.

---

## Fase 2 — Chat (passos 9–11)

### Passo 9 — Interface de chat, entrada e voz
- **Objetivo:** experiência de chat completa, com entrada de texto, imagem e voz.
- **Entregáveis:**
  - Lista virtualizada, streaming, parar geração, markdown, LaTeX, código com cópia (F005, F006, F015, UI-002, UI-015 a UI-017, UI-026).
  - Feedback local nas respostas (F014, UI-013), sem envio a terceiros.
  - Colar texto longo como arquivo (F020).
  - Imagens enviadas a modelos com visão (F019, UI-019).
  - Comandos `/` e menções `@` (F023, UI-027).
  - Ferramentas por conversa: busca, skills, MCP, terminal (F024, UI-021).
  - Modo Vim no campo de prompt (F130, UI-028).
  - Ditado por voz com transcrição local (F021, UI-024).
  - Conversa falada com interrupção e indicador de voz (F022, UI-066).
  - Versão mobile do campo de entrada com voz e câmera (UI-073 a UI-076, ajustes).
- **Aceite:** conversa de 500 mensagens rola sem travar; ditado em português transcreve frase de 20 palavras com erro baixo; conversa falada responde e pode ser interrompida.
- **Tamanho:** G+.

### Passo 10 — Conversas, busca e retomada
- **Objetivo:** organizar e reencontrar conversas.
- **Entregáveis:**
  - Criar, renomear, fixar, arquivar, excluir (F010).
  - Busca no histórico com trechos destacados (F011) e busca global por atalho.
  - Retomar sessões anteriores (F078, UI-046).
  - Barra lateral agrupada por data (UI-001).
- **Aceite:** busca encontra palavra em mensagem de três meses atrás em menos de 300 ms com 10 mil mensagens.
- **Estado (2026-12-06):** *arquivar* **feito**: coluna `archived`, `PATCH /api/conversations/:id`, item Arquivar/Desarquivar no menu da conversa e grupo recolhido "Arquivadas (n)" na barra lateral (teste de persistência e interface vistos no navegador do app). A busca global não foi mexida: ainda inclui conversas arquivadas.
- **Tamanho:** M.

### Passo 11 — Ramificação, exportação e compartilhamento local
- **Objetivo:** explorar alternativas e levar conversas para fora do app.
- **Entregáveis:**
  - Editar, regenerar, navegar entre ramificações (F007, F008, F009, UI-014).
  - Exportar em Markdown, JSON e PDF (F012).
  - Compartilhar conversa como arquivo HTML ou link de leitura servido pelo modo web (F013, UI-007).
- **Aceite:** editar cria ramificação e a versão antiga continua acessível; PDF exportado preserva código e tabelas.
- **Tamanho:** M.

---

## Fase 3 — Projetos, arquivos e artifacts (passos 12–14)

### Passo 12 — Projetos
- **Objetivo:** contexto compartilhado por projeto.
- **Entregáveis:** criar projeto (F026, UI-029); instruções do projeto (F027, UI-030); memória de projeto em arquivo (F046, UI-032).
- **Aceite:** instrução do projeto entra só nas conversas dele.
- **Tamanho:** M.

### Passo 13 — Base de conhecimento, recuperação e reuniões
- **Objetivo:** responder com base em arquivos e gravações.
- **Entregáveis:**
  - Ingestão de PDF, DOCX, XLSX, CSV, TXT, código, imagens (OCR) (F018).
  - Base do projeto com indexação e estado (F028, UI-031).
  - Recuperação híbrida: vetor e FTS (F029).
  - Citações com origem e página (F016, F109, UI-011).
  - Gravação e transcrição de reuniões com resumo e ações (F061, UI-067).
- **Aceite:** pergunta sobre PDF de 200 páginas responde com página correta; reunião de 30 minutos gera resumo com tópicos e ações.
- **Tamanho:** G+.

### Passo 14 — Artifacts
- **Objetivo:** produzir e visualizar conteúdo fora do chat.
- **Entregáveis:**
  - Painel lateral (UI-004, UI-033 a UI-037).
  - Tipos: Markdown, código, HTML, React (compilação no navegador com esbuild-wasm ou equivalente), SVG, Mermaid.
  - Alternância código e preview (F033), versões com restauração (F034, UI-036), edição iterativa (F035).
  - Execução isolada com CSP restrita (F036).
  - Artifact que chama o modelo por ponte controlada (F037).
  - Publicar localmente ou como link do modo web (F038).
  - Download e cópia (F039).
  - Relatórios de pesquisa e dados saem como artifacts.
- **Aceite:** HTML que tenta ler arquivos do usuário é bloqueado; artifact que chama o modelo recebe resposta; restauração de versão funciona.
- **Tamanho:** G+.

---

## Fase 4 — Agente e ferramentas (passos 15–18)

### Passo 15 — Loop do agente, CLI e avaliação
- **Objetivo:** o modelo usa ferramentas até concluir a tarefa, em qualquer interface.
- **Entregáveis:**
  - Ciclo chamada, resultado, nova chamada, com limite de passos e cancelamento (F104, UI-039).
  - Ferramentas nativas do provedor e ferramentas próprias (F103).
  - Fallback para modelos sem ferramentas nativas, com saída estruturada validada por Zod (F108).
  - Modo headless `zenith -p` com saída em texto ou JSON (F064).
  - CLI interativa `zenith` no terminal (F063).
  - SDK público do núcleo (F065, packages/sdk).
  - Suíte de avaliação de chamadas de ferramenta com tarefas fixas, para comparar modelos locais.
- **Aceite:** tarefa de três passos conclui; modelo sem ferramentas nativas conclui pelo fallback; `zenith -p` roda em CI sem interface; relatório de avaliação gera tabela por modelo.
- **Tamanho:** G+.

### Passo 15B — Modo Proativo (extensão do passo 15; fora dos 30 passos e das 126 funções originais)
- **Estado (2026-12-06): parcial, funcionando com modelo simulado.** Feitos (`server/proactive.ts`, laço em `server/agent.ts`, 9 testes): ligado por padrão, intensidade Leve/Normal/Intensa e orçamento de rodadas em Configurações > Agente, `/proativo` e `/direto`; detector de resposta vazia, eco do pedido, curta demais e "pronto" sem ferramenta; conferência real de arquivos gravados (existe e não está vazio); rodada de conferência com a marca de confirmação; parada com aviso ao esgotar o orçamento; pedido de conversa responde direto. **Lista de metas inline no chat**, um círculo por meta (concluída, em andamento, a fazer), a partir da ferramenta `update_tasks` (vista no navegador com uma conversa de demonstração). **Faltam:** exigir/gerar a lista de metas automaticamente, verificadores de testes/tsc/build, revisor por subagente, estimativa de custo, e **medir com e sem o modo num modelo real** (Qwen3-8B), exigência do aceite. Não testado com modelo real.
- **Objetivo:** fazer o modelo **trabalhar de verdade**, em vez de responder uma vez e parar. Modelos locais pequenos tendem a dar respostas curtas, repetir o pedido como se fosse a solução ou declarar "pronto" sem ter feito. O modo proativo obriga o ciclo **planejar, executar, conferir, decidir se está bom, continuar ou encerrar**, até o resultado passar numa conferência real ou o orçamento acabar. **Vem ligado por padrão**, com interruptor em Configurações (Agente) e por conversa.
- **Por que é função do app e não skill:** uma skill é só texto que o modelo lê; quem decide parar é o próprio modelo. Hoje o loop em `server/agent.ts` termina assim que a resposta vem sem chamada de ferramenta (`if (result.toolCalls.length === 0) break`), e o app fica esperando um novo prompt. Num modelo pequeno, isso acontece logo na primeira resposta. Só o **orquestrador do app** consegue impedir a parada, injetar a conferência e medir o progresso. Uma skill pode complementar (estilo e critérios por tipo de tarefa), mas não substitui o controle do loop.
- **Como funciona (ciclo):**
  1. **Plano visível:** antes de agir, o modelo monta a lista de metas na ordem do trabalho, com um círculo por meta (a ferramenta `update_tasks` e o painel Tarefas já existem). Uma meta por vez fica em andamento; ao concluir, ela é marcada e a próxima começa. O app **exige** essa lista em pedidos de várias etapas e a gera a partir do pedido se o modelo não gerar.
  2. **Executar uma meta** com as ferramentas normais, sob o modo de permissão da conversa (o modo proativo não afrouxa permissões).
  3. **Conferir de verdade:** o app roda a verificação adequada à meta, quando existir: testes, `tsc`/lint, build, abrir o arquivo gerado e checar se existe e não está vazio, comparar a resposta com o pedido. Resultado real (saída de comando), não opinião do modelo.
  4. **Avaliar:** um passo de avaliação (o mesmo modelo, com um prompt curto e estrito, ou um subagente "revisor") responde se a meta está cumprida, o que falta e se é só repetição do pedido. Critérios objetivos de rejeição: resposta que reproduz o pedido, resposta mais curta que o mínimo pedido, meta marcada como feita sem ferramenta executada, erro na conferência.
  5. **Decidir:** se está bom, marca a meta e segue; se não, **volta ao passo 2** com o motivo da rejeição como instrução; se travou, tenta outra abordagem e, passado o limite, **para e explica o que falta**, em vez de fingir que terminou.
  6. **Fechar:** ao concluir todas as metas, o app pede uma conferência final do conjunto e só então entrega a resposta, com resumo do que foi feito e do que **não** foi verificado.
- **Controles e limites (evitar loop infinito e gasto):**
  - Orçamento por pedido: máximo de rodadas de melhoria por meta (padrão 3), de passos totais e de tokens; botão **Parar** continua interrompendo na hora.
  - Intensidade: **Leve** (só impede parar na primeira resposta vazia ou repetida), **Normal** (plano, conferência e uma rodada de melhoria; padrão) e **Intensa** (revisão por subagente e várias rodadas).
  - Perguntas simples e conversa **não** entram no ciclo: o app só ativa o plano quando o pedido pede trabalho (criar, corrigir, analisar, pesquisar), para não transformar "oi" em seis passos. O usuário pode forçar com `/proativo` ou desligar com `/direto`.
  - Em modelo local lento (CPU), o app mostra a estimativa de rodadas e deixa escolher Leve; a nuvem paga mostra o custo extra estimado antes de rodar na intensidade Intensa.
  - Registra no painel cada decisão ("meta 2 rejeitada: teste falhou, tentando de novo"), para o usuário ver por que continuou.
  - Em Subagentes, o ciclo vale para o subagente também, com o mesmo orçamento.
- **Entregáveis:**
  - Orquestrador do ciclo no núcleo (`server/agent.ts` ou módulo próprio `server/proactive.ts`), com estado por conversa e eventos para a interface.
  - Detector de resposta vazia: repetição do pedido, resposta curta demais, "pronto" sem ação.
  - Verificadores plugáveis (testes, tipos, lint, build, arquivo existe) escolhidos pelo tipo de projeto; hooks do passo 24 podem acrescentar os seus.
  - Lista de metas com círculo por item, no chat e no painel Tarefas, com o estado de cada rodada (executando, conferindo, refazendo).
  - Configuração: interruptor geral (**ligado por padrão**), intensidade, orçamento, e os comandos `/proativo` e `/direto`.
  - Prompts do plano, da avaliação e da conferência final, escritos para modelos pequenos (curtos, com formato de saída fixo e validação do JSON de volta).
- **Aceite:**
  - Teste automatizado com modelo simulado que responde só repetindo o pedido: o ciclo rejeita, reenvia com o motivo e, no fim, para com a explicação do que faltou (não conclui falsamente).
  - Teste com modelo simulado que melhora na segunda rodada: a meta é aceita só depois da conferência real passar.
  - Pedido de várias etapas gera a lista de metas, conclui uma por vez e entrega a conferência final; "oi" e perguntas curtas respondem direto, sem plano.
  - O orçamento e o botão Parar interrompem o ciclo; nenhuma ação sai do modo de permissão da conversa.
  - Medição em modelo local pequeno (Qwen3-8B) numa tarefa de referência, **com e sem** o modo, comparando o resultado e o tempo; só se afirma melhora com a medida feita.
- **Limites e riscos declarados:**
  - O avaliador é o mesmo modelo pequeno: pode aprovar o que está ruim ou rejeitar o que está bom. Por isso a conferência por **ferramentas reais** (teste, build, arquivo) pesa mais que a opinião do modelo, e o orçamento corta o que não converge.
  - Mais rodadas custam tempo e, na nuvem, dinheiro; em CPU o ciclo pode multiplicar o tempo por 3 a 5. O padrão **Normal** equilibra isso, e o aviso de estimativa aparece antes.
  - Modelo muito fraco pode não conseguir seguir o formato do plano; o app tem reserva (gerar as metas a partir do pedido) e desliga o ciclo naquela conversa se a saída for inválida duas vezes, avisando o usuário.
  - Não há como garantir qualidade: o modo reduz respostas vazias e paradas cedo demais; não faz um modelo fraco virar um modelo forte.
- **Tamanho:** G.

### Passo 16 — Permissões, modos e auditoria local
- **Objetivo:** nada sensível acontece sem consentimento visível e registrado.
- **Entregáveis:**
  - Categorias: ler, escrever, executar, rede, instalar, controlar tela.
  - Modos: padrão (perguntar), aceitar edições, plano (somente leitura, gera plano para aprovação) e sem aprovação (desligado por padrão e com aviso permanente) (F068, F069, UI-022, UI-041, UI-045).
  - Regras persistentes por projeto e por ferramenta.
  - Comandos compostos (`&&`, `|`, redirecionamentos) pedem aprovação do conjunto.
  - Auditoria local de todas as execuções com filtro e exportação. Não é enviada a nenhum servidor.
- **Aceite:** em modo plano nenhuma escrita ocorre; regra salva vale na sessão seguinte; log registra negação e aprovação.
- **Tamanho:** M+.

### Passo 17 — Arquivos, diff, checkpoints e diretórios
- **Objetivo:** o agente altera arquivos com segurança e reversibilidade.
- **Entregáveis:**
  - Ler, listar, buscar (ripgrep), criar, editar por patch, excluir com confirmação (F066, UI-040).
  - Checkpoints antes de cada turno e rewind que restaura arquivos e conversa (F076, UI-018).
  - Diretórios adicionais no contexto (F121).
  - Caminhos com espaços tratados em todas as ferramentas.
- **Aceite:** após sequência de edições, rewind restaura byte a byte; caminho fora das permissões é recusado; caminho `E:\PROJETOS COM IA\...` funciona.
- **Tamanho:** G.

### Passo 18 — Terminal, tarefas em segundo plano e sandbox
- **Objetivo:** terminal real, execução segura e diagnóstico.
- **Entregáveis:**
  - Terminal com abas (PowerShell, cmd, WSL, Git Bash, bash) via node-pty e xterm.js (F067, UI-051).
  - Tarefas em segundo plano com acompanhamento de saída (F132).
  - Colar imagens no terminal (F129).
  - Sandbox: execução em ambiente restrito (WSL ou contêiner quando instalado; restrição nativa de usuário no Windows como alternativa); obrigatória para plugins e comandos de terceiros.
  - Limite de tempo e de saída; encerrar processo.
  - Diagnóstico `/doctor` com verificações e correções (F128, UI-052).
- **Aceite:** `npm run dev` roda, erro de build é lido e corrigido pelo agente; plugin de teste não acessa arquivos fora do projeto; diagnóstico detecta ferramenta ausente.
- **Tamanho:** G+.

---

## Fase 5 — Código e IDE (passos 19–21)

### Passo 19 — Editor, explorador, LSP e IDEs
- **Objetivo:** programar sem sair do app e levar o núcleo para os editores.
- **Entregáveis:**
  - Explorador com `.gitignore`, Monaco com abas, diff com aceitar e rejeitar por trecho (UI-048, UI-040).
  - Navegação por servidor de linguagem: definição, referências, símbolos (F136, UI-054).
  - Extensão do VS Code que conversa com o núcleo (F081).
  - Plugin do JetBrains com o mesmo protocolo (F081).
- **Aceite:** editar pelo editor e pelo agente mostra o mesmo estado; "ir à definição" funciona em TypeScript e Python; extensão do VS Code envia tarefa ao núcleo e recebe o diff.
- **Tamanho:** G+.

### Passo 20 — Git, worktrees e integração com GitHub
- **Objetivo:** controle de versão e tarefas isoladas.
- **Entregáveis:**
  - Status, diff, stage, commit, branch e histórico (F079, UI-049).
  - Worktree por tarefa do agente (F080, UI-050).
  - Pull request via `gh` e menção em PR que dispara o agente em CI (F119).
  - Indicador de ramo na barra de status (UI-043).
- **Aceite:** tarefa roda em worktree separada sem alterar a árvore principal; PR criado com descrição revisável; workflow de exemplo roda `zenith -p` em CI.
- **Tamanho:** M+.

### Passo 21 — Subagentes, equipes de agentes e plano
- **Objetivo:** dividir trabalho grande com contexto limpo e coordenação.
- **Entregáveis:**
  - Subagentes com contexto isolado e ferramentas restritas (F070, UI-047).
  - Subagentes definidos em Markdown com ferramentas e modelo próprios (F134).
  - Gerenciar subagentes pelo comando `/agents` (F124).
  - Equipes de agentes: várias sessões com tarefas compartilhadas e mensagens (F083, UI-061).
  - Lista de tarefas visível e editável (UI-042).
- **Aceite:** subagente lê 50 arquivos e devolve só um resumo; equipe de três agentes conclui tarefas em paralelo sem conflito de arquivos (worktrees).
- **Tamanho:** G.

---

## Fase 6 — Extensibilidade (passos 22–25)

### Passo 22 — Skills e comandos embutidos
- **Objetivo:** capacidades reutilizáveis e comandos do agente de código.
- **Entregáveis:**
  - Carregador de `SKILL.md` (frontmatter `name` e `description`, scripts e recursos) (F053).
  - Carregamento automático pela descrição e invocação por `/nome` (F023).
  - Comandos embutidos: `/init` (F122), `/memory` (F123), `/permissions` (F126).
  - Comandos com argumentos `$ARGUMENTS` (F131).
  - Revisão de código e de segurança como skill embutida (F088).
  - Tela de skills: ativar, desativar, criar, editar, testar (UI-006, aba skills).
- **Aceite:** skill é carregada quando a descrição combina com o pedido; `/review` gera relatório com itens numerados; scripts de skill respeitam o modo de permissão.
- **Tamanho:** M+.

### Passo 23 — Plugins, marketplace, extensões e complementos
- **Objetivo:** pacotes instaláveis, catálogo e extensões de desktop.
- **Entregáveis:**
  - Manifesto `zenith-plugin.json` com skills, comandos, ferramentas, hooks e MCP (F054, F074).
  - Marketplace por índice JSON em repositório Git configurável (F055, UI-071).
  - Verificação estática antes da instalação: padrões perigosos, permissões pedidas (F056).
  - Extensões de desktop com um clique para servidores MCP (F116).
  - Complemento para Office (planilhas e apresentações) que envia seleção ao núcleo (F117).
- **Aceite:** plugin de exemplo instala, adiciona comando e ferramenta, e remove sem resíduos; plugin com comando suspeito é sinalizado antes da instalação; complemento do Office envia seleção e recebe resposta.
- **Tamanho:** G+.

### Passo 24 — Hooks de ciclo de vida
- **Objetivo:** automação e controle em eventos do agente.
- **Entregáveis:**
  - Eventos: início de sessão, envio de prompt, antes e depois de ferramenta, notificação, fim (F072).
  - Hooks de comando ou função, de todas as fontes (usuário, projeto, plugin), com log (F125, UI-062).
  - Hook de notificação que avisa quando o agente precisa de atenção (F135).
- **Aceite:** hook `PreToolUse` que bloqueia comando perigoso impede a execução e informa o modelo; log mostra cada disparo.
- **Tamanho:** M.

### Passo 25 — MCP e conectores
- **Objetivo:** ferramentas externas padronizadas, inclusive serviços de consumo com credenciais locais.
- **Entregáveis:**
  - Cliente MCP com stdio, HTTP streamable e SSE (F051, F073).
  - Descoberta de ferramentas, recursos e prompts; schema completo carregado sob demanda.
  - Recursos e prompts MCP como comandos (F131).
  - Conectores de apps (Drive, Gmail, Calendar, Slack, GitHub) como servidores MCP com credenciais locais (F050).
  - Tela de servidores com estado, log e ferramentas (F127, UI-063).
- **Aceite:** servidor de arquivos de teste expõe ferramentas usadas pelo agente; servidor que cai aparece como erro sem travar o app; conector de exemplo usa credencial local e nunca a envia a terceiros.
- **Tamanho:** G.

---

## Fase 7 — Web, pesquisa e dados (passos 26–27)

### Passo 26 — Pesquisa, citações e sessão proativa
- **Objetivo:** pesquisar, citar e acompanhar temas.
- **Entregáveis:**
  - Busca web com provedor configurável (API ou SearXNG local) e leitura de páginas (F047, F113).
  - Pesquisa profunda em várias etapas com plano, fontes em tempo real e relatório em artifact (F048, UI-064).
  - Sessão proativa que acompanha um tema e propõe atualizações (F062, UI-065).
  - Conteúdo de página tratado sempre como dado; nunca como instrução.
- **Aceite:** pergunta atual retorna resposta com duas ou mais fontes; página com instrução maliciosa não altera o comportamento; sessão proativa gera atualização com data.
- **Tamanho:** G.

### Passo 27 — Preview e análise de dados
- **Objetivo:** rodar aplicações e analisar dados.
- **Entregáveis:**
  - Preview com URL local e console (UI-048 e painel de preview).
  - Análise de dados em sandbox: Python com tabelas e gráficos gerados como artifact (F049, UI-068).
- **Aceite:** servidor local iniciado pelo terminal aparece no preview; planilha de 10 mil linhas gera gráfico correto.
- **Removido do plano (a pedido):** gerador de projetos fullstack a partir de templates (React + Express, Next.js, FastAPI, monorepo com Docker Compose).
- **Tamanho:** G+.

---

## Fase 8 — Memória, automação e plataformas (passos 28–30)

### Passo 28 — Memória e contexto
- **Objetivo:** lembrar do usuário e manter conversas longas.
- **Entregáveis:**
  - Memória global em arquivo Markdown e por projeto (F040, F046, F075, UI-032).
  - Usar conversas antigas como fonte de contexto (F041).
  - Ver, editar, apagar e pausar memória (F042).
  - Importar memória de exportação de outro assistente, em texto ou JSON (F043).
  - Compactação automática e comando `/compact` (F077).
- **Aceite:** fato dito numa conversa é lembrado em outra e pode ser apagado; conversa de 200 turnos continua coerente após compactação.
- **Tamanho:** M+.

### Passo 29 — Automação: agendamento, Cowork, controle de tela e navegador
- **Objetivo:** o agente age fora da conversa, com permissão explícita.
- **Entregáveis:**
  - Agendamento de tarefas recorrentes ou pontuais, com painel e histórico (F058, UI-058).
  - Cowork: agente sobre pastas escolhidas, com painel de tarefa e lista de arquivos alterados (F057, UI-055, UI-056).
  - Controle de computador: captura de tela, mouse e teclado com aprovação por aplicativo, indicador de ação e botão de parar (F059, UI-057, UI-059). Inicialmente em Windows.
  - Extensão de navegador (Chromium) que liga o navegador ao núcleo, com permissão por site (F060, UI-060).
  - Revisão de segurança específica para automação de tela e navegador.
- **Aceite:** tarefa agendada roda no horário e registra resultado; Cowork não altera arquivo fora das pastas concedidas; controle de tela pede aprovação antes da primeira ação; extensão só age nos sites autorizados.
- **Tamanho:** G++ (maior risco do plano).

### Passo 30 — Modo web, mobile, release e documentação
- **Objetivo:** levar o Zenith a todas as plataformas do escopo e entregar o 1.0.
- **Entregáveis:**
  - Modo web: o mesmo núcleo servido em rede local, acessado por navegador com pareamento de uso único, sem conta (F082, UI-072).
  - Sessões que continuam rodando em segundo plano e podem ser retomadas de outro dispositivo da rede local.
  - PWA para celular com ajustes de toque (F089, UI-073 a UI-076).
  - Instaladores: Windows (NSIS e MSIX), macOS (DMG) e Linux (AppImage); atualização automática; assinatura quando houver certificado.
  - Primeiro uso: escolher local ou nuvem, baixar modelo conforme RAM e VRAM, criar primeiro projeto (UI-077 e onboarding).
  - Revisão final de segurança, testes E2E de todas as fases e documentação do usuário e do desenvolvedor.
  - Guia de criação de plugins, skills e hooks.
- **Aceite:** instalação limpa em Windows 11 sem Node instalado; primeiro uso leva a uma conversa respondida por modelo local em menos de 10 minutos; pareamento de celular na mesma rede funciona sem conta; E2E verde nos três sistemas.
- **Tamanho:** G++.

---

## Resumo das fases

| Fase | Passos | Resultado ao final da fase |
|---|---|---|
| 0 Fundação | 1–4 | App com janela, tema, idioma, dados locais e cofre |
| 1 Modelos | 5–8 (+ 7B Modo Strata, extensão) | Modelos locais e de nuvem com API completa |
| 2 Chat | 9–11 | Chat completo com voz, histórico, ramificação e exportação |
| 3 Projetos e artifacts | 12–14 | Projetos, base de conhecimento, reuniões e artifacts |
| 4 Agente | 15–18 (+ 15B Modo Proativo, extensão) | Agente com permissões, arquivos, terminal e sandbox |
| 5 Código e IDE | 19–21 | Editor, LSP, git, extensões de IDE e subagentes |
| 6 Extensibilidade | 22–25 | Skills, plugins, marketplace, hooks, MCP e conectores |
| 7 Pesquisa e dados | 26–27 | Pesquisa com fontes, sessões proativas e análise de dados |
| 8 Memória, automação e plataformas | 28–30 | Memória, agendamento, Cowork, controle de tela, web, mobile e release |

## Cobertura por passo (IDs de função)

| Passo | Funções |
|---|---|
| 1 | — (matriz) |
| 2 | — (base) |
| 3 | F085, F086, F096, F097, F098, F099, F100, F114, F115, F120 |
| 4 | F044, F084, F087 |
| 5 | F101, F102, F105, F106, F110 |
| 6 | F003, F004, F111, F112 |
| 7 | F002 |
| 8 | F025, F045, F107, F133 |
| 9 | F001, F005, F006, F014, F015, F019, F020, F021, F022, F023, F024, F130 |
| 10 | F010, F011, F078 |
| 11 | F007, F008, F009, F012, F013 |
| 12 | F026, F027, F046 |
| 13 | F016, F018, F028, F029, F061, F109 |
| 14 | F031, F032, F033, F034, F035, F036, F037, F038, F039 |
| 15 | F063, F064, F065, F103, F104, F108 |
| 16 | F068, F069 |
| 17 | F066, F076, F121 |
| 18 | F067, F128, F129, F132 |
| 19 | F081, F136 |
| 20 | F079, F080, F119 |
| 21 | F070, F083, F124, F134 |
| 22 | F053, F071, F088, F122, F123, F126, F131 |
| 23 | F054, F055, F056, F074, F116, F117 |
| 24 | F072, F125, F135 |
| 25 | F050, F051, F073, F127 |
| 26 | F047, F048, F062, F113 |
| 27 | F049 |
| 28 | F040, F041, F042, F043, F075, F077 |
| 29 | F057, F058, F059, F060 |
| 30 | F082, F089 |

Todas as 126 funções ativas do documento 01 aparecem exatamente uma vez nesta tabela. Os passos 7B (Modo Strata) e 15B (Modo Proativo) são **extensões sem ID de função**: não alteram esta contagem.

## Pós-1.0

- Geração de imagem e vídeo como plugins.
- Controle de computador em macOS e Linux, com as mesmas permissões.
- Cliente móvel nativo (fora do PWA).
- Sincronização entre dispositivos pela rede local (sem nuvem própria).
