# IA com OpenCode Console

Toda a IA do marketing (copy dos carrosséis e nomeação de mídias) usa um único cliente: [`backend/src/pipeline/opencode.ts`](../backend/src/pipeline/opencode.ts). Ele fala a API OpenAI-compatível do OpenCode Console, então não há mais Gemini nem DeepSeek direto no código.

## Criar a API key

1. Acesse o [OpenCode Console](https://opencode.ai/console) e entre no workspace.
2. Abra o menu da conta (canto superior direito) → **Account**.
3. Em **Personal API keys**, clique em **Add API key**.
4. Escolha o workspace, um nome para a key e, se quiser, uma validade.
5. Clique em **Create** e copie a key (`oc_sk_...`). Ela é exibida uma única vez.

Para máquinas compartilhadas ou CI, owners/admins podem criar uma key de **service account** em **Settings → Service accounts → Add API Key** em vez de uma key pessoal.

> A key é um segredo: nunca comite o `.env` nem imprima a key em logs. O cliente não inclui a key nas mensagens de erro.

## Configuração

```bash
OPENCODE_API_KEY=oc_sk_...
OPENCODE_MODEL=deepseek-v4.1-flash
# opcional, já é o padrão:
# OPENCODE_BASE_URL=https://opencode.ai/inference/openai/v1
```

| Variável | Descrição | Padrão |
|---|---|---|
| `OPENCODE_API_KEY` | Key do OpenCode Console usada em todas as chamadas | *(obrigatório)* |
| `OPENCODE_MODEL` | Modelo de texto e visão | `deepseek-v4.1-flash` |
| `OPENCODE_BASE_URL` | Base URL da API OpenAI-compatível | `https://opencode.ai/inference/openai/v1` |

O endpoint usado é `POST {OPENCODE_BASE_URL}/chat/completions` com `Authorization: Bearer $OPENCODE_API_KEY`.

### Modelos

- O app usa `deepseek-v4.1-flash` (pago).
- **Não use `deepseek-v4.1-flash-free`**: o free tier só funciona dentro do cliente OpenCode. Por API, outros clientes recebem HTTP 403. O cliente rejeita esse modelo com uma mensagem explícita antes de chamar a rede.
- Para trocar de modelo, ajuste `OPENCODE_MODEL`; não é preciso mexer no código.

## Os dois usos

1. **Copy do carrossel (texto):** `generateCarouselCopy` em `backend/src/pipeline/copy.ts` envia system prompt + prompt do usuário com `response_format: json_object` e valida a quantidade de slides retornada.
2. **Nomeação de mídia (multimodal):** `generateImageName` em `backend/src/pipeline/imageNaming.ts` envia o prompt de nomeação e a imagem como `image_url` com data URL base64 (`data:image/<mime>;base64,...`). Formatos aceitos: JPEG, PNG, GIF e WebP.

## Robustez

- Timeout padrão de 60s por requisição (`AbortSignal.timeout`).
- Até 5 tentativas por chamada.
- Retry em HTTP 429 e 5xx, respeitando `Retry-After` (segundos ou data HTTP) quando presente; caso contrário, backoff exponencial de 1s até 30s.
- Timeouts e falhas de rede também são retentados.
- Erros 4xx (exceto 429) falham na hora com status e mensagem da API.
- Na nomeação, falhas são gravadas em `media_assets.ai_name_error`, incrementam `ai_name_attempts` e o asset sai da fila (`ai_name_status = 'failed'`) após `MEDIA_NAMING_MAX_ATTEMPTS` — nada fica preso em `pending` para sempre.

## Testes

```bash
npm run test:backend
```

Os testes de `backend/tests/pipeline/opencode.test.ts`, `prompts.test.ts`, `imageNaming.test.ts` e `backend/tests/media/aiNaming.test.ts` cobrem montagem do payload de texto, payload multimodal com imagem, leitura de config, mapeamento de erro e retry. Nenhum teste faz chamada de rede: o `fetch` é injetado.

## O que é manual no servidor

Criar a key no Console e colocá-la no `.env` do servidor (`OPENCODE_API_KEY`), depois reiniciar o processo (`pm2 restart` ou `docker compose up -d`). As variáveis antigas (`AI_PROVIDER`, `DEEPSEEK_*`, `GEMINI_*`) podem ser removidas do `.env`.
