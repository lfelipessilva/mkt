# Publicação pelo Post for Me (TikTok + Instagram)

O Post for Me é um provedor de publicação social. Neste app ele fica ao lado do
Zernio, atrás da mesma interface (`SocialPublisherProvider`), e é escolhido por
conta pela coluna `accounts.social_provider` (`postforme`). Contas com qualquer
outro valor (inclusive vazio) continuam usando o Zernio.

O adapter fica em `backend/src/domain/social/providers/postforme.ts`.

## 1. Configurar a credencial

```bash
cp .env.example .env
```

Preencha:

```dotenv
POSTFORME_API_KEY=pk_...
# opcionais
POSTFORME_API_URL=https://api.postforme.dev
POSTFORME_REDIRECT_URL=https://seu-painel.example/oauth/callback
```

A chave nunca é impressa em log nem devolvida pela API. Sem ela, o provider
responde `400 postforme_config` com a mensagem `POSTFORME_API_KEY is not configured`.

O mesmo `POSTFORME_API_KEY` vale para todas as contas Post for Me.

## 2. Conectar contas

As contas são conectadas por OAuth. Há dois caminhos equivalentes.

### Pelo endpoint do painel

```bash
curl -s "$APP_BASE_URL/api/v1/social/connect/postforme/tiktok?accountId=rebeca.andrade.daily" \
  -H "Authorization: Bearer $API_TOKEN"
# -> { "authUrl": "https://...", "provider": "postforme", "platform": "tiktok" }
```

```bash
curl -s "$APP_BASE_URL/api/v1/social/connect/postforme/instagram?accountId=rebeca.andrade.daily" \
  -H "Authorization: Bearer $API_TOKEN"
```

Abra a `authUrl` retornada, autorize no TikTok/Instagram e volte ao app. O
parâmetro `accountId` é enviado como `external_id` na conexão, então a
sincronização consegue ligar a conta nova à linha de `accounts` certa.

### Pelo script

```bash
cd backend
npm run social:postforme -- connect tiktok rebeca.andrade.daily
npm run social:postforme -- connect instagram rebeca.andrade.daily
```

O comando imprime só a URL. Use `POSTFORME_REDIRECT_URL` se quiser um callback
diferente do configurado no painel do Post for Me.

> O TikTok é autorizado em uma conta e o Instagram em outra conexão. Para a
> mesma persona publicar nas duas redes, conecte as duas e deixe cada uma em
> uma linha de `accounts` (por exemplo `rebeca.andrade.daily` e
> `rebeca.andrade.daily_instagram`). O sync faz isso automaticamente quando o
> handle já existe em outra plataforma: cria a conta importada com sufixo.

## 3. Listar e vincular as contas

```bash
cd backend
npm run social:postforme -- list
```

Exemplo de saída (id do Post for Me, plataforma, @handle, external_id):

```
spc_123  tiktok     @rebeca.andrade.daily  rebeca.andrade.daily
spc_456  instagram  @rebeca.andrade.daily  -
```

Para vincular ao banco:

```bash
npm run social:postforme -- sync
```

Ou pelo painel:

```bash
curl -X POST "$APP_BASE_URL/api/v1/social/accounts/sync?provider=postforme" \
  -H "Authorization: Bearer $API_TOKEN"
```

O sync grava em `accounts`:

- `external_account_id` = id da conta social no Post for Me (`spc_...`)
- `social_provider` = `postforme`
- `social_account_metadata.platform` = `tiktok` ou `instagram`
- `social_account_metadata.channel_username` = handle

Contas já vinculadas ao TikTok não são sobrescritas quando o mesmo handle do
Instagram é sincronizado (o match considera a plataforma).

## 4. Publicar

A conta entra no fluxo normal de publicação. O provider é escolhido por conta:

- `POST /api/v1/carousels/runs/:id/send?channel=social` (ou `channel=zernio`)
- agendador diário: conta `postforme` usa o canal `social`
- aprovação: `POST /api/v1/automation/runs/:runId/approve`

O payload montado é:

```json
{
  "caption": "<legenda do run>",
  "social_accounts": ["spc_123", "spc_456"],
  "media": [{ "url": "https://media.postforme.dev/..." }],
  "scheduled_at": "2026-12-10T15:00:00.000Z",
  "external_id": "<run id>",
  "platform_configurations": {
    "tiktok": {
      "privacy_status": "public",
      "allow_comment": true,
      "allow_duet": true,
      "allow_stitch": true,
      "auto_add_music": true
    }
  },
  "account_configurations": [
    {
      "social_account_id": "spc_123",
      "configuration": { "caption": "Legenda só do TikTok" }
    }
  ]
}
```

`account_configurations[].configuration.caption` é o override de legenda por
conta (persona). `scheduled_at` só vai em modo agendado; sem ele o Post for Me
publica na hora.

### Limites por plataforma

| Plataforma | Máximo de imagens por carrossel |
| --- | --- |
| TikTok | 35 |
| Instagram | 10 |

Acima do limite o dispatch falha com `400 platform_media_limit` e uma mensagem
dizendo a plataforma, o máximo e quantas imagens o carrossel tem.

### Instagram Business/Criador

O Instagram só publica em conta Business ou Criadora. Se a conexão for pessoal,
o Post for Me recusa a publicação e o app devolve
`400 instagram_not_business` com a instrução de reconectar como profissional.

### Mídia

Os carrosséis ficam no bucket privado do Silo/MinIO e são servidos por URLs
assinadas que expiram em 1 hora. Por isso o adapter baixa cada slide e envia
para o Post for Me (`POST /v1/media/create-upload-url` + `PUT` na URL assinada)
antes de criar o post. A URL pública do Post for Me é a que vai no payload, o
que mantém o agendamento válido mesmo depois de a URL do Silo expirar.

## 5. Métricas

O worker diário (`syncTikTokMetricsDailyJob`) inclui posts com
`tiktok_posts.provider = 'postforme'` e consulta:

```
GET /v1/social-account-feeds/{social_account_id}?social_post_id=<post>&expand=metrics
```

O `social_account_id` vem de `accounts.external_account_id` e a plataforma de
`tiktok_posts.platform` (ou `accounts.social_account_metadata.platform`). São
gravados views, likes, comentários, shares, saves e, quando existirem, reach e
visitas ao perfil (Instagram) em `tiktok_posts` e `tiktok_metrics`.

A conexão precisa do escopo `feeds` para ler métricas; tanto o endpoint quanto o
script pedem `permissions: ["posts", "feeds"]` na URL de autorização.

## 6. Troubleshooting

| Sintoma | Causa provável |
| --- | --- |
| `postforme_config` | `POSTFORME_API_KEY` ausente no ambiente do backend |
| `platform_media_limit` | Carrossel com mais imagens do que a plataforma aceita |
| `instagram_not_business` | Conta do Instagram pessoal; reconecte como Business/Criador |
| `unsupported_platform` | A conta do Post for Me não é TikTok nem Instagram |
| Métricas zeradas | Conexão sem o escopo `feeds` ou post ainda sem dados no Post for Me |

## 7. Testes

```bash
cd backend
npx tsx --test tests/social/postforme.test.ts tests/social/routing.test.ts
```

Nenhum teste chama a API real: o adapter recebe um cliente falso e um `fetch`
falso.
