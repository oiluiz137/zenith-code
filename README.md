<div align="center">

# Zenith Code

**IA poderosa no seu computador.** Converse, programe e trabalhe com arquivos, localmente ou na nuvem, sem conta, sem login e sem telemetria.

[![Versão](https://img.shields.io/badge/vers%C3%A3o-1.0.4-2ea44f?style=for-the-badge)](https://github.com/oiluiz137/zenith-code/releases/latest)
[![Licença](https://img.shields.io/badge/licen%C3%A7a-PolyForm%20Noncommercial-blue?style=for-the-badge)](LICENSE)
[![Plataforma](https://img.shields.io/badge/Windows-10%2F11-0078D4?style=for-the-badge&logo=windows&logoColor=white)](https://github.com/oiluiz137/zenith-code/releases/latest)
[![Sem telemetria](https://img.shields.io/badge/telemetria-nenhuma-success?style=for-the-badge)](#dados)

![Electron](https://img.shields.io/badge/Electron-45-47848F?logo=electron&logoColor=white)
![React](https://img.shields.io/badge/React-18-61DAFB?logo=react&logoColor=black)
![TypeScript](https://img.shields.io/badge/TypeScript-5-3178C6?logo=typescript&logoColor=white)
![Node](https://img.shields.io/badge/Node.js-22%2B-339933?logo=nodedotjs&logoColor=white)
![llama.cpp](https://img.shields.io/badge/llama.cpp-GGUF-orange)
![Testes](https://img.shields.io/badge/testes-60%20passando-brightgreen)
![Downloads](https://img.shields.io/github/downloads/oiluiz137/zenith-code/total?label=downloads&color=informational)
![Último commit](https://img.shields.io/github/last-commit/oiluiz137/zenith-code)

[Baixar](https://github.com/oiluiz137/zenith-code/releases/latest) · [Recursos](#recursos) · [Capturas](#capturas-de-tela) · [Métricas](#métricas-do-projeto) · [Rodar do código](#rodar-a-partir-do-código) · [Plano](docs/03-plano-desenvolvimento.md)

</div>

## Capturas de tela

| Metas do agente no chat | Modo Strata |
|---|---|
| ![Chat com a lista de metas](docs/imagens/chat-metas.jpg) | ![Modo Strata](docs/imagens/modo-strata.jpg) |

| Modelos locais: baixar do Hugging Face e remover |
|---|
| ![Modelos locais](docs/imagens/modelos-locais.jpg) |

## Recursos

- **Modelo local de verdade:** roda arquivos `.gguf` dentro do app (llama.cpp via node-llama-cpp), com contexto automático conforme o modelo e a memória. Baixa modelos do Hugging Face com retomada e remove pelo app.
- **Nuvem quando quiser:** OpenAI, Anthropic e OpenRouter (lista por categoria, com gratuitos). As chaves ficam cifradas neste computador.
- **Agente com permissão:** lê, busca, escreve e edita arquivos e roda comandos dentro da pasta de trabalho, sempre sob o modo de permissão escolhido, com desfazer.
- **Modo proativo (ligado por padrão):** em pedidos de trabalho, não aceita resposta repetida, curta demais ou "pronto" sem ação; confere o arquivo gravado, refaz dentro de um orçamento de rodadas e para avisando o que faltou. Mostra as metas em ordem, com um círculo por meta. `/direto` desliga na conversa.
- **Modo Strata:** diagnostica o hardware, estima o que cabe e conecta um servidor [Strata](https://github.com/Niko1221/Strata) local como provedor (o Zenith não embute o Strata).
- **Terminal integrado** (abas, PTY real), **editor de código**, **Git pelo app** (ramos, commit com mensagem sugerida, push, PR) e análise de tabelas CSV.
- **MCP** (stdio, HTTP e SSE), **skills**, **hooks**, **subagentes** e **plugins**.
- **Conversas organizadas:** fixar, arquivar, ramificar, buscar e exportar.
- **`/doctor`:** confere o ambiente e diz o que falta.

## Métricas do projeto

Números contados no código desta versão (nada de desempenho de modelo foi medido ainda).

| | |
|---|---|
| Código (servidor, interface, Electron e scripts) | 61 arquivos, cerca de 11,3 mil linhas de TypeScript, TSX, CSS e MJS |
| Testes automatizados | **60 testes** em 5 arquivos (cerca de 1 mil linhas), rodando com `npm run check` junto de `tsc` e ESLint |
| Ferramentas nativas do agente | 14 |
| Skills incluídas | 48 (as de terceiros mantêm a licença original) |
| Instalador do Windows | cerca de 570 MB na 1.0.4 (inclui o motor do modelo local; era ~330 MB na 1.0.3) |
| Versões publicadas | 1.0.0 a 1.0.4 |
| Dependências de execução | 11 |

Quanto de cada funcionalidade já foi feito, o que falta e o que não foi verificado está no [plano de desenvolvimento](docs/03-plano-desenvolvimento.md).

## Instalar (Windows)

Baixe em [Releases](https://github.com/oiluiz137/zenith-code/releases):

- **ZenithCode-x.y.z-Setup.exe**: instala para o seu usuário, sem administrador, com atalhos e desinstalador.
- **ZenithCode-x.y.z-portable.zip**: extraia e abra `Zenith Code.exe`.

O Zenith Code é um app de desktop (Electron): abre numa janela própria, sem navegador. O servidor do agente roda dentro do app, numa porta escolhida na hora e protegida por uma senha da sessão, e fecha junto com a janela. Os dados ficam em `%LOCALAPPDATA%\Zenith Code` (na versão portátil, na pasta `data`). Coloque os modelos `.gguf` na pasta de modelos; o app mostra um botão para abri-la.

Para abrir o app de desktop a partir do código: `npm run desktop`. Para gerar o instalador: `npm run release` (os arquivos saem em `release/`).

## Rodar a partir do código

Requisitos: Node.js 22 ou superior e um modelo. O modelo local roda dentro do próprio Zenith (llama.cpp via node-llama-cpp): basta colocar um arquivo `.gguf` na pasta `models/`. Também é possível usar uma chave de API (OpenAI, Anthropic, OpenRouter).

```powershell
npm install
npm run build
npm start
```

Abra http://127.0.0.1:5178 no navegador.

Para desenvolvimento, com recarga automática:

```powershell
npm run dev
```

Depois abra http://localhost:5173.

## Primeiro uso

1. Baixe um modelo em formato GGUF (por exemplo, Qwen3-8B-Q4_K_M.gguf, cerca de 5 GB) e coloque em `models/`.
2. Em **Configurações > Modelos e provedores**, deixe "Modelo local" ativo e escolha o modelo padrão.
3. Escolha o modo. **Perguntar** é o padrão: leituras são livres e escrita, comandos e web pedem aprovação.

## Modos de permissão

| Modo | Leitura | Escrita de arquivo | Comandos e web |
|---|---|---|---|
| Perguntar | livre | pede aprovação | pede aprovação |
| Aceitar edições | livre | automática | pede aprovação |
| Plano | livre | bloqueada | bloqueados |
| Sem aprovação | livre | automática | automáticos (cuidado) |

Em cada cartão de permissão, "Sempre permitir" grava o padrão em Configurações (para comandos, pelo primeiro termo, por exemplo `run_command:npm`).

## Ferramentas do agente

`list_dir`, `read_file`, `search_text`, `write_file`, `edit_file`, `run_command`, `web_search`, `web_fetch`, `load_skill`. Todas as operações de arquivo ficam dentro da pasta de trabalho (padrão: `workspace/`).

## Desfazer

O botão **Desfazer** restaura o conteúdo anterior do último arquivo alterado pelo agente. Os checkpoints ficam em `.zenith-data/zenith.db`.

## Skills

Uma skill é uma pasta com `SKILL.md`:

```
<pasta de trabalho>/.zenith/skills/<nome>/SKILL.md
skills/<nome>/SKILL.md            (exemplo incluído: revisar-codigo)
```

O arquivo começa com frontmatter:

```markdown
---
name: revisar-codigo
description: O que a skill faz, em uma linha.
---

Instruções para o modelo.
```

No chat, digite `/revisar-codigo` (com texto opcional depois) para acionar a skill. O modelo também vê o índice de skills e pode carregar uma com `load_skill`.

## Hooks

Em `<pasta de trabalho>/.zenith/hooks.json`:

```json
{
  "PreToolUse": [{ "matcher": "run_command", "command": "node scripts/bloqueia.js" }],
  "PostToolUse": []
}
```

Um hook `PreToolUse` que sair com código `2` bloqueia a ferramenta. A saída do hook vira o motivo mostrado ao modelo. Variáveis disponíveis: `ZENITH_EVENT`, `ZENITH_TOOL_NAME`, `ZENITH_TOOL_INPUT`.

## Estrutura

```
server/   núcleo: provedores, agente, ferramentas, permissões, skills, hooks, SQLite
src/      interface React
skills/   skills de exemplo
docs/     planejamento (inventário, plano de 30 passos, crítica e interface)
```

## Dados

Tudo fica em `.zenith-data/zenith.db` (SQLite) e na pasta `workspace/`. Nada é enviado aos servidores do Zenith, que não existem. Chamadas de rede vão apenas aos provedores que você ativar e às buscas web.

## Licença

[PolyForm Noncommercial 1.0.0](LICENSE). Você pode usar, estudar, modificar e redistribuir o Zenith Code, inclusive versões modificadas, **somente para fins não comerciais**. Qualquer uso comercial precisa de autorização do autor.

As skills de terceiros em `skills/` mantêm a licença original (MIT). Veja [skills/THIRD_PARTY_LICENSES.md](skills/THIRD_PARTY_LICENSES.md).
