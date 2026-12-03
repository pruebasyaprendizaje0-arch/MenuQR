export type VerticalSuggestionKey =
  | "menuqr"
  | "ctalo"
  | "reservas"
  | "citas"
  | "servicios";

const BASE_KEYWORDS_BY_VERTICAL: Record<VerticalSuggestionKey, string[]> = {
  menuqr: [
    "menú digital",
    "restaurante",
    "comida a domicilio",
    "pedir por whatsapp",
    "menú qr",
    "almuerzos",
    "mariscos y platos típicos",
  ],
  ctalo: [
    "catálogo digital",
    "tienda online",
    "pedidos por whatsapp",
    "envío a domicilio",
    "productos disponibles",
    "compras locales",
  ],
  reservas: [
    "hospedaje",
    "cabañas",
    "reservar habitación",
    "hotel frente al mar",
    "alojamiento turístico",
    "estadía",
  ],
  citas: [
    "agendar cita",
    "turnos online",
    "atención profesional",
    "reserva de horario",
    "consulta",
  ],
  servicios: [
    "servicios locales",
    "cotización por whatsapp",
    "visita a domicilio",
    "atención técnica",
    "profesionales",
  ],
};

export function getSuggestedSeoKeywords(
  vertical: string | null | undefined,
  location?: string | null
): string[] {
  const rawKey = (vertical || "menuqr").toLowerCase();
  const normalizedKey =
    rawKey === "catalogo" || rawKey === "retail"
      ? "ctalo"
      : rawKey === "restaurante"
        ? "menuqr"
        : rawKey;
  const key = normalizedKey as VerticalSuggestionKey;
  const base = BASE_KEYWORDS_BY_VERTICAL[key] ?? BASE_KEYWORDS_BY_VERTICAL.menuqr;
  const cleanLocation = (location || "").trim();
  if (!cleanLocation) {
    return base;
  }
  const cityToken = cleanLocation.split(/[|,]/)[0].trim();
  if (!cityToken) return base;

  return [
    ...base.slice(0, 4).map((kw) => `${kw} ${cityToken}`),
    ...base.slice(4),
  ];
}

export function appendSeoKeyword(currentValue: string, keywordToAdd: string): string {
  const existing = currentValue
    .split(",")
    .map((item) => item.trim())
    .filter(Boolean);
  const normalizedTarget = keywordToAdd.trim().toLowerCase();
  if (!normalizedTarget) return currentValue;
  if (existing.some((item) => item.toLowerCase() === normalizedTarget)) {
    return existing.join(", ");
  }
  return [...existing, keywordToAdd.trim()].join(", ");
}
