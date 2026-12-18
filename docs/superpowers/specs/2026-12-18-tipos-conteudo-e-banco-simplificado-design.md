# Design: Tipos, Conteúdo Unificado e Banco Enxuto

**Data:** 2026-12-18
**Status:** Proposto para aprovação
**Substitui:** `2026-12-18-estudio-do-tipo-design.md`

## Intenção & Porquê

Hoje o pool de conteúdo é editado em duas telas separadas (`/textos` e `/midias`) que repetem o mesmo seletor de escopo. Arquétipos e baits vivem em tabelas diferentes, mas têm praticamente a mesma forma; o banco ainda guarda dados deriváveis (`media_usage`), dados que ninguém lê (`tiktok_metrics`) e um plano diário materializado (`auto_post_slots`) que duplica estado e vínculos.

O operador pensa por **tipo** (`single_man`, `single_woman`, `couple_men`, `couple_women`): quer abrir o tipo e cuidar de tudo que aquele tipo consome — imagens e textos — no mesmo lugar. O conteúdo `shared` e a marca `listo` são transversais e ganham uma entrada própria.

## Objetivos

1. **Menu por tipo:** quatro entradas na sidebar (Homem Solteiro, Mulher Solteira, Casal Homens, Casal Mulheres), cada uma abrindo um workspace do tipo.
2. **Entrada separada “Compartilhado & Listo”:** edita arquétipos/baits `shared`, mídias `shared` e mídias `listo`. As telas `Textos` e `Mídias` deixam de existir como menus.
3. **Edição completa no workspace:** imagens (upload, remoção, nomeação pendente, ativação) e textos (arquétipos e baits) do escopo na mesma página.
4. **Pool efetivo visível:** o workspace do tipo mostra itens `shared` que também são usados por ele, com badge e somente leitura, e um atalho para a entrada compartilhada. Itens do tipo são editáveis ali.
5. **Padronização de arquétipos e baits:** uma única tabela, um único conjunto de rotas e um único modelo de edição. Os dois têm exatamente os mesmos campos: `text`, `sort_order`, `active` e `kind`. Sem `family` e sem `theme`.
6. **Contadores por item:** usos, última utilização e, para textos, publicados e média de views. Sem janela de tempo (all-time).
7. **Prévia local:** “Sortear combinação” no workspace do tipo escolhe capa, randoms, listo, arquétipo e bait ativos do pool efetivo, sem gerar carrossel.
8. **Banco enxuto:** unificar conteúdo, derivar uso de mídia dos slides, remover métricas não lidas, colapsar as colunas de bait do run e substituir o plano materializado de slots por plano derivado + estado mínimo.

## Não-Objetivos

- Não mudar seleção de imagens/arquétipos, render, dispatch, Zernio ou rotina de publicação, exceto pelas consultas/tabelas renomeadas.
- Não importar/capturar posts virais nem gerar arquétipos/baits por IA.
- Não manter o fluxo de intriga/sementes: o bait volta a ser o gatilho simples de antes (ver §6).
- Não criar kits por conta, novos tipos/roles nem mudar o modelo de `persona`.
- Não adicionar histórico de métricas por post (o `tiktok_metrics` atual não é lido; sai).
- Não redesenhar Galeria, Desempenho ou Rotina além do necessário para os novos nomes de campos/tabelas.
- Não implementar edição de `shared`/`listo` dentro do workspace do tipo; esses itens são somente leitura ali.

## Abordagens Consideradas

### Navegação e edição

- **A. Manter Textos/Mídias e adicionar filtro por tipo:** menos trabalho, mas mantém a duplicação que motivou o pedido.
- **B. Uma única tela “Conteúdo” com seletor de tipo:** reduz a sidebar, porém o pedido é explicitamente um menu por tipo.
- **C. Quatro workspaces de tipo + uma entrada compartilhada (escolhida):** cada tipo tem seu lugar; `shared`/`listo` ficam separados e o pool efetivo aparece com origem.

### Modelo de conteúdo

- **A. Manter `archetypes` e `baits` separados e só padronizar a UI:** menor risco, mas não resolve a duplicação de store, rotas e testes.
- **B. Unificar em `content_items` com `kind` (escolhida):** uma tabela, um CRUD e os mesmos campos para os dois tipos. A seleção lê o mesmo conteúdo, sem metadados de agrupamento.
- **C. Uma tabela genérica com `metadata JSONB`:** simples de criar, ruim de consultar/validar. Descartada.

### Agendamento (`auto_post_slots`)

- **A. Manter como está:** plano diário materializado para todas as contas/janelas, inclusive slots que nunca vão rodar, com vínculo duplicado slot↔run.
- **B. Plano derivado + tabela fina de estado (escolhida):** o dia é calculado sob demanda; só vira linha o slot que realmente entrou em execução, aprovação, retry ou estado terminal.
- **C. Remover qualquer persistência:** perderia tentativas, aprovação pendente, retry e recuperação de execução travada. Descartada.

## Decisões

### 1. Banco: `content_items` no lugar de `archetypes` + `baits`

Migração `012_content_items.sql`:

```sql
CREATE TYPE content_kind AS ENUM ('archetype', 'bait');

CREATE TABLE content_items (
  id          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  scope       content_scope NOT NULL,
  kind        content_kind NOT NULL,
  text        TEXT NOT NULL,
  sort_order  INT NOT NULL DEFAULT 0,
  active      BOOLEAN NOT NULL DEFAULT true,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE UNIQUE INDEX content_items_archetype_title_unique
  ON content_items (scope, text) WHERE kind = 'archetype';

CREATE INDEX content_items_scope_kind_order
  ON content_items (scope, kind, sort_order, created_at, id);
```

Migração copia `archetypes` (`kind='archetype'`, `text=title`) e `baits` (`kind='bait'`, `text=body`, descartando `family`), deduplicando baits por `scope + text` exato se houver duplicata (mantém o primeiro por `sort_order, created_at, id`), depois remove as tabelas antigas. Não há seed novo: `scripts/seed-from-legacy.ts` passa a escrever via novo store.

### 2. Backend: rotas unificadas de conteúdo

Novo módulo `domain/content/items/` (schemas, store, routes), registrado em `app.ts` sob `/api/v1/content`:

- `GET /api/v1/content/items?scope=<scope>&kind=<archetype|bait>` — lista ordenada.
- `PUT /api/v1/content/items` — body `{ scope, kind, items: [{ id?, text, sort_order?, active? }] }`.
- `DELETE /api/v1/content/items/:id` — remove um item.

Regras de `PUT` (mesmo comportamento de `replace*ForScope` atual):

- Item com `id` existente no mesmo `scope + kind` é atualizado; caso contrário, procura por `text` exato no mesmo `scope + kind` e atualiza; senão insere com UUID novo.
- Itens do par `scope + kind` que não vieram no payload são removidos.
- `sort_order` ausente usa o índice; `active` ausente usa `true`.
- `text` é `trim` e obrigatório; duplicados no mesmo payload são rejeitados.

As rotas antigas `/api/v1/archetypes` e `/api/v1/baits` e seus arquivos de store/schemas saem. O contrato externo é a SPA deste repositório; testes e script de seed são atualizados. `GET /api/v1/content/workspaces/:scope` (abaixo) é a leitura agregada usada pelas telas.

### 3. Backend: workspace agregado por escopo

Novo `domain/content/workspace.ts` + rota `GET /api/v1/content/workspaces/:scope`, com `scope` em `shared | single_man | single_woman | couple_men | couple_women`.

Resposta:

```json
{
  "scope": "single_woman",
  "accounts": [
    { "id": "...", "display_name": null, "enabled": true, "persona": "..." }
  ],
  "archetypes": [
    {
      "id": "...", "scope": "single_woman", "origin": "type",
      "text": "...", "sort_order": 0, "active": true,
      "stats": { "uses": 12, "last_used_at": "...", "published_count": 4, "avg_views": 1820 }
    }
  ],
  "baits": [
    {
      "id": "...", "scope": "shared", "origin": "shared",
      "text": "...", "sort_order": 0, "active": true,
      "stats": { "uses": 3, "last_used_at": "...", "published_count": 1, "avg_views": 900 }
    }
  ],
  "media": {
    "cover":  [ { "...MediaAsset": "...", "origin": "type", "stats": { "uses": 5, "last_used_at": "..." } } ],
    "random": [ { "...MediaAsset": "...", "origin": "type|shared", "stats": { "uses": 8, "last_used_at": "..." } } ],
    "listo":  [ { "...MediaAsset": "...", "origin": "listo", "stats": { "uses": 2, "last_used_at": "..." } } ]
  }
}
```

Regras de montagem:

- **Tipo:** arquétipos/baits efetivos = `shared + role`, usando as regras atuais de merge (tipo vence em duplicidade por texto normalizado); incluir inativos. `origin` é o `scope` real da linha.
- **Compartilhado:** sem merge; apenas `scope='shared'` em textos e mídia `random`, mais mídias `scope='listo'`. `accounts` retorna `[]`.
- **Mídias:** `cover` = tipo, categoria `cover`; `random` = tipo + `shared`, categoria `random`; `listo` = escopo `listo`, categoria `listo` (somente leitura no tipo, editável no compartilhado). Incluir inativas com flag `active`.
- **Contas:** contas com `role = scope`, incluindo desabilitadas. No workspace `shared`, lista vazia.

#### Contadores

Base de runs de um tipo: `carousel_runs.account_role = :scope AND status <> 'failed'`, data do uso = `COALESCE(generated_at, created_at)`. No workspace `shared`, a base são todos os runs não falhos (todas as roles). **Todo item exibido no workspace de um tipo usa a base daquele tipo — inclusive itens `shared` e imagens `listo` mostrados ali (somente leitura).** No workspace `shared`, os contadores são globais (todas as roles).

- **Arquétipo:** agrupa por `archetype_title = text`; `uses`, `last_used_at`, `published_count`, `avg_views`.
- **Bait:** agrupa por `bait_body = text`; mesmos campos do arquétipo.
- **Imagem:** derivado de `carousel_slides` (`media_id`) + `carousel_runs`, filtrado pela base do escopo: `uses = COUNT(DISTINCT cs.run_id)`, `last_used_at = MAX(COALESCE(cr.generated_at, cr.created_at))`.
- **Publicados:** somente `tiktok_posts.publish_status = 'published'`. `published_count` conta todos; `avg_views` é `AVG(views)` apenas sobre publicados com alguma métrica (`views > 0 OR likes > 0 OR comments > 0 OR shares > 0 OR saves > 0`), senão `null`.
- **Imagens não têm** `published_count`/`avg_views`.

Títulos/baits editados depois do uso perdem o match histórico por texto; aceito (mesmo comportamento de hoje).

### 4. Banco: remover `media_usage`

`carousel_slides` já guarda `media_id` + `run_id`; `media_usage` é derivável. Migração `013_drop_media_usage.sql` remove a tabela.

Mudanças:

- `recordMediaUsage(...)` e a chamada em `generateOneCarousel` saem.
- `recentlyUsedFilenames` passa a consultar `carousel_slides JOIN carousel_runs`, usando `COALESCE(cr.generated_at, cr.created_at)` como data e mantendo o filtro por role/scope.
- Contadores de mídia usam a mesma derivação.
- Slides sem `media_id` (não resolvidos) não contam; é o mesmo universo que entrava em `media_usage`.

### 5. Banco: remover `tiktok_metrics`

Nenhuma query lê a tabela; `tiktok_posts` já guarda a métrica atual. Migração `014_drop_tiktok_metrics.sql` remove a tabela e o `INSERT` em `metricsSync` sai. Testes que verificavam o snapshot passam a verificar só a atualização de `tiktok_posts`.

### 6. Banco e geração: bait simples, como antes da intriga

**Sem `family` e sem `theme` em lugar nenhum, e sem `bait_seed`/`bait_family` no run.** O bait volta a ser o gatilho simples de antes: uma lista plana de frases (`content_items.kind='bait'`), vinda apenas de `config/baits.json`. O fluxo de intriga (sementes, famílias e geração automática de frase) é aposentado.

Migração `015_restore_simple_bait.sql`:

```sql
-- Preserva o texto de runs antigos de intriga que só tinham semente.
UPDATE carousel_runs SET bait_body = bait_seed WHERE bait_body IS NULL AND bait_seed IS NOT NULL;
ALTER TABLE carousel_runs DROP COLUMN bait_seed, DROP COLUMN bait_family;
```

`carousel_runs.bait_body` continua sendo o único campo de bait do run (não cria `bait_text`). Runs antigos sem `bait_body` nem `bait_seed` ficam sem bait; aceito.

Mudanças na seleção e no prompt:

- `selectCarousel`/`CarouselSelection`: volta a ter só `baitTrigger: string | null` (como antes da intriga). Remove `baitFamily`, `baitSeed`, `lastBaitFamily`, `pickIntrigaFamily`, `pickIntrigaSeed`, `intrigaSeedKey`, `intrigaUsageEntry`, `recentlyUsedIntrigaSeeds`, `lastIntrigaBaitFamily`, `INTRIGA_FAMILIES`/`PRIMARY_INTRIGA_FAMILIES` e `domain/baits/families.ts`.
- Comportamento restaurado: se houver baits ativos no pool efetivo, com probabilidade de 50% o post escolhe um bait aleatório evitando repetir os usados recentemente da conta (`carousel_runs.bait_body` dos últimos `USAGE_DAYS`); nos outros 50% (ou sem baits ativos) segue sem bait. Sem pool de intriga, não há geração automática de bait.
- `generateOneCarousel` grava `bait_body = selection.baitTrigger`; `buildCopyRequest`/adapters recebem só `baitTrigger`.
- Prompt (`pipeline/prompts.ts`): remove o bloco “FAMÍLIAS DE INTRIGA” e todas as regras de intriga/semente. Volta a regra simples de antes: **BAIT DE COMENTÁRIO (1 SLIDE ALEATÓRIO)** — se vier `TEMA DO BAIT`, escolhe o slide aleatório que fizer mais sentido, encaixa de forma natural e misteriosa sem explicar, bait é o único assunto do slide e não mistura com finanças/compras; se não vier, não inventa. `buildUserPrompt` volta a receber só `baitTrigger` e usa `BAIT PARA INSERIR EM UM DOS SLIDES ALEATÓRIOS (encaixe apenas onde fizer sentido natural): <bait>` ou `SEM BAIT NESTE POST...`.
- `carousel_runs` (schemas/store/API), `tiktok`/`social` e frontend (Galeria, RunCard, Performance, PerformanceCard) seguem usando só `bait_body`; o histórico de baits lê `bait_body` e compara por texto.
- `scripts/seed-from-legacy.ts` lê apenas `config/baits.json` para baits `shared` (deduplicando por texto normalizado). `config/intriga.json` deixa de ser lido e é removido do repositório.

### 7. Banco: plano derivado + `routine_slots` fina

O plano diário deixa de ser materializado. Uma função pura calcula, para uma data e timezone, os slots planejados a partir de:

- `app_settings.auto_post_windows` e `auto_post_count_per_day`;
- contas `enabled = true AND auto_post_enabled = true`;
- horário determinístico por `(slot_date, window_id, account_id, início/fim da janela)`, independente dos demais participantes: adicionar/desabilitar outra conta não move o horário das existentes; mudar janelas/contagem em `app_settings` afeta apenas slots ainda não executados (slots já persistidos em `routine_slots` permanecem como estão).

O workspace do tipo não muda: a Rotina continua mostrando os mesmos horários, contas e estados.

Migração `016_routine_slots.sql` cria a tabela fina e migra o histórico útil:

```sql
CREATE TABLE routine_slots (
  id          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  slot_date   DATE NOT NULL,
  window_id   TEXT NOT NULL,
  account_id  TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  status      TEXT NOT NULL DEFAULT 'pending'
              CHECK (status IN ('pending', 'running', 'awaiting_approval', 'done', 'failed', 'skipped')),
  attempts    INT NOT NULL DEFAULT 0,
  scheduled_at TIMESTAMPTZ NOT NULL, -- horário efetivo / próximo retry
  window_end  TIMESTAMPTZ NOT NULL,
  run_id      UUID REFERENCES carousel_runs(id) ON DELETE SET NULL,
  last_error  TEXT,
  started_at  TIMESTAMPTZ,
  approved_at TIMESTAMPTZ,
  finished_at TIMESTAMPTZ,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (slot_date, window_id, account_id)
);

CREATE INDEX routine_slots_status_due ON routine_slots (status, scheduled_at);
CREATE INDEX routine_slots_date ON routine_slots (slot_date, scheduled_at);
```

Migração copia de `auto_post_slots` apenas linhas com estado real: `run_id` preenchido (direto ou via `carousel_runs.auto_post_slot_id`), `attempts > 0`, ou `status IN ('running', 'awaiting_approval')`. Slots planejados que nunca rodaram (`pending` com `attempts = 0` e sem `run_id`, `skipped` por janela/conta) são descartados; o plano derivado os recria na leitura. Um `pending` de retry (`attempts > 0`) é preservado. Depois remove `auto_post_slots` e `carousel_runs.auto_post_slot_id`.

Mudanças de comportamento:

- `GET /automation/schedule`: para hoje/futuro, retorna o plano derivado com overlay de `routine_slots`; para datas passadas, retorna apenas `routine_slots` persistidos (não recalcula histórico com a configuração atual). No plano de hoje, slot planejado sem linha cujo horário já passou mas cuja janela ainda está aberta aparece como `pending` (atrasado); slot sem linha em janela já encerrada aparece como `skipped` (“janela encerrada”). Slots com linha usam o estado persistido.
- `claimNextSlot` calcula o próximo slot devido do dia (mais antigo primeiro), cria a linha `routine_slots` com `status='running'` (ou reivindica uma linha `pending` de retry) e incrementa `attempts`. Slot planejado atrasado com a janela ainda aberta é elegível (recuperação após queda/startup no meio da janela); se restar menos de 5 minutos para `window_end`, não é reivindicado e aparece como `skipped` (“janela sem tempo hábil”). Janela encerrada nunca é reivindicada.
- `executeSlot`/`approveBufferRun` usam `routine_slots.run_id` como vínculo único; `getSlotByRunId` deixa de consultar `carousel_runs.auto_post_slot_id`.
- Canal sai da tabela: é sempre derivado da conta (`resolvePlannedChannel`) e o histórico fica em `dispatch_events`.
- Retry continua: `attempts < 2` e `now + 5min < window_end` → `status='pending'`, `scheduled_at = now + 5min`; senão `failed`.
- Execução travada, expiração de aprovação e retomada no boot continuam iguais sobre a tabela fina.
- Conta desabilitada/desativada após o plano não gera linha se ainda não rodou; se já foi reivindicada, `executeSlot` marca `skipped`.

### 8. Frontend: sidebar e rotas

- `NavTab` perde `textos` e `midias`; ganha `tipos` e `compartilhado`.
- Sidebar, grupo “Conteúdo”:
  - **Compartilhado & Listo** → `/compartilhado`
  - **Homem Solteiro** → `/tipos/single_man`
  - **Mulher Solteira** → `/tipos/single_woman`
  - **Casal Homens** → `/tipos/couple_men`
  - **Casal Mulheres** → `/tipos/couple_women`
- `navigation.ts`: rotas dinâmicas `/tipos/:role`; o item do tipo correspondente fica ativo. `/textos` e `/midias` (e `?tab=textos|midias`) redirecionam para `/compartilhado`.
- Uma única página lazy `ContentWorkspacePage` recebe `scope` (`shared` ou role) e desenha:
  - **workspace do tipo:** cabeçalho com contas do tipo; seções Imagens (cover/random), Arquétipos, Baits; contadores; prévia;
  - **workspace compartilhado:** textos `shared`, mídias `shared/random` e mídias `listo`; sem contas nem prévia.
- `App.tsx`, `tabLoaders.ts`, `Sidebar.tsx`, `TAB_TITLES` e `ResolvedLocation` acompanham o novo par `(tab, scope)`.
- `TextsPage.tsx` e `MediaPage.tsx` são removidos; seus painéis viram componentes reutilizáveis:
  - `MediaLibraryPanel` (upload em lote com preview/compressão/nomeação IA, lista, exclusão, categorias permitidas por escopo);
  - `ArchetypePanel` (texto, ativo, ordem, adicionar/remover);
  - `BaitsPanel` (lista plana: texto, ativo, ordem, adicionar/remover).
- Itens `shared` exibidos no workspace do tipo levam badge “shared”, campos desabilitados e link “Editar em Compartilhado”.
- Edições usam draft por painel + botão salvar, como a `TextsPage` atual; salvam via `PUT /content/items` com `scope` e `kind` do painel e invalidam `workspace(scope)`, `contentItems(scope, kind)` e `media`.
- Upload de mídia usa os endpoints existentes: tipo → `scope=role`, categorias `cover|random`; compartilhado → `scope=shared`, `category=random`; listo → `scope=listo`, `category=listo`.
- Prévia “Sortear combinação” escolhe localmente capa + 3–4 randoms + listo + arquétipo + bait ativos do pool efetivo e mostra capa, miniaturas, título e bait. Sem chamada de IA, render ou publicação. Aviso quando o pool ativo é insuficiente.
- `types.ts`: `ContentItem`, `ContentKind`, `WorkspaceScope`, `ContentWorkspaceResponse`; `Archetype`/`Bait` viram aliases ou somem. `api.ts`: `getContentWorkspace(scope)`, `getContentItems(scope, kind)`, `putContentItems(scope, kind, items)`; `queries.ts`: `workspace(scope)`, `contentItems(scope, kind)`.

### 9. Pipeline e seed

- `domain/content/effective.ts` lê `content_items` (`scope IN ('shared', role)`, `kind`, `active = true`) e mantém as regras de merge por texto normalizado.
- `pipeline/select.ts` usa o novo store/consulta para arquétipos e baits; escolhe um bait gatilho por texto (50%) e lê o histórico recente de `carousel_runs.bait_body`.
- `scripts/seed-from-legacy.ts` lê `config/archetypes.json` e `config/baits.json` e grava via `replaceContentItemsForScope`; `config/intriga.json` sai.

### 10. Arquivos previstos

- **Migrations:** `012_content_items.sql`, `013_drop_media_usage.sql`, `014_drop_tiktok_metrics.sql`, `015_restore_simple_bait.sql`, `016_routine_slots.sql`.
- **Backend:** `domain/content/items/{schemas,store,routes}.ts`, `domain/content/workspace.ts`, `domain/content/routes.ts`; remoção de `domain/archetypes/*` e de `domain/baits/*` (inclusive `families.ts`); ajustes em `app.ts`, `content/effective.ts`, `pipeline/{select,prompts}.ts`, `ai/copy.ts`, `pipeline/{gemini,deepseek}.ts`, `runs/{generate,store,schemas}.ts`, `tiktok/{store,schemas}.ts`, `social/{polling,metricsSync}.ts`, `media/store.ts`, `automation/{planner,slots,ticker,approve,routes}.ts`, `scripts/seed-from-legacy.ts`.
- **Frontend:** `tabs/ContentWorkspacePage.tsx`, `components/content/{MediaLibraryPanel,ArchetypePanel,BaitsPanel,CombinationPreview}.tsx`; ajustes em `navigation.ts`, `tabLoaders.ts`, `App.tsx`, `components/Sidebar.tsx`, `types.ts`, `api.ts`, `queries.ts`, `GalleryPage.tsx`, `PerformancePage.tsx`, `RunCard.tsx`, `PerformanceCard.tsx`; remoção de `TextsPage.tsx` e `MediaPage.tsx`.
- **Testes:** novos de migração (012–016), CRUD unificado, workspace/contadores, plano derivado e estado de slots; atualização dos testes de conteúdo efetivo, pipeline, mídia, runs, social, automação e scripts.

## Critérios de Sucesso

- Sidebar mostra os quatro tipos e “Compartilhado & Listo”; `/textos` e `/midias` redirecionam; nenhuma tela antiga fica acessível.
- Workspace do tipo abre com imagens, arquétipos e baits do tipo editáveis, itens `shared` visíveis e somente leitura, contadores e prévia funcionando.
- Workspace compartilhado edita textos `shared`, mídias `shared/random` e mídias `listo`; upload/remoção/nomeação IA funcionam nos escopos corretos.
- Arquétipos e baits são criados, editados, reordenados, ativados/desativados e removidos via um único CRUD, com os mesmos campos; nenhum campo `family` ou `theme` existe em banco, API, seed ou UI.
- `content_items` preserva textos/ordem/ativo das tabelas antigas (baits deduplicados por texto); merge e seleção de imagens/arquétipos continuam iguais, e baits voltam a ser gatilhos simples escolhidos de uma lista única.
- `media_usage` e `tiktok_metrics` não existem; uso de mídia e métricas atuais continuam corretos.
- `carousel_runs` mantém `bait_body` (com fallback histórico de `bait_seed` antes do drop) e não tem mais `bait_family`/`bait_seed`; Galeria/Performance/RunCard mostram o bait normalmente.
- Prompt não menciona famílias/sementes de intriga; volta a regra simples de `TEMA DO BAIT` / `BAIT PARA INSERIR`, e post sem bait não inventa bait.
- Rotina continua agendando, aprovando, reprocessando e exibindo estados; slots históricos realmente executados são preservados; plano do dia não muda entre ticks.
- `npm test`, `npm run build` e migração em banco limpo passam; migração em banco com dados preserva contagens e vínculos.

## O que fica para o builder

- Componentização/layout exato dos painéis, estados de loading/erro/vazio e responsividade, seguindo `ui/` existente.
- Algoritmo determinístico exato do plano diário (hash/seed, arredondamento de minutos e desempate), mantendo a distribuição dentro da janela e a estabilidade no dia.
- Índices auxiliares de contadores (`carousel_runs`, `carousel_slides`) conforme plano de execução observado.
- Rótulos, ordenação e formato dos números no frontend; detalhes visuais da prévia.
- Restaurar a redação exata da regra simples de bait no prompt (pré-intriga), preservando tom, formato e proibições do `SYSTEM_INSTRUCTION` atual.
- Estratégia de redirecionamento/alias de links antigos além de `/textos` e `/midias` (ex.: deep links de notificação), se algum ainda apontar para telas removidas.
- Testes de concorrência do claim de `routine_slots` em mais de um processo, se o deploy passar a rodar múltiplas instâncias.
