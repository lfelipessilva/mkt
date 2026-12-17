# Design: Performance do Frontend (Imagens diretas do Silo, cache de contexto, carregamento sob demanda)

**Data:** 2026-12-17
**Status:** Proposto para aprovação

## Intenção & Porquê

A sensação de lentidão vem principalmente de dois pontos: **carregar imagens** e **trocar o contexto de conta**.

Hoje:
- `AuthImage` baixa cada imagem via `fetch` autenticado em `/api/v1/media/file`, o backend busca no MinIO/Silo e repassa sem cache HTTP, o front cria um blob URL e revoga ao desmontar. Não há lazy loading, nem cache do navegador, nem deduplicação; cada remontagem refaz tudo.
- Cada troca de conta refaz o GET da tela com spinner de página inteira; cada troca de aba remonta a página e refaz os fetches.
- As 6 abas são importadas estaticamente em `App.tsx`; o bundle inicial carrega telas que o usuário talvez nem abra.
- A Galeria busca todos os runs sem paginação; a ordenação do Desempenho refaz a chamada ao servidor mesmo já ordenando no cliente.
- Existem 15 arquivos de teste no frontend e um script `test:frontend`, que serão removidos (decisão do usuário).

## Objetivos

1. **Imagens:** carregar direto do Silo via URL pré-assinada (MinIO/S3), com lazy loading, cache de URL assinada, fade-in e fallback para o proxy atual.
2. **Troca de contexto instantânea:** cache de dados por conta no cliente (TanStack Query), sem spinner de página inteira em dados já vistos, com atualização em segundo plano e pré-busca.
3. **Galeria paginada:** carregar runs em páginas (30) com "Carregar mais", mantendo filtros no servidor/cliente de forma coerente.
4. **Code splitting:** cada aba em seu chunk, carregado sob demanda, com skeleton próprio.
5. **Remover todos os testes do frontend** e a infraestrutura que só existia para eles.

## Não-Objetivos

- Não redesenhar cards/viewer de carrossel aqui (fica no spec de Visualização).
- Não mudar a tela de Rotina (fica no spec de Rotina; este spec entrega a infraestrutura de query que ela usará).
- Não alterar o schema do banco.
- Não remover testes do backend.

## Abordagens Consideradas

- **Imagens:**
  - **A (escolhida):** URLs assinadas do Silo. O binário não passa pelo Fastify; o navegador cacheia; fallback para proxy se o Silo não estiver acessível pelo navegador.
  - B: melhorar o proxy (`Cache-Control`/`ETag`) e cache de blobs no cliente. Simples, mas todo byte continua atravessando o backend/VPS.
  - C: thumbnails gerados. Mais uma etapa de processamento; desnecessário agora.
- **Contexto:**
  - A: buscar tudo e filtrar no cliente. Simples e instantâneo, mas cresce mal com o histórico.
  - **B (escolhida):** cache por conta no cliente com TanStack Query, `staleTime` curto, prefetch e `keepPreviousData` onde fizer sentido.
  - C: endpoint agregado no backend. Mais superfície para manter.

## Decisões e Arquitetura

### 1. URLs pré-assinadas do Silo (backend)

- `backend/src/shared/storage/silo.ts` já tem `@aws-sdk/s3-request-presigner` como dependência.
- Novo env opcional `SILO_PUBLIC_URL`: origens diferentes para acesso do navegador vs. backend. Cliente de assinatura usa `publicUrl || serverUrl` (o host faz parte da assinatura SigV4, portanto não pode ser trocado depois de assinar).
- Funções novas:
  - `signMediaUrl(storagePath: string, expiresInSeconds = 3600): Promise<string>`
  - `signCarouselUrl(storagePath: string, expiresInSeconds = 3600): Promise<string>`
  - Normalização de chave reutiliza as regras existentes (`media/` removido no bucket media; `output/` normalizado no bucket carousels).
- Nova rota autenticada `POST /api/v1/media/sign`:
  - Body: `{ paths: string[] }` (1 a 200 paths).
  - Resposta: `{ urls: Record<string, string> }`; paths que falham na validação de forma/traversal são omitidos.
  - **Não verifica existência no Silo** (nada de `HeadObject` por path): assina qualquer path válido e deixa o `<img onError>` cair no fallback proxy, que responderá 404 se o objeto não existir. Isso mantém a rota barata (só HMAC local).
  - Validação de path traversal igual à de `GET /media/file`.
- `GET /media/file` ganha `Cache-Control: private, max-age=3600` como fallback mais eficiente.

### 2. Pipeline de imagem no frontend

- `signed-url-cache.ts`:
  - `getSignedMediaUrl(path: string): Promise<string>`
  - Cache em memória (`path -> { url, expiresAt }`), TTL 50 min (URLs valem 1h).
  - Deduplica chamadas em voo por path.
  - Micro-batch: paths pedidos no mesmo tick viram uma única chamada a `POST /media/sign`.
  - `clearSignedUrlCache()` para logout/testes manuais.
- `AuthImage`:
  - Lazy com `IntersectionObserver` (`rootMargin: "300px"`), exceto `priority` (capa de card acima da dobra / slide ativo do viewer).
  - Usa `getSignedMediaUrl`; `<img loading="lazy" decoding="async">`; fade-in quando carrega; skeleton enquanto carrega.
  - Fallback: se a assinatura falhar ou a imagem der `onError`, usa `fetchMediaBlob` (proxy autenticado). Blobs de fallback são revogados no unmount; URLs assinadas não.
  - Mantém suporte a `data:`/`blob:`.

### 3. Cache de dados e troca de contexto

- Dependência nova no frontend: `@tanstack/react-query`.
- `queryClient.ts`: `staleTime: 30_000`, `gcTime: 5 * 60_000`, `refetchOnWindowFocus: false`, `retry: 1`.
- `queries.ts` centraliza keys/fetchers:
  - `accounts`: `['accounts']`.
  - `performance`: `['tiktok-performance']` — busca todos os itens uma vez e mantém o filtro/ordenação por conta no cliente (código já faz isso); sincronização/mutação invalida a query.
  - `galleryRuns(accountId, status)`: `useInfiniteQuery` key `['carousel-runs', accountId ?? 'all', status ?? 'all']`, `limit=30`, `initialPageParam=0`, próxima página = offset + 30 enquanto a página veio cheia. `getNextPageParam` retorna `undefined` quando `lastPage.length < 30`.
  - `media(scope, category)`.
  - `archetypes(scope)` / `baits(scope)`.
  - `settings`.
- `AccountProvider` passa a ler as contas via `useQuery`; `reloadAccounts` invalida `['accounts']`.
- Telas param de usar `useState` + `useEffect` para fetch e passam a usar `useQuery`/`useInfiniteQuery`; mutações existentes invalidam as queries relevantes.
- Em troca de conta:
  - Dados já visitados aparecem imediatamente do cache; refetch em segundo plano com indicador discreto, sem spinner de tela inteira.
  - Primeira visita mostra skeleton no lugar de spinner.
  - `queries.ts` exporta `prefetchGalleryFirstPage(queryClient, accountId)` e `prefetchPerformance(queryClient)` para o seletor de contexto (spec de Visualização) chamar no hover/focus.
- Galeria: filtro de status vai para a query (server-side); busca textual continua no cliente sobre as páginas carregadas. "Carregar mais" aparece quando há próxima página.
- Deep link na Galeria (`?run=<id>`): se o run focado não estiver entre as páginas carregadas após a primeira página resolver, buscar `GET /carousels/runs/:id` (`getCarouselRun`); se encontrado, exibir um card fixado ("Carrossel referenciado") acima do grid e rolar até ele; se não existir (404), mostrar o banner "Carrossel não encontrado nesta visualização". Assim notificações de runs antigos continuam funcionando com paginação.
- Desempenho: remove `sortField`/`sortOrder`/`selectedAccountId` das dependências de fetch; sincronização invalida a query; ordenação 100% cliente.

### 4. Code splitting

- `App.tsx` usa `React.lazy` para as 6 páginas de aba (export nomeado convertido para default no `import()`).
- Mapa `tabLoaders: Record<NavTab, () => Promise<unknown>>` com `preloadTab(tab)` chamado em `onMouseEnter`/`onFocus` dos links da Sidebar.
- Fallback `<TabSkeleton />` (blocos com shimmer) dentro de `<Suspense>`.

### 5. Remoção de testes do frontend

- Apagar todos os `frontend/src/**/*.test.ts` (15 arquivos).
- Remover `"test"` de `frontend/package.json`, remover `tsx` das devDependencies do frontend e atualizar o lockfile.
- Remover `"test:frontend"` de `package.json` raiz e a menção no `README.md`.
- Verificação do frontend passa a ser `npm --prefix frontend run build` (tsc + vite build).

## Restrições e Riscos

- `SILO_SERVER_URL` precisa ser alcançável pelo navegador; se não for (rede interna), o fallback proxy cobre, mas o ganho cai. `SILO_PUBLIC_URL` permite apontar uma URL pública.
- Expiração de URL assinada durante sessão longa: o cache do cliente renova antes de expirar (50 min < 1h).
- Respostas fora de ordem em troca rápida de conta: o React Query vincula resultado à query key, eliminando corrida.
- Testes existentes do backend usam Silo mockado; assinatura não faz chamada de rede e deve continuar funcionando.

## Critérios de Sucesso

- Trocar entre contas visitadas na Galeria/Desempenho não mostra spinner de página inteira e responde visualmente em < 100 ms.
- Nenhuma imagem de slides/mídias usa `fetch` + blob no caminho normal; requisições de imagem saem do navegador direto para o Silo.
- Abrir a primeira vez uma aba carrega apenas o chunk daquela aba.
- `npm run build` (raiz) passa; nenhum arquivo `.test.ts` no frontend.
