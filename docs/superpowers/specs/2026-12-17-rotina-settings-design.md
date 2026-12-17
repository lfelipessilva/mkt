# Design: Simplificação das Configurações → tela de Rotina de Postagem

**Data:** 2026-12-17
**Status:** Proposto para aprovação

## Intenção & Porquê

O usuário só usa hoje, na aba de Integrações/Configurações, o ajuste de **quantos posts por dia** e **quais janelas de horário** a rotina deve usar. Todo o resto daquela tela (toggle de despacho, teste de disparo, sincronização TikTok, cartão Zernio, tabela de agenda, fuso) não é usado e deve sair. A UX desses dois ajustes também é ruim: campos de horário como texto livre, três botões "Salvar" separados, sem feedback visual das janelas, rótulos técnicos (`id` da janela, `custom_1`).

## Objetivos

1. Transformar a aba/página em **"Rotina de Postagem"** contendo apenas:
   - Quantidade de carrosséis por dia por conta (1–6).
   - Janelas de horário de postagem (início/fim), com visualização clara do dia.
2. UX nova:
   - Seletor segmentado 1–6 para posts/dia.
   - Janelas editáveis com `<input type="time">`, adicionar/remover, validação amigável (formato, início < fim, sem sobreposição), barra visual de 24h.
   - Estado "alterações não salvas", botões "Descartar" e "Salvar alterações" (um único save), toast de sucesso/erro.
   - Skeleton enquanto carrega; funciona em mobile.
3. Remover tudo que não é usado naquela tela e o código morto no frontend decorrente disso.
4. Renomear navegação/rota de `Integrações` (`/integracoes`) para `Rotina` (`/rotina`), mantendo redirecionamento da URL antiga.

## Não-Objetivos

- Não remover endpoints do backend nem tabelas/settings existentes (`auto_post_windows`, `auto_post_count_per_day`, `auto_post_timezone`, `auto_dispatch_enabled` continuam no banco).
- Não mexer nas telas Contas, Textos e Mídias neste spec (melhorias visuais gerais ficam no spec de Visualização).
- Não mudar o algoritmo de sorteio/janelas do backend.
- Não criar testes de frontend.
- Não alterar o comportamento dos endpoints legados `/settings/:key`.

## Backend: endpoints atômicos da rotina

Para evitar estado parcial (salvar quantidade/janelas e o toggle de despacho falhar no meio) e expor o fuso efetivo resolvido (que pode vir do banco, de `AUTOMATION_TZ` ou de `TZ`), criar endpoints dedicados em `settings/routes.ts` (registrados antes de `/:key`):

- `GET /api/v1/settings/routine`:
  - Usa `getAllSettings()` + `resolvePost_count_per_day` / `resolvePostWindows` / `resolveAutomationTimezone` (`automation/windows.ts`).
  - Resposta: `{ count_per_day: number; windows: PostWindow[]; timezone: string }`.
- `PUT /api/v1/settings/routine`:
  - Body: `{ count_per_day: number; windows: PostWindow[] }` validado (inteiro 1..6; `validatePostWindows`).
  - Em uma única transação (`pool.connect()` + `BEGIN/COMMIT/ROLLBACK`), faz upsert de `auto_post_count_per_day`, `auto_post_windows` e `auto_dispatch_enabled = true`.
  - Resposta: mesmo shape do GET (com timezone resolvido).
  - Validação falha → 400 sem gravar nada; erro no meio → rollback.

## Decisões

### Escopo do que sai da tela

Removidos da UI:
- Cartão "Despacho Automático (Rotina Diária)": checkbox `auto_dispatch_enabled` e botão "Testar Disparo de Canal".
- Cartão "Sincronização TikTok (Métricas)" (o botão de sincronizar já existe em Desempenho).
- Cartão "Zernio" (Conectar TikTok / Puxar contas do Zernio): "Puxar contas do Zernio" já existe em Contas; "Conectar TikTok" por conta será adicionado em Contas no spec do Zernio.
- Seção "Agenda de Postagens" (tabela de slots, seletor de data).
- Campo de fuso horário (`auto_post_timezone`): fuso passa a ser o configurado no backend/env (`America/Sao_Paulo` por padrão) e é exibido apenas como texto informativo discreto ("Fuso: America/Sao_Paulo").

Comportamento da rotina:
- Como o toggle sai da UI, salvar a rotina grava `auto_dispatch_enabled = true` na mesma transação (a página existe para configurar uma rotina que roda). O endpoint legado continua respeitando o valor persistido para quem já está com `true`.
- `auto_post_timezone` não é alterado; o fuso exibido é o **efetivo** retornado por `GET /settings/routine` (prioridade banco > `AUTOMATION_TZ` > `TZ` > `America/Sao_Paulo`).
- **IDs das janelas:** janelas carregadas do banco mantêm seus IDs originais (inclusive legados `morning`/`midday`/`evening`), pois a unicidade dos slots do dia inclui `window_id`; regenerar IDs duplicaria slots. Apenas janelas novas recebem um ID novo (`window_<base36>_<n>`), sem renumerar as existentes.

### Nova página `tabs/RoutinePage.tsx`

- **Frequência diária:** 6 botões (1..6) em grade; selecionado em azul; texto de apoio "Cada conta ativa gera e publica N carrossel(éis) por dia." Mantém clamp 1..6 do backend.
- **Janelas de horário:**
  - Lista de linhas; cada linha: "Janela 1", input time início, seta/separador "até", input time fim, botão remover (desabilitado se só houver 1).
  - Botão "Adicionar janela" (máx. 6 janelas; backend não limita, UI limita para manter a grade previsível).
  - IDs: existentes preservados como vieram; janelas novas usam `window_<Date.now().toString(36)>_<n>` (único, não vazio) para cumprir `validatePostWindows`.
  - Validação no cliente antes de salvar: pelo menos 1 janela, `start < end`, sem sobreposição entre janelas (comparação de intervalos `[start,end)`). Erros inline por janela + resumo.
  - Barra de 24h: faixa horizontal com marcações 00h/06h/12h/18h/24h e segmentos coloridos posicionados por `left = startMin/1440`, `width = (endMin-startMin)/1440`; atualiza ao vivo com o formulário.
- **Salvar:** um único botão primário; chama `PUT /settings/routine` com `{ count_per_day, windows }` (atômico); atualiza o estado local com a resposta; toast "Rotina atualizada".
- **Estado:** carrega com `getRoutineSettings()` via `useEffect`/estado local (sem depender do TanStack Query do spec de Performance, para permitir execução paralela da frente); inicializa o formulário quando os dados chegam; dirty = comparação com os valores carregados.

### Navegação

- `NavTab`: `"integracoes"` → `"rotina"`.
- `TAB_PATHS.rotina = "/rotina"`; `NAV_TABS` atualizado.
- `resolveLocation` mapeia `/integracoes` (e `?tab=integracoes`) para `rotina` e mantém URL canônica `/rotina`.
- `App.tsx`: título "Rotina de Postagem"; renderiza `<RoutinePage />`.
- Sidebar: item "Rotina" no grupo de Configuração/Sistema. (Reorganização dos grupos e seletor de contexto ficam no spec de Visualização.)
- Ícone da aba: `CalendarClock` (lucide) ou `SlidersHorizontal`.

### Remoção de código morto no frontend

- Deletar `frontend/src/tabs/IntegrationsPage.tsx`.
- Remover de `api.ts`: `testDispatch`, `getLatestTikTokSync`, `getAutomationSchedule`, e reexports de `formatSchedule*`. **Manter `getTikTokConnectUrl`**, que será reutilizado/estendido em Contas pelo spec do Zernio.
- Remover de `types.ts` tipos/funções usados só pela página antiga: `TikTokSyncRun`, `AutoPostSlot*`, `AutomationSchedule*`, `formatScheduleStatus`, `formatScheduleChannel`, `formatPublicationStatus` — somente se não houver outros usos (conferir com grep).
- Manter no backend: rotas `/settings/test-dispatch`, `/automation/schedule`, `/tiktok/sync/latest`, `/social/connect/tiktok` (usadas por testes do backend ou pelo novo fluxo do Zernio).

## Critérios de Sucesso

- A aba Rotina mostra apenas frequência diária + janelas, salva tudo em um clique e valida erros de forma clara.
- Save é atômico (transação) e falha de validação não altera nada.
- IDs de janelas existentes são preservados; novas janelas recebem ID novo.
- Nenhum texto/campo de despacho, TikTok sync, Zernio, agenda ou timezone editável aparece na tela; apenas o fuso efetivo informativo.
- `/integracoes` redireciona para `/rotina`.
- Build do frontend e testes do backend passam.
