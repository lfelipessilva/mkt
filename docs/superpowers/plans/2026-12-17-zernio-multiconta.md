# Zernio Multi-Conta Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Operar 3 API keys/workspaces Zernio (1 profile e 2 TikToks cada) com chave por conta: pool de SDK/profile por chave, conexão TikTok por conta, e polling/métricas concorrentes com provider reutilizado.

**Architecture:** Mantém `accounts.zernio_api_key` + fallback `ZERNIO_API_KEY` (sem tabela nova). `ZernioPublisherAdapter` cacheia SDK e profile id por API key; nova rota de connect aceita `accountId`; polling/métricas buscam em paralelo (limite 4) e aplicam em ordem.

**Tech Stack:** Fastify, TypeScript, `@zernio/node`, React 19.

**Spec:** `docs/superpowers/specs/2026-12-17-zernio-multiconta-design.md`

## Global Constraints

- Sem tabela/migração nova de workspaces.
- Sem testes de frontend; testes de backend obrigatórios.
- Concorrência externa limitada a 4 por job.
- Não logar API keys em claro (erros continuam usando `maskKey` em rotas; nunca incluir key em mensagens novas).
- `ZERNIO_PROFILE_NAME` default `"Sander"` (comportamento atual preservado).

## Review Focus

- Duas chamadas simultâneas de `resolveProfileId` para a mesma chave não podem criar dois profiles.
- `ZERNIO_PROFILE_ID` do env só deve valer para a chave default, não sobrescrever profiles de chaves de contas.
- Falha numa chave do sync não pode abortar as outras.
- Ordem de erros/atualizações no polling e métricas deve ser determinística (resultados indexados, aplicação sequencial).
- Injeção de `providerInstance`/`customProvider` em testes continua tendo prioridade.

## Dependências

- `2026-12-17-rotina-settings.md` (removeu `getTikTokConnectUrl` antigo) — o frontend deste plano reintroduz `getTikTokConnectUrl(accountId?)`.

---

### Task 1: Pool de SDK e profile por API key

**WDD class:** dense

**Files:**
- Modify: `backend/src/domain/social/providers/zernio.ts`
- Modify: `backend/tests/social/zernio.test.ts`

**Interfaces:**
- Exports novos em `zernio.ts`:
  - `export function getZernioSdk(apiKey: string): ZernioSdk`
  - `export function resetZernioCaches(): void`
- Caches de módulo: `sdkCache: Map<string, ZernioSdk>`, `profileIdCache: Map<string, string>`, `profileIdInFlight: Map<string, Promise<string>>`.
- `ZernioPublisherAdapter`:
  - `private resolvedApiKey(): string` → `this.apiKey?.trim() || process.env.ZERNIO_API_KEY || throw AppError("ZERNIO_API_KEY is not configured", 400, "zernio_config")`.
  - `sdk()`: se `this.client` usar direto; senão `getZernioSdk(this.resolvedApiKey())`.
  - `resolveProfileId()`: se `!this.apiKey?.trim() && process.env.ZERNIO_PROFILE_ID?.trim()` retorna/cacheia esse id; senão retorna do `profileIdCache`, senão usa/cria `profileIdInFlight` executando: `listProfiles()` → primeiro `_id`; senão `createProfile({ body: { name: process.env.ZERNIO_PROFILE_NAME?.trim() || "Sander" } })`; `fail()` em erros; lança `AppError` 502 se vazio.
  - `getTikTokConnectUrl()` usa `resolveProfileId()` da instância.
  - `listConnectedAccounts()` inalterado na assinatura: só passa `profileId` quando `!this.apiKey?.trim() && process.env.ZERNIO_PROFILE_ID?.trim()`.

- [ ] **Step 1:** Adicionar testes falhando em `tests/social/zernio.test.ts`:
  - `getZernioSdk("k1") === getZernioSdk("k1")` e `!== getZernioSdk("k2")`; `resetZernioCaches()` limpa.
  - `getTikTokConnectUrl` com client injetado e `profiles.listProfiles` retornando `{ data: { profiles: [{ _id: "p1" }] } }` chama `connect.getConnectUrl` com `query.profileId === "p1"`; duas chamadas → `listProfiles` chamado 1 vez.
  - Duas chamadas concorrentes de `getTikTokConnectUrl` quando `listProfiles` retorna vazio criam profile uma única vez (`createProfile` chamado 1 vez).
- [ ] **Step 2:** Rodar `cd backend && DATABASE_URL= NODE_ENV=test npx tsx --test tests/social/zernio.test.ts` e ver falhar.
- [ ] **Step 3:** Implementar caches e métodos conforme interface.
- [ ] **Step 4:** Rodar o teste; esperado PASS (incluindo os casos existentes que injetam `client`).
- [ ] **Step 5:** Commit: `git add backend && git commit -m "feat(zernio): cache sdk and profile per api key"`.

---

### Task 2: Conexão TikTok por conta e sync paralelo

**WDD class:** dense

**Files:**
- Modify: `backend/src/domain/social/routes.ts`
- Modify: `backend/tests/social/routes.test.ts` (ou arquivo de teste existente de rotas sociais)
- Modify: `backend/tests/social/sync-auto-import.test.ts`

**Interfaces:**
- `GET /api/v1/social/connect/tiktok` aceita query opcional `accountId`.
  - Com `accountId`: `const account = await getAccount(accountId)`; se nulo `AppError(\`Account '${accountId}' not found\`, 404, "not_found")`; provider = `customProvider || getSocialPublisherProvider("zernio", { apiKey: account.zernio_api_key?.trim() || undefined })`.
  - Sem `accountId`: comportamento atual (`customProvider || getSocialPublisherProvider()`).
  - Resposta `{ authUrl }` (erro 400 se provider não for `ZernioPublisherAdapter` — manter, mas permitir `customProvider` como hoje).
- `listAllProvisionedChannels`: coletar as chaves e executar as chamadas `collect(...)` em paralelo (`Promise.all` com try/catch por chave); resultado deve ser determinístico (mesclar na ordem das chaves: accountKeys ordenadas + envKey) e erros acumulados na mesma ordem.
- Exportar `getAccount` em `accounts/store.ts` já existe.

- [ ] **Step 1:** Escrever testes:
  - Rota com `accountId` usa provider/chave da conta (injetar `customProvider` ou mockar factory; assert que retorna `authUrl` e 404 para conta inexistente).
  - Sync com 2 chaves em que uma falha retorna canais da outra e `errors[0]` com máscara `****`.
- [ ] **Step 2:** Rodar `cd backend && DATABASE_URL= NODE_ENV=test npx tsx --test tests/social/sync-auto-import.test.ts tests/social/routes.test.ts`; esperado falhar.
- [ ] **Step 3:** Implementar rota e paralelização do sync.
- [ ] **Step 4:** Rodar os testes; esperado PASS.
- [ ] **Step 5:** Commit: `git add backend && git commit -m "feat(zernio): connect tiktok per account and parallelize sync"`.

---

### Task 3: Concorrência controlada em polling e métricas

**WDD class:** dense

**Files:**
- Create: `backend/src/shared/concurrency.ts`
- Create: `backend/tests/shared/concurrency.test.ts`
- Modify: `backend/src/domain/social/polling.ts`
- Modify: `backend/src/domain/social/metricsSync.ts`
- Modify: `backend/tests/social/polling.test.ts`, `backend/tests/social/metricsSync.test.ts`

**Interfaces:**
- `export async function mapWithConcurrency<T, R>(items: readonly T[], limit: number, worker: (item: T, index: number) => Promise<R>): Promise<R[]>`: mantém no máximo `limit` promises ativas; retorna array na ordem original; se `items.length === 0` retorna `[]`; propaga primeiro erro rejeitado (os workers do código de uso tratam erros internamente).
- `polling.ts`:
  - Memoizar provider por chave: `const providerByKey = new Map<string, SocialPublisherProvider>()`; helper `resolvePostProvider(apiKey?: string | null)` que usa `providerInstance` se existir, senão cache por `apiKey?.trim() || ""` chamando `getSocialPublisherProvider("zernio", { apiKey: ... })`.
  - Fase 1: montar `statusResults = await mapWithConcurrency(pendingPostsRes.rows, 4, async (row, index) => ...)` onde o worker só chama `getPostStatus` e captura `{ statusRes } | { error }`; depois iterar `rows` em ordem aplicando DB/notificações exatamente como hoje (erros empurrados em ordem; `checkedCount` incrementa por row).
  - Fase 2 (`internal_pending`): loop sequencial atual, usando `resolvePostProvider(row.zernio_api_key)`.
- `metricsSync.ts`:
  - `fetchResults = await mapWithConcurrency(candidatePostsRes.rows, 4, async (post) => { try { metrics = await resolveProvider(post.zernio_api_key).getPostMetrics(post.external_post_id); return { post, metrics, error: null } } catch (e) { return { post, metrics: null, error: e } } })`.
  - Depois iterar `fetchResults` em ordem: incrementar `postsChecked`, pular `metrics` nulo, aplicar transação/update/insert como hoje, coletar erros em ordem.
- Limite fixo `const EXTERNAL_API_CONCURRENCY = 4` em cada arquivo (ou exportado do helper como `DEFAULT_CONCURRENCY`).

- [ ] **Step 1:** Criar teste do helper: 5 itens com worker que registra `active`/`maxActive` e atraso de 10ms; `limit = 2` → `maxActive === 2`, resultado preserva ordem `[0,1,2,3,4]`.
- [ ] **Step 2:** Adicionar teste em `metricsSync.test.ts` com provider fake que registra `active`/`maxActive` (2 posts publicados, atraso 10ms) → `maxActive > 1 && maxActive <= 4`; e teste existente de ordem de erros continua passando.
- [ ] **Step 3:** Implementar helper e refatorar `polling.ts` / `metricsSync.ts`.
- [ ] **Step 4:** Rodar `cd backend && DATABASE_URL= NODE_ENV=test npx tsx --test tests/shared/concurrency.test.ts tests/social/polling.test.ts tests/social/metricsSync.test.ts`. Esperado: PASS.
- [ ] **Step 5:** Commit: `git add backend && git commit -m "perf(social): parallelize status polling and metrics sync"`.

---

### Task 4: Frontend — botão "Conectar TikTok" em Contas

**WDD class:** wiring

**Files:**
- Modify: `frontend/src/api.ts`
- Modify: `frontend/src/tabs/settings/AccountsPage.tsx`

**Interfaces:**
- `api.ts`: `export async function getTikTokConnectUrl(accountId?: string): Promise<{ authUrl: string }>` — chama `/social/connect/tiktok${accountId ? `?accountId=${encodeURIComponent(accountId)}` : ""}`.
- `AccountsPage`: dentro do modal de edição (`editForm`, somente quando `editingId` existe — conferir nome do estado existente), adicionar botão "Conectar TikTok" (`variant="outline"`, ícone `ExternalLink` ou `RefreshCw`) que chama `getTikTokConnectUrl(id)` e abre `window.open(authUrl, "_blank", "noopener,noreferrer")`; estado `connectingTikTok`; erro via `InlineAlert`/ estado de erro do modal; hint "Usa a chave API Zernio salva desta conta e o profile do workspace. Salve alterações antes de conectar."
- Atualizar hint do campo `Chave API Zernio`: "Cada workspace do Zernio tem sua própria chave; contas TikTok do mesmo workspace compartilham a mesma chave. Se vazio, usa ZERNIO_API_KEY do .env."

- [ ] **Step 1:** Adicionar `getTikTokConnectUrl` em `api.ts`.
- [ ] **Step 2:** Adicionar botão/hint no modal de edição em `AccountsPage.tsx`.
- [ ] **Step 3:** `npm --prefix frontend run build`. Esperado: PASS.
- [ ] **Step 4:** Commit: `git add frontend/src && git commit -m "feat(frontend): connect tiktok per account in settings"`.

---

### Task 5: Verificação final

- [ ] Rodar suíte completa do backend se o ambiente permitir: `cd backend && npm test` (testcontainers) ou, no mínimo, `tests/social/*.test.ts` e `tests/shared/concurrency.test.ts`.
- [ ] `npm run build` na raiz (backend + frontend).
- [ ] Conferir manualmente com 3 chaves (quando disponíveis): sync listando 6 contas, conectar TikTok de uma conta abrindo o profile do workspace certo, polling mais rápido.
