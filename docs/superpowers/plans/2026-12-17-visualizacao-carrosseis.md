# Visualização de Carrosséis e UI Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Melhorar a visualização dos carrosséis com um viewer único (palco + miniaturas + swipe/teclado), cards sem corte de imagem, Galeria com skeletons/paginação e seletor de contexto com busca e prefetch, além de reorganizar a navegação.

**Architecture:** Componentes compartilhados `CarouselCover`, `CarouselViewerModal` e `RunCardSkeleton` usados em Galeria e Desempenho; `AccountSwitcher` substitui o `<select>` nativo e usa o cache/fetch do plano de Performance. Sidebar agrupa Operação/Conteúdo/Sistema.

**Tech Stack:** React 19, Tailwind, TanStack Query (já integrado), lucide-react.

**Spec:** `docs/superpowers/specs/2026-12-17-visualizacao-carrosseis-design.md`

## Global Constraints

- **Sem testes de frontend**; verificar com `npm --prefix frontend run build`.
- Slides são 1080×1920 (9:16): nunca cortar no card nem no viewer.
- Reutilizar `AuthImage` (signed URLs/lazy) e `getSignedMediaUrl` do plano de Performance.
- Não criar backend novo.

## Review Focus

- Run sem slides (não deve abrir viewer; mostrar placeholder).
- Keyboard/swipe nos limites do primeiro/último slide (botões desabilitados, sem erro).
- Deep link `?run=<id>` na Galeria (scroll e destaque preservados com paginação).
- Busca no seletor de contexto com muitas contas/acentos e fechamento com Esc/clique fora.
- Prefetch no hover não deve quebrar quando `accounts` ainda está vazio.

## Dependências

- `2026-12-17-performance-frontend.md` (AuthImage, queries, paginação, lazy tabs).
- `2026-12-17-rotina-settings.md` (NavTab `rotina`, rota `/rotina`).

---

### Task 1: `CarouselCover` e `Skeleton` de cards

**WDD class:** dense

**Files:**
- Create: `frontend/src/components/CarouselCover.tsx`
- Create: `frontend/src/components/RunCardSkeleton.tsx`

**Interfaces:**
- `CarouselCover({ slides, alt, onOpen, priority, className }: { slides: CarouselSlide[]; alt: string; onOpen?: () => void; priority?: boolean; className?: string }): React.JSX.Element`
  - Sem slides: div placeholder `aspect-[4/5]` com ícone `Layers` e "Nenhum slide renderizado".
  - Com slides: botão/div clicável (`role="button"`, Enter/Espaço) `relative aspect-[4/5] w-full overflow-hidden rounded-xl bg-slate-950`; `AuthImage` do slide de capa (posição 1 ou primeiro) com `className="h-full w-full object-contain"`, `priority`; badge superior esquerdo "N slides" (`Layers` icon); overlay hover "Ver carrossel" (`Maximize2` icon) inferior direito.
- `RunCardSkeleton(): React.JSX.Element`: card com blocos `Skeleton` no formato do RunCard (header, capa `aspect-[4/5]`, linhas de legenda, rodapé).

**Consumes:** `Skeleton` de `ui/Skeleton.tsx`; `AuthImage`; `orderSlides` de `tabs/GalleryPage` (ou mover `orderSlides` para `types.ts`/`utils` se causar import circular — mover para `components/CarouselCover.tsx`? Manter import de `GalleryPage` como o código atual faz, evitando ciclo: GalleryPage importa CarouselCover e CarouselCover importa GalleryPage = ciclo. **Decisão:** mover `orderSlides` para `frontend/src/carousel.ts` e reexportar em `GalleryPage` para compatibilidade).

- [ ] **Step 1:** Criar `frontend/src/carousel.ts` com `orderSlides`; atualizar `GalleryPage.tsx` para importar de lá (e reexportar se algo ainda importa de `GalleryPage`).
- [ ] **Step 2:** Implementar `CarouselCover.tsx` e `RunCardSkeleton.tsx`.
- [ ] **Step 3:** `npm --prefix frontend run build`. Esperado: PASS.

---

### Task 2: `CarouselViewerModal` único

**WDD class:** dense

**Files:**
- Create: `frontend/src/components/CarouselViewerModal.tsx`
- Delete: `frontend/src/components/CarouselSlidesModal.tsx`
- Delete: `frontend/src/components/SlideLightboxModal.tsx`

**Interfaces:**
- `CarouselViewerModal({ isOpen, run, initialSlide = 0, onClose }: { isOpen: boolean; run: CarouselRun | null; initialSlide?: number; onClose: () => void }): React.JSX.Element | null`
- Estado `activeIndex` inicializado por `initialSlide` quando `isOpen` muda; `slides = orderSlides(run.slides ?? [])`.
- Navegação: `goNext`/`goPrev` (limites), listener `keydown` (`Escape`, `ArrowRight`, `ArrowLeft`), swipe com `onPointerDown`/`onPointerUp` no palco (ΔX > 50).
- Pré-carga: `useEffect` quando `activeIndex` muda chama `getSignedMediaUrl(slide[activeIndex ± 1].storage_path).catch(() => {})`.
- Layout:
  - Backdrop `fixed inset-0 z-[60] bg-slate-950/90 backdrop-blur-md p-3 sm:p-6`, clique fecha; conteúdo `onClick stopPropagation`, `max-w-6xl w-full`.
  - Header: `@conta`, role badge, status badge, contador "Slide X de N", botão X.
  - `lg:grid lg:grid-cols-[minmax(0,1fr)_340px] gap-5`: palco 9:16 (`aspect-[9/16] max-h-[78vh] mx-auto bg-slate-900 rounded-xl overflow-hidden` com `AuthImage priority object-contain`), botões circulares anterior/próximo; painel lateral: legenda (scroll), tema/arquétipo, grade de miniaturas `grid-cols-4 gap-2` (ou rail horizontal `overflow-x-auto` no mobile) usando `AuthImage`, ativa com `ring-2 ring-blue-500`.
  - Sem slides: estado "Nenhum slide disponível" e botão fechar.
- Remover referências a `CarouselSlidesModal`/`SlideLightboxModal` em `RunCard.tsx` e `PerformanceCard.tsx` (serão atualizados na Task 3/4; pode ajustar imports já aqui para compilar).

- [ ] **Step 1:** Implementar `CarouselViewerModal.tsx`.
- [ ] **Step 2:** Deletar os dois modais antigos e atualizar `RunCard.tsx`/`PerformanceCard.tsx` para abrir o novo viewer (troca mínima: estado `viewerOpen`, renderizar `<CarouselViewerModal ...>`).
- [ ] **Step 3:** `npm --prefix frontend run build`. Esperado: PASS.

---

### Task 3: Renovar `RunCard`

**WDD class:** dense

**Files:**
- Modify: `frontend/src/components/RunCard.tsx`

**Interfaces:**
- Mantém `RunCardProps`, `resolveBufferPublishState`, `shouldShowTelegram`, `shouldShowManualTikTok`, `formatCardMetrics`, `STATUS_LABELS` e handlers existentes (telegram/zernio/delete).
- Substitui bloco de capa por `<CarouselCover slides={slides} alt={...} onOpen={() => setViewerOpen(true)} priority={isFocused} />`.
- Header: `@conta` + `RoleBadge`; direita: badge Zernio + `StatusBadge`.
- Excluir vira botão ícone (`Trash2`, `variant="ghost"`, `size="icon-sm"`, `aria-label="Excluir carrossel"`, `title="Excluir carrossel"`, cor vermelha) na linha de ações; confirmação `window.confirm` mantida.
- Detalhes colapsáveis, legenda, métricas e alertas mantidos; container `rounded-2xl border bg-white p-4 shadow-sm transition-shadow hover:shadow-md`.

- [ ] **Step 1:** Reestruturar JSX do `RunCard` conforme acima, removendo markup de capa antigo e o overlay duplicado.
- [ ] **Step 2:** `npm --prefix frontend run build`. Esperado: PASS.

---

### Task 4: Atualizar `PerformanceCard` e `PerformancePage`

**WDD class:** wiring

**Files:**
- Modify: `frontend/src/components/PerformanceCard.tsx`
- Modify: `frontend/src/tabs/PerformancePage.tsx`

**Interfaces:**
- `PerformanceCard` usa `CarouselCover` (cover de `run.slides`) + `CarouselViewerModal`; remove altura fixa `h-[200px]` e gradientes de capa antigos; mantém badges de tracking (`Manual` / `Zernio / API`), account/display name, data, métricas, copiar ID, botão editar TikTok.
- `PerformancePage`: enquanto `isPending` mostra skeleton (KPIs + grid de `RunCardSkeleton`/placeholder) em vez de `LoadingState` de página; resto igual (ordenação cliente do plano de Performance).

- [ ] **Step 1:** Atualizar `PerformanceCard` para `CarouselCover` + `CarouselViewerModal`.
- [ ] **Step 2:** Ajustar estado de loading de `PerformancePage` para skeletons.
- [ ] **Step 3:** `npm --prefix frontend run build`. Esperado: PASS.

---

### Task 5: Galeria com skeletons, contagem e "Carregar mais"

**WDD class:** dense

**Files:**
- Modify: `frontend/src/tabs/GalleryPage.tsx`

**Interfaces:**
- Usa `RunCardSkeleton` (6 itens) quando `isPending && runs.length === 0`; quando `isFetching && runs.length > 0` mostra indicador discreto no header/botão Atualizar.
- Toolbar: mantém Tabs de status + busca; adiciona texto `"{runs.length} carrossel(éis) carregado(s)"` e botão "Carregar mais" (`disabled={!hasNextPage || isFetchingNextPage}`, `isLoading={isFetchingNextPage}`, `onClick={() => void fetchNextPage()}`).
- Grid: `grid grid-cols-1 gap-5 sm:grid-cols-2 xl:grid-cols-3`.
- Preserva `focusedRunId` (incluindo o card fixado/busca do run referenciado implementados no plano de Performance), scroll/alert, `ManualTikTokModal`, `executeGalleryGeneration` e botão gerar.

- [ ] **Step 1:** Atualizar `GalleryPage.tsx` mantendo a lógica de infinite query do plano de Performance; trocar `LoadingState` por skeletons; adicionar contagem e "Carregar mais".
- [ ] **Step 2:** `npm --prefix frontend run build`. Esperado: PASS.

---

### Task 6: `AccountSwitcher` e reorganização da Sidebar

**WDD class:** dense

**Files:**
- Create: `frontend/src/components/AccountSwitcher.tsx`
- Modify: `frontend/src/components/Sidebar.tsx`
- Modify: `frontend/src/components/Sidebar` grupos (`NAV_GROUPS`)

**Interfaces:**
- `AccountSwitcher(): React.JSX.Element`:
  - Usa `useAccount()`, `useQueryClient()`, `prefetchGalleryFirstPage` e `prefetchPerformance` de `queries.ts` (prefetch de performance ao abrir o popover).
  - Botão com ícone `Users`, texto do contexto atual (`Todas as contas` ou `@id` + role), chevron; abre popover (`absolute`/`z-50`, `rounded-xl border bg-white shadow-lg`).
  - Popover: input de busca (autofocus, filtra `accounts` por `id` ou `display_name`, case-insensitive); item "Todas as contas" com check quando `selectedAccountId === 'all'`; lista de contas com `@id`, `display_name`, `RoleBadge` e check na ativa; `onMouseEnter`/`onFocus` chama `prefetchGalleryFirstPage(queryClient, account.id)`; clique chama `setSelectedAccountId` e fecha.
  - Fecha com `Escape`, clique fora (`mousedown` em document) e `aria-expanded`/`role="listbox"` básicos.
- Sidebar `NAV_GROUPS`:
  - `Operação`: Desempenho, Galeria.
  - `Conteúdo`: Contas, Textos, Mídias.
  - `Sistema`: Rotina.
- Sidebar troca o `<select id="account-context-select">` por `<AccountSwitcher />`.

- [ ] **Step 1:** Implementar `AccountSwitcher.tsx` com busca, seleção, fechamento e prefetch.
- [ ] **Step 2:** Atualizar `Sidebar.tsx` (grupos + usar `AccountSwitcher` + manter preload das abas no hover/focus).
- [ ] **Step 3:** `npm --prefix frontend run build`. Esperado: PASS.
- [ ] **Step 4:** Commit: `git add frontend/src && git commit -m "feat(frontend): improve carousel viewer, cards and navigation"`.

---

### Task 7: Verificação final

- [ ] `npm --prefix frontend run build`.
- [ ] Conferir manualmente: card e viewer sem corte (9:16), navegação por setas/teclado/swipe/miniaturas, Galeria com skeletons e carregar mais, seletor de contexto com busca/prefetch, grupos da sidebar.
