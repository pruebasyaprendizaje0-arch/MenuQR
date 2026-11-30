"use client";

import React, { useCallback, useEffect, useRef, useState } from "react";
import { AlertTriangle, X } from "lucide-react";

export interface ConfirmDialogOptions {
  title?: string;
  message: string;
  confirmLabel?: string;
  cancelLabel?: string;
  tone?: "danger" | "warning" | "default";
}

interface PendingConfirmState extends ConfirmDialogOptions {
  resolve: (confirmed: boolean) => void;
}

export function ConfirmModal({
  open,
  title = "Confirmar acción",
  message,
  confirmLabel = "Confirmar",
  cancelLabel = "Cancelar",
  tone = "danger",
  onConfirm,
  onCancel,
}: {
  open: boolean;
  title?: string;
  message: string;
  confirmLabel?: string;
  cancelLabel?: string;
  tone?: "danger" | "warning" | "default";
  onConfirm: () => void;
  onCancel: () => void;
}) {
  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") onCancel();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [open, onCancel]);

  if (!open) return null;

  const confirmBtnClass =
    tone === "danger"
      ? "bg-red-600 hover:bg-red-500 text-white shadow-red-600/20"
      : tone === "warning"
      ? "bg-amber-600 hover:bg-amber-500 text-white shadow-amber-600/20"
      : "bg-emerald-600 hover:bg-emerald-500 text-white shadow-emerald-600/20";

  return (
    <div
      data-testid="custom-confirm-modal"
      role="dialog"
      aria-modal="true"
      className="fixed inset-0 z-[200] flex items-center justify-center p-4 bg-slate-950/80 backdrop-blur-sm animate-fade-in"
    >
      <div className="bg-slate-900 border border-slate-800 rounded-2xl max-w-md w-full p-6 space-y-4 shadow-2xl">
        <div className="flex items-start justify-between gap-3">
          <div className="flex items-center gap-3">
            <div
              className={`w-10 h-10 rounded-xl flex items-center justify-center shrink-0 ${
                tone === "danger"
                  ? "bg-red-500/15 text-red-400 border border-red-500/30"
                  : tone === "warning"
                  ? "bg-amber-500/15 text-amber-400 border border-amber-500/30"
                  : "bg-slate-800 text-slate-300 border border-slate-700"
              }`}
            >
              <AlertTriangle className="w-5 h-5" />
            </div>
            <h3 className="text-base font-black text-white">{title}</h3>
          </div>
          <button
            type="button"
            onClick={onCancel}
            className="text-slate-400 hover:text-white p-1 rounded-lg hover:bg-slate-800 transition"
            aria-label="Cerrar"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <p className="text-xs text-slate-300 leading-relaxed whitespace-pre-line">{message}</p>

        <div className="flex items-center justify-end gap-2 pt-2">
          <button
            type="button"
            data-testid="custom-confirm-cancel"
            onClick={onCancel}
            className="px-4 py-2.5 rounded-xl bg-slate-800 hover:bg-slate-700 text-slate-200 text-xs font-bold transition"
          >
            {cancelLabel}
          </button>
          <button
            type="button"
            data-testid="custom-confirm-accept"
            onClick={onConfirm}
            className={`px-4 py-2.5 rounded-xl text-xs font-black transition shadow-lg ${confirmBtnClass}`}
          >
            {confirmLabel}
          </button>
        </div>
      </div>
    </div>
  );
}

/**
 * Hook no bloqueante para reemplazar `window.confirm()` sin congelar el hilo principal del navegador.
 */
export function useConfirmDialog() {
  const [pending, setPending] = useState<PendingConfirmState | null>(null);
  const pendingRef = useRef<PendingConfirmState | null>(null);

  const requestConfirm = useCallback((options: string | ConfirmDialogOptions): Promise<boolean> => {
    return new Promise<boolean>((resolve) => {
      if (pendingRef.current) {
        pendingRef.current.resolve(false);
      }
      const normalized: ConfirmDialogOptions =
        typeof options === "string" ? { message: options } : options;
      const nextState: PendingConfirmState = {
        ...normalized,
        resolve,
      };
      pendingRef.current = nextState;
      setPending(nextState);
    });
  }, []);

  const handleConfirm = useCallback(() => {
    const current = pendingRef.current;
    pendingRef.current = null;
    setPending(null);
    current?.resolve(true);
  }, []);

  const handleCancel = useCallback(() => {
    const current = pendingRef.current;
    pendingRef.current = null;
    setPending(null);
    current?.resolve(false);
  }, []);

  const confirmDialogElement = (
    <ConfirmModal
      open={Boolean(pending)}
      title={pending?.title || "Confirmar acción"}
      message={pending?.message || ""}
      confirmLabel={pending?.confirmLabel || "Confirmar"}
      cancelLabel={pending?.cancelLabel || "Cancelar"}
      tone={pending?.tone || "danger"}
      onConfirm={handleConfirm}
      onCancel={handleCancel}
    />
  );

  return { requestConfirm, confirmDialogElement };
}
