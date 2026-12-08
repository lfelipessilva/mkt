import path from "node:path";
import { fileURLToPath } from "node:url";
import dotenv from "dotenv";
import { closePool, getPool } from "../src/shared/db/client.js";
import { getSocialPublisherProvider } from "../src/domain/social/factory.js";
import { syncSocialAccounts } from "../src/domain/social/accountsSync.js";
import { PostForMePublisherAdapter } from "../src/domain/social/providers/postforme.js";
import { normalizeSocialPlatform } from "../src/domain/social/routing.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
dotenv.config({ path: path.resolve(__dirname, "../../.env") });
dotenv.config({ path: path.resolve(__dirname, "../.env") });
dotenv.config();

const USAGE = `Uso: npm run social:postforme -- <comando>

Comandos:
  list                            Lista as contas conectadas no Post for Me
  sync                            Liga as contas do Post for Me às linhas de accounts
  connect <tiktok|instagram> [accountId]
                                  Gera a URL de OAuth para conectar uma conta nova
                                  (accountId vira o external_id da conta no Post for Me)

Variáveis: POSTFORME_API_KEY (obrigatória), POSTFORME_REDIRECT_URL (opcional para connect).`;

async function listAccounts(): Promise<void> {
  const provider = getSocialPublisherProvider("postforme");
  const accounts = await provider.listConnectedAccounts();
  if (accounts.length === 0) {
    console.log("Nenhuma conta TikTok/Instagram conectada no Post for Me.");
    return;
  }
  for (const account of accounts) {
    console.log(
      `${account.externalAccountId}\t${account.service}\t@${account.username}\t${account.externalId || "-"}`
    );
  }
}

async function syncAccounts(): Promise<void> {
  const pool = getPool();
  try {
    const result = await syncSocialAccounts(pool, undefined, {
      provider: "postforme",
    });
    console.log(JSON.stringify(result, null, 2));
  } finally {
    await closePool();
  }
}

async function connect(platformArg: string | undefined, accountId?: string): Promise<void> {
  const platform = normalizeSocialPlatform(platformArg);
  if (!platform) {
    throw new Error("Informe a plataforma: tiktok ou instagram");
  }

  const provider = getSocialPublisherProvider("postforme");
  if (!(provider instanceof PostForMePublisherAdapter)) {
    throw new Error("O provider Post for Me não está disponível");
  }

  const authUrl = await provider.getAuthUrl({
    platform,
    ...(accountId ? { externalId: accountId } : {}),
    ...(process.env.POSTFORME_REDIRECT_URL
      ? { redirectUrl: process.env.POSTFORME_REDIRECT_URL }
      : {}),
  });
  console.log(authUrl);
}

async function main(): Promise<void> {
  const command = process.argv[2] || "help";

  switch (command) {
    case "list":
      await listAccounts();
      break;
    case "sync":
      await syncAccounts();
      break;
    case "connect":
      await connect(process.argv[3], process.argv[4]);
      break;
    default:
      console.log(USAGE);
  }
}

main().catch((err) => {
  console.error("[postforme]", err instanceof Error ? err.message : err);
  process.exit(1);
});
