import sharp from "sharp";
import { AppError } from "../../shared/errors.js";

export const MINIFIED_MAX_WIDTH = 1080;
export const MINIFIED_MAX_HEIGHT = 1920;
export const MINIFIED_JPEG_QUALITY = 82;

const SUPPORTED_INPUT_FORMATS = new Set(["jpeg", "jpg", "png", "webp"]);

/**
 * Resizes an uploaded image to fit inside the carousel canvas (1080x1920)
 * without cropping or enlarging, then re-encodes it as an optimized JPEG.
 * This is the "minificar" step used by the media library upload.
 */
export async function minifyImageForUpload(buffer: Buffer): Promise<Buffer> {
  let format = "";
  try {
    const metadata = await sharp(buffer).metadata();
    format = String(metadata.format ?? "").toLowerCase();
  } catch {
    throw new AppError("Arquivo de imagem inválido", 400, "invalid_image");
  }

  if (!SUPPORTED_INPUT_FORMATS.has(format)) {
    throw new AppError(
      `Formato de imagem não suportado: ${format || "desconhecido"}. Use JPG, PNG ou WebP.`,
      400,
      "invalid_image"
    );
  }

  try {
    return await sharp(buffer)
      .rotate()
      .resize({
        width: MINIFIED_MAX_WIDTH,
        height: MINIFIED_MAX_HEIGHT,
        fit: "inside",
        withoutEnlargement: true,
      })
      .jpeg({ quality: MINIFIED_JPEG_QUALITY, mozjpeg: true })
      .toBuffer();
  } catch {
    throw new AppError("Não foi possível minificar a imagem", 400, "invalid_image");
  }
}

/**
 * Builds a small preview buffer for the vision model. This keeps AI naming
 * fast and avoids sending huge originals when compression is disabled.
 */
export async function prepareImageForNaming(
  buffer: Buffer
): Promise<{ buffer: Buffer; contentType: string }> {
  try {
    const preview = await sharp(buffer)
      .rotate()
      .resize({
        width: 1024,
        height: 1024,
        fit: "inside",
        withoutEnlargement: true,
      })
      .jpeg({ quality: 80, mozjpeg: true })
      .toBuffer();
    return { buffer: preview, contentType: "image/jpeg" };
  } catch {
    return { buffer, contentType: "image/jpeg" };
  }
}
