const INTERNAL_METADATA_MARKERS = [
  "exige_prepago",
  "pago_confirmado",
  "pago_confirmado_por",
  "pricing_snapshot",
  "pricing_version",
  "round_attempt_id",
  "client_secret",
];

/**
 * Filtra detalles internos JSON (exige_prepago, pago_confirmado, pricing_snapshot, etc.)
 * para que la página pública de rastreo nunca muestre JSON crudo al cliente.
 */
export function formatCustomerPaymentDetails(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;

  if (trimmed.startsWith("{") || trimmed.startsWith("[")) {
    try {
      const parsed = JSON.parse(trimmed);
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
        const candidate =
          typeof (parsed as Record<string, unknown>).texto === "string"
            ? String((parsed as Record<string, unknown>).texto).trim()
            : typeof (parsed as Record<string, unknown>).label === "string"
            ? String((parsed as Record<string, unknown>).label).trim()
            : typeof (parsed as Record<string, unknown>).detalle === "string"
            ? String((parsed as Record<string, unknown>).detalle).trim()
            : "";
        if (
          candidate &&
          !candidate.startsWith("{") &&
          !INTERNAL_METADATA_MARKERS.some((m) => candidate.includes(m))
        ) {
          return candidate;
        }
      }
      return null;
    } catch {
      // Si parece JSON roto con claves internas, ocultarlo también
    }
  }

  if (INTERNAL_METADATA_MARKERS.some((marker) => trimmed.includes(marker))) {
    return null;
  }

  return trimmed;
}
