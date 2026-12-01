import { describe, it } from "node:test";
import assert from "node:assert/strict";
import sharp from "sharp";
import {
  MINIFIED_MAX_HEIGHT,
  MINIFIED_MAX_WIDTH,
  minifyImageForUpload,
  prepareImageForNaming,
} from "../../src/domain/media/process.js";

describe("media process", () => {
  it("resizes a large image to fit the carousel canvas and converts to JPEG", async () => {
    const source = await sharp({
      create: {
        width: 2000,
        height: 3000,
        channels: 3,
        background: { r: 20, g: 40, b: 60 },
      },
    })
      .jpeg()
      .toBuffer();

    const output = await minifyImageForUpload(source);
    const metadata = await sharp(output).metadata();

    assert.equal(metadata.format, "jpeg");
    assert.ok((metadata.width ?? 0) <= MINIFIED_MAX_WIDTH);
    assert.ok((metadata.height ?? 0) <= MINIFIED_MAX_HEIGHT);
    assert.equal(metadata.width, 1080);
    assert.equal(metadata.height, 1620);
    assert.ok(output.length > 0);
  });

  it("does not enlarge small images", async () => {
    const source = await sharp({
      create: {
        width: 400,
        height: 500,
        channels: 3,
        background: { r: 10, g: 10, b: 10 },
      },
    })
      .png()
      .toBuffer();

    const output = await minifyImageForUpload(source);
    const metadata = await sharp(output).metadata();

    assert.equal(metadata.width, 400);
    assert.equal(metadata.height, 500);
  });

  it("builds a small JPEG preview for AI naming", async () => {
    const source = await sharp({
      create: {
        width: 3000,
        height: 2000,
        channels: 3,
        background: { r: 100, g: 120, b: 140 },
      },
    })
      .png()
      .toBuffer();

    const preview = await prepareImageForNaming(source);
    const metadata = await sharp(preview.buffer).metadata();

    assert.equal(preview.contentType, "image/jpeg");
    assert.equal(metadata.format, "jpeg");
    assert.ok((metadata.width ?? 0) <= 1024);
    assert.ok((metadata.height ?? 0) <= 1024);
  });

  it("rejects invalid image buffers", async () => {
    await assert.rejects(
      () => minifyImageForUpload(Buffer.from("not-an-image")),
      /imagem inválid/i
    );
  });
});
