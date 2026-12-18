# Tipos, Conteúdo Unificado e Banco Enxuto — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Substituir as telas de Textos/Mídias por workspaces por tipo + Compartilhado/Listo, unificar arquétipos e baits em `content_items`, remover tabelas/colunas redundantes e trocar o plano materializado de slots por plano derivado + estado mínimo.

**Architecture:** Migrações SQL evoluem o schema sem perder dados úteis (conteúdo antigo, bait histórico do run, slots já executados). O backend troca CRUDs duplicados por `domain/content` (itens + workspace agregado), simplifica o pipeline de bait e reescreve a rotina em torno de um plano puro determinístico + `routine_slots`. O frontend consome o workspace por escopo e reutiliza painéis de mídia/texto.

**Tech Stack:** Node 20, TypeScript, Fastify, PostgreSQL 16, Zod, `node:test` + Testcontainers, React 19, TanStack Query, Vite, Tailwind, lucide-react.

**Spec:** `docs/superpowers/specs/2026-12-18-tipos-conteudo-e-banco-simplificado-design.md`

## Global Constraints

- Não pode existir `family`, `theme`, `bait_seed` nem `bait_family` em banco, API, seed, prompt ou UI.
- Tabelas `archetypes`, `baits`, `media_usage`, `tiktok_metrics` e `auto_post_slots` deixam de existir; `carousel_runs.bait_body` permanece como único campo de bait do run; `carousel_runs.auto_post_slot_id`, `bait_seed` e `bait_family` saem.
- `content_items` tem apenas: `id, scope, kind, text, sort_order, active, created_at, updated_at`.
- Bait volta ao fluxo simples pré-intriga: seed só de `config/baits.json`; 50% de chance de escolher um bait aleatório evitando os recentes; prompt com `TEMA DO BAIT` / `BAIT PARA INSERIR`; `config/intriga.json` é removido.
- Datas `YYYY-MM-DD`, horários `HH:mm`, timezone padrão `America/Sao_Paulo`; todas as rotas `/api/v1/*` exigem bearer token.
- Migrações são aplicadas em ordem pelo `runMigrations` e não podem ser reexecutadas; dados antigos relevantes devem ser preservados conforme a spec.
- Frontend mantém componentes `ui/` existentes, textos em pt-BR e navegação SPA com URLs canônicas (`/tipos/<role>`, `/compartilhado`).
- Sem novas dependências. Cada task termina com testes/checks verdes e um commit próprio.

## Review Focus

- Bait duplicado por caixa/espaço entre `shared` e tipo: o merge deve deduplicar mantendo o do tipo; `PUT` com duplicata no payload deve devolver 400 sem apagar dados. Testado em Task 1/2.
- Itens `shared`/`listo` aparecendo no workspace do tipo: devem aparecer com `origin` correto e não podem ser removidos/alterados ao salvar o escopo do tipo, nem perder dados ao trocar de escopo. Testado em Task 1/2.
- Contadores: runs `failed`, posts não publicados e posts publicados sem métrica não podem contar; post com views 0 e like 0 não entra na média; mesma mídia repetida em slides do mesmo run conta uma vez. Testado em Task 2.
- Rotina: slot atrasado com janela aberta é elegível; janela encerrada ou com menos de 5 min não é reivindicada; mudança de contas/configuração no meio do dia não move slots já persistidos; execuções/idempotência e aprovação continuam. Testado em Task 6.
- Migração com dados legados: baits duplicados, `bait_seed` copiado para `bait_body`, `auto_post_slots` parcialmente executados e vínculo via `carousel_runs.auto_post_slot_id`. Testado em Task 7.

---

### Task 1: Conteúdo unificado e bait simples no backend

**WDD class:** dense

**Files:**
- Create: `backend/migrations/012_content_items.sql`, `backend/migrations/015_restore_simple_bait.sql`
- Create: `backend/src/domain/content/items/schemas.ts`, `backend/src/domain/content/items/store.ts`, `backend/src/domain/content/routes.ts`
- Delete: `backend/src/domain/archetypes/`, `backend/src/domain/baits/`, `config/intriga.json`
- Modify: `backend/src/app.ts`, `backend/src/domain/content/effective.ts`, `backend/src/domain/media/{paths,schemas,store,routes}.ts` (import de `ContentScope`), `backend/src/pipeline/{select,prompts,gemini,deepseek}.ts`, `backend/src/ai/copy.ts`, `backend/src/domain/runs/{generate,store,schemas}.ts`, `backend/src/domain/tiktok/{store,schemas}.ts`, `backend/src/domain/social/polling.ts`, `backend/scripts/seed-from-legacy.ts`, `backend/tests/content/*`, `backend/tests/scripts/seed.test.ts`, `backend/tests/pipeline/*`, `backend/tests/runs/*`, `backend/tests/dispatch/*`, `backend/tests/social/*`, `backend/tests/tiktok/*`, `backend/tests/media/usage.test.ts`, `backend/tests/db/migrate.test.ts`

**Interfaces:**
- Produces (`backend/src/domain/content/items/schemas.ts`):
  ```ts
  export const ContentScopeSchema = z.enum(["shared","single_man","single_woman","couple_men","couple_women","listo"]);
  export type ContentScope = z.infer<typeof ContentScopeSchema>;
  export const ContentKindSchema = z.enum(["archetype","bait"]);
  export type ContentKind = z.infer<typeof ContentKindSchema>;
  export interface ContentItem {
    id: string; scope: ContentScope; kind: ContentKind; text: string;
    sort_order: number; active: boolean; created_at?: Date; updated_at?: Date;
  }
  export interface ContentItemInput { id?: string; text: string; sort_order?: number; active?: boolean; }
  export const PutContentItemsSchema = z.object({
    scope: ContentScopeSchema,
    kind: ContentKindSchema,
    items: z.array(z.object({
      id: z.string().uuid().optional(),
      text: z.string().trim().min(1),
      sort_order: z.number().int().optional(),
      active: z.boolean().optional(),
    })),
  }).superRefine((v, ctx) => { /* rejeitar text.toLowerCase() repetido */ });
  export const GetContentItemsQuerySchema = z.object({
    scope: ContentScopeSchema.optional(),
    kind: ContentKindSchema.optional(),
  });
  ```
- Produces (`store.ts`):
  ```ts
  export async function listContentItems(filters?: { scope?: ContentScope; kind?: ContentKind }, pool?: Pool): Promise<ContentItem[]>;
  export async function getContentItem(id: string, pool?: Pool): Promise<ContentItem | null>;
  export async function replaceContentItemsForScope(scope: ContentScope, kind: ContentKind, items: ContentItemInput[], pool?: Pool): Promise<ContentItem[]>;
  export async function deleteContentItem(id: string, pool?: Pool): Promise<void>;
  ```
- Produces (rotas em `/api/v1/content`): `GET /items?scope=&kind=`, `PUT /items`, `DELETE /items/:id`.
- Produces (`effective.ts`): `mergeContentItems(shared: ContentItem[], role: ContentItem[]): ContentItem[]`, `loadEffectiveForAccount(accountId, poolOrOptions?, maybeOptions?): Promise<{ archetypes: ContentItem[]; baits: ContentItem[]; role: AccountRole }>`, `normalizeContentText(text: string): string`, `scopesForRole(role)`.
- Produces (`pipeline/select.ts`): `CarouselSelection` tem `baitTrigger: string | null`; não existem mais `baitFamily`, `baitSeed`, `lastBaitFamily`, funções `*Intriga*` nem exports `INTRIGA_FAMILIES`.
- Produces (`runs/schemas.ts`): `CreateCarouselRunInput`/`CarouselRun` só têm `bait_body?: string | null`; sem `bait_family`, `bait_seed`.

- [ ] **Step 1: Criar migrações 012 e 015**

  012:
  ```sql
  DO $$ BEGIN
    CREATE TYPE content_kind AS ENUM ('archetype', 'bait');
  EXCEPTION WHEN duplicate_object THEN NULL; END $$;

  CREATE TABLE IF NOT EXISTS content_items (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    scope content_scope NOT NULL,
    kind content_kind NOT NULL,
    text TEXT NOT NULL,
    sort_order INT NOT NULL DEFAULT 0,
    active BOOLEAN NOT NULL DEFAULT true,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
  );

  INSERT INTO content_items (scope, kind, text, sort_order, active, created_at, updated_at)
  SELECT scope, 'archetype'::content_kind, title, sort_order, active, created_at, updated_at FROM archetypes
  ON CONFLICT DO NOTHING;

  INSERT INTO content_items (scope, kind, text, sort_order, active, created_at, updated_at)
  SELECT DISTINCT ON (scope, body) scope, 'bait'::content_kind, body, sort_order, active, created_at, updated_at
  FROM baits
  ORDER BY scope, body, sort_order ASC, created_at ASC, id ASC
  ON CONFLICT DO NOTHING;

  CREATE UNIQUE INDEX IF NOT EXISTS content_items_archetype_title_unique
    ON content_items (scope, text) WHERE kind = 'archetype';
  CREATE INDEX IF NOT EXISTS content_items_scope_kind_order
    ON content_items (scope, kind, sort_order, created_at, id);

  DROP TABLE archetypes;
  DROP TABLE baits;
  ```
  015:
  ```sql
  UPDATE carousel_runs SET bait_body = bait_seed WHERE bait_body IS NULL AND bait_seed IS NOT NULL;
  ALTER TABLE carousel_runs DROP COLUMN IF EXISTS bait_seed, DROP COLUMN IF EXISTS bait_family;
  ```

- [ ] **Step 2: Implementar schemas, store e rotas unificadas**

  `replaceContentItemsForScope` roda em transação: para cada item, procura por `id` no mesmo `(scope, kind)`, senão por `text` exato no mesmo `(scope, kind)`, atualiza ou insere com `crypto.randomUUID()`; depois apaga linhas do par `(scope, kind)` fora de `keptIds`. `sort_order` padrão é o índice e `active` padrão `true`. `deleteContentItem` devolve `AppError(..., 404, "not_found")` se nada for apagado. Registrar `contentRoutes` sob `/content` em `app.ts` e remover imports/registros de `archetypesRoutes`/`baitsRoutes`. Atualizar imports de `ContentScope` em `media/*` para `content/items/schemas.js`.

- [ ] **Step 3: Reescrever effective, pipeline e seed para conteúdo simples**

  `effective.ts` consulta `content_items` por `scope IN ('shared',$1)` e `kind`, separa shared/role e usa `mergeContentItems` (dedupe por `text.trim().toLowerCase()`, role vence). `select.ts`:
  - `archetypes: Array<string | Pick<ContentItem, "text">>`; `baits?: Array<string | Pick<ContentItem, "text">>`;
  - sem lógica de intriga; escolhe `baitTrigger` com `baitBodies.length > 0 && Math.random() < 0.5 ? pickBait(baitBodies, usedBaits) : null`;
  - `loadBaitUsageForAccount` seleciona `bait_body` de `carousel_runs` (`status <> 'failed'`, janela `days`) e cria `{ bait: row.bait_body, at }`;
  - `recordUsage`/`UsageData`/`recentlyUsedBaits`/`pickBait` permanecem.

  `prompts.ts`: `BuildUserPromptOptions` só recebe `baitTrigger`; restaurar a regra 4 “BAIT DE COMENTÁRIO (1 SLIDE ALEATÓRIO)” e a linha `BAIT PARA INSERIR EM UM DOS SLIDES ALEATÓRIOS (encaixe apenas onde fizer sentido natural): ...` ou `SEM BAIT NESTE POST: não cite truques misteriosos nem peça pra pesquisar nada.`. Remover o bloco de famílias e parâmetros `baitFamily`/`baitSeed`/`lastBaitFamily` de `ai/copy.ts`, `pipeline/gemini.ts`, `pipeline/deepseek.ts`. `runs/generate.ts` grava/transmite só `bait_body`/`baitTrigger`; remover `bait_family`/`bait_seed` de `runs/{store,schemas}.ts`, `tiktok/{store,schemas}.ts` e `social/polling.ts`.

  `seed-from-legacy.ts`: importar `replaceContentItemsForScope`; arquétipos viram `{ text: title, sort_order, active }` com `kind='archetype'`; baits somente de `config/baits.json` viram `{ text: body, ... }` com `kind='bait'`; remover leitura de `intriga.json` e imports de famílias. Apagar `config/intriga.json`.

- [ ] **Step 4: Atualizar testes de backend para o novo contrato**

  - Substituir `backend/tests/content/scoped-crud.test.ts` por `backend/tests/content/items.test.ts` cobrindo: PUT/GET ordenado; update por id sem mudar id; rename por id; replace remove item omitido só do par `scope+kind`; mesmo `text` em `kind` ou `scope` diferente é independente; duplicata no payload → 400; `DELETE` remove e 404.
  - `tests/content/effective.test.ts`: usar `ContentItem` com `text`, testar `mergeContentItems` (case/trim, role vence) e `loadEffectiveForAccount`; truncar `content_items`.
  - `tests/scripts/seed.test.ts`: listar via `listContentItems`, criar fixture `intriga.json` e afirmar que suas frases **não** são semeadas; `TRUNCATE content_items, accounts`.
  - `tests/pipeline/bait-history.test.ts`: reescrever para `bait_body` simples, histórico e não repetição dos recentes; apagar `tests/pipeline/bait-intriga.test.ts`. Atualizar `tests/pipeline/select.test.ts` para `{ text }` e remover imports de intriga.
  - Atualizar `tests/db/migrate.test.ts`: `archetypes`/`baits` saem de `expectedTables`, entra `content_items`, `content_kind` entra em enums; remover verificação de `fk_media_usage_run` só quando Task 3 remover a tabela (nesta task ainda existe).
  - Rodar `grep -rn "archetypes\|baits\|bait_family\|bait_seed\|intriga" backend/tests backend/src backend/scripts` e atualizar imports/truncates/asserts restantes (ex.: `TRUNCATE TABLE ... content_items ...`).

- [ ] **Step 5: Verificar build e testes e commitar**

  Run: `cd backend && npm run build && DATABASE_URL= NODE_ENV=test npx tsx --test --test-concurrency=1 tests/content/*.test.ts tests/scripts/seed.test.ts tests/pipeline/select.test.ts tests/pipeline/bait-history.test.ts tests/db/migrate.test.ts`
  Expected: build sem erros; todos os testes PASS.
  Commit: `feat(content): unify archetypes and baits and restore simple bait flow`

---

### Task 2: Workspace agregado por escopo com contadores

**WDD class:** dense

**Files:**
- Create: `backend/src/domain/content/workspace.ts`, `backend/tests/content/workspace.test.ts`
- Modify: `backend/src/domain/content/routes.ts`, `backend/src/domain/content/items/schemas.ts`

**Interfaces:**
- Produces (`items/schemas.ts`): `WorkspaceScopeSchema = z.enum(["shared","single_man","single_woman","couple_men","couple_women"])`; `type WorkspaceScope`.
- Produces (`workspace.ts`):
  ```ts
  export interface ContentStats { uses: number; last_used_at: string | null; published_count: number; avg_views: number | null; }
  export interface MediaStats { uses: number; last_used_at: string | null; }
  export interface WorkspaceContentItem extends ContentItem { origin: ContentScope; stats: ContentStats; }
  export interface WorkspaceMedia extends MediaAsset { origin: ContentScope; stats: MediaStats; }
  export interface ContentWorkspaceResponse {
    scope: WorkspaceScope;
    accounts: Array<{ id: string; display_name: string | null; enabled: boolean; persona: string }>;
    archetypes: WorkspaceContentItem[];
    baits: WorkspaceContentItem[];
    media: { cover: WorkspaceMedia[]; random: WorkspaceMedia[]; listo: WorkspaceMedia[] };
  }
  export async function getContentWorkspace(scope: WorkspaceScope, pool?: Pool): Promise<ContentWorkspaceResponse>;
  ```
- Produces rota `GET /workspaces/:scope` em `/api/v1/content` (scope inválido → 400 `validation_error`).

- [ ] **Step 1: Escrever teste de agregração/contadores (`workspace.test.ts`)**

  Usar Testcontainers + `runMigrations`. Semear:
  - contas `w1`,`w2` (`single_woman`, `w2` desabilitada), `m1` (`single_man`);
  - itens `shared` e `single_woman` ativos/inativos de arquétipo e bait;
  - mídias `single_woman/cover`, `single_woman/random`, `shared/random`, `listo/listo`;
  - runs: 2 não falhos de `single_woman` com `archetype_title`/`bait_body` iguais aos itens, 1 `failed`, 1 de `single_man`, slides com `media_id` (mesma mídia repetida em 2 slides do mesmo run), posts `published` com métricas, `queued`, e post `published` sem métricas.

  Asserts: `GET /api/v1/content/workspaces/single_woman` → merge `shared+role` com `origin` real; tipo vence duplicado case-insensitive; inativos incluídos; contadores da base `single_woman` (exclui `failed` e `single_man`), `avg_views` ignora post sem métrica e é `null` quando nenhum; contadores de itens `shared`/mídias `listo` no tipo são filtrados por `single_woman`; `media.cover` só tipo, `random` tipo+shared com origin, `listo` escopo listo; `shared` workspace devolve `accounts: []`, só itens shared e contadores globais; scope inválido → 400.

- [ ] **Step 2: Implementar `getContentWorkspace` e rota**

  Para tipo: itens `scope IN ('shared', scope)` por `kind`, merge com `mergeContentItems` (shared primeiro, role vence); para shared: só `scope='shared'`. Incluir inativos. Base de runs: tipo `account_role = scope AND status <> 'failed'`; shared: todas as roles com `status <> 'failed'`. Data do uso = `COALESCE(generated_at, created_at)`.
  - Arquétipo: `COUNT/MAX` por `archetype_title = text`; bait: por `bait_body = text`.
  - `published_count`: `tiktok_posts.publish_status = 'published'`; `avg_views`: `AVG(views)` só de publicados com `views>0 OR likes>0 OR comments>0 OR shares>0 OR saves>0`, senão `null`.
  - Mídia: `carousel_slides JOIN carousel_runs`, `uses = COUNT(DISTINCT cs.run_id)`, `last_used_at = MAX(COALESCE(cr.generated_at, cr.created_at))`, filtrado pela base do escopo.
  - Timestamps serializados como ISO string ou `null`; contas do tipo incluem desabilitadas (`id, display_name, enabled, persona`).

- [ ] **Step 3: Rodar testes e commitar**

  Run: `cd backend && DATABASE_URL= NODE_ENV=test npx tsx --test --test-concurrency=1 tests/content/workspace.test.ts`
  Expected: PASS.
  Commit: `feat(content): add per-scope content workspace endpoint with stats`

---

### Task 3: Remover `media_usage` e `tiktok_metrics`

**WDD class:** wiring

**Files:**
- Create: `backend/migrations/013_drop_media_usage.sql`, `backend/migrations/014_drop_tiktok_metrics.sql`
- Modify: `backend/src/domain/media/store.ts`, `backend/src/pipeline/select.ts`, `backend/src/domain/runs/generate.ts`, `backend/src/domain/social/metricsSync.ts`, `backend/tests/media/usage.test.ts`, `backend/tests/social/metricsSync.test.ts`, `backend/tests/db/migrate.test.ts`, demais testes que citam `media_usage`/`tiktok_metrics`

- [ ] **Step 1: Criar migrações**
  ```sql
  -- 013_drop_media_usage.sql
  DROP TABLE IF EXISTS media_usage;
  -- 014_drop_tiktok_metrics.sql
  DROP TABLE IF EXISTS tiktok_metrics;
  ```

- [ ] **Step 2: Derivar uso de mídia dos slides**

  Em `media/store.ts`, remover `recordMediaUsage`; `recentlyUsedFilenames` passa a usar:
  ```sql
  SELECT DISTINCT ma.filename
  FROM carousel_slides cs
  JOIN media_assets ma ON ma.id = cs.media_id
  JOIN carousel_runs cr ON cr.id = cs.run_id
  WHERE (cr.account_role::text = $1::text OR ma.scope::text = $1::text)
    AND cr.status <> 'failed'
    AND COALESCE(cr.generated_at, cr.created_at) >= NOW() - ($2 * INTERVAL '1 day')
  ORDER BY ma.filename ASC
  ```
  Remover `recordMediaUsage` de `generate.ts` e do re-export de `pipeline/select.ts`.

- [ ] **Step 3: Remover escrita de `tiktok_metrics`**

  Em `metricsSync.ts`, remover o `INSERT INTO tiktok_metrics`; manter atualização de `tiktok_posts` (transação pode ficar só com o UPDATE).

- [ ] **Step 4: Atualizar testes**

  - `tests/media/usage.test.ts`: inserir runs + `carousel_slides (run_id, position, storage_path, media_id)` em vez de `recordMediaUsage`; testar janela recente/antiga, isolamento por role, mesmo `media_id` em 2 slides do mesmo run não duplica, run `failed` não conta; `TRUNCATE carousel_slides, carousel_runs, media_assets, accounts`.
  - `tests/social/metricsSync.test.ts`: remover asserts/truncate de `tiktok_metrics`; afirmar só `tiktok_posts` atualizado e `tiktok_sync_runs`.
  - Atualizar todos os `TRUNCATE`/`DELETE` que citam `media_usage` ou `tiktok_metrics` e asserts de `generate.test.ts` que checam `media_usage` para checar `carousel_slides.media_id`.
  - `tests/db/migrate.test.ts`: remover `media_usage`/`tiktok_metrics` de `expectedTables` e a verificação `fk_media_usage_run`.

- [ ] **Step 5: Verificar e commitar**

  Run: `cd backend && npm run build && DATABASE_URL= NODE_ENV=test npx tsx --test --test-concurrency=1 tests/media/usage.test.ts tests/social/metricsSync.test.ts tests/runs/generate.test.ts tests/db/migrate.test.ts`
  Expected: PASS.
  Commit: `refactor(db): drop media_usage and tiktok_metrics and derive media usage from slides`

---

### Task 4: Frontend — tipos/API/queries e painéis reutilizáveis

**WDD class:** scaffold

**Files:**
- Modify: `frontend/src/types.ts`, `frontend/src/api.ts`, `frontend/src/queries.ts`
- Create: `frontend/src/components/content/ItemsPanel.tsx`, `frontend/src/components/content/ArchetypePanel.tsx`, `frontend/src/components/content/BaitsPanel.tsx`, `frontend/src/components/content/MediaLibraryPanel.tsx`, `frontend/src/components/content/CombinationPreview.tsx`

**Interfaces:**
- Produces (`types.ts`):
  ```ts
  export const CONTENT_KINDS = ["archetype","bait"] as const;
  export type ContentKind = (typeof CONTENT_KINDS)[number];
  export interface ContentItem { id: string; scope: ContentScope; kind: ContentKind; text: string; sort_order: number; active: boolean; created_at?: string; updated_at?: string; }
  export interface ContentItemInput { id?: string; text: string; sort_order?: number; active?: boolean; }
  export interface ContentItemStats { uses: number; last_used_at: string | null; published_count: number; avg_views: number | null; }
  export interface WorkspaceContentItem extends ContentItem { origin: ContentScope; stats: ContentItemStats; }
  export interface WorkspaceMediaAsset extends MediaAsset { origin: MediaScope; stats: { uses: number; last_used_at: string | null }; }
  export interface ContentWorkspaceResponse {
    scope: ContentScope;
    accounts: Array<Pick<Account,"id"|"display_name"|"enabled"|"persona">>;
    archetypes: WorkspaceContentItem[];
    baits: WorkspaceContentItem[];
    media: { cover: WorkspaceMediaAsset[]; random: WorkspaceMediaAsset[]; listo: WorkspaceMediaAsset[] };
  }
  ```
- Produces (`api.ts`): `getContentItems(scope?: ContentScope, kind?: ContentKind)`, `putContentItems(scope, kind, items)`, `deleteContentItem(id)`, `getContentWorkspace(scope)`.
- Produces (`queries.ts`): `queryKeys.workspace(scope) = ["content-workspace", scope]`, `queryKeys.contentItems(scope, kind) = ["content-items", scope, kind]`.
- Produces (`ItemsPanel` props):
  ```ts
  export interface ItemsPanelProps {
    kind: ContentKind;
    title: string;
    description: string;
    placeholder: string;
    emptyMessage: string;
    items: WorkspaceContentItem[];        // editáveis no escopo atual
    sharedItems?: WorkspaceContentItem[]; // somente leitura no workspace do tipo
    loading: boolean;
    onSave: (kind: ContentKind, items: ContentItemInput[]) => Promise<void>;
    onEditShared?: () => void;
  }
  ```
- Produces (`MediaLibraryPanel` props):
  ```ts
  export interface MediaLibraryPanelProps {
    title: string;
    description?: string;
    scope: MediaScope;
    categories: readonly MediaCategory[];
    itemsByCategory: Partial<Record<MediaCategory, WorkspaceMediaAsset[]>>;
    sharedItemsByCategory?: Partial<Record<MediaCategory, WorkspaceMediaAsset[]>>;
    loading?: boolean;
    onChanged: () => void;
  }
  ```
- Produces (`CombinationPreview` props): `{ workspace: ContentWorkspaceResponse }`.

- [ ] **Step 1: Adicionar tipos, API e query keys novos** (mantendo os antigos por enquanto para as páginas legadas compilarem).

- [ ] **Step 2: Implementar `ItemsPanel` + wrappers**

  Extrair a lógica de draft/save da `TextsPage` para `ItemsPanel`: lista editável com texto, ativo/inativo, subir/descer, remover, adicionar; badge “Alterações não salvas” e botão salvar; mostra stats por item (`usos`, `última vez`, `publicados`, `média de views` quando houver); `sharedItems` em bloco separado com badge “shared”, inputs desabilitados e botão “Editar em Compartilhado” (`onEditShared`). `ArchetypePanel` chama `ItemsPanel` com `kind="archetype"`, título “Arquétipos” e descrição de títulos/ângulos; `BaitsPanel` com `kind="bait"`, título “Baits” e placeholder de bait.

- [ ] **Step 3: Implementar `MediaLibraryPanel` e `CombinationPreview`**

  `MediaLibraryPanel`: tabs das `categories` recebidas (ex.: cover/random); grade de assets por categoria com `AuthImage`, badge de origem quando `origin !== scope`, stats de uso, badge IA pendente/falha, exclusão via `deleteMedia` (só itens do `scope`), upload em lote reutilizando `uploadMedia`/`namePendingMedia`/compressão/nomeação IA e barra de progresso; `sharedItemsByCategory` aparece separado somente leitura. `onChanged()` é chamado após upload/delete/nomear.
  `CombinationPreview`: botão “Sortear combinação”; escolhe aleatoriamente entre ativos: 1 cover (`media.cover`), 3–4 random (`media.random`), 1 listo (`media.listo`), 1 arquétipo e 1 bait; renderiza capa + miniaturas + título + bait; alerta se pool ativo insuficiente; não faz chamadas de rede.

- [ ] **Step 4: Verificar build e commitar**

  Run: `npm --prefix frontend run build`
  Expected: PASS (tsc + vite).
  Commit: `feat(frontend): add reusable content workspace panels`

---

### Task 5: Frontend — página por escopo, navegação e remoção das telas antigas

**WDD class:** dense

**Files:**
- Create: `frontend/src/tabs/ContentWorkspacePage.tsx`
- Delete: `frontend/src/tabs/settings/TextsPage.tsx`, `frontend/src/tabs/settings/MediaPage.tsx`
- Modify: `frontend/src/navigation.ts`, `frontend/src/tabLoaders.ts`, `frontend/src/App.tsx`, `frontend/src/components/Sidebar.tsx`, `frontend/src/types.ts`, `frontend/src/api.ts`, `frontend/src/queries.ts`

**Interfaces:**
- Produces (`navigation.ts`):
  ```ts
  // NavTab = "desempenho" | "galeria" | "contas" | "tipos" | "compartilhado" | "rotina"
  export function workspaceUrl(scope: ContentScope): string; // shared -> /compartilhado; role -> /tipos/<role>
  export interface ResolvedLocation { tab: NavTab; runId?: string; workspaceScope?: ContentScope; url: string; }
  ```
  `/tipos/<role>` válido resolve `tab: "tipos"`, `workspaceScope: role`; `/compartilhado` resolve `tab: "compartilhado"`, `workspaceScope: "shared"`; `/textos`, `/midias` e `?tab=textos|midias` resolvem para `/compartilhado`; role inválido cai no comportamento atual de rota desconhecida.
- Produces (`ContentWorkspacePage` props): `{ scope: ContentScope; onSelectScope: (scope: ContentScope) => void }`.
- Produces (`SidebarProps`): `currentTab`, `workspaceScope?`, `onSelectTab`, `onSelectWorkspace(scope)`, `onNavigate?`, `onClose?`.

- [ ] **Step 1: Implementar `ContentWorkspacePage`**

  `useQuery({ queryKey: queryKeys.workspace(scope), queryFn: () => getContentWorkspace(scope) })`. Invalidar `workspace(scope)`, `contentItems(scope, kind)` e mídias relevantes ao salvar/mudar mídia.
  - **Tipo (`scope !== "shared"`):** `PageHeader` com `ROLE_LABELS[scope]`; lista compacta de contas (`workspace.accounts`); `MediaLibraryPanel` `scope={scope}` `categories={["cover","random"]}` com `sharedItemsByCategory={{ random: random shared }}`; `ArchetypePanel` com `items = archetypes.filter(scope)` e `sharedItems = filter(shared)`; `BaitsPanel` idem; `CombinationPreview`.
  - **Compartilhado:** `MediaLibraryPanel` para `scope="shared" categories={["random"]}`; `MediaLibraryPanel` para `scope="listo" categories={["listo"]}`; `ArchetypePanel` e `BaitsPanel` com `scope="shared"` e todos os itens editáveis; sem contas/prévia.
  - `onSave` chama `putContentItems(scope, kind, items)` e invalida queries; itens shared no tipo nunca entram no payload (mostrados somente leitura).
  - Link/botão “Editar em Compartilhado” chama `onSelectScope("shared")`.

- [ ] **Step 2: Atualizar roteamento, App e Sidebar**

  `NAV_TABS`/`TAB_PATHS`: removem `textos`/`midias`, adicionam `tipos: "/tipos"`, `compartilhado: "/compartilhado"`. Sidebar grupo “Conteúdo”: “Compartilhado & Listo” (`/compartilhado`) e quatro itens de tipo (`workspaceUrl(role)`) com labels `ROLE_LABELS`; ativo por `currentTab` + `workspaceScope`. `App.tsx`: lazy `ContentWorkspacePage`, estado `workspaceScope`, `navigateToWorkspace(scope)` atualiza tab/escopo e URL, `navigateToTab("tipos")` etc.; `TAB_TITLES` para `tipos: "Conteúdo dos Tipos"` e `compartilhado: "Compartilhado & Listo"`; `useEffect` de normalização redireciona URLs antigas via `initial.url`. `tabLoaders` aponta ambos para `ContentWorkspacePage`.

- [ ] **Step 3: Limpar tipos/API legados**

  Remover de `types.ts` `Archetype`, `Bait`, inputs antigos e `resolveDefaultScope`; remover de `api.ts` `get/put/deleteArchetype*` e `get/put/deleteBait*`; remover query keys antigas `archetypes`/`baits`. Atualizar qualquer import restante (`grep -rn "Archetype\|Bait\|getArchetypes\|getBaits\|ScopeTabs\|resolveDefaultScope" frontend/src`).

- [ ] **Step 4: Verificar build e commitar**

  Run: `npm --prefix frontend run build && grep -rn "TextsPage\|MediaPage\|/textos\|/midias" frontend/src`
  Expected: build PASS; grep só encontra redirecionamentos em `navigation.ts`.
  Commit: `feat(frontend): replace texts/media pages with per-type content workspaces`

---

### Task 6: Rotina — plano derivado + `routine_slots`

**WDD class:** dense

**Files:**
- Create: `backend/migrations/016_routine_slots.sql`, `backend/src/domain/automation/types.ts`, `backend/tests/db/automation-schema.test.ts` (substitui/ajusta `migration-004.test.ts` se necessário)
- Modify: `backend/src/domain/automation/{planner,slots,ticker,approve}.ts`, `backend/src/domain/runs/{store,schemas}.ts`, `backend/src/domain/social/polling.ts`, `frontend/src/types.ts` (remover `auto_post_slot_id` de `CarouselRun`)
- Modify tests: `backend/tests/automation/{planner,ticker,approval,routes}.test.ts`, `backend/tests/social/polling.test.ts`, `backend/tests/runs/buffer-dispatched-at.test.ts`, `backend/tests/db/migration-004.test.ts`, truncates com `auto_post_slots`

**Interfaces:**
- Produces (`types.ts`):
  ```ts
  export type SlotStatus = "pending" | "running" | "awaiting_approval" | "done" | "failed" | "skipped";
  export type SlotChannel = "zernio" | "telegram" | "social";
  export interface PlannedSlot {
    slot_date: string; window_id: string; account_id: string;
    account_display_name: string; account_enabled: boolean; channel: SlotChannel;
    scheduled_at: Date; window_end: Date;
  }
  export interface RoutineSlot {
    id: string; slot_date: string; window_id: string; account_id: string;
    status: SlotStatus; attempts: number; scheduled_at: Date; window_end: Date;
    run_id: string | null; last_error: string | null;
    started_at: Date | null; approved_at: Date | null; finished_at: Date | null;
    created_at: Date; updated_at: Date;
  }
  ```
- Produces (`planner.ts`):
  ```ts
  export function resolvePlannedChannel(account: { external_account_id?: string | null; social_provider?: string | null }): SlotChannel;
  export function deterministicSlotTime(input: { date: string; windowId: string; accountId: string; windowStart: Date; windowEnd: Date }): Date;
  export function buildDailyPlan(input: {
    date: string; timezone: string; enabled: boolean; windows: PostWindow[]; countPerDay: number;
    accounts: Array<{ id: string; display_name?: string | null; enabled: boolean; auto_post_enabled?: boolean; external_account_id?: string | null; social_provider?: string | null }>;
  }): PlannedSlot[];
  export async function loadDailyPlan(options: { date?: string; pool?: Pool; now?: Date }): Promise<{ date: string; timezone: string; enabled: boolean; slots: PlannedSlot[] }>;
  ```
- Produces (`slots.ts`): `claimNextSlot(options: { now: Date; plan: PlannedSlot[]; slotDate: string }, pool?: Pool): Promise<RoutineSlot | null>`; mantém `getSlotById`, `updateSlot` (sem `channel`), `getSlotByRunId` (só `routine_slots.run_id`), `handleSlotRetry`, `expireAwaitingApprovalSlots`, `failStaleRunningSlots`, `getAutomationSchedule`, `isValidDateString`; `listSlotsByDate` passa a listar `routine_slots` persistidos; remove `insertSlots`, `expireOverduePendingSlots` e `ensureDailyPlan`.

- [ ] **Step 1: Criar migração 016**
  ```sql
  CREATE TABLE routine_slots (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    slot_date DATE NOT NULL,
    window_id TEXT NOT NULL,
    account_id TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
    status TEXT NOT NULL DEFAULT 'pending'
      CHECK (status IN ('pending','running','awaiting_approval','done','failed','skipped')),
    attempts INT NOT NULL DEFAULT 0,
    scheduled_at TIMESTAMPTZ NOT NULL,
    window_end TIMESTAMPTZ NOT NULL,
    run_id UUID REFERENCES carousel_runs(id) ON DELETE SET NULL,
    last_error TEXT,
    started_at TIMESTAMPTZ,
    approved_at TIMESTAMPTZ,
    finished_at TIMESTAMPTZ,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    UNIQUE (slot_date, window_id, account_id)
  );
  CREATE INDEX routine_slots_status_due ON routine_slots (status, scheduled_at);
  CREATE INDEX routine_slots_date ON routine_slots (slot_date, scheduled_at);

  INSERT INTO routine_slots (slot_date, window_id, account_id, status, attempts, scheduled_at, window_end, run_id, last_error, started_at, approved_at, finished_at, created_at, updated_at)
  SELECT s.slot_date, s.window_id, s.account_id, s.status, s.attempts, s.scheduled_at, s.window_end,
         COALESCE(s.run_id, r.id), s.last_error, s.started_at, s.approved_at, s.finished_at, s.created_at, s.updated_at
  FROM auto_post_slots s
  LEFT JOIN carousel_runs r ON r.auto_post_slot_id = s.id
  WHERE COALESCE(s.run_id, r.id) IS NOT NULL
     OR s.attempts > 0
     OR s.status IN ('running', 'awaiting_approval')
  ON CONFLICT DO NOTHING;

  DROP TABLE auto_post_slots;
  ALTER TABLE carousel_runs DROP COLUMN IF EXISTS auto_post_slot_id;
  ```

- [ ] **Step 2: Implementar planner puro e store `routine_slots`**

  - `deterministicSlotTime`: `sha256(`${date}|${windowId}|${accountId}|${windowStart.toISOString()}|${windowEnd.toISOString()}`)`, usar primeiros 4 bytes como uint32/2^32, `start = windowStart`, `end = windowEnd - 60_000`, `floorMinute(start + floor(frac * (end - start)))`; clamp em `end`.
  - `buildDailyPlan`: se `!enabled` retorna `[]`; usa `windows.slice(0, countPerDay)`; contas recebidas (load filtra `enabled=true AND auto_post_enabled=true`); para cada janela/conta gera `PlannedSlot` com `windowStart/End = zonedTimeToUtc(date, start/end, timezone)`, canal via `resolvePlannedChannel`; ordena por `scheduled_at ASC, account_id ASC`; horário de cada conta não depende das demais.
  - `loadDailyPlan`: lê settings, resolve tz/date/windows/count/enabled (mesma regra booleana atual de `auto_dispatch_enabled`), busca contas elegíveis ordenadas por `created_at, id`, chama `buildDailyPlan`.
  - `claimNextSlot`: carrega linhas persistidas do `slot_date`, monta candidatos do plano com `effectiveTime = existing?.status === "pending" ? existing.scheduled_at : planned.scheduled_at`, ordena; para cada um: se linha existente `pending` devida (`scheduled_at <= now`, `window_end - now >= 5min`) faz UPDATE atômico para `running, attempts+1, started_at=now`; se não existe linha, exige `planned.scheduled_at <= now` e `window_end - now >= 5min`, insere `running` com `attempts=1, scheduled_at=planned.scheduled_at, window_end=planned.window_end, started_at=now` com `ON CONFLICT DO NOTHING RETURNING *`; janela encerrada/`<5min`/futuro são ignorados; primeiro que reivindicar retorna `RoutineSlot`.
  - `getAutomationSchedule`: para data `< today` (no tz) retorna somente linhas persistidas; para hoje/futuro carrega `loadDailyPlan` e faz overlay por `(window_id, account_id)`; slot planejado sem linha: status `skipped`/`janela encerrada` se `window_end <= now`, `skipped`/`janela sem tempo hábil` se restar `<5min`, senão `pending`; `id = planned:${date}:${windowId}:${accountId}`, `attempts=0`, `run_id=null`; linhas persistidas fora do plano entram também; ordena por `scheduled_at, id`; `channel` derivado da conta via `resolvePlannedChannel`.

- [ ] **Step 3: Ajustar ticker, approve, runs e polling**

  `ticker.ts`: `executeSlot` opera em `RoutineSlot` sem `channel` (remove `updateSlot({channel})`), remove `UPDATE carousel_runs SET auto_post_slot_id`; `runAutomationTick` deixa de chamar `ensureDailyPlan`; quando enabled, `loadDailyPlan({date: slotDate, pool, now})` e `claimNextSlot({now, plan, slotDate}, pool)`. `approve.ts`: `UPDATE routine_slots` no claim; mantém statuses/idempotência/retry. `runs/{schemas,store}.ts`: remover `auto_post_slot_id`. `social/polling.ts`: substituir `cr.auto_post_slot_id` nas queries por `EXISTS (SELECT 1 FROM routine_slots rs WHERE rs.run_id = cr.id) AS from_auto_schedule`; `shouldNotify = Boolean(row.from_auto_schedule && !row.notified_at)`.

- [ ] **Step 4: Reescrever/atualizar testes de automação**

  - `planner.test.ts`: testar `buildDailyPlan`/`deterministicSlotTime` puro: 3 contas em 07–09 → 3 slots dentro da janela, um por conta; horários determinísticos e não mudam ao adicionar/remover outra conta; enabled=false → `[]`; countPerDay limita janelas; `loadDailyPlan` filtra contas disabled/auto_post_enabled=false.
  - `ticker.test.ts`: adaptar setup para criar slots via `claimNextSlot`/insert direto em `routine_slots`; testarclaim de 1 por tick, dois ticks executam dois, terceiro `ran:false`; slot atrasado com janela aberta roda; `<5min`/encerrado não roda; conta desabilitada após claim → skipped; retry/falha/notificações preservados; remover dependência de `insertSlots`/`auto_post_slots`.
  - `routes.test.ts`: schedule para hoje sem linhas persistidas retorna plano calculado com `pending`/`skipped` corretos e não cria linhas; data passada retorna só persistidos; shape `channel`/`account_display_name`/`run_status`/`post_status`; settings validation permanece.
  - `approval.test.ts`: inserir `routine_slots` awaiting_approval ligado por `run_id` (sem `auto_post_slot_id`) e testar approve/idempotência/expiração/retry.
  - `social/polling.test.ts`: criar `routine_slots` com `run_id` em vez de `auto_post_slot_id`; manual sem linha continua silencioso. `runs/buffer-dispatched-at.test.ts`: remover teste de `auto_post_slot_id`. `migration-004.test.ts`/novo schema test: afirmar `routine_slots` existe com colunas/índices/unique e `auto_post_slots`/`auto_post_slot_id` não existem. Atualizar todos os truncates para `routine_slots` e remover `auto_post_slots`.

- [ ] **Step 5: Verificar e commitar**

  Run: `cd backend && npm run build && DATABASE_URL= NODE_ENV=test npx tsx --test --test-concurrency=1 tests/automation/*.test.ts tests/social/polling.test.ts tests/runs/buffer-dispatched-at.test.ts tests/db/migration-004.test.ts`
  Expected: PASS.
  Commit: `refactor(automation): derive daily plan and store only routine slot state`

---

### Task 7: Teste de migração com dados legados e verificação final

**WDD class:** wiring

**Files:**
- Create: `backend/tests/db/migrations-data.test.ts`
- Modify: `README.md` se citar fluxos/tabelas removidos; qualquer ajuste residual encontrado pelo grep

- [ ] **Step 1: Escrever teste de migração com dados legados**

  Em Testcontainers: copiar `migrations/` para diretório temporário só com arquivos `< "012"`, rodar `runMigrations(pool, dir011)`; inserir via SQL:
  - `archetypes` e `baits` (incluindo dois baits duplicados no mesmo scope e `family`);
  - `carousel_runs` com `bait_body` e outro só com `bait_seed`/`bait_family`;
  - `auto_post_slots`: um `done` com `run_id`, um `running` sem `run_id` ligado por `carousel_runs.auto_post_slot_id`, um `pending` com `attempts=1`, um `pending` `attempts=0` sem run, um `skipped` sem run; também `media_usage` e `tiktok_metrics` com uma linha cada.
  Copiar restante das migrações para o diretório e rodar `runMigrations(pool, allDir)`.

  Asserts: `content_items` tem os arquétipos/baits deduplicados e sem colunas `family/theme`; `archetypes`/`baits`/`media_usage`/`tiktok_metrics`/`auto_post_slots` não existem; `carousel_runs.bait_body` contém o seed copiado no run só com seed e `bait_seed`/`bait_family` não existem; `routine_slots` tem 3 linhas preservadas (done, running com run_id resolvido pelo vínculo reverso, pending retry com attempts=1) e nenhuma linha para pending inicial/skipped sem run; `carousel_runs.auto_post_slot_id` não existe.

- [ ] **Step 2: Rodar suíte completa e build**

  Run: `npm test && npm run build`
  Expected: todos os testes PASS; build backend + frontend PASS.

- [ ] **Step 3: Auditoria final**

  Run: `grep -rn "archetypes\|domain/baits\|media_usage\|tiktok_metrics\|auto_post_slots\|auto_post_slot_id\|bait_family\|bait_seed\|intriga\|theme" backend/src backend/scripts frontend/src config README.md`
  Expected: nenhuma referência viva a tabelas/campos/fluxos removidos (podem restar apenas referências históricas em migrações antigas/testes de migração). Verificar manualmente README/rotas antigas.

- [ ] **Step 4: Commitar**

  Commit: `test(db): verify legacy data migration and final cleanup`
