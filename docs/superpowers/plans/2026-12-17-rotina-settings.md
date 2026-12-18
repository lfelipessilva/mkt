# Rotina de Postagem (Settings) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Substituir a tela de Integrações por uma tela de Rotina de Postagem com apenas quantidade diária e janelas de horário, com UX clara, save atômico, removendo todo o resto e o código morto.

**Architecture:** Backend ganha `GET/PUT /api/v1/settings/routine` (lê valores efetivos via resolvers existentes; grava count + windows + `auto_dispatch_enabled=true` numa transação). Nova `RoutinePage` usa TanStack Query e esses endpoints. A rota `/integracoes` passa a redirecionar para `/rotina`.

**Tech Stack:** Fastify + pg (transação), React 19, Tailwind, TanStack Query.

**Spec:** `docs/superpowers/specs/2026-12-17-rotina-settings-design.md`

## Global Constraints

- **Sem testes de frontend**; verificar com `npm --prefix frontend run build`.
- Testes de backend obrigatórios para os novos endpoints.
- `auto_post_windows`: 1..6 janelas; cada uma `{ id, start, end }` em `HH:mm`, `start < end`, sem sobreposição (validação na UI; backend valida `validatePostWindows`).
- `auto_post_count_per_day`: inteiro 1..6.
- **Preservar IDs de janelas existentes** (inclusive `morning`/`midday`/`evening`); só janelas novas recebem ID novo.
- Save atômico: falha de validação não grava nada; erro no meio faz rollback.
- Fuso horário não é editável; mostrar o fuso efetivo retornado pelo GET.
- Endpoints legados `/settings/:key` continuam funcionando.

## Review Focus

- PUT com janela inválida/sobreposta: backend rejeita 400 e nada muda no banco.
- Erro no meio da transação (ex.: falha no 3º upsert): rollback completo, sem `auto_dispatch_enabled` alterado sozinho.
- Janelas carregadas mantêm IDs originais; editar horário de uma janela não muda o ID; adicionar janela gera ID único.
- Fuso efetivo vem de `resolveAutomationTimezone` (banco > `AUTOMATION_TZ` > `TZ` > `America/Sao_Paulo`), não de um label fixo.
- URLs antigas `/integracoes` e `?tab=integracoes` abrem a Rotina.

## Independência de execução

- Este plano é autocontido no frontend (estado local + `fetch` via `api.ts`, sem depender de `queryClient`/`queries.ts`) para poder rodar em paralelo com o plano de Performance. A `RoutinePage` usa um skeleton local simples (`animate-pulse`) se `ui/Skeleton.tsx` ainda não existir.

---

### Task 1: Backend — endpoints atômicos da rotina

**WDD class:** dense

**Files:**
- Modify: `backend/src/domain/settings/routes.ts`
- Modify: `backend/src/domain/settings/store.ts` (se necessário criar helper transacional)
- Create: `backend/tests/settings/routine.test.ts`
- Create (schema): `backend/src/domain/settings/schemas.ts` (opcional; ou schema zod inline)

**Interfaces:**
- `GET /api/v1/settings/routine` → `{ count_per_day: number; windows: PostWindow[]; timezone: string }`:
  - `const settings = await getAllSettings();`
  - `count_per_day = resolvePostCountPerDay(settings)`
  - `windows = resolvePostWindows(settings)`
  - `timezone = resolveAutomationTimezone(settings)`
- `PUT /api/v1/settings/routine` body `{ count_per_day: number; windows: PostWindow[] }`:
  - Validação: `count_per_day` inteiro 1..6; `validatePostWindows(windows)`; erros da validação → `AppError(..., 400, "validation_error")` (sem abrir transação).
  - Transação com `const client = await pool.connect(); try { await client.query("BEGIN"); ...upserts...; await client.query("COMMIT"); } catch (e) { await client.query("ROLLBACK"); throw e; } finally { client.release(); }`.
  - Upserts (ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = NOW()) para `auto_post_count_per_day` (number), `auto_post_windows` (JSON array), `auto_dispatch_enabled` (boolean `true`).
  - Retorna o mesmo shape do GET (lendo do `settings` já resolvido: `{ count_per_day, windows, timezone }` usando os valores salvos + `resolveAutomationTimezone(await getAllSettings())`).
  - Registrar as duas rotas **antes** de `/:key` em `settingsRoutes`.

**Consumes:** `getAllSettings`, `validatePostWindows`, `resolvePostWindows`, `resolvePostCountPerDay`, `resolveAutomationTimezone`, `getPool`.

- [ ] **Step 1:** Escrever testes falhando em `backend/tests/settings/routine.test.ts` (usando `buildApp()` + banco de teste do padrão existente; se preferível, testar via pool injetado/fake nos helpers da rota):
  - `GET /routine` sem settings no banco retorna default `{ count_per_day: 3, windows: DEFAULT_WINDOWS, timezone: "America/Sao_Paulo" }` (respeitando `AUTOMATION_TZ`/`TZ` no env, limpar env no teste).
  - `PUT /routine` com `{ count_per_day: 4, windows: [{ id: "morning", start: "08:00", end: "10:00" }] }` retorna 200 e o GET seguinte reflete os valores e `auto_dispatch_enabled === true`.
  - `PUT /routine` com janela `start >= end` ou `count_per_day: 9` retorna 400 e o GET anterior permanece inalterado.
  - `PUT /routine` preserva id `morning` fornecido.
- [ ] **Step 2:** Rodar `cd backend && DATABASE_URL= NODE_ENV=test npx tsx --test tests/settings/routine.test.ts` e confirmar falha (404/rota inexistente).
- [ ] **Step 3:** Implementar as rotas e a transação em `routes.ts` (usando `getPool()`); garantir registro antes de `/:key`.
- [ ] **Step 4:** Rodar o teste e a suíte de settings existente (`tests/settings` se existir / `tests/automation/*` que usam settings). Esperado: PASS.
- [ ] **Step 5:** Commit: `git add backend && git commit -m "feat(settings): add atomic routine settings endpoints"`.

---

### Task 2: Renomear navegação para Rotina

**WDD class:** wiring

**Files:**
- Modify: `frontend/src/types.ts` (união `NavTab`)
- Modify: `frontend/src/navigation.ts`
- Modify: `frontend/src/App.tsx`
- Modify: `frontend/src/components/Sidebar.tsx`

**Interfaces:**
- `NavTab` termina com `"rotina"` (sem `"integracoes"`).
- `TAB_PATHS.rotina = "/rotina"`.
- `resolveLocation(pathname, search)`: se `pathname` normalizado for `/integracoes` ou `query.tab === 'integracoes'`, resolver para `rotina` e URL canônica `/rotina`.
- `App.tsx`: `TAB_TITLES.rotina = "Rotina de Postagem"`; renderiza `<RoutinePage />` (se o plano de Performance já foi aplicado, trocar também o `lazy(() => import('./tabs/IntegrationsPage')...)` e a entrada `integracoes` no mapa de loaders por `rotina` → `./tabs/RoutinePage`).

- [ ] **Step 1:** Atualizar `types.ts`, `navigation.ts` e `App.tsx` (título, branch/lazy e loader map para `RoutinePage`).
- [ ] **Step 2:** Sidebar: item `{ id: "rotina", label: "Rotina", icon: SlidersHorizontal }` no lugar do item `integracoes` (grupos serão reorganizados no plano de Visualização; manter o grupo atual `Configuração` aqui).
- [ ] **Step 3:** Seguir para a Task 3 antes do build final (import de `RoutinePage` ainda não existe).

---

### Task 3: Frontend — `api.ts` e `RoutinePage`

**WDD class:** dense

**Files:**
- Create: `frontend/src/tabs/RoutinePage.tsx`
- Delete: `frontend/src/tabs/IntegrationsPage.tsx`
- Modify: `frontend/src/api.ts`

**Interfaces:**
- `api.ts`:
  - `export interface RoutineSettings { count_per_day: number; windows: PostWindow[]; timezone: string }`
  - `export async function getRoutineSettings(): Promise<RoutineSettings>` → `GET /settings/routine`
  - `export async function saveRoutineSettings(input: { count_per_day: number; windows: PostWindow[] }): Promise<RoutineSettings>` → `PUT /settings/routine` com body JSON
- `RoutinePage`:
  - Carrega `getRoutineSettings()` em `useEffect` com estado local (`loading`, `loadError`, `saved`); NÃO importar `queries.ts`/`queryClient` (este plano deve compilar sozinho, sem o plano de Performance).
  - Estado do formulário: `count: number` (1..6) e `windows: PostWindow[]`. Inicializar quando dados chegam, preservando os objetos/IDs recebidos; ao adicionar janela: `{ id: \`window_${Date.now().toString(36)}_${windows.length + 1}\`, start: "14:00", end: "16:00" }`; removidas não são renumeradas.
  - Validação `validateWindows(windows: PostWindow[]): Record<number, string>`: ≥1 janela; `start`/`end` em `HH:mm`; `start < end`; sem sobreposição (`aStart < bEnd && bStart < aEnd`).
  - Save: `async handleSave` chama `saveRoutineSettings({ count_per_day: count, windows })`; em sucesso atualiza `saved`/`count`/`windows` com a resposta e mostra toast "Rotina atualizada"; em erro mantém dirty e mostra `InlineAlert`; botão `disabled={!dirty || hasErrors || saving}`.
  - UI:
    - `PageHeader` título "Rotina de Postagem", descrição curta.
    - `SectionCard` "Posts por dia por conta": grade de 6 botões (1..6), selecionado com `bg-blue-600 text-white`; texto dinâmico "N carrossel(éis) por dia para cada conta ativa".
    - `SectionCard` "Janelas de horário": linhas com label "Janela N", inputs `type="time"` início/fim, botão remover (desabilitado quando `windows.length === 1`), erro inline por linha; botão "Adicionar janela" desabilitado com 6 janelas; barra de 24h (`div relative h-8 rounded-full bg-slate-100`, segmentos coloridos posicionados por `left = startMin/1440*100%` e `width = (endMin-startMin)/1440*100%`, marcações 00h/06h/12h/18h/24h).
    - Rodapé de ações: badge "Alterações não salvas" quando dirty; botões "Descartar" (volta aos valores carregados) e "Salvar alterações".
    - Skeleton local (`div` com `animate-pulse rounded-lg bg-slate-200/70`) enquanto `loading`; `InlineAlert` de erro de carregamento com botão tentar novamente (`loadRoutine`).
    - Nota discreta: "Fuso horário: {saved.timezone}".
  - `window.confirm` não é necessário para descartar (ou usar botão simples); remover funções/ícones não usados.

- [ ] **Step 1:** Implementar `RoutinePage.tsx` completa (estado, validação, barra 24h, save, UI), removendo imports/ícones não usados.
- [ ] **Step 2:** Deletar `IntegrationsPage.tsx`.
- [ ] **Step 3:** Build: `npm --prefix frontend run build`. Esperado: PASS.

---

### Task 4: Limpar código morto no frontend

**WDD class:** wiring

**Files:**
- Modify: `frontend/src/api.ts`
- Modify: `frontend/src/types.ts`

**Interfaces:**
- Remover de `api.ts`: `testDispatch`, `getLatestTikTokSync`, `getAutomationSchedule`, reexports `formatScheduleStatus|formatScheduleChannel|formatPublicationStatus`. **Manter `getTikTokConnectUrl`**, que será reutilizado/estendido em Contas pelo plano do Zernio.
- Remover de `types.ts` (confirmar com grep antes): `TikTokSyncRun`, `AutoPostSlotStatus`, `AutoPostSlotChannel`, `AutoPostSlot`, `AutomationSchedule`, `AutomationScheduleResponse`, `formatScheduleStatus`, `formatScheduleChannel`, `formatPublicationStatus`; imports não usados em `api.ts`.

- [ ] **Step 1:** `grep -rn "<símbolo>" frontend/src --include='*.ts' --include='*.tsx'` para cada item acima e remover somente os sem uso.
- [ ] **Step 2:** Remover tipos/funções/exports órfãos em `api.ts`/`types.ts`.
- [ ] **Step 3:** Build e commit: `npm --prefix frontend run build` → PASS; `git add frontend/src && git commit -m "feat(frontend): simplify settings into routine page"`.

---

### Task 5: Verificação final

- [ ] `npm --prefix frontend run build` passa.
- [ ] Backend: `cd backend && npm run build` e testes do endpoint de rotina passam.
- [ ] Conferir manualmente: aba Rotina só mostra frequência + janelas; adicionar/remover janela; salvar persiste e recarregar mantém; fuso exibido é o efetivo; `/integracoes` redireciona para `/rotina`.
