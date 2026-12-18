# Design: Melhor Visualização dos Carrosséis e Polimento de UI/Navegação

**Data:** 2026-12-17
**Status:** Proposto para aprovação

## Intenção & Porquê

Os carrosséis são o produto principal do painel, mas hoje:
- O card mostra a capa com altura fixa (`h-[240px]`) e `object-cover`, cortando os slides 1080×1920 (9:16).
- Para ver os slides são dois modais em sequência (grade de slides → lightbox), e o lightbox não tem navegação por miniaturas, swipe ou pré-carregamento dos slides vizinhos.
- A Galeria não tem contagem, ordenação ou paginação clara, e o toolbar é básico.
- O seletor de contexto é um `<select>` nativo com todas as contas numa lista, sem busca nem status.
- A navegação lateral mistura conceitos ("Configuração" com 4 itens de naturezas diferentes).

## Objetivos

1. **Viewer único de carrossel** (substitui os dois modais): palco grande 9:16, miniaturas clicáveis, setas/teclado/swipe, contador, legenda e metadados ao lado, pré-carregamento dos slides adjacentes.
2. **Novo card de carrossel** (Galeria e Desempenho): capa sem corte (9:16 contido em moldura 4:5), hierarquia limpa, ações menos poluídas, skeleton de carregamento.
3. **Galeria mais navegável:** grid consistente, skeletons, contagem de resultados, "Carregar mais" (usa paginação do spec de Performance), foco em run via deep link preservado.
4. **Seletor de contexto melhor:** popover com busca, nome/role da conta, opção "Todas as contas", indicação da conta ativa; prefetch da Galeria ao passar o mouse.
5. **Organização/navegação:** grupos claros na sidebar (Operação / Conteúdo / Sistema) e consistência visual (skeletons, espaçamentos, cantos, estados vazios).

## Não-Objetivos

- Não mudar backend de geração/despacho nem contratos de dados.
- Não criar testes de frontend.
- Não redesenhar Contas/Textos/Mídias além de pequenos ajustes de consistência (e o botão "Conectar TikTok" em Contas fica no spec do Zernio).
- Não implementar drag&drop/reordenação de slides.

## Decisões

### 1. `CarouselViewerModal` (`components/CarouselViewerModal.tsx`)

- Substitui `CarouselSlidesModal.tsx` e `SlideLightboxModal.tsx` (ambos deletados).
- Props: `{ isOpen: boolean; run: CarouselRun | null; initialSlide?: number; onClose: () => void }`.
- Layout:
  - Overlay escuro com blur; diálogo `max-w-6xl`, fecha com Esc/clique no backdrop/X; foco inicial no botão fechar.
  - Desktop (`lg+`): 2 colunas — palco à esquerda (slide atual em 9:16, `AuthImage priority`, `object-contain`, fundo escuro) e painel à direita (cabeçalho @conta + role + status, contador "Slide X de N", legenda com scroll, metadados tema/arquétipo, grade/rail de miniaturas).
  - Mobile: palco em cima, miniaturas em rail horizontal abaixo, legenda colapsável.
- Navegação: botões anterior/próximo (desabilitados nos limites), setas do teclado, swipe horizontal (pointer down/up com ΔX > 50px), clique na miniatura.
- Pré-carga: ao mudar de slide, chamar `getSignedMediaUrl` para os slides `index-1` e `index+1` (cache do spec de Performance); miniaturas usam `AuthImage` normal.
- Estado inicial: `initialSlide` aplicado quando modal abre; reset ao fechar.

### 2. `CarouselCover` compartilhado (`components/CarouselCover.tsx`)

- Props: `{ slides: CarouselSlide[]; alt: string; onOpen?: () => void; priority?: boolean; className?: string }`.
- Moldura `aspect-[4/5]` com fundo `bg-slate-950`; slide em `object-contain` (mostra o 9:16 inteiro sem cortar).
- Camadas: badge "N slides" (canto superior esquerdo), botão/overlay "Ver carrossel" no hover (canto inferior direito), cursor pointer e acessível via teclado (Enter/Espaço).
- Se não houver slides: placeholder "Nenhum slide renderizado".
- Usado por `RunCard` e `PerformanceCard`.

### 3. `RunCard` renovado

- Topo: `@conta` + role à esquerda; status + badge Zernio à direita.
- Mídia: `CarouselCover` (clique abre `CarouselViewerModal` direto).
- Métricas (quando houver): mesma faixa de 4 métricas.
- Legenda: 2 linhas + expandir (mantém).
- "Ver detalhes" colapsável (arquétipo, tema, isca, Zernio id, criado em) — mantém.
- Ações: botão primário Zernio (`Publicar no Zernio` / `Confirmar envio` / `Reenviar` / `Publicado`), Telegram (quando aplicável), Publicado TikTok/Editar TikTok, "Ver no TikTok ↗"; Excluir vira botão de ícone discreto (`aria-label="Excluir carrossel"`) à direita com confirmação existente. Mensagens inline de erro/sucesso mantidas.
- Visual: `rounded-2xl`, `shadow-sm hover:shadow-md`, espaçamento compacto e consistente.

### 4. `PerformanceCard` alinhado

- Usa `CarouselCover` + `CarouselViewerModal` (deixa de usar os modais antigos).
- Mantém métricas, taxa de engajamento, copiar ID, editar TikTok; capa sem corte.

### 5. Galeria (`GalleryPage`)

- Usa `useInfiniteQuery` do spec de Performance (30 por página, filtro de status na query).
- Toolbar: Tabs de status, busca textual (cliente, sobre páginas carregadas), contagem "X carrosséis carregados" e botão "Carregar mais" (com spinner no botão) quando `hasNextPage`.
- Grid: `grid-cols-1 sm:grid-cols-2 xl:grid-cols-3 gap-5`.
- Loading: 6 skeletons de card (`RunCardSkeleton`) na primeira carga; refetch em background mantém os cards atuais visíveis.
- Ações/alertas existentes (gerar carrossel, alerta de conta selecionada, banner de run focado ausente, modal manual) preservados.

### 6. Desempenho (`PerformancePage`)

- Passa a usar o `PerformanceCard` renovado; ordenação e filtro por conta no cliente (spec de Performance); skeleton para KPIs/cards na primeira carga.

### 7. Navegação e seletor de contexto

- Sidebar grupos:
  - **Operação:** Desempenho, Galeria.
  - **Conteúdo:** Contas, Textos, Mídias.
  - **Sistema:** Rotina.
- `AccountSwitcher` (`components/AccountSwitcher.tsx`): substitui o `<select>` nativo.
  - Botão mostrando contexto atual ("Todas as contas" ou `@id` + role).
  - Popover com campo de busca (filtra por id/display_name), opção "Todas as contas", lista de contas com display_name e role; check na ativa; fecha com Esc/clique fora; foco no campo de busca ao abrir.
  - Ao focar/passar o mouse numa conta: `prefetchGalleryFirstPage(queryClient, accountId)` (e `prefetchPerformance` para "all").
  - O pill de contexto no header continua refletindo a conta selecionada.

### 8. Consistência visual

- Novo componente `ui/Skeleton.tsx` (bloco `animate-pulse rounded-lg bg-slate-200/70`).
- `TabSkeleton` no App (spec de Performance) usa `Skeleton`.
- Revisão leve de espaçamento/cantos das telas tocadas.

## Critérios de Sucesso

- Clicar na capa abre um único viewer com slides navegáveis por setas, teclado, swipe e miniaturas; slides não aparecem cortados no card nem no viewer.
- Legenda e miniaturas acessíveis no desktop e mobile.
- Galeria mostra skeletons, contagem e "Carregar mais" corretamente.
- Troca de conta pelo novo seletor é rápida (cache + prefetch) e acessível por teclado.
- Build do frontend passa sem referências aos modais antigos.
