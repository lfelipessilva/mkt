# Listo Carousel Generator (v2)

Plataforma unificada para geração de carrosséis TikTok (Image-First), agendamento via cron, bot Telegram, painel de controle web (SPA React) e gerenciamento de contas, mídias e métricas de desempenho.

Health check em `GET /health` e API sob `/api/v1/*`.

## Setup VPS

```bash
git clone <repo> && cd shipworm
cp .env.example .env
# Preencha as variáveis de ambiente necessárias no .env (detalhadas abaixo)

# Dependências do sistema (fontes necessárias para renderização de texto pelo Sharp)
sudo apt-get update && sudo apt-get install -y fontconfig fonts-inter fonts-liberation fonts-dejavu-core fonts-noto-core

npm install
npm run build
npm run db:migrate
npm run db:seed    # Opcional: inicializa contas, arquétipos e baits a partir de config/
npm run media:scan # Opcional: sincroniza objetos do Silo (MinIO) para indexar imagens no banco media_assets

# PM2 (executa backend/dist/index.js)
pm2 start ecosystem.config.cjs
pm2 save
```

Ou via Docker Compose:
```bash
docker compose up -d --build
```

Health check: `http://localhost:3000/health`  
Painel Web: `http://localhost:3000/`

## Variáveis de Ambiente (VPS / Produção)

| Variável | Descrição | Padrão / Exemplo |
|---|---|---|
| `PORT` | Porta HTTP da aplicação | `3000` |
| `HOST` | Interface de rede para bind | `0.0.0.0` |
| `NODE_ENV` | Ambiente (`production`, `development`, `test`) | `production` |
| `DATABASE_URL` | String de conexão do banco PostgreSQL | `postgresql://user:pass@localhost:5432/shipworm` |
| `API_TOKEN` / `API_KEY` | Bearer token exigido nas rotas `/api/v1/*` | `your-secret-token` |
| `OPENCODE_API_KEY` | Chave única da API do OpenCode Console (copy do carrossel + nomeação de mídia) | *(obrigatório)* |
| `OPENCODE_MODEL` | Modelo usado em todas as chamadas de IA | `deepseek-v4.1-flash` |
| `OPENCODE_BASE_URL` | Base URL da API OpenAI-compatível do Console | `https://opencode.ai/inference/openai/v1` |
| `TELEGRAM_BOT_TOKEN` | Token do Bot Telegram | *(opcional)* |
| `TELEGRAM_CHAT_ID` | Chat ID padrão de destino para envios do Telegram | *(opcional)* |
| `TELEGRAM_NOTIFY_CHAT_ID` | Chat ID específico para notificações de automação e botões de aprovação (fallback para `TELEGRAM_CHAT_ID`) | `1234567` *(opcional)* |
| `TELEGRAM_ALLOWED_USER_IDS` | IDs autorizados no Telegram (separados por vírgula) | `1234567,9876543` |
| `APP_BASE_URL` | URL base pública da aplicação web para compor deep links nos botões de aprovação | `https://painel.exemplo.com` *(opcional)* |
| `AUTOMATION_TZ` | Timezone da automação do agendador (`app_settings.auto_post_timezone` > `AUTOMATION_TZ` > `TZ` > `America/Sao_Paulo`) | `America/Sao_Paulo` |
| `AUTO_POST_WINDOWS` | Janelas de postagem padrão em JSON (`app_settings.auto_post_windows` > `AUTO_POST_WINDOWS` > default) | `[{"id":"morning","start":"07:00","end":"09:00"},{"id":"midday","start":"11:30","end":"12:30"},{"id":"evening","start":"18:00","end":"20:00"}]` |
| `AUTOMATION_CRON_SCHEDULE` | Expressão cron do ticker de automação (agenda e despacho) | `* * * * *` |
| `CRON_SCHEDULE` | *(Obsoleto para geração automática; substituído pelo motor de automação por slots)* Expressão cron legada | `0 7,11,17 * * *` |
| `TZ` | Timezone do agendador e timestamps | `America/Sao_Paulo` |
| `OUTPUT_DIR` | Diretório temporário base onde os carrosséis são montados antes do upload ao Silo | `os.tmpdir()` / `./output` |
| `USAGE_DAYS` | Janela de dias para deduplicação/rotação de imagens | `7` |
| `DISPATCH_WEBHOOK_URL` | Webhook HTTP opcional para evento de envio/despacho | *(opcional)* |
| `FRONTEND_DIST_DIR` | Caminho personalizado para os estáticos do frontend SPA | `frontend/dist` |
| `SILO_SERVER_URL` | URL da API do MinIO / Silo S3 | `https://personal-minio.adaygq.easypanel.host` |
| `SILO_BROWSER_REDIRECT_URL` | URL do console web do MinIO / Silo | `https://console-minio.adaygq.easypanel.host` |
| `SILO_ACCESS_KEY` | Access key do Silo (MinIO) | *(obrigatório para storage remoto)* |
| `SILO_SECRET_KEY` | Secret key do Silo (MinIO) | *(obrigatório para storage remoto)* |
| `SILO_MEDIA_BUCKET` | Bucket para mídias base | `media` |
| `SILO_CAROUSELS_BUCKET` | Bucket para carrosséis gerados | `carousels` |
| `SOCIAL_PROVIDER` | Provedor de publicação social (`buffer`, `postforme`) | `buffer` |
| `BUFFER_API_URL` | URL base da API do Buffer | `https://api.buffer.com` |
| `BUFFER_ACCESS_TOKEN` | Token de acesso OAuth / API do Buffer | *(obrigatório para Buffer)* |

## IA (OpenCode Console)

Toda a IA do projeto (copy dos carrosséis e nomeação de mídias) passa por um cliente único em `backend/src/pipeline/opencode.ts`, que fala a API OpenAI-compatível do OpenCode Console:

- **Base URL:** `https://opencode.ai/inference/openai/v1` (endpoint `POST /chat/completions`), sobrescrita por `OPENCODE_BASE_URL`.
- **Autenticação:** `Authorization: Bearer $OPENCODE_API_KEY`.
- **Modelo padrão:** `deepseek-v4.1-flash`, configurável por `OPENCODE_MODEL`.

Para criar a key: abra o [OpenCode Console](https://opencode.ai/console), clique no menu da conta (canto superior direito) → **Account** → **Personal API keys** → **Add API key**, escolha o workspace, um nome e (opcionalmente) validade, clique em **Create** e copie a key (ela aparece uma única vez). Cole no `.env` do servidor como `OPENCODE_API_KEY`.

Não use `deepseek-v4.1-flash-free`: o free tier só funciona dentro do cliente OpenCode; por API ele responde 403. O app usa o modelo pago `deepseek-v4.1-flash`.

A nomeação de mídia envia a imagem como `image_url` com data URL base64 (JPEG, PNG, GIF ou WebP). Timeout, retry com backoff em 429/5xx (respeitando `Retry-After`) e falhas ficam registrados em `ai_name_error`, com o asset saindo da fila `pending` após `MEDIA_NAMING_MAX_ATTEMPTS`.

## Publicação Social (Buffer & TikTok)

A plataforma suporta publicação automática de carrosséis gerados para perfis do TikTok conectados via Buffer:

1. **Sincronização de Contas:** `POST /api/v1/social/accounts/sync` obtém os canais/perfis do Buffer e vincula o `external_account_id` às contas cadastradas.
2. **Despacho / Publicação:** Ao despachar com o canal `buffer` (`POST /api/v1/carousels/runs/:id/send?channel=buffer`), as imagens dos slides são resolvidas via URLs públicas do Silo e enviadas para a API do Buffer.
3. **Polling Worker:** Rotina periódica consulta o Buffer para atualizar o status de posts `queued`/`processing` para `published` ou `failed`.
4. **Métricas Diárias:** Worker diário sincroniza visualizações, curtidas, comentários e compartilhamentos de posts publicados há menos de 30 dias (`syncTikTokMetricsDailyJob`), atualizando rankings em `GET /api/v1/tiktok/performance`.

### Fluxo de Aprovação e Publicação via Buffer

O fluxo de envio para o Buffer pode operar em modo manual ou com aprovação interativa integrada ao Telegram e à interface web:

- **Notificação e Botão no Telegram:** Quando um carrossel é gerado em um slot com aprovação pendente (`awaiting_approval`), o bot do Telegram envia uma notificação no chat configurado (`TELEGRAM_NOTIFY_CHAT_ID` ou `TELEGRAM_CHAT_ID`) contendo o botão inline **"Confirmar envio"** e, se `APP_BASE_URL` estiver configurado, um link direto para visualização do carrossel no painel web.
- **Aprovação via Telegram ou API:** O clique no botão inline executa o callback `approve_buffer:<runId>` que aciona o despacho direto para a API do Buffer e edita a mensagem confirmando o envio. Alternativamente, a aprovação pode ser feita via endpoint `POST /api/v1/automation/runs/:runId/approve`.
- **Publicação Manual no Painel (Galeria):** Na tela de Galeria de Carrosséis, o botão **"Publicar no Buffer"** permite o envio direto para a fila do Buffer para contas com canal TikTok vinculado, exibindo modal de confirmação e atualizando o status do item após o despacho bem-sucedido.


## Comentários (Comments API do Zernio)

Inbox unificado para ler e responder comentários dos posts do TikTok das contas conectadas ao zernio.

- **Painel:** aba **Comentários** (`/comentarios`) lista os posts com comentários de todas as contas (conta, post, total, último comentário e quantos são novos), abre a thread, permite responder (com rascunho sugerido pela IA), curtir, ocultar e fixar/desafixar o comentário de CTA.
- **Rascunho com IA:** usa o cliente único do OpenCode Console (`OPENCODE_API_KEY`, modelo `deepseek-v4.1-flash`). O Luís aprova ou edita o texto antes de enviar; se a IA falhar, o campo de resposta continua livre.
- **Telegram:** o poller avisa quando um post recebe comentário novo em qualquer conta, com o link do post e o atalho para a thread no painel. Depois da sincronização de métricas, um post que passa de `COMMENTS_VIRAL_VIEWS_THRESHOLD` (padrão 3000) também gera um alerta de post viral com o atalho para fixar o comentário de CTA; `COMMENTS_VIRAL_CHECK_ENABLED=false` desliga esse alerta. `APP_BASE_URL` é a URL do painel usada nos deep links.
- **Polling:** a lista do zernio é cacheada por até 10 minutos; `COMMENTS_CRON_SCHEDULE` (padrão `*/5 * * * *`) controla a verificação. O webhook `comment.received` não é necessário.
- **TikTok:** contas conectadas pelo app de desenvolvedor retornam `PLATFORM_LIMITATION`; o painel mostra "Reconecte esta conta no zernio para liberar comentários".

Endpoints (Bearer token, sob `/api/v1/comments`): `GET /`, `GET /posts/:postId?accountId=`, `POST /posts/:postId/reply`, `POST|DELETE /posts/:postId/:commentId/pin`, `POST|DELETE .../like`, `POST|DELETE .../hide`, `POST /posts/:postId/seen` e `POST /draft`.

## Estrutura de Mídia e Silo (MinIO)

As mídias são organizadas por escopo e categoria exclusivamente no bucket `media` do Silo:
- `media/<role>/cover/` (`single_woman`, `single_man`, `couple_women`, `couple_men`)
- `media/<role>/random/`
- `media/shared/random/`
- `media/listo/` (escopo separado direto sob `media/listo/`)

Os carrosséis gerados (slides renderizados e `meta.json`) são armazenados de forma permanente no bucket `carousels` do Silo (com arquivos temporários em disco apenas durante a renderização e despacho).

### Nomeação por IA em segundo plano

O upload é sempre rápido: a imagem é comprimida (opcionalmente), gravada no Silo com um nome seguro (ex.: `img_1234.jpg`) e indexada em `media_assets`. Quando a opção **Nomear com IA** está marcada, o asset entra na fila `ai_name_status = 'pending'`.

Um worker em background (`namePendingMediaJob`) roda de acordo com `MEDIA_NAMING_CRON_SCHEDULE` (padrão `0 3,15 * * *`, duas vezes ao dia). Ele baixa cada imagem pendente do Silo, consulta o modelo de visão do OpenCode, renomeia o objeto no Silo e atualiza `storage_path`/`filename` na mesma linha, preservando as referências por `media_id`. Assets que já estão com o nome correto apenas saem da fila; falhas são registradas em `ai_name_error` e o asset deixa de ser tentado após `MEDIA_NAMING_MAX_ATTEMPTS`.

Para rodar a fila manualmente (ou forçar o backfill da biblioteca existente), use o botão **Nomear pendentes agora** na tela de mídias ou:

```bash
curl -X POST "$APP_BASE_URL/api/v1/media/name-pending" \
  -H "Authorization: Bearer $API_TOKEN" \
  -H "Content-Type: application/json" \
  -d '{"limit":100}'
```

Variáveis: `MEDIA_NAMING_LIMIT` (assets por execução, padrão 100), `MEDIA_NAMING_MAX_ATTEMPTS` (padrão 3) e `MEDIA_NAMING_PAUSE_MS` (pausa entre imagens, padrão 1500ms).

## Telegram Bot

- `/gerar` — Gera carrosséis para todas as contas ativas
- `/gerar <account_id>` — Gera 1 carrossel para uma conta específica
- `/mais` / `/mais <account_id>` — Gera 1 carrossel extra
- `/status` — Informa o estado atual de execução e bloqueio de jobs

## Scripts & Comandos Úteis

```bash
# Testes (backend e frontend)
npm test
npm run test:backend
npm run test:frontend

# Build de produção
npm run build

# Banco de dados
npm run db:migrate
npm run db:seed
npm run media:scan

# Iniciar servidor em produção
npm start
```
