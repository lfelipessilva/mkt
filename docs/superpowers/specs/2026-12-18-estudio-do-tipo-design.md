# Design: Estúdio do Tipo, Biblioteca e Contadores

**Data:** 2026-12-18
**Status:** Substituído por `2026-12-18-tipos-conteudo-e-banco-simplificado-design.md` (mantido como histórico)

## Intenção & Porquê

O conteúdo é gerado por **tipo** (`single_woman`, `single_man`, `couple_women`, `couple_men`). Contas do mesmo tipo compartilham o mesmo pool de imagens, arquétipos e baits; a `persona` de cada conta altera apenas os textos gerados. Hoje esse pool só é visível separadamente nas telas de Mídias e Textos, os baits aparecem numa lista flat misturando gatilhos de mistério e sementes de intriga, e não há como saber o que está sendo usado ou performando em cada tipo.

Com 6 contas rodando em alto volume, o operador precisa de um lugar único para enxergar e cuidar do pool de cada tipo: imagens, arquétipos, baits, contadores de uso/desempenho e as contas que consomem aquele tipo.

## Objetivos

1. **Estúdio do Tipo** (`/tipos`): tela dedicada por tipo, mostrando o pool efetivo (`shared` + tipo) de mídias, arquétipos e baits, com as contas daquele tipo.
2. **Organização dos baits:** separar visualmente **Gatilhos de mistério** (`family IS NULL`) de **Sementes de intriga** (agrupadas por `family`), permitindo editar a família.
3. **Organização dos arquétipos:** campo opcional `theme` (tema/tag livre) para agrupar/filtrar na tela. Não altera a geração.
4. **Contadores e desempenho por item:** usos e última utilização para imagens, arquétipos e baits; além disso, publicados e views médias (quando houver post publicado com métrica) para arquétipos e baits.
5. **Edição no escopo correto:** itens do tipo editáveis inline no Estúdio; itens `shared` aparecem com badge e são somente leitura ali, com atalho para a tela de Textos/Mídias no escopo compartilhado.
6. **Prévia da combinação:** botão "Sortear combinação" que escolhe imagens + arquétipo + bait do pool ativo e monta uma prévia visual local, sem gerar carrossel nem publicar.

## Não-Objetivos

- Não implementar captura/importação de posts virais nem geração de arquétipos/baits por IA (biblioteca continua fixa).
- Não criar kits por conta, novos tipos/roles nem mudar o modelo de `persona`.
- Não alterar seleção, prompts, geração, render ou publicação (Zernio/rotina). O vínculo sugerido arquétipo → famílias de bait fica para fase futura; o sorteio continua independente.
- Não editar/upload/excluir imagens dentro do Estúdio; upload/remoção continuam em Mídias (o Estúdio oferece atalho para o escopo/categoria).
- Não redesenhar as telas de Textos/Mídias além do necessário para preservar `theme` e aceitar `?scope=`.

## Abordagens Consideradas

- **A. Visão do Tipo somente leitura + atalhos:** agrega os dados existentes, sem backend novo. Rápida, mas edição continua espalhada e baits seguem flat.
- **B. Estúdio do Tipo:** página nova com visualização + edição inline + prévia, organizando baits por família e `shared` vs tipo. Sem estatísticas por item.
- **C. B + metadados e curadoria (escolhida):** adiciona `theme` em arquétipos e contadores/desempenho por arquétipo, bait e imagem. É a evolução que atende "ver o pool e saber o que está funcionando" sem mudar a geração.

## Decisões

### 1. Backend: endpoint agregado do tipo

Novo módulo `backend/src/domain/content/studio.ts` e rotas em `backend/src/domain/content/routes.ts`, registradas em `app.ts` sob `/api/v1/content`.

`GET /api/v1/content/types/:scope` — `scope` validado contra os 4 roles (`single_man`, `single_woman`, `couple_men`, `couple_women`). Retorna:

```json
{
  "type": "couple_women",
  "accounts": [
    { "id": "renata.sousa.daily", "display_name": null, "enabled": true, "persona": "..." }
  ],
  "archetypes": [
    {
      "id": "...", "scope": "couple_women", "origin": "type",
      "title": "...", "theme": "casa", "sort_order": 0, "active": true,
      "stats": { "uses": 12, "last_used_at": "2026-12-17T...", "published_count": 4, "avg_views": 1820 }
    }
  ],
  "baits": [
    {
      "id": "...", "scope": "shared", "origin": "shared",
      "body": "...", "family": "tempo", "kind": "intrigue",
      "sort_order": 0, "active": true,
      "stats": { "uses": 3, "last_used_at": "...", "published_count": 1, "avg_views": 900 }
    }
  ],
  "media": {
    "cover": [ { "...MediaAsset": "...", "origin": "type", "stats": { "uses": 5, "last_used_at": "..." } } ],
    "random": [ { "...MediaAsset": "...", "origin": "type|shared", "stats": { "uses": 8, "last_used_at": "..." } } ],
    "listo": [ { "...MediaAsset": "...", "origin": "listo", "stats": { "uses": 2, "last_used_at": "..." } } ]
  }
}
```

Regras de montagem:

- **Arquétipos/baits efetivos:** `shared` + tipo, usando `mergeArchetypes`/`mergeBaits` existentes (tipo vence em duplicidade); incluir itens inativos. `origin` é o `scope` real da linha.
- **`kind` do bait:** `family == null` → `mystery`; caso contrário `intrigue`.
- **Mídias:** `cover` = `media_assets` do tipo/categoria `cover`; `random` = tipo + `shared` categoria `random` (com `origin`); `listo` = escopo `listo` categoria `listo`. Incluir inativos (com flag `active`).
- **Contas:** contas com `role = scope`, incluindo desabilitadas.

#### Regras dos contadores (`stats`)

Base de runs do tipo: `carousel_runs` com `account_role = :scope AND status <> 'failed'`, usando `COALESCE(generated_at, created_at)` como data do uso.

- **Arquétipo:** agrupar por `archetype_title` (match exato) dentro da base do tipo. `uses = COUNT(*)`, `last_used_at = MAX(data)`, `published_count = COUNT(tiktok_posts.id)` e `avg_views` conforme a regra de publicação abaixo.
- **Bait mistério (`family IS NULL`):** runs da base com `bait_family IS NULL AND bait_body = bait.body`.
- **Bait intriga:** runs da base com `bait_family = bait.family AND bait_seed = bait.body` (o `bait_body` não guarda a frase gerada; a semente fica em `bait_seed`).
- **Imagem:** `media_usage` agregado por `media_id`, **filtrado pelo tipo** (`JOIN carousel_runs` com `account_role = :scope` e `status <> 'failed'`): `uses = COUNT(*)`, `last_used_at = MAX(used_at)`. Imagens `shared` e `listo` mostram o uso delas naquele tipo, não o total global.
- **Post publicado com métrica:** só contam em `published_count`/`avg_views` linhas de `tiktok_posts` com `publish_status = 'published'` (exclui `queued`, `processing`, `failed`, `internal_pending` e afins). `published_count` conta todos os publicados; `avg_views = AVG(views)` sobre os publicados que tenham ao menos uma métrica registrada (`views > 0 OR likes > 0 OR comments > 0 OR shares > 0 OR saves > 0`), para não puxar a média para zero em posts ainda sem sincronização; se não houver nenhum, `avg_views = null`.
- **Imagens não têm `published_count`/`avg_views`:** os stats de mídia são só `uses` e `last_used_at` (uma imagem é um slide entre vários e a atribuição de performance seria ruidosa).

Sem janela de tempo (all-time). Títulos/baits editados após o uso perdem o match histórico de forma inerente ao modelo — aceito.

### 2. Backend: `theme` em arquétipos

Migração `012_archetype_theme.sql`:

```sql
ALTER TABLE archetypes ADD COLUMN IF NOT EXISTS theme TEXT;
```

Atualizar schema zod (`theme: z.string().nullable().optional()`), tipo `Archetype`, queries/inserts/updates de `archetypes/store.ts` e `content/effective.ts`. `PUT /archetypes` passa a persistir `theme` (trim; vazio → `null`). Sem alteração no seed nem na seleção de geração.

### 3. Frontend: página Estúdio do Tipo (`/tipos`)

- Novo `NavTab` `"tipos"` em `types.ts`, `navigation.ts` (`TAB_PATHS.tipos = "/tipos"`), `tabLoaders.ts`, `App.tsx` (lazy `TypesPage`, título "Estúdio dos Tipos") e item na sidebar em Configuração/Conteúdo: **Estúdio dos Tipos** (`LayoutGrid`).
- `TypesPage` em `frontend/src/tabs/TypesPage.tsx`:
  - Seletor de tipo nos 4 roles (com rótulos existentes). Se houver conta fixada no contexto, inicializa e segue o `role` dela; "Todas as contas" usa a última seleção (default primeiro tipo). Estado do tipo na URL via `?tipo=` para link direto (opcional simples).
  - Cabeçalho: nome do tipo, contagem de contas, arquétipos ativos/total, baits ativos/total, mídias ativas/total; lista compacta das contas com persona truncada.
  - **Mídias:** grids 9:16 de `cover`, `random` e `listo` (com `AuthImage`/cache de URL assinada existente), badge de `shared`, contador "usada X vezes · última vez ...", link "Gerenciar em Mídias" para o escopo/categoria.
  - **Arquétipos:** lista com título (editável nos itens do tipo), tema (`theme`, input com sugestões dos temas já usados), ativo/inativo, reordenar, remover, adicionar; badges de contador (`usos`, `última vez`, `média de views` quando houver); itens `shared` somente leitura com badge e link para `/textos?scope=shared`.
  - **Baits:** duas seções: **Gatilhos de mistério** (`family == null`) e **Sementes de intriga** agrupadas por família (rótulos PT-BR: tempo, contradição, quem mora, inversão, perda, valor, quantidade, proibição; indicar primária/secundária). Edição de texto/família/ativo/ordem/remover/adicionar apenas para itens do tipo; `shared` somente leitura com link para Textos compartilhado.
  - Edições salvas via `PUT /archetypes` e `PUT /baits` com `scope = tipo` (mesmo padrão de draft/save da `TextsPage`); invalidar caches `typeStudio`, `archetypes`, `baits`, `media` do escopo.
  - **Sortear combinação:** botão local que escolhe capa, 3–4 random, listo, arquétipo e bait ativos do pool efetivo e mostra prévia em painel (capa + sequência de miniaturas + título + bait/família) sem chamar IA/render. Aviso claro se o pool ativo for insuficiente.

- `api.ts`: `getTypeStudio(scope)`; `queries.ts`: `queryKeys.typeStudio(scope)`.
- `types.ts`: `Archetype.theme`, tipos `TypeStudioResponse`/stats.
- `TextsPage`: passar a preservar/salvar `theme` (input no painel de arquétipos, exibição da família/kind nos baits para consistência) e aceitar `?scope=shared` para o link do Estúdio. Sem quebrar o fluxo existente.
- Atualizar `TAB_TITLES`, `TAB_LOADERS`, `NavTab` e qualquer mapa exaustivo de tabs.

### 4. Arquivos previstos

- Backend: `migrations/012_archetype_theme.sql`; `domain/archetypes/{schemas,store}.ts`; `domain/content/effective.ts`; novos `domain/content/studio.ts` e `domain/content/routes.ts`; `app.ts`; testes em `tests/content/` e `tests/db/`.
- Frontend: `tabs/TypesPage.tsx`; `api.ts`; `queries.ts`; `types.ts`; `navigation.ts`; `tabLoaders.ts`; `App.tsx`; `components/Sidebar.tsx`; ajuste em `tabs/settings/TextsPage.tsx`.

## Critérios de Sucesso

- Abrir `/tipos`, alternar entre os 4 tipos e ver todos os arquétipos, baits e mídias do pool efetivo, com badge de origem (`shared` vs tipo) e contadores.
- Baits de mistério e sementes de intriga aparecem separados; sementes agrupadas por família; família editável e persistida.
- Editar/adicionar/ativar/reordenar arquétipos (incluindo `theme`) e baits do tipo salva no escopo certo; itens `shared` não são editáveis ali.
- Contadores conferem com `carousel_runs`/`media_usage`/`tiktok_posts` (excluindo runs `failed`; intrigue casa por `family + seed`).
- "Sortear combinação" monta prévia local com o pool ativo sem efeito colateral.
- `TextsPage` continua funcionando, preserva `theme` e abre em `shared` via `?scope=shared`.
- Build backend/frontend e suíte de testes existente passam, com novos testes do endpoint/migração.

## O que fica para o builder

- Escolher componentização interna (extrair ou duplicar mínimo dos painéis de lista de `TextsPage`), layout responsivo exato e estados de loading/erro/vazio seguindo os componentes `ui/` existentes.
- Definir índices SQL auxiliares se necessário (ex.: `carousel_runs(account_role, archetype_title)` / `(account_role, bait_family, bait_seed)`), mantendo migração idempotente.
- Detalhes de rótulos/ordenação dos temas e famílias e formato exato dos números no frontend.
- Cobrir o endpoint com testes de agregação (incluindo exclusão de `failed` e média de views) e a migração/`theme` com testes de store.
