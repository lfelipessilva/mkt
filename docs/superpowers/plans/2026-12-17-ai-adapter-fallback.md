# AI Adapter com fallback DeepSeek → Gemini — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Criar uma camada única de IA em `backend/src/ai/` com adaptadores DeepSeek (texto) e Gemini (texto + visão) e roteador com capacidade e fallback, usada pela geração de copy de carrossel e pela nomeação de imagens.

**Architecture:** Um contrato `AIAdapter` (capacidades, configuração, `generateJson`, `describeImage`) com adaptadores que concentram transporte e retentativas; um roteador `runWithFallback` percorre a ordem configurada, pula provedores sem capacidade/chave e cai pro próximo após esgotar as retentativas do anterior. Os arquivos existentes em `pipeline/` viram invólucros finos mantendo exports e assinaturas.

**Tech Stack:** TypeScript ESM, Node ≥20, `node:test`, `@google/generative-ai`, `fetch` nativo.

**Spec:** `docs/superpowers/specs/2026-12-17-ai-adapter-fallback-design.md`

## Global Constraints

- Sem dependências novas; Node ≥20; TypeScript ESM com imports `.js`.
- Chaves nunca aparecem em logs ou mensagens de erro.
- Exports e assinaturas atuais preservados: `generateCarouselCopy`, `generateDeepSeekCopy`, `generateGeminiCopy`, `resolveAIProvider`, `parseJson`, `toGeminiSchema`, `generateImageName` e tipos associados.
- Retentativas mantêm os limites/backoffs de hoje: DeepSeek 5 tentativas (transitórios: `429,500,502,503,504`, `TimeoutError`, `AbortError`; 1 retry para resposta inválida/outros erros), Gemini 6 tentativas (transitórios `500,503,429`; 1 retry para inválido/outros).
- Fallback só depois de o provedor esgotar suas retentativas; pin explícito (`provider`/`model` que nomeia provedor, ou `modelClient` injetado) desliga o fallback.
- Nomeação de imagens nunca lança: em falha total devolve slug do nome original, `usedAI: false`, `error` contendo os motivos.
- Env: `AI_PROVIDER_ORDER` (padrão `deepseek,gemini`) tem precedência sobre `AI_PROVIDER` legado; nova `DEEPSEEK_VISION_MODEL`.
- Testes sem rede; rodar arquivo alvo com `cd backend && DATABASE_URL= NODE_ENV=test npx tsx --test tests/<path>.test.ts`.

## Review Focus

- DeepSeek responde 401/403 (não-retriável) → após o retry único de hoje, Gemini assume e devolve sucesso (Task 4).
- Todos os provedores de visão falham → `generateImageName` resolve com fallback slug, `usedAI: false`, sem lançar, e o erro cita o motivo (Task 5).
- `AI_PROVIDER_ORDER` com itens inválidos/duplicados ou vazio → ordem normalizada sem duplicatas, caindo pro legado/padrão se nada válido sobrar (Task 1).
- Pin explícito falha (provedor fixado ou `modelClient`) → NÃO tenta o outro provedor, propaga o erro original (Tasks 4 e 5).
- Só uma chave configurada → provedor sem chave é pulado sem chamada; DeepSeek texto nunca é chamado para visão (Tasks 1, 4, 5).
- Resposta inválida (JSON quebrado, número errado de slides, slug vazio) → retry único no provedor e depois fallback (Tasks 2, 3, 4, 5).

---

### Task 1: Contrato, roteador e ordem de provedores

**WDD class:** dense

**Files:**
- Create: `backend/src/ai/types.ts`
- Create: `backend/src/ai/router.ts`
- Create: `backend/src/ai/order.ts`
- Test: `backend/tests/ai/router.test.ts`

**Interfaces:**
- Consumes: `SchemaDefinition`/types de prompt existentes podem ser movidos para `types.ts` e reexportados.
- Produces:
  - `type AIProvider = "deepseek" | "gemini"`, `type AICapability = "text" | "vision"`
  - `interface SchemaDefinition { type: string; properties?: Record<string, SchemaDefinition>; items?: SchemaDefinition; required?: string[] }`
  - `interface AIGenerateJsonRequest<T> { system: string; prompt: string; responseSchema?: SchemaDefinition; temperature?: number; validate: (raw: string) => T }`
  - `interface AIDescribeImageRequest { image: { buffer: Buffer; mimeType: string }; prompt: string; validate?: (raw: string) => string }`
  - `interface AIAdapter { readonly name: AIProvider; readonly capabilities: readonly AICapability[]; configurationError(): string | null; generateJson<T>(request: AIGenerateJsonRequest<T>): Promise<T>; describeImage(request: AIDescribeImageRequest): Promise<string> }`
  - `interface AIAttempt { provider: AIProvider; error: unknown }`
  - `class AIProvidersExhaustedError extends Error { readonly capability: AICapability; readonly attempts: AIAttempt[] }` (mensagem inclui `capability` e cada `provider: erro.message`)
  - `interface RunWithFallbackOptions<T> { capability: AICapability; adapters: AIAdapter[]; invoke: (adapter: AIAdapter) => Promise<T>; logger?: (message: string) => void }`
  - `interface RunWithFallbackResult<T> { value: T; provider: AIProvider }`
  - `runWithFallback<T>(options: RunWithFallbackOptions<T>): Promise<RunWithFallbackResult<T>>`
  - `DEFAULT_PROVIDER_ORDER: readonly AIProvider[] = ["deepseek", "gemini"]`
  - `resolveProviderOrder(env?: Record<string, string | undefined>): AIProvider[]`

- [ ] **Step 1: Write failing tests in `backend/tests/ai/router.test.ts`**

Casos mínimos (adaptadores fake com `capabilities`, `configurationError`, `generateJson`, `describeImage`):
```ts
it("executa na ordem e retorna o primeiro sucesso com provedor", ...)
// adapter A devolve "a", B devolve "b" -> { value: "a", provider: "deepseek" }
it("pula adaptador sem a capacidade pedida sem invocar", ...)
// B sem "vision"; capability "vision" -> invoke só em A (se tiver) / B nunca chamado
it("registra provedor sem chave e tenta o próximo", ...)
// configurationError() => "DEEPSEEK_API_KEY ausente"; B chamado; B ok
it("cai pro próximo quando invoke falha e loga via logger", ...)
// logger recebe mensagem citando o provedor que falhou; resultado de B
it("lança AIProvidersExhaustedError com todos os motivos", ...)
assert.ok(err instanceof AIProvidersExhaustedError)
assert.equal(err.attempts.length, 2)
assert.match(err.message, /deepseek: boom/)
assert.match(err.message, /gemini: down/)
it("erro claro quando nenhum adaptador tem a capacidade", ...)
// adapters só com "text", capability "vision" -> AIProvidersExhaustedError, attempts vazio, mensagem /vision/
```
Em `resolveProviderOrder`:
```ts
assert.deepEqual(resolveProviderOrder({}), ["deepseek", "gemini"])
assert.deepEqual(resolveProviderOrder({ AI_PROVIDER_ORDER: "gemini,deepseek" }), ["gemini", "deepseek"])
assert.deepEqual(resolveProviderOrder({ AI_PROVIDER_ORDER: " GEMINI, foo ,gemini,deepseek " }), ["gemini", "deepseek"])
assert.deepEqual(resolveProviderOrder({ AI_PROVIDER: "gemini" }), ["gemini", "deepseek"])
assert.deepEqual(resolveProviderOrder({ AI_PROVIDER: "deepseek", AI_PROVIDER_ORDER: "gemini,deepseek" }), ["gemini", "deepseek"])
assert.deepEqual(resolveProviderOrder({ AI_PROVIDER_ORDER: "foo" }), ["deepseek", "gemini"])
```

- [ ] **Step 2: Run test to verify it fails**

Run: `cd backend && DATABASE_URL= NODE_ENV=test npx tsx --test tests/ai/router.test.ts`
Expected: FAIL por módulo `../../src/ai/router.js` não existir.

- [ ] **Step 3: Implement `types.ts`, `router.ts`, `order.ts`**

`runWithFallback`: itera `adapters` na ordem; ignora sem `capability`; para adaptador com `configurationError()` não nulo registra `{ provider, error: new Error(msg) }` e segue; invoca e retorna `{ value, provider }`; em catch registra `{ provider, error }`, chama `(logger ?? console.warn)(...)` com nome do provedor + resumo do erro (nunca chave) e segue; ao final lança `AIProvidersExhaustedError(capability, attempts)`. `resolveProviderOrder`: lê `AI_PROVIDER_ORDER`, faz trim/lowercase, filtra `deepseek|gemini`, deduplica; se resultado não vazio retorna; senão `AI_PROVIDER` (gemini → `["gemini","deepseek"]`, deepseek → `["deepseek","gemini"]`); senão `DEFAULT_PROVIDER_ORDER`.

- [ ] **Step 4: Run test to verify it passes**

Run: `cd backend && DATABASE_URL= NODE_ENV=test npx tsx --test tests/ai/router.test.ts`
Expected: PASS (todos os casos).

- [ ] **Step 5: Commit**

```bash
git add backend/src/ai/types.ts backend/src/ai/router.ts backend/src/ai/order.ts backend/tests/ai/router.test.ts
git commit -m "feat(ai): contrato, roteador com fallback e resolução de ordem"
```

---

### Task 2: Adaptador DeepSeek (texto + visão opcional)

**WDD class:** dense

**Files:**
- Create: `backend/src/ai/providers/deepseek.ts`
- Test: `backend/tests/ai/deepseek-adapter.test.ts`

**Interfaces:**
- Consumes: `AIAdapter`, `AIGenerateJsonRequest`, `AIDescribeImageRequest` de `../types.js`.
- Produces:
  - `interface DeepSeekAdapterOptions { apiKey?: string; model?: string; visionModel?: string; baseURL?: string; fetchFn?: typeof fetch; sleepFn?: (ms: number) => Promise<void> }`
  - `createDeepSeekAdapter(options?: DeepSeekAdapterOptions): AIAdapter`
  - Defaults via env: `DEEPSEEK_API_KEY`, `DEEPSEEK_MODEL || "deepseek-chat"`, `DEEPSEEK_VISION_MODEL`, `DEEPSEEK_BASE_URL || "https://api.deepseek.com"`, `fetch` global.

- [ ] **Step 1: Write failing tests in `backend/tests/ai/deepseek-adapter.test.ts`**

```ts
it("reporta DEEPSEEK_API_KEY ausente quando sem chave", ...)
// createDeepSeekAdapter({ apiKey: "" }).configurationError() === "DEEPSEEK_API_KEY ausente"
it("declara text e adiciona vision só com visionModel", ...)
// capabilities ["text"]; com visionModel: ["text","vision"]
it("gera JSON válido e chama validate", ...)
// fetchFn retorna choices[0].message.content com JSON; request.response_format.type === "json_object";
// system/user nas mensagens; validate chamado; retorna valor validado
it("retenta 429 usando sleepFn e sucede na 2ª", ...)
// callCount === 2; sleepFn recebeu 2000
it("erro não-retriável faz 2 tentativas e lança", ...)
// 401; callCount === 2 (attempt 0 + retry único); sleepFn recebeu 500
it("resposta inválida (validate lança) retenta uma vez e lança", ...)
// callCount === 2; erro final é o da validação
it("describeImage envia data URL e retorna slug validado quando visionModel existe", ...)
// com visionModel: body.model === visionModel; content array com {type:"image_url", image_url:{url:"data:image/jpeg;base64,..."}}
```

Usar `sleepFn: async () => {}` em todos os testes com retry para não esperar. Usar `Response`/`fetchFn` mockados.

- [ ] **Step 2: Run test to verify it fails**

Run: `cd backend && DATABASE_URL= NODE_ENV=test npx tsx --test tests/ai/deepseek-adapter.test.ts`
Expected: FAIL por módulo não existir.

- [ ] **Step 3: Implement `backend/src/ai/providers/deepseek.ts`**

`generateJson`: POST `${baseURL}/chat/completions`, headers `Content-Type: application/json` + `Authorization: Bearer ${apiKey}`, body `{ model, messages: [{role:"system",content:request.system},{role:"user",content:request.prompt}], response_format: { type: "json_object" }, temperature: request.temperature ?? 0.85 }`, `signal: AbortSignal.timeout(60000)`. Lê `choices[0].message.content` (erro "DeepSeek retornou resposta vazia ou sem choices[0].message.content"), chama `request.validate(content)`. Loop de 5 tentativas copiando a lógica atual de `pipeline/deepseek.ts` (transitórios com `wait = 2000*(attempt+1)`, não-transitórios/validação retentam em `attempt === 0` com 500ms, senão lança). Erros HTTP carregam `status` extraídos de `parsed?.error?.message` como hoje.

`describeImage`: quando `capabilities` inclui `vision`, POST com `model: visionModel`, `messages: [{ role: "user", content: [{ type: "text", text: request.prompt }, { type: "image_url", image_url: { url: "data:<mime>;base64,<base64>" } }] }]`, sem `response_format`; retenta como `generateJson` (5 tentativas, mesmos status); retorna `request.validate ? request.validate(text) : text`. MIME `image/jpg` → `image/jpeg`.

- [ ] **Step 4: Run test to verify it passes**

Run: `cd backend && DATABASE_URL= NODE_ENV=test npx tsx --test tests/ai/deepseek-adapter.test.ts`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add backend/src/ai/providers/deepseek.ts backend/tests/ai/deepseek-adapter.test.ts
git commit -m "feat(ai): adaptador DeepSeek com retentativas"
```

---

### Task 3: Adaptador Gemini (texto + visão)

**WDD class:** dense

**Files:**
- Create: `backend/src/ai/providers/gemini.ts`
- Test: `backend/tests/ai/gemini-adapter.test.ts`

**Interfaces:**
- Consumes: `AIAdapter` etc. de `../types.js`.
- Produces:
  - `interface ImageNameModel { generateContent(parts: unknown[]): Promise<{ response: { text(): string } }> }`
  - `interface GeminiAdapterOptions { apiKey?: string; model?: string; visionModel?: string; modelClient?: ImageNameModel; sleepFn?: (ms: number) => Promise<void> }`
  - `createGeminiAdapter(options?: GeminiAdapterOptions): AIAdapter`
  - `toGeminiSchema(schema: SchemaDefinition): ResponseSchema`
  - `parseJson<T = any>(text: string): T` (extraído de `pipeline/gemini.ts` sem mudar comportamento)
  - Defaults env: `GEMINI_API_KEY`, `GEMINI_MODEL || "gemini-2.5-flash"`, `GEMINI_VISION_MODEL || GEMINI_MODEL || "gemini-2.5-flash"`; capacidades `["text", "vision"]`.

- [ ] **Step 1: Write failing tests in `backend/tests/ai/gemini-adapter.test.ts`**

Usar `modelClient` fake para evitar SDK/rede, e `sleepFn` vazio.
```ts
it("reporta GEMINI_API_KEY ausente sem chave e sem modelClient", ...)
it("declara text e vision", ...)
it("generateJson usa modelClient, valida e retorna", ...)
// modelClient.generateContent chamado; retorna conteúdo JSON; validate aplicado
it("resposta inválida retenta uma vez e lança", ...)
// validate lança; generateContent chamado 2x
it("erro não-retriável falha sem retentar", ...)
// Error comum -> 1 chamada
it("erro 503 retenta usando sleepFn", ...)
// 1º lança {status:503}, 2º sucesso; chamadas 2; sleepFn 3000
it("describeImage envia inlineData e prompt e retorna slug validado", ...)
// parts[0].inlineData.mimeType === "image/jpeg", data base64; parts[1].text contém prompt
```
Também testar `toGeminiSchema`/`parseJson` importados de `pipeline/gemini.js` continuam funcionando (podem ficar no teste existente `gemini.test.ts`; só garantir reexport).

- [ ] **Step 2: Run test to verify it fails**

Run: `cd backend && DATABASE_URL= NODE_ENV=test npx tsx --test tests/ai/gemini-adapter.test.ts`
Expected: FAIL por módulo não existir.

- [ ] **Step 3: Implement `backend/src/ai/providers/gemini.ts`**

`generateJson`: se `modelClient` usar ele (`modelClient.generateContent(request.prompt)`), senão `new GoogleGenerativeAI(apiKey).getGenerativeModel({ model, systemInstruction: request.system, generationConfig: { responseMimeType: "application/json", responseSchema: request.responseSchema ? toGeminiSchema(request.responseSchema) : undefined, temperature: request.temperature ?? 0.85 } })` e `generateContent(request.prompt)`. Retentativas: 6 tentativas; transitórios `500,503,429` com `wait = 3000*(attempt+1)`; não-retriável/validação: `attempt === 0` retenta uma vez com 500ms, senão lança (mesma lógica de `pipeline/gemini.ts`). `describeImage`: `modelClient` ou SDK com `model: visionModel`; parts `[{ inlineData: { data: buffer.toString("base64"), mimeType normalizado } }, { text: request.prompt }]`; retry 6 tentativas com transitórios `429/500/503`; aplica `request.validate` se houver. `parseJson`/`toGeminiSchema` mantêm o código atual.

- [ ] **Step 4: Run test to verify it passes**

Run: `cd backend && DATABASE_URL= NODE_ENV=test npx tsx --test tests/ai/gemini-adapter.test.ts`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add backend/src/ai/providers/gemini.ts backend/tests/ai/gemini-adapter.test.ts
git commit -m "feat(ai): adaptador Gemini texto e visão"
```

---

### Task 4: Copy de carrossel pela camada única + invólucros de compatibilidade

**WDD class:** dense

**Files:**
- Create: `backend/src/ai/copy.ts`
- Create: `backend/src/ai/index.ts`
- Modify: `backend/src/pipeline/deepseek.ts`
- Modify: `backend/src/pipeline/gemini.ts`
- Modify: `backend/src/pipeline/index.ts` (manter exports)
- Modify: `backend/src/domain/runs/generate.ts:162-175`
- Test: `backend/tests/ai/copy-fallback.test.ts`

**Interfaces:**
- Consumes: `AIAdapter`, `runWithFallback`, `resolveProviderOrder`, `createDeepSeekAdapter`, `createGeminiAdapter`, `parseJson`, `SchemaDefinition`.
- Produces:
  - `interface GeneratedSlideCopy { numero: number; imagem_ref: string; texto: string }`
  - `interface GeneratedCarouselCopy { tema_escolhido: string; slides: GeneratedSlideCopy[]; legenda_tiktok: string }`
  - `interface GenerateCarouselCopyOptions { provider?: AIProvider; apiKey?: string; model?: string; deepseekApiKey?: string; deepseekModel?: string; geminiApiKey?: string; geminiModel?: string; adapters?: AIAdapter[]; persona?: string; arquetipoTitulo: string; baitTrigger?: string | null; baitFamily?: string | null; baitSeed?: string | null; lastBaitFamily?: string | null; slides: PromptSlideItem[] }`
  - `buildCopyRequest(options): AIGenerateJsonRequest<GeneratedCarouselCopy>` (monta prompt/system/schema e `validate` que faz `parseJson`, exige `slides.length === options.slides.length` com erro `IA retornou X slides, esperado Y`, normaliza `numero`/`imagem_ref`/`texto`)
  - `interface AIAdapterOverrides { deepseek?: { apiKey?: string; model?: string }; gemini?: { apiKey?: string; model?: string } }`
  - `createDefaultAdapters(env?: Record<string, string | undefined>, overrides?: AIAdapterOverrides): AIAdapter[]` (ordem de `resolveProviderOrder(env)`, aplicando os overrides ao adaptador de cada provedor)
  - `generateCarouselCopy(options): Promise<GeneratedCarouselCopy>` usando `runWithFallback({ capability: "text", ... })`
  - `resolvePinnedProvider(options): AIProvider | null` (só `options.provider` ou `options.model` com prefixo `deepseek`/`gemini`; env não fixa)
  - `generateDeepSeekCopy` e `generateGeminiCopy` mantêm assinaturas atuais e chamam diretamente o respectivo adaptador (pin, sem fallback); erro de chave mantém `/DEEPSEEK_API_KEY ausente/` e `/GEMINI_API_KEY ausente/`.
  - `pipeline/gemini.ts` reexporta `parseJson`, `toGeminiSchema`, tipos, `resolveAIProvider` e `generateCarouselCopy`.

- [ ] **Step 1: Write failing tests in `backend/tests/ai/copy-fallback.test.ts`**

Usar adaptadores reais com dependências injetadas (sem rede):
```ts
const failingDeepSeek = createDeepSeekAdapter({ apiKey: "k", fetchFn: async () => new Response(JSON.stringify({ error: { message: "unauthorized" } }), { status: 401 }), sleepFn: async () => {} });
const okGemini = createGeminiAdapter({ apiKey: "k", modelClient: { async generateContent() { return { response: { text: () => JSON.stringify(validPayload) } }; } }, sleepFn: async () => {} });
it("DeepSeek 401 esgota retry e Gemini assume", ...)
// options.adapters = [failingDeepSeek, okGemini]; resultado === validPayload normalizado; fetch do deepseek chamado 2x
it("DeepSeek com JSON inválido/ slides errados cai pro Gemini após retry", ...)
// fetch retorna slides.length errado; resultado vem do Gemini
it("pin explícito provider=deepseek não faz fallback", ...)
// provider: "deepseek", adapters:[failingDeepSeek, okGemini] -> rejects /401|unauthorized/; gemini não chamado (usar contador)
it("pin por model gemini usa só Gemini", ...)
// model: "gemini-2.5-flash" -> só Gemini
it("sem chave DeepSeek pula direto pro Gemini", ...)
// deepseek adapter apiKey "" fetchFn que lança se chamado; resultado Gemini ok
it("todos falham propaga AIProvidersExhaustedError", ...)
```
Manter testes existentes de `deepseek.test.ts` e `gemini.test.ts` passando.

- [ ] **Step 2: Run tests to verify they fail**

Run: `cd backend && DATABASE_URL= NODE_ENV=test npx tsx --test tests/ai/copy-fallback.test.ts tests/pipeline/deepseek.test.ts tests/pipeline/gemini.test.ts`
Expected: FAIL (módulos `copy.js`/`index.js` ausentes).

- [ ] **Step 3: Implement `ai/copy.ts`, `ai/index.ts`, rewire wrappers e `generate.ts`**

Ordem de seleção em `generateCarouselCopy`:
1. `adapters = options.adapters ?? createDefaultAdapters(env, overrides)` onde overrides aplicam `deepseekApiKey/deepseekModel/geminiApiKey/geminiModel` (e legado `apiKey`/`model` quando pin).
2. `pinned = resolvePinnedProvider(options)`; se pinned, filtra `adapters` para `adapter.name === pinned` (sem fallback).
3. `runWithFallback({ capability: "text", adapters, invoke: (a) => a.generateJson(buildCopyRequest(options)) })` e retorna `result.value`.

`pipeline/deepseek.ts`: exporta tipos e `generateDeepSeekCopy` que cria `createDeepSeekAdapter({ apiKey, model, baseURL, fetchFn })` com defaults atuais; se `configurationError()` lançar `Error("DEEPSEEK_API_KEY ausente. Adicione DEEPSEEK_API_KEY ao .env ou passe como parâmetro.")`; chama `generateJson(buildCopyRequest(options))`. `pipeline/gemini.ts`: mantém `resolveAIProvider` (pode delegar: pin ?? `resolveProviderOrder()[0]`), `generateGeminiCopy` via `createGeminiAdapter` (erro `GEMINI_API_KEY ausente`), `generateCarouselCopy` reexportado de `ai/copy.js`, e `parseJson`/`toGeminiSchema`/tipos reexportados de `ai/providers/gemini.js`/`ai/types.js`.

`generate.ts`: trocar o bloco de passagem de chaves/modelos para passar `provider: options.aiProvider`, `deepseekApiKey: options.deepseekApiKey`, `deepseekModel: options.deepseekModel`, `geminiApiKey: options.geminiApiKey`, `geminiModel: options.geminiModel` (sem mais escolher chave combinada).

- [ ] **Step 4: Run tests to verify they pass**

Run: `cd backend && DATABASE_URL= NODE_ENV=test npx tsx --test tests/ai/copy-fallback.test.ts tests/pipeline/deepseek.test.ts tests/pipeline/gemini.test.ts`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add backend/src/ai/copy.ts backend/src/ai/index.ts backend/src/pipeline/deepseek.ts backend/src/pipeline/gemini.ts backend/src/pipeline/index.ts backend/src/domain/runs/generate.ts backend/tests/ai/copy-fallback.test.ts
git commit -m "feat(ai): geração de copy pela camada única com fallback"
```

---

### Task 5: Nomeação de imagens pela camada única + env

**WDD class:** dense

**Files:**
- Modify: `backend/src/pipeline/imageNaming.ts`
- Modify: `.env.example`
- Test: `backend/tests/ai/image-fallback.test.ts`
- (Testes existentes que devem continuar passando: `backend/tests/pipeline/imageNaming.test.ts`, `backend/tests/media/aiNaming.test.ts`)

**Interfaces:**
- Consumes: `runWithFallback`, `createGeminiAdapter`, `createDeepSeekAdapter`, `AIAdapter`, `resolveProviderOrder`.
- Produces:
  - `GenerateImageNameOptions` ganha `adapters?: AIAdapter[]` (demais campos inalterados; `modelClient`, `apiKey`, `model` seguem).
  - `generateImageName` monta `AIGenerateJsonRequest`-like de visão via `describeImage`: `{ image: { buffer, mimeType normalizado }, prompt: buildImageNamePrompt(scope, category), validate: (raw) => { const slug = toImageSlug(raw); if (!slug) throw new Error("IA retornou um nome vazio"); return slug; } }`
  - Capacidade pedida: `"vision"`.
  - `modelClient` injetado → cria só adaptador Gemini com `modelClient` (pin, sem fallback).
  - Sem `modelClient`: `adapters = options.adapters ?? adapters padrão na ordem de resolveProviderOrder(), com Gemini usando options.apiKey/options.model quando fornecidos`; DeepSeek entra só se `DEEPSEEK_VISION_MODEL` estiver definido (capacidade `vision`).
  - Falha total → `{ slug: fallbackImageSlug(originalFilename), usedAI: false, error: err.message }`.

- [ ] **Step 1: Write failing tests in `backend/tests/ai/image-fallback.test.ts`**

```ts
it("rota visão ignora DeepSeek texto e usa Gemini", ...)
// adapters = [createDeepSeekAdapter({apiKey:"k", fetchFn: explodeSeChamado}), geminiOk]; resultado usedAI true; deepseek fetch não chamado
it("eventual erro do Gemini devolve fallback com motivos no error", ...)
// gemini modelClient lança "gemini offline"; resultado { image_fallback slug, usedAI:false }; /gemini offline/
it("sem chaves configuradas devolve fallback citando GEMINI_API_KEY", ...)
// adapters com chaves vazias; result.error match /GEMINI_API_KEY/
it("DeepSeek com visão configurado é tentado primeiro", ...)
// createDeepSeekAdapter({apiKey:"k", visionModel:"deepseek-vl", fetchFn: retorna slug}); + gemini que explode se chamado; resultado slug do deepseek
it("modelClient injetado não faz fallback pro DeepSeek", ...)
// modelClient falha + adapters contendo deepseek ok -> resultado usedAI false
```
Também adicionar em `tests/ai/router.test.ts`? Não; cobertura de ordem já existe. `imageNaming.test.ts` existente cobre slug/fallback antigos.

- [ ] **Step 2: Run tests to verify they fail**

Run: `cd backend && DATABASE_URL= NODE_ENV=test npx tsx --test tests/ai/image-fallback.test.ts tests/pipeline/imageNaming.test.ts`
Expected: FAIL (testes novos não passam; `imageNaming.ts` ainda chama Gemini direto).

- [ ] **Step 3: Implement routing em `imageNaming.ts` e atualizar `.env.example`**

Trocar o corpo de `generateImageName` para usar `runWithFallback` com `capability: "vision"` e `invoke: (adapter) => adapter.describeImage({...})`; capturar erro e retornar fallback com `err instanceof Error ? err.message : String(err)`. Remover uso direto de `GoogleGenerativeAI`/loop de retry (movido pro adaptador). Em `.env.example`, na seção AI Provider, adicionar `AI_PROVIDER_ORDER=deepseek,gemini` e `DEEPSEEK_VISION_MODEL=`; manter demais variáveis.

- [ ] **Step 4: Run tests to verify they pass**

Run: `cd backend && DATABASE_URL= NODE_ENV=test npx tsx --test tests/ai/image-fallback.test.ts tests/pipeline/imageNaming.test.ts tests/media/aiNaming.test.ts`
Expected: PASS.

- [ ] **Step 5: Run all pipeline/ai tests and commit**

Run: `cd backend && DATABASE_URL= NODE_ENV=test npx tsx --test "tests/ai/*.test.ts" "tests/pipeline/*.test.ts" "tests/media/aiNaming.test.ts"`
Expected: PASS.

```bash
git add backend/src/pipeline/imageNaming.ts .env.example backend/tests/ai/image-fallback.test.ts
git commit -m "feat(ai): nomeação de imagens pela camada única com fallback"
```
