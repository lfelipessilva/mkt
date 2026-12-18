# Performance do Frontend Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Tornar imagens e troca de contexto instantâneas (URLs assinadas do Silo + lazy loading, cache de dados por conta, paginação na Galeria, code splitting) e remover todos os testes do frontend.

**Architecture:** Backend passa a emitir URLs pré-assinadas do Silo por lote; o frontend pede URLs em micro-batch com cache TTL e usa TanStack Query para cachear queries por conta; as abas são carregadas sob demanda com `React.lazy`.

**Tech Stack:** Fastify + `@aws-sdk/s3-request-presigner` (já instalado), React 19 + Vite + TanStack Query (novo), TypeScript.

**Spec:** `docs/superpowers/specs/2026-12-17-performance-frontend-design.md`

## Global Constraints

- **Sem testes de frontend** (decisão do usuário): não criar/atualizar arquivos `*.test.ts` no frontend; tarefas de frontend verificam com `npm --prefix frontend run build`.
- Testes de backend continuam obrigatórios e devem passar.
- Não alterar o schema do banco.
- Manter o proxy `/api/v1/media/file` como fallback.
- TTL da URL assinada no servidor: 3600s; cache no cliente: 50 min.
- Páginas da Galeria: 30 runs por página.
- `staleTime` 30s, `gcTime` 5min, `refetchOnWindowFocus: false`, `retry: 1`.

## Review Focus

- URL assinada expirada durante uso longo (cliente deve renovar antes das 1h).
- `SILO_SERVER_URL` inacessível pelo navegador (fallback proxy deve funcionar e não vazar blob URLs).
- Troca rápida de conta (respostas fora de ordem não devem pintar dados da conta errada).
- Paginação com filtro de status (não duplicar/pular runs ao carregar mais).
- Paths maliciosos (`../`) no endpoint de assinatura.

---

### Task 1: Remover testes e infraestrutura de teste do frontend

**WDD class:** scaffold

**Files:**
- Delete: `frontend/src/*.test.ts` (15 arquivos: `accounts.test.ts`, `automation-schedule.test.ts`, `context.test.ts`, `deep-link.test.ts`, `gallery-generate.test.ts`, `gallery-performance.test.ts`, `integrations.test.ts`, `media.test.ts`, `navigation.test.ts`, `performance-chart.test.ts`, `pinned-scope.test.ts`, `run-card-buffer.test.ts`, `run-card-compact.test.ts`, `slides-modal.test.ts`, `texts.test.ts`)
- Modify: `frontend/package.json`, `frontend/package-lock.json`, `package.json`, `README.md`

**Interfaces:**
- Produces: frontend sem script `test` e sem `tsx` em devDependencies.

- [ ] **Step 1:** Apagar os 15 arquivos `frontend/src/*.test.ts` com `git rm frontend/src/*.test.ts`.
- [ ] **Step 2:** Em `frontend/package.json`, remover `"test": "tsx --test \"src/**/*.test.ts\""` e `"tsx"` de `devDependencies`. Em `package.json` raiz, remover `"test:frontend"`. No `README.md`, remover a menção a `npm run test:frontend` e a linha "Testes (backend e frontend)" passa a citar apenas backend.
- [ ] **Step 3:** Atualizar lockfile: `npm --prefix frontend install --package-lock-only` (ou `npm install` no frontend se necessário para o build).
- [ ] **Step 4:** Verificar que não sobrou referência: `grep -rn "test:frontend\|frontend.*--test" package.json frontend/package.json README.md` retorna vazio.
- [ ] **Step 5:** Commit: `git add -A && git commit -m "chore(frontend): remove frontend test suite"`.

---

### Task 2: Backend — URLs pré-assinadas do Silo

**WDD class:** dense

**Files:**
- Modify: `backend/src/shared/storage/silo.ts`
- Modify: `backend/src/domain/media/schemas.ts`
- Modify: `backend/src/domain/media/routes.ts`
- Create: `backend/tests/media/sign.test.ts`
- Modify: `.env.example`, `README.md` (documentar `SILO_PUBLIC_URL`)

**Interfaces:**
- `silo.ts` exporta:
  - `interface SiloConfig` ganha `publicUrl?: string` (de `process.env.SILO_PUBLIC_URL`).
  - `signMediaUrl(storagePath: string, expiresInSeconds?: number): Promise<string>`
  - `signCarouselUrl(storagePath: string, expiresInSeconds?: number): Promise<string>`
  - `resetSignedUrlClients(): void` (limpa cache do S3 client de assinatura; usado em testes).
- Cliente de assinatura: `new S3Client` com endpoint `config.publicUrl || config.serverUrl`, forcePathStyle, região `us-east-1`; assinatura com `getSignedUrl(client, new GetObjectCommand({ Bucket, Key }), { expiresIn: expiresInSeconds })` de `@aws-sdk/s3-request-presigner`.
- `POST /api/v1/media/sign`: body `{ paths: string[] }` (1..200), resposta `{ urls: Record<string, string> }`; valida forma/path traversal como `/media/file` (`..`, `/` inicial fora de `/output/`); usa `isCarouselStoragePath` para escolher bucket; omite apenas paths inválidos. **Não faz `HeadObject`/verificação de existência**: assina localmente e deixa o `<img onError>` cair no fallback proxy.
- `GET /media/file`: adicionar header `Cache-Control: private, max-age=3600`.

**Consumes:** helpers existentes `isCarouselStoragePath`, normalização de chave em `silo.ts`.

- [ ] **Step 1: Escrever teste falhando** em `backend/tests/media/sign.test.ts` com casos:
  - `POST /api/v1/media/sign` (via `buildApp()` com `enableMockSilo()` e bearer token) retorna URL com `X-Amz-Signature` para path de mídia e de carrossel (`output/...`), omite `../etc/passwd`, e assina também um path sintaticamente válido inexistente sem fazer chamada de rede (sem `HeadObject`).
  - `signMediaUrl` reutiliza configuração e não faz chamada de rede (resolver sem mock global do S3).
  - `GET /media/file` com mock silo retorna `cache-control` contendo `max-age=3600`.
- [ ] **Step 2:** Rodar `cd backend && DATABASE_URL= NODE_ENV=test npx tsx --test tests/media/sign.test.ts` e confirmar falha (rota/funções inexistentes).
- [ ] **Step 3:** Implementar `signMediaUrl`/`signCarouselUrl`/cliente de assinatura em `silo.ts`; adicionar `SignMediaPathsSchema` em `schemas.ts`; adicionar rota `POST /sign` e header no `GET /file` em `routes.ts`.
- [ ] **Step 4:** Rodar o teste e a suíte de mídia: `cd backend && DATABASE_URL= NODE_ENV=test npx tsx --test tests/media/sign.test.ts tests/media/routes.test.ts`. Esperado: PASS.
- [ ] **Step 5:** Commit: `git add backend .env.example README.md && git commit -m "feat(media): add signed silo urls and cache headers"`.

---

### Task 3: Frontend — cache de URLs assinadas e `AuthImage`

**WDD class:** dense

**Files:**
- Modify: `frontend/src/api.ts`
- Create: `frontend/src/signed-url-cache.ts`
- Modify: `frontend/src/components/AuthImage.tsx`

**Interfaces:**
- `api.ts`: `export async function getSignedMediaUrls(paths: string[]): Promise<Record<string, string>>` → `POST /media/sign` com `{ paths }`.
- `signed-url-cache.ts`:
  - `export function getSignedMediaUrl(path: string): Promise<string>`
  - `export function clearSignedUrlCache(): void`
  - Micro-batch via `queueMicrotask`/`setTimeout(0)`, cache `Map<string, { url: string; expiresAt: number }>` (TTL 50 min), dedupe de promises em voo.
- `AuthImageProps` ganha `priority?: boolean` (default `false`). Comportamento: lazy via `IntersectionObserver` (`rootMargin: "300px"`) quando `!priority`; skeleton enquanto carrega (`animate-pulse bg-slate-200/70`); fade-in no load; tenta URL assinada primeiro e cai para `fetchMediaBlob` se a assinatura ou o carregamento da imagem falhar; `data:`/`blob:` seguem diretos; não revogar URLs assinadas, revogar somente blobs de fallback.

- [ ] **Step 1:** Adicionar `getSignedMediaUrls` em `api.ts` e criar `signed-url-cache.ts`.
- [ ] **Step 2:** Reescrever `AuthImage.tsx` conforme interface (manter `storagePath`, `src`, `alt`, `className`, `style`, `fallbackText`, `...rest`).
- [ ] **Step 3:** Verificar build: `npm --prefix frontend run build` (instalar deps antes se preciso). Esperado: PASS.
- [ ] **Step 4:** Commit: `git add frontend/src && git commit -m "feat(frontend): load images via signed silo urls with lazy fallback"`.

---

### Task 4: Frontend — TanStack Query + queries centralizadas

**WDD class:** dense

**Files:**
- Modify: `frontend/package.json` (adicionar `@tanstack/react-query`)
- Create: `frontend/src/queryClient.ts`
- Create: `frontend/src/queries.ts`
- Modify: `frontend/src/main.tsx`
- Modify: `frontend/src/context.tsx`

**Interfaces:**
- `queryClient.ts`: `export const queryClient = new QueryClient({ defaultOptions: { queries: { staleTime: 30_000, gcTime: 5 * 60_000, refetchOnWindowFocus: false, retry: 1 } } })`.
- `queries.ts` exporta:
  - `export const queryKeys = { accounts: ['accounts'] as const, performance: ['tiktok-performance'] as const, galleryRuns: (accountId: string, status: string) => ['carousel-runs', accountId, status] as const, media: (scope: string, category: string) => ['media', scope, category] as const, archetypes: (scope: string) => ['archetypes', scope] as const, baits: (scope: string) => ['baits', scope] as const, settings: ['settings'] as const }`
  - `export const GALLERY_PAGE_SIZE = 30`
  - `export function galleryRunsQueryOptions(accountId: string, status: string)` (shape compatível com `useInfiniteQuery`: `queryKey`, `queryFn({ pageParam })` chamando `getCarouselRuns({ accountId: accountId === 'all' ? undefined : accountId, status: status === 'all' ? undefined : status, limit: GALLERY_PAGE_SIZE, offset: pageParam })`, `initialPageParam: 0`, `getNextPageParam: (lastPage) => lastPage.length === GALLERY_PAGE_SIZE ? ...` — implementar com `pageParam + GALLERY_PAGE_SIZE` usando o parâmetro exposto no callback `getNextPageParam(lastPage, _pages, lastPageParam)`).
  - `export function prefetchGalleryFirstPage(client: QueryClient, accountId: string): void` (prefetch da página 0 com status `all`).
  - `export const performanceQueryOptions` (`queryKey: queryKeys.performance`, `queryFn: () => getTikTokPerformance()`).
  - `export function prefetchPerformance(client: QueryClient): void` (prefetch de `performanceQueryOptions`).
- `main.tsx` envolve `<App />` com `<QueryClientProvider client={queryClient}>`.
- `context.tsx`: `AccountProvider` usa `useQuery({ queryKey: queryKeys.accounts, queryFn: getAccounts })`; `reloadAccounts` chama `queryClient.invalidateQueries({ queryKey: queryKeys.accounts })` e aguarda; mantém a mesma `AccountContextValue` (`accounts: data ?? []`, `loading: isPending`, `error`).

- [ ] **Step 1:** `npm --prefix frontend install @tanstack/react-query` e criar `queryClient.ts`/`queries.ts`.
- [ ] **Step 2:** Integrar provider em `main.tsx` e reescrever o carregamento de contas em `context.tsx`.
- [ ] **Step 3:** `npm --prefix frontend run build`. Esperado: PASS.
- [ ] **Step 4:** Commit: `git add frontend && git commit -m "feat(frontend): add react query cache and shared queries"`.

---

### Task 5: Frontend — converter páginas para queries e paginar a Galeria

**WDD class:** dense

**Files:**
- Modify: `frontend/src/tabs/PerformancePage.tsx`
- Modify: `frontend/src/tabs/GalleryPage.tsx`
- Modify: `frontend/src/tabs/settings/MediaPage.tsx`
- Modify: `frontend/src/tabs/settings/TextsPage.tsx`
- Modify: `frontend/src/tabs/settings/AccountsPage.tsx`

**Interfaces:**
- `PerformancePage`: `useQuery(performanceQueryOptions)` (ignora `selectedAccountId`/`sortField`/`sortOrder` no fetch; ordena/filtra no cliente com funções existentes). `handleSyncTikTok` e `handleModalSuccess` chamam `queryClient.invalidateQueries({ queryKey: queryKeys.performance })`. Botão Atualizar usa `refetch()`.
- `GalleryPage`: `useInfiniteQuery(galleryRunsQueryOptions(selectedAccountId, statusFilter))`; `runs = data?.pages.flat() ?? []`; remove filtro de status no cliente (`filterRunsByStatus`) pois status agora vai na query; mantém `filterRunsByAccount`/`filterRunsBySearch`; expõe botão "Carregar mais" quando `hasNextPage` chamando `fetchNextPage()` com `isFetchingNextPage`; geração/refresh usam `queryClient.invalidateQueries({ queryKey: ['carousel-runs'] })`. `loading` inicial = `isPending`; refetch em background não esconde os cards atuais. Atualizar helpers de teste removidos não são necessários, mas manter funções `executeGalleryGeneration` etc.
- **Deep link com paginação:** quando `focusedRunId` existe e a primeira página já resolveu (`!isPending`) e o run não está em `runs`, chamar `getCarouselRun(focusedRunId)` uma vez (estado `pinnedRun`/`pinnedMissing`). Se encontrado, renderizar `<RunCard>` fixado em uma seção "Carrossel referenciado" acima do grid e rolar até ele; se 404/erro, mostrar o banner "Carrossel não encontrado nesta visualização". Não disparar fetch enquanto a primeira página ainda carrega; resetar ao mudar `focusedRunId`.
- `MediaPage`: `useQuery({ queryKey: queryKeys.media(activeScope, activeCategory), queryFn: () => getMedia({ scope: activeScope, category: activeCategory }) })`; upload/delete/nomear invalidam a query e `refetch` onde o código já recarregava.
- `TextsPage`: `useQuery` para `getArchetypes(scope)` e `getBaits(scope)`; salvar itens invalida as queries correspondentes e atualiza estado local como hoje.
- `AccountsPage`: contas vêm de `useAccount()` (cache); após criar/editar/excluir/toggle/sync chamar `reloadAccounts()` (já existente).

- [ ] **Step 1:** Converter `PerformancePage` para query única + ordenação cliente; atualizar botões para `refetch`/invalidate.
- [ ] **Step 2:** Converter `GalleryPage` para `useInfiniteQuery` com paginação, remover filtro de status local e adicionar botão "Carregar mais".
- [ ] **Step 3:** Converter `MediaPage`, `TextsPage` e ajustar `AccountsPage` para invalidar após mutações.
- [ ] **Step 4:** `npm --prefix frontend run build`. Esperado: PASS.
- [ ] **Step 5:** Commit: `git add frontend/src && git commit -m "perf(frontend): cache queries per account and paginate gallery"`.

---

### Task 6: Frontend — code splitting das abas e skeletons

**WDD class:** wiring

**Files:**
- Modify: `frontend/src/App.tsx`
- Modify: `frontend/src/components/Sidebar.tsx`
- Create: `frontend/src/components/TabSkeleton.tsx`
- Create: `frontend/src/ui/Skeleton.tsx`

**Interfaces:**
- `ui/Skeleton.tsx`: `export function Skeleton({ className }: { className?: string }): React.JSX.Element` (div `animate-pulse rounded-lg bg-slate-200/70`).
- `TabSkeleton`: layout de página com `Skeleton`s (blocos de header/filtros/grid).
- `App.tsx`: `const PerformancePage = lazy(() => import('./tabs/PerformancePage').then(m => ({ default: m.PerformancePage })))` e equivalente para Galeria, Contas, Textos, Mídias; `<Suspense fallback={<TabSkeleton />}>` em volta do conteúdo da aba.
- Mapa `TAB_LOADERS: Record<NavTab, () => Promise<unknown>>` exportado (ou módulo `tabLoaders.ts`) com `preloadTab(tab)`; Sidebar chama `preloadTab(item.id)` em `onMouseEnter`/`onFocus` do link.

- [ ] **Step 1:** Criar `Skeleton` e `TabSkeleton`; converter imports das abas para `lazy` + `Suspense` em `App.tsx`.
- [ ] **Step 2:** Adicionar `preloadTab` e ligar nos links da Sidebar.
- [ ] **Step 3:** `npm --prefix frontend run build` e verificar que o build gerou chunks separados para as abas (saída do Vite lista múltiplos `assets/*.js`). Esperado: PASS.
- [ ] **Step 4:** Commit: `git add frontend/src && git commit -m "perf(frontend): lazy load tabs with skeletons"`.

---

### Task 7: Verificação final

- [x] Rodar `npm --prefix frontend run build` e `cd backend && npm run build`.
- [x] Rodar testes de backend relevantes: `cd backend && DATABASE_URL= NODE_ENV=test npx tsx --test tests/media/sign.test.ts tests/media/routes.test.ts` (e suíte completa se o ambiente permitir).
- [x] Conferir manualmente: trocar contas na Galeria/Desempenho (sem spinner de página inteira em contexto já visitado), abrir imagens (Network mostra requisições diretas ao host do Silo, não `/api/v1/media/file`), recarregar aba (chunk lazy).
