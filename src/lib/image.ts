export type HeicConverterFn = (params: {
  blob: Blob;
  toType: string;
  quality?: number;
}) => Promise<Blob | Blob[]>;

export function isHeicOrHeifFile(file: { name?: string | null; type?: string | null }): boolean {
  const mime = (file.type || "").toLowerCase().trim();
  const name = (file.name || "").toLowerCase().trim();
  return (
    mime === "image/heic" ||
    mime === "image/heif" ||
    mime === "image/heic-sequence" ||
    mime === "image/heif-sequence" ||
    /\.(heic|heif)$/i.test(name)
  );
}

export async function convertHeicToJpegFile(
  file: File,
  customConverter?: HeicConverterFn
): Promise<File> {
  let converter = customConverter;
  if (!converter) {
    const mod = await import("heic2any");
    converter = ((mod as any).default || mod) as HeicConverterFn;
  }

  const converted = await converter({
    blob: file,
    toType: "image/jpeg",
    quality: 0.92,
  });

  const resultBlob = Array.isArray(converted) ? converted[0] : converted;
  if (!resultBlob || resultBlob.size === 0) {
    throw new Error("No se pudo convertir la imagen HEIC/HEIF.");
  }

  const cleanName = file.name.replace(/\.[^.]+$/, "") || "imagen";
  return new File([resultBlob], `${cleanName}.jpg`, {
    type: resultBlob.type || "image/jpeg",
    lastModified: Date.now(),
  });
}

function encodeStandardImageToWebP(
  file: File,
  maxDim: number,
  quality: number
): Promise<File> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = (e) => {
      const dataUrl = e.target?.result;
      if (typeof dataUrl !== "string") {
        reject(new Error("No se pudo leer la imagen seleccionada."));
        return;
      }

      const img = new Image();
      img.onload = () => {
        let { width, height } = img;
        if (width <= 0 || height <= 0) {
          reject(new Error("La imagen no tiene dimensiones válidas."));
          return;
        }
        if (width > maxDim || height > maxDim) {
          if (width > height) {
            height = Math.round((height * maxDim) / width);
            width = maxDim;
          } else {
            width = Math.round((width * maxDim) / height);
            height = maxDim;
          }
        }

        const canvas = document.createElement("canvas");
        canvas.width = width;
        canvas.height = height;
        const ctx = canvas.getContext("2d");
        if (!ctx) {
          reject(new Error("No se pudo inicializar el compresor WebP en el navegador."));
          return;
        }

        ctx.drawImage(img, 0, 0, width, height);
        canvas.toBlob(
          (blob) => {
            if (!blob || blob.size === 0 || blob.type !== "image/webp") {
              reject(
                new Error(
                  "No se pudo comprimir la foto a WebP. Intenta con otra imagen; no se subió el archivo original."
                )
              );
              return;
            }
            const cleanName = file.name.replace(/\.[^.]+$/, "") || "imagen";
            const compressed = new File([blob], `${cleanName}.webp`, {
              type: "image/webp",
              lastModified: Date.now(),
            });
            resolve(compressed);
          },
          "image/webp",
          quality
        );
      };
      img.onerror = () =>
        reject(new Error("No se pudo decodificar la imagen para comprimirla a WebP."));
      img.src = dataUrl;
    };
    reader.onerror = () =>
      reject(new Error("Error al leer el archivo de imagen antes de comprimir."));
    reader.readAsDataURL(file);
  });
}

/**
 * Comprime cualquier foto (incluyendo HEIC/HEIF de iPhone vía heic2any)
 * a formato WebP optimizado en el navegador antes de enviarla al servidor.
 * Si falla la lectura, decodificación o codificación WebP, rechaza con error explícito
 * para nunca subir el original sin comprimir.
 */
export async function compressImageToWebP(
  file: File,
  maxDim = 1200,
  quality = 0.82,
  options?: {
    heicConverter?: HeicConverterFn;
    encodeFn?: (source: File, maxDim: number, quality: number) => Promise<File>;
  }
): Promise<File> {
  const isHeic = Boolean(file && isHeicOrHeifFile(file));
  if (!file || (!file.type.startsWith("image/") && !isHeic)) {
    throw new Error("El archivo seleccionado no es una imagen válida.");
  }

  const encode = options?.encodeFn ?? encodeStandardImageToWebP;

  try {
    return await encode(file, maxDim, quality);
  } catch (err) {
    if (!isHeic) {
      throw err;
    }
    const jpegFile = await convertHeicToJpegFile(file, options?.heicConverter);
    return await encode(jpegFile, maxDim, quality);
  }
}
