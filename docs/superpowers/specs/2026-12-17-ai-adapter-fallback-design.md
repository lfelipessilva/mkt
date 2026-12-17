# Design: Camada única de IA com fallback DeepSeek → Gemini

**Data:** 2026-12-17  
**Status:** Proposto para aprovação  

---

## 1. Contexto & Intenção (Why)

Hoje o backend fala com IA de duas formas independentes:

- **Copy de carrossel** (`backend/src/pipeline/gemini.ts` → `generateCarouselCopy`): escolhe um único provedor (DeepSeek ou Gemini via `AI_PROVIDER`) e não tem fallback. Se o provedor escolhido estiver fora, com rate limit ou devolvendo resposta inválida, a geração falha.
- **Nomeação de imagens** (`backend/src/pipeline/imageNaming.ts` → `generateImageName`): monta o cliente Gemini Vision direto na função.

A intenção é ter uma camada única de IA no backend: o resto do código pede uma tarefa (gerar JSON de copy ou descrever uma imagem) e não sabe qual provedor responde. O DeepSeek é o principal e, se falhar por qualquer motivo depois de esgotar suas tentativas, o Gemini assume automaticamente. As duas chaves continuam vindo da env.

---

## 2. Objetivos, Não-Objetivos e Anti-Objetivos

### Objetivos
- **Contrato único de IA:** tarefas de texto/JSON e de visão passam pela mesma camada, com adaptadores plugáveis.
- **DeepSeek primeiro, Gemini como fallback:** ordem padrão `deepseek,gemini`, configurável por env.
- **Roteamento por capacidade:** cada adaptador declara o que suporta (`text`, `vision`). O roteador pula provedores sem a capacidade pedida e provedores sem chave configurada.
- **Retentativas dentro do provedor, fallback entre provedores:** erros transitórios (429, 5xx, timeout) e respostas inválidas são retentados como hoje; quando o provedor esgota as tentativas, o roteador passa pro próximo.
- **Nomeação de imagens na mesma camada:** continua caindo no Gemini (DeepSeek público é só texto), mas passa pelo roteador e, se existir um modelo/baseURL DeepSeek com visão configurado, entra na ordem naturalmente.
- **Compatibilidade:** exports e assinaturas atuais permanecem (`generateCarouselCopy`, `generateDeepSeekCopy`, `generateGeminiCopy`, `generateImageName`, `resolveAIProvider`), e os testes existentes continuam passando.
- **Log de troca de provedor:** registrar quando um provedor falha e o próximo assume, sem expor chaves.

### Não-Objetivos
- Não criar endpoint HTTP nem serviço separado.
- Não mudar prompts, schemas de resposta ou formato do JSON gerado.
- Não adicionar provedores além de DeepSeek e Gemini agora (o contrato apenas permite).
- Não mudar o comportamento da nomeação de imagens quando tudo falha: nunca lança, devolve slug derivado do nome original com `usedAI: false`.

### Anti-Objetivos
- Não duplicar lógica de retry/fallback em cada chamador.
- Não deixar o código consumidor escolher provedor por conta própria fora dos casos explícitos de pin.

---

## 3. Restrições

- A API pública do DeepSeek (`deepseek-chat`) não aceita imagem; por isso o adaptador DeepSeek declara só `text` por padrão.
- Testes rodam com `node:test` sem rede; `fetchFn` e `modelClient` continuam injetáveis para testar roteamento e retry.
- Chaves `DEEPSEEK_API_KEY` e `GEMINI_API_KEY` já existem no `.env.example`.

---

## 4. Abordagens Consideradas

- **A) Camada única com provedores plugáveis e capacidade declarada (escolhida):** contrato único + adaptadores DeepSeek (OpenAI-compatible) e Gemini (SDK nativo) + roteador com ordem, capacidade e fallback. O resto do código pede a tarefa e não escolhe provedor. Custo: nova pasta/módulo e as duas chamadas atuais passam a delegar para ela.
- **B) Fallback fino em cima do que existe:** invólucros tentando um provedor e depois o outro, mantendo `deepseek.ts`/`gemini.ts` separados. Mexe menos agora, mas duplica retentativas e não vira uma camada única para novas IAs.
- **C) Gateway único estilo OpenRouter:** um cliente OpenAI-compatible com lista de modelos/provedores da env e roteamento terceirizado. Mais "qualquer IA" por configuração, mas troca a chamada nativa do Gemini por um intermediário, exige chave extra e perde o schema nativo do Gemini.

Escolhida **A**: vira de fato uma camada só para o resto do código, mantém o Gemini nativo no que ele faz bem e permite adicionar outra IA depois com um adaptador novo.

---

## 5. Desenho

### Estrutura (proposta)

- `backend/src/ai/types.ts`: contrato do adaptador e do pedido/resposta.
  - Capacidades: `"text" | "vision"`.
  - Adaptador: `name`, `capabilities`, `isConfigured()`, e métodos para gerar texto/JSON e descrever imagem (ou um `call` genérico por tarefa).
- `backend/src/ai/router.ts`: `runWithFallback` — recebe a capacidade pedida, a ordem de provedores e uma função de chamada por adaptador. Percorre a ordem:
  1. pula adaptador que não tem a capacidade;
  2. pula adaptador sem chave/configuração;
  3. chama o adaptador (que faz suas próprias retentativas);
  4. em sucesso, retorna o resultado junto do provedor usado;
  5. em falha, registra o erro resumido e tenta o próximo;
  6. se todos falharem, lança um erro agregado com o motivo de cada provedor.
- `backend/src/ai/providers/deepseek.ts`: capacidade `text`. Mantém o endpoint `/chat/completions`, `response_format: json_object`, timeout de 60s e retentativas atuais (429/5xx/timeout + 1 retry para resposta inválida).
- `backend/src/ai/providers/gemini.ts`: capacidade `text` + `vision`. Usa o SDK atual; aceita `modelClient` injetado para testes; mantém retentativas atuais.
- `backend/src/ai/index.ts`: monta os adaptadores padrão, resolve a ordem via env e expõe a entrada única (`runAI` / `getAI`).

### Ordem de provedores

- `AI_PROVIDER_ORDER` (novo, opcional): lista separada por vírgula, ex.: `deepseek,gemini`. Padrão: `deepseek,gemini`.
- `AI_PROVIDER` (legado): se `AI_PROVIDER_ORDER` não estiver definido, define o primeiro da ordem e o outro vira fallback (`gemini` → `gemini,deepseek`; `deepseek` → `deepseek,gemini`).
- Pin explícito na chamada (`options.provider` ou `options.model` indicando provedor): usa somente aquele provedor, sem fallback. Mantém o comportamento de quem pediu um provedor específico e os testes atuais.

### Copy de carrossel

- `generateCarouselCopy` mantém a assinatura e delega ao roteador com capacidade `text`, pedindo a resposta no formato `GeneratedCarouselCopy` (system instruction, user prompt, schema e validação de quantidade de slides ficam onde estão, compartilhados pelos adaptadores).
- `generateDeepSeekCopy` e `generateGeminiCopy` continuam exportados como chamadas diretas ao respectivo adaptador (compatibilidade e testes).
- Falha do DeepSeek (erro de rede, 401/403, 429/5xx após retentativas, JSON inválido, número de slides errado) → Gemini tenta a mesma geração.

### Nomeação de imagens

- `generateImageName` mantém assinatura e retorno (`{ slug, usedAI, error? }`), mas monta o pedido de visão (imagem + prompt de slug) e chama o roteador com capacidade `vision`.
- Com a configuração padrão, só o Gemini tem `vision`, então as imagens vão direto pro Gemini; o DeepSeek não é tentado nem atrasa a fila.
- Se um modelo/baseURL DeepSeek com visão for configurado (`DEEPSEEK_VISION_MODEL`), o adaptador DeepSeek passa a declarar `vision` e entra na ordem.
- Se todos os provedores de visão falharem depois das retentativas, retorna o fallback de hoje (slug do arquivo original, `usedAI: false`, `error` agregado).
- `modelClient` injetado continua funcionando, roteando pelo adaptador Gemini.

### Env

Adicionar ao `.env.example`:

```
AI_PROVIDER_ORDER=deepseek,gemini
DEEPSEEK_VISION_MODEL=
```

As demais (`DEEPSEEK_API_KEY`, `DEEPSEEK_MODEL`, `GEMINI_API_KEY`, `GEMINI_MODEL`) permanecem.

### Observabilidade

- Log simples (uma linha) quando um provedor falha e o fallback assume, e quando todos falham; inclui provedor, capacidade e status/resumo do erro, nunca a chave.

### Testes

- Roteador: ordem respeitada; pula provedor sem capacidade; pula provedor sem chave; erro no primeiro → sucesso no segundo; erro não-retriável também cai pro próximo após esgotar as retentativas do primeiro; todos falham → erro agregado com motivos.
- Copy: DeepSeek falha (rede/401/429/timeout/JSON inválido) → Gemini responde e o resultado é o do Gemini; pin explícito não faz fallback.
- Imagem: capacidade `vision` ignora DeepSeek texto; falha do Gemini devolve fallback com `usedAI: false`; DeepSeek com visão configurado é tentado primeiro.
- Todos os testes atuais de `deepseek.test.ts`, `gemini.test.ts`, `imageNaming.test.ts`, `aiNaming.test.ts` continuam passando sem alteração de contrato.

---

## 6. Decisões já tomadas (para conferência)

- Camada em `backend/src/ai/`, com os arquivos antigos de `pipeline/` delegando para ela e mantendo os exports.
- Nomeação de imagens usa a mesma ordem configurada, filtrada por capacidade; com a config padrão fica Gemini-only sem tentativa desperdiçada no DeepSeek.
- `AI_PROVIDER_ORDER` tem precedência sobre o legado `AI_PROVIDER`; pin explícito na chamada desliga o fallback.
- Fallback só acontece depois de o provedor esgotar suas retentativas (não no primeiro erro transitório).
- Retentativas continuam com os mesmos limites e backoffs de hoje.

## 7. O que fica a cargo do construtor

- Divisão exata de arquivos e nomes internos dos tipos/funções.
- Formato exato das mensagens de erro agregado e dos logs.
- Como os prompts/schemas são compartilhados entre os adaptadores sem duplicação.
