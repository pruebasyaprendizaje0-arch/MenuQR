import assert from "node:assert/strict";
import { saveUploadedFile } from "./storage";
import { compressImageToWebP, isHeicOrHeifFile } from "./image";

async function run() {
  // 1. Archivo > 5MB debe ser rechazado por saveUploadedFile (retorna null -> actions retornan error explícito)
  const sixMbBuffer = new Uint8Array(6 * 1024 * 1024);
  // Magic bytes WebP válidos (RIFF....WEBP) pero tamaño > 5MB
  sixMbBuffer[0] = 0x52;
  sixMbBuffer[1] = 0x49;
  sixMbBuffer[2] = 0x46;
  sixMbBuffer[3] = 0x46;
  sixMbBuffer[8] = 0x57;
  sixMbBuffer[9] = 0x45;
  sixMbBuffer[10] = 0x42;
  sixMbBuffer[11] = 0x50;
  const oversizedFile = new File([sixMbBuffer], "big-photo.webp", { type: "image/webp" });
  const oversizedRes = await saveUploadedFile(oversizedFile);
  assert.equal(oversizedRes, null, "Archivo >5MB debe devolver null en saveUploadedFile");
  console.log("PASS: saveUploadedFile rejects >5MB image (triggers explicit error in actions.ts)");

  // 2. Archivo con magic bytes inválidos debe ser rechazado por saveUploadedFile
  const badBytes = new File([Buffer.from("not-an-image-payload")], "fake.webp", {
    type: "image/webp",
  });
  const badRes = await saveUploadedFile(badBytes);
  assert.equal(badRes, null, "Archivo con magic bytes inválidos debe devolver null");
  console.log("PASS: saveUploadedFile rejects invalid magic bytes");

  // 3. compressImageToWebP rechaza archivos no imagen
  await assert.rejects(
    () => compressImageToWebP(new File(["hello"], "doc.txt", { type: "text/plain" })),
    /imagen válida/
  );
  console.log("PASS: compressImageToWebP rejects non-image files");

  // 4. Detección HEIC/HEIF por MIME y por extensión (incluso con MIME vacío en Android/Windows)
  assert.equal(isHeicOrHeifFile({ name: "IMG_1234.HEIC", type: "" }), true);
  assert.equal(isHeicOrHeifFile({ name: "photo.heif", type: "image/heif" }), true);
  assert.equal(isHeicOrHeifFile({ name: "photo", type: "image/heic" }), true);
  assert.equal(isHeicOrHeifFile({ name: "photo.jpg", type: "image/jpeg" }), false);
  console.log("PASS: isHeicOrHeifFile detects HEIC/HEIF by extension or MIME");

  // 5. Fallback HEIC -> JPEG vía heicConverter -> WebP con parámetros maxDim y quality
  let converterCalls = 0;
  let lastEncodeArgs: { name: string; type: string; maxDim: number; quality: number } | null = null;
  const heicFile = new File([new Uint8Array([1, 2, 3])], "iphone-photo.heic", {
    type: "image/heic",
  });

  const webpResult = await compressImageToWebP(heicFile, 800, 0.9, {
    heicConverter: async ({ blob, toType }) => {
      converterCalls++;
      assert.equal(blob, heicFile);
      assert.equal(toType, "image/jpeg");
      return new Blob([new Uint8Array([0xff, 0xd8, 0xff])], { type: "image/jpeg" });
    },
    encodeFn: async (source, maxDim, quality) => {
      if (isHeicOrHeifFile(source)) {
        throw new Error("No se pudo decodificar la imagen para comprimirla a WebP.");
      }
      lastEncodeArgs = { name: source.name, type: source.type, maxDim, quality };
      return new File([new Uint8Array([1, 2, 3])], "iphone-photo.webp", {
        type: "image/webp",
      });
    },
  });

  assert.equal(converterCalls, 1);
  assert.equal(webpResult.type, "image/webp");
  assert.equal(webpResult.name, "iphone-photo.webp");
  assert.deepEqual(lastEncodeArgs, {
    name: "iphone-photo.jpg",
    type: "image/jpeg",
    maxDim: 800,
    quality: 0.9,
  });
  console.log("PASS: compressImageToWebP falls back to heicConverter -> WebP preserving maxDim/quality");

  console.log("ALL IMAGE UPLOAD VALIDATION TESTS PASSED");
}

run().catch((err) => {
  console.error("TEST FAILED:", err);
  process.exit(1);
});
