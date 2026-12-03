"use client";

import React, { useEffect, useRef, useState } from "react";
import { Camera, Upload } from "lucide-react";
import { compressImageToWebP } from "@/lib/image";

export interface ImageUploadFieldProps {
  fieldName: string;
  urlFieldName: string;
  label: string;
  urlValue: string;
  onUrlChange: (value: string) => void;
  maxDimension?: number;
  quality?: number;
  urlPlaceholder?: string;
  helperText?: string;
  previewTitle?: string;
  emptyPreviewText?: string;
  imageAlt?: string;
  accent?: "amber" | "orange";
  extraControls?: React.ReactNode;
  onFileCompressed?: (
    file: File
  ) => Promise<{ url?: string; error?: string } | void>;
}

export function ImageUploadField({
  fieldName,
  urlFieldName,
  label,
  urlValue,
  onUrlChange,
  maxDimension = 1200,
  quality = 0.82,
  urlPlaceholder = "https://i.postimg.cc/xxxxx/imagen.webp o /uploads/...",
  helperText,
  previewTitle = "Vista Previa",
  emptyPreviewText = "Sin imagen",
  imageAlt = "Vista previa",
  accent = "amber",
  extraControls,
  onFileCompressed,
}: ImageUploadFieldProps) {
  const formFileInputRef = useRef<HTMLInputElement | null>(null);
  const galleryInputRef = useRef<HTMLInputElement | null>(null);
  const cameraInputRef = useRef<HTMLInputElement | null>(null);

  const [selectedFileName, setSelectedFileName] = useState<string | null>(null);
  const [selectedFileSizeKb, setSelectedFileSizeKb] = useState<number | null>(null);
  const [localPreviewUrl, setLocalPreviewUrl] = useState<string | null>(null);
  const [compressing, setCompressing] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [previewError, setPreviewError] = useState(false);

  useEffect(() => {
    return () => {
      if (localPreviewUrl && localPreviewUrl.startsWith("blob:")) {
        URL.revokeObjectURL(localPreviewUrl);
      }
    };
  }, [localPreviewUrl]);

  const handleFilePicked = async (rawFile: File | undefined) => {
    if (!rawFile) return;
    setErrorMsg(null);
    setCompressing(true);

    try {
      const compressed = await compressImageToWebP(rawFile, maxDimension, quality);
      if (onFileCompressed) {
        const uploadRes = await onFileCompressed(compressed);
        if (uploadRes && uploadRes.error) {
          throw new Error(uploadRes.error);
        }
        if (localPreviewUrl && localPreviewUrl.startsWith("blob:")) {
          URL.revokeObjectURL(localPreviewUrl);
        }
        setLocalPreviewUrl(null);
        if (formFileInputRef.current) formFileInputRef.current.value = "";
        setSelectedFileName(compressed.name);
        setSelectedFileSizeKb(Math.max(1, Math.round(compressed.size / 1024)));
        setPreviewError(false);
        if (uploadRes && uploadRes.url) {
          onUrlChange(uploadRes.url);
        }
        return;
      }

      if (!formFileInputRef.current || typeof DataTransfer === "undefined") {
        throw new Error("Tu navegador no soporta preparar el archivo comprimido para envío.");
      }
      const dt = new DataTransfer();
      dt.items.add(compressed);
      formFileInputRef.current.files = dt.files;

      if (localPreviewUrl && localPreviewUrl.startsWith("blob:")) {
        URL.revokeObjectURL(localPreviewUrl);
      }
      const nextPreview = URL.createObjectURL(compressed);
      setLocalPreviewUrl(nextPreview);
      setSelectedFileName(compressed.name);
      setSelectedFileSizeKb(Math.max(1, Math.round(compressed.size / 1024)));
      setPreviewError(false);
    } catch (err: unknown) {
      if (formFileInputRef.current) {
        formFileInputRef.current.value = "";
      }
      setSelectedFileName(null);
      setSelectedFileSizeKb(null);
      setErrorMsg(
        err instanceof Error ? err.message : "No se pudo comprimir la imagen a WebP."
      );
    } finally {
      setCompressing(false);
    }
  };

  const handleClear = () => {
    if (localPreviewUrl && localPreviewUrl.startsWith("blob:")) {
      URL.revokeObjectURL(localPreviewUrl);
    }
    setLocalPreviewUrl(null);
    setSelectedFileName(null);
    setSelectedFileSizeKb(null);
    setErrorMsg(null);
    setPreviewError(false);
    if (formFileInputRef.current) formFileInputRef.current.value = "";
    if (galleryInputRef.current) galleryInputRef.current.value = "";
    if (cameraInputRef.current) cameraInputRef.current.value = "";
    onUrlChange("");
  };

  const effectivePreview = localPreviewUrl || urlValue.trim();
  const trimmedUrl = urlValue.trim();
  const showExternalNotice =
    !localPreviewUrl && trimmedUrl.length > 0 && !trimmedUrl.startsWith("/uploads/");

  const focusRing =
    accent === "orange"
      ? "focus:border-orange-500 focus:ring-orange-500"
      : "focus:border-amber-500 focus:ring-amber-500";
  const hoverBorder =
    accent === "orange" ? "hover:border-orange-400" : "hover:border-amber-400";

  return (
    <div className="grid grid-cols-1 md:grid-cols-3 gap-6 items-start">
      <div className="md:col-span-2 space-y-3">
        <label className="block text-[11px] font-semibold text-slate-300">{label}</label>

        <div className="flex items-center gap-2 flex-wrap">
          <button
            type="button"
            disabled={compressing}
            onClick={() => galleryInputRef.current?.click()}
            className={`inline-flex items-center gap-2 px-3.5 py-2 rounded-xl text-xs font-black uppercase tracking-wider bg-slate-900 border border-slate-700 ${hoverBorder} hover:bg-slate-800 text-white transition-all active:scale-95 cursor-pointer shadow-md disabled:opacity-50`}
          >
            <Upload className="h-3.5 w-3.5 text-amber-400" />
            {compressing ? "Comprimiendo..." : "Elegir de Galería"}
          </button>

          <button
            type="button"
            disabled={compressing}
            onClick={() => cameraInputRef.current?.click()}
            className="inline-flex items-center gap-2 px-3.5 py-2 rounded-xl text-xs font-black uppercase tracking-wider bg-gradient-to-r from-red-600 to-amber-600 hover:from-red-500 hover:to-amber-500 text-white transition-all active:scale-95 cursor-pointer shadow-md disabled:opacity-50"
          >
            <Camera className="h-3.5 w-3.5" />
            Tomar Foto con Celular
          </button>

          {selectedFileName && (
            <span className="inline-flex items-center gap-1.5 px-3 py-1 rounded-lg text-xs font-bold text-emerald-300 bg-emerald-950/80 border border-emerald-500/40 truncate max-w-[240px]">
              ✓ {selectedFileName}
              {selectedFileSizeKb !== null ? ` (${selectedFileSizeKb} KB)` : ""}
            </span>
          )}

          {(trimmedUrl || selectedFileName) && (
            <button
              type="button"
              onClick={handleClear}
              className="text-xs text-slate-400 hover:text-red-400 px-2 py-1 rounded transition-colors cursor-pointer"
            >
              ✕ Quitar
            </button>
          )}
        </div>

        {/* Input real enviado dentro del FormData con el archivo ya comprimido a WebP */}
        <input
          ref={formFileInputRef}
          type="file"
          name={fieldName}
          accept="image/*"
          className="hidden"
        />

        {/* Selector de galería (sin capture) */}
        <input
          ref={galleryInputRef}
          type="file"
          accept="image/*"
          className="hidden"
          onChange={(e) => {
            const file = e.target.files?.[0];
            e.target.value = "";
            void handleFilePicked(file);
          }}
        />

        {/* Selector de cámara trasera móvil (capture="environment") */}
        <input
          ref={cameraInputRef}
          type="file"
          accept="image/*"
          capture="environment"
          className="hidden"
          onChange={(e) => {
            const file = e.target.files?.[0];
            e.target.value = "";
            void handleFilePicked(file);
          }}
        />

        {errorMsg && (
          <p className="text-xs text-red-400 bg-red-950/40 border border-red-500/30 rounded-lg px-3 py-2 font-semibold">
            ⚠️ {errorMsg}
          </p>
        )}

        <div className="space-y-1">
          <label className="block text-[11px] font-semibold text-slate-400">
            O pega una URL Directa (HTTPS o /uploads/...)
          </label>
          <input
            type="text"
            name={urlFieldName}
            value={urlValue}
            onChange={(e) => {
              if (localPreviewUrl && localPreviewUrl.startsWith("blob:")) {
                URL.revokeObjectURL(localPreviewUrl);
              }
              setLocalPreviewUrl(null);
              setSelectedFileName(null);
              setSelectedFileSizeKb(null);
              if (formFileInputRef.current) formFileInputRef.current.value = "";
              onUrlChange(e.target.value);
              setPreviewError(false);
            }}
            placeholder={urlPlaceholder}
            className={`w-full bg-slate-950 border border-slate-800 ${focusRing} block px-4 py-2.5 rounded-xl text-white text-xs focus:outline-none focus:ring-1`}
          />
          {showExternalNotice && (
            <p className="text-[11px] text-amber-300 bg-amber-950/35 border border-amber-500/30 rounded-lg px-2.5 py-1.5 leading-snug">
              Esta foto queda fuera del servidor y NO entra en el respaldo ZIP. Sube el archivo para incluirla en el respaldo.
            </p>
          )}
        </div>

        {extraControls}

        {helperText && (
          <p className="text-[11px] text-slate-400 leading-snug">{helperText}</p>
        )}
      </div>

      <div className="space-y-2">
        <label className="block text-xs font-semibold text-slate-300">{previewTitle}</label>
        <div className="h-28 bg-slate-950 border border-slate-800 rounded-xl flex items-center justify-center p-2 relative overflow-hidden">
          {effectivePreview ? (
            !previewError ? (
              <img
                src={effectivePreview}
                alt={imageAlt}
                onError={() => setPreviewError(true)}
                className="max-h-full max-w-full object-contain rounded-lg shadow"
              />
            ) : (
              <div className="text-center p-2">
                <p className="text-[11px] text-red-400 font-semibold">⚠️ No se pudo cargar.</p>
                <p className="text-[10px] text-slate-400">Verifica la URL o sube un archivo.</p>
              </div>
            )
          ) : (
            <span className="text-xs text-slate-500 italic">{emptyPreviewText}</span>
          )}
        </div>
      </div>
    </div>
  );
}
