import assert from "node:assert/strict";
import { saveUploadedFile } from "./storage";
import { compressImageToWebP } from "./image";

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

  console.log("ALL IMAGE UPLOAD VALIDATION TESTS PASSED");
}

run().catch((err) => {
  console.error("TEST FAILED:", err);
  process.exit(1);
});
