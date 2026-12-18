# Design: Zernio Multi-Conta (3 workspaces × 2 TikToks) mantendo chave por conta

**Data:** 2026-12-17
**Status:** Proposto para aprovação

## Intenção & Porquê

O usuário terá **3 contas/workspaces Zernio independentes** (3 API keys, 1 profile cada), cada uma conectada a **2 contas TikTok** (6 contas internas). A decisão de modelo é a **Opção B**: manter `accounts.zernio_api_key` por conta + fallback `ZERNIO_API_KEY` do `.env` (sem tabela nova de workspaces).

Hoje o código já usa a chave da conta em despacho/polling/métricas, mas ainda tem problemas para esse cenário:
- `resolveProfileId()` usa um único `ZERNIO_PROFILE_ID` global e cria perfil "Sander" sem cache; com 3 chaves, `GET /social/connect/tiktok` só usa a chave do `.env`.
- Cada post cria um novo SDK `Zernio` (sem reuso de cliente) e polling/métricas fazem chamadas em série (1 por post), deixando a sincronização lenta e sujeita a timeout com 6 contas.
- Não há como iniciar a conexão de TikTok para uma conta específica a partir da chave dela.

## Objetivos

1. Resolver profile id **por API key**, com cache em memória e sem recriação concorrente.
2. Reutilizar o cliente SDK `Zernio` por API key (pool em memória).
3. Permitir "Conectar TikTok" por conta (`GET /social/connect/tiktok?accountId=...`), usando a chave da conta (fallback env) e o profile daquela chave.
4. Paralelizar com concorrência limitada as chamadas de polling de status e de sincronização de métricas (mantendo ordem de atualização/erros e comportamento dos testes), reutilizando providers por chave.
5. Expor o botão "Conectar TikTok" em Contas (edição de conta existente), já que saiu da tela de Rotina.

## Não-Objetivos

- Não criar tabela `zernio_workspaces` nem migrar schema.
- Não mudar o fluxo de despacho direto nem o ticker.
- Não implementar webhooks do Zernio.
- Não criar testes de frontend.

## Decisões e Arquitetura

### 1. Pool de SDK e profile por chave (`providers/zernio.ts`)

- `getZernioSdk(apiKey: string): ZernioSdk` (exportada):
  - `Map<string, ZernioSdk>` em módulo; mesmo client para a mesma chave.
  - `resetZernioCaches(): void` (exportada) limpa caches — usada em testes.
- `ZernioPublisherAdapter`:
  - Se `this.client` foi injetado (testes), continua usando-o sem cache.
  - `sdk()` resolve `apiKey = this.apiKey?.trim() || process.env.ZERNIO_API_KEY`; usa `getZernioSdk(apiKey)`.
  - `resolveProfileId()`:
    - Se a chave esvazia/usa fallback env e `process.env.ZERNIO_PROFILE_ID` existe → usa esse valor (cacheado para a chave).
    - Senão consulta `listProfiles()`; se houver `_id`, usa o primeiro; senão cria com `{ name: process.env.ZERNIO_PROFILE_NAME?.trim() || "Sander" }`.
    - Cache `Map<apiKey, string>` + mapa de promises em voo para evitar criar dois profiles em chamadas simultâneas.
  - `getTikTokConnectUrl()` usa o `resolveProfileId()` desta instância (portanto do workspace da chave).
  - `listConnectedAccounts()` mantém a consulta sem exigir `resolveProfileId` (cada workspace tem 1 profile; listar por chave já é escopado); só passa `profileId` se `ZERNIO_PROFILE_ID` estiver definido para a chave default — preserva comportamento atual e testes.

### 2. Rota de conexão por conta (`social/routes.ts`)

- `GET /api/v1/social/connect/tiktok?accountId=<id>` (accountId opcional):
  - Sem `accountId`: comportamento atual (provider default/env).
  - Com `accountId`: busca conta via `getAccount(accountId)`; 404 se não existir; cria provider `getSocialPublisherProvider("zernio", { apiKey: account.zernio_api_key?.trim() || undefined })` (ou usa `customProvider` em testes); retorna `{ authUrl }`.
- `listAllProvisionedChannels`: consulta as chaves distintas em paralelo (`Promise.all` com try/catch por chave), mantendo erros por chave com máscara; preserva o mapa `keyByExternalId` e a auto-importação com `zernio_api_key` da chave de origem.

### 3. Concorrência controlada em polling e métricas

- Novo helper `backend/src/shared/concurrency.ts`:
  - `mapWithConcurrency<T, R>(items: T[], limit: number, worker: (item: T, index: number) => Promise<R>): Promise<R[]>` — retorna resultados na ordem original.
- `social/polling.ts`:
  - Provider memoizado por chave dentro do job (`providerByKey(key)`), respeitando `providerInstance` injetado.
  - Fase 1 (status dos posts `queued`/`processing`): buscar status com `mapWithConcurrency(rows, 4, ...)` apenas para chamadas externas; aplicar as atualizações de banco/notificações em seguida, em ordem determinística (como hoje). Erros continuam coletados por run em ordem.
  - Fase 2 (`internal_pending`): mantém sequencial (volume baixo; evita publicações concorrentes duplicadas), mas usa o provider memoizado.
- `social/metricsSync.ts`:
  - Busca métricas de todos os posts candidatos com `mapWithConcurrency(rows, 4, ...)` usando provider memoizado por chave; depois aplica os updates no banco em ordem (preserva contadores, transações e `errors`).
- Limite de concorrência fixo em 4 (adequado a 3 chaves/6 contas; sem env nova).

### 4. Frontend (Contas)

- `api.ts`: `getTikTokConnectUrl(accountId?: string): Promise<{ authUrl: string }>` — monta `?accountId=` quando informado.
- `AccountsPage.tsx`: no modal de edição de uma conta existente, botão "Conectar TikTok" (abre `authUrl` em nova aba), com hint: "Usa a chave API Zernio salva desta conta e o profile do workspace. Salve alterações antes de conectar." Desabilitado durante criação de conta nova ou enquanto salva.
- O cartão Zernio da antiga tela de Integrações já foi removido no spec de Rotina; "Puxar contas do Zernio" permanece no cabeçalho de Contas.

## Critérios de Sucesso

- Com 3 chaves distintas, cada uma resolve e reutiliza seu próprio profile id e SDK; conectar TikTok de uma conta retorna URL do profile correto.
- Sincronizar contas lista os 6 TikToks, vincula/importa cada um com a chave correta.
- Polling/métricas disparam chamadas em paralelo (até 4), mantendo resultados/erros iguais aos de hoje.
- Testes do backend (sociais, zernio, polling, metricsSync) passam.
