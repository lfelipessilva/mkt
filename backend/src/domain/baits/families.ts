/**
 * Famílias do bait de intriga.
 *
 * As primárias funcionam sobre qualquer foto; as secundárias só entram quando
 * a cena sustenta (armário, varanda, cozinha etc.). O seed carrega as sementes
 * de `config/intriga.json` na tabela `baits` com a família correspondente.
 */
export const PRIMARY_INTRIGA_FAMILIES = [
  "tempo",
  "contradicao",
  "quem_mora",
  "inversao",
  "perda",
] as const;

export const SECONDARY_INTRIGA_FAMILIES = [
  "valor",
  "quantidade",
  "proibicao",
] as const;

export const INTRIGA_FAMILIES = [
  ...PRIMARY_INTRIGA_FAMILIES,
  ...SECONDARY_INTRIGA_FAMILIES,
] as const;

export type IntrigaFamily = (typeof INTRIGA_FAMILIES)[number];

export type IntrigaSeeds = Partial<Record<IntrigaFamily, string[]>>;
