const VERTICAL_PREFIXES = ["menuqr", "ctalo", "reservas", "citas", "servicios"];

export function isPathInsideBusinessSpace(pathname: string, slug: string): boolean {
  const cleanSlug = String(slug || "").trim().replace(/^\/+|\/+$/g, "").toLowerCase();
  if (!cleanSlug) return false;

  const cleanPath = String(pathname || "").trim().toLowerCase();
  const normalizedPath = cleanPath.length > 1 ? cleanPath.replace(/\/+$/, "") : cleanPath;

  if (normalizedPath === `/${cleanSlug}` || normalizedPath.startsWith(`/${cleanSlug}/`)) {
    return true;
  }

  for (const prefix of VERTICAL_PREFIXES) {
    const verticalBase = `/${prefix}/${cleanSlug}`;
    if (normalizedPath === verticalBase || normalizedPath.startsWith(`${verticalBase}/`)) {
      return true;
    }
  }

  return false;
}

/**
 * Decide si el botón Salir debe usar `window.history.back()` o ir directo a `fallbackUrl`.
 * Solo usa `history.back()` cuando hay historial (> 1), el referrer es del mismo host
 * y su ruta NO pertenece al espacio del negocio actual (`/${slug}` ni `/${vertical}/${slug}`).
 */
export function shouldUseHistoryBackOnExit(params: {
  referrer?: string | null;
  currentHost?: string | null;
  historyLength: number;
  slug?: string | null;
}): boolean {
  if (params.historyLength <= 1) return false;

  const rawReferrer = String(params.referrer || "").trim();
  const currentHost = String(params.currentHost || "").trim().toLowerCase();
  if (!rawReferrer || !currentHost) return false;

  try {
    const parsed = rawReferrer.startsWith("/")
      ? new URL(rawReferrer, `https://${currentHost}`)
      : new URL(rawReferrer);

    if (parsed.host.toLowerCase() !== currentHost) {
      return false;
    }

    if (params.slug && isPathInsideBusinessSpace(parsed.pathname, params.slug)) {
      return false;
    }

    return true;
  } catch {
    return false;
  }
}
