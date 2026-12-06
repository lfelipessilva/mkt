import { describe, it } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { SchemaType } from "@google/generative-ai";
import {
  toGeminiSchema,
  parseJson,
} from "../../src/pipeline/gemini.js";
import {
  buildUserPrompt,
  cleanVisualTopic,
  RESPONSE_SCHEMA,
  SYSTEM_INSTRUCTION,
} from "../../src/pipeline/prompts.js";

describe("pipeline: gemini & prompts", () => {
  it("SYSTEM_INSTRUCTION é idêntico em config/prompts.js e no backend", () => {
    const here = path.dirname(fileURLToPath(import.meta.url));
    const configSource = fs.readFileSync(
      path.resolve(here, "../../../config/prompts.js"),
      "utf8"
    );
    const match = configSource.match(/SYSTEM_INSTRUCTION = `([\s\S]*?)`;/);
    assert.ok(match, "SYSTEM_INSTRUCTION não encontrado em config/prompts.js");
    assert.equal(SYSTEM_INSTRUCTION, match[1]);
  });

  it("SYSTEM_INSTRUCTION cobre números, dicas, capa e as 8 famílias de intriga", () => {
    assert.match(SYSTEM_INSTRUCTION, /REGRA DE NÚMEROS/);
    assert.match(SYSTEM_INSTRUCTION, /economizei R\$ 430 usando o app/);
    assert.match(SYSTEM_INSTRUCTION, /PERMITIDO E DESEJADO/);
    assert.match(SYSTEM_INSTRUCTION, /O QUE FAZ UM ITEM BOM/);
    assert.match(SYSTEM_INSTRUCTION, /abrir uma lacuna que a pessoa quer fechar/);
    for (const family of [
      "tempo",
      "contradicao",
      "quem_mora",
      "inversao",
      "perda",
      "valor",
      "quantidade",
      "proibicao",
    ]) {
      assert.match(SYSTEM_INSTRUCTION, new RegExp(`\\b${family} —`));
    }
    assert.match(SYSTEM_INSTRUCTION, /deixa os perecíveis na porta da geladeira/);
    assert.match(SYSTEM_INSTRUCTION, /organize a despensa/);
  });

  it("cleanVisualTopic formats filenames properly", () => {
    assert.equal(cleanVisualTopic("mercado_compras_01.jpg"), "mercado compras");
    assert.equal(cleanVisualTopic("sala_estar.png"), "sala estar");
  });

  it("buildUserPrompt builds prompt with persona, capa, bait and slide tags", () => {
    const prompt = buildUserPrompt({
      persona: "Jovem solteira",
      arquetipoTitulo: "Como poupar no mercado",
      baitTrigger: "Dica secreta no final",
      slides: [
        { filename: "capa.jpg" },
        { filename: "mercado_01.jpg" },
        { filename: "app_listo_01.jpg", isListo: true },
      ],
    });

    assert.ok(prompt.includes("PERSONA: Jovem solteira"));
    assert.ok(prompt.includes("TÍTULO DA CAPA (reescreva mantendo exatamente a mesma ideia): Como poupar no mercado"));
    assert.ok(prompt.includes("BAIT PARA INSERIR EM UM DOS SLIDES ALEATÓRIOS (encaixe apenas onde fizer sentido natural): Dica secreta no final"));
    assert.ok(prompt.includes("Slide 1 (Capa)"));
    assert.ok(prompt.includes("Slide 2 [ALEATORIA]"));
    assert.ok(prompt.includes("Slide 3 [APP LISTO]"));
  });

  it("buildUserPrompt formats prompt when without bait", () => {
    const prompt = buildUserPrompt({
      persona: "Casal jovem",
      arquetipoTitulo: "Rotina a dois",
      slides: [{ filename: "capa.jpg" }],
    });

    assert.ok(prompt.includes("SEM BAIT NESTE POST"));
  });

  it("buildUserPrompt pede bait de intriga ancorado no tema_visual e evita a família anterior", () => {
    const prompt = buildUserPrompt({
      persona: "Mulher sozinha",
      arquetipoTitulo: "Como arrumar a cozinha",
      baitFamily: "tempo",
      baitSeed: "essa cozinha ficou pronta em 1 fim de semana",
      lastBaitFamily: "contradicao",
      slides: [{ filename: "cozinha_organizada_01.jpg" }],
    });

    assert.ok(prompt.includes("FAMÍLIA DE INTRIGA DESTE POST: tempo"));
    assert.ok(prompt.includes('NÃO use a família "contradicao" do post anterior'));
    assert.ok(prompt.includes('SEMENTE DE REFERÊNCIA: "essa cozinha ficou pronta em 1 fim de semana"'));
    assert.ok(prompt.includes("Parta desta linha e ajuste ao cômodo/cena da foto"));
    assert.ok(prompt.includes('tema_visual="cozinha organizada"'));
  });

  it("toGeminiSchema converts json schema definition to Gemini schema", () => {
    const schema = toGeminiSchema(RESPONSE_SCHEMA as any);
    assert.equal(schema.type, SchemaType.OBJECT);
    assert.ok(schema.properties);
    assert.equal(schema.properties.tema_escolhido.type, SchemaType.STRING);
    assert.equal(schema.properties.slides.type, SchemaType.ARRAY);
  });

  it("parseJson handles plain JSON and markdown-fenced JSON", () => {
    const plain = '{"tema": "economia"}';
    assert.deepEqual(parseJson(plain), { tema: "economia" });

    const fenced = '```json\n{"tema": "economia"}\n```';
    assert.deepEqual(parseJson(fenced), { tema: "economia" });
  });
});
