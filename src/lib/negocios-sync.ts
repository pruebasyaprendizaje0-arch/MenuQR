import { ensureDbTables, pool } from "@/lib/db-pool";

const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export interface PrismaSqlRunner {
  $queryRawUnsafe<T = any>(query: string, ...values: any[]): Promise<T>;
  $executeRawUnsafe(query: string, ...values: any[]): Promise<number>;
}

export interface SyncNegocioInput {
  id: string;
  name: string;
  slug: string;
  tablesConfig?: unknown;
}

export interface SyncNegocioResult {
  ok: boolean;
  action?: "inserted" | "updated" | "noop";
  negocioId?: string;
  conflict?: boolean;
  error?: string;
}

function resolveNumeroMesas(tablesConfig?: unknown): number {
  if (!tablesConfig) return 10;
  try {
    const parsed = typeof tablesConfig === "string" ? JSON.parse(tablesConfig) : tablesConfig;
    if (Array.isArray(parsed) && parsed.length > 0) {
      return parsed.length;
    }
  } catch {}
  return 10;
}

async function queryNegocios(
  sql: string,
  params: any[],
  tx?: PrismaSqlRunner
): Promise<any[]> {
  if (tx) {
    return tx.$queryRawUnsafe<any[]>(sql, ...params);
  }
  const res = await pool.query(sql, params);
  return res.rows;
}

async function executeNegocios(
  sql: string,
  params: any[],
  tx?: PrismaSqlRunner
): Promise<void> {
  if (tx) {
    await tx.$executeRawUnsafe(sql, ...params);
    return;
  }
  await pool.query(sql, params);
}

/**
 * Verifica antes de crear un Restaurant que el slug (o id) no esté ocupado
 * por otro registro distinto en la tabla `negocios`.
 */
export async function checkNegocioSlugAvailable(
  slug: string,
  expectedId?: string
): Promise<{ available: boolean; conflictId?: string; error?: string }> {
  const cleanSlug = String(slug || "").toLowerCase().trim();
  if (!cleanSlug) {
    return { available: false, error: "El identificador (slug) es obligatorio." };
  }

  await ensureDbTables();

  const { rows } = await pool.query(
    `SELECT id::text AS id, nombre, slug FROM negocios WHERE slug = $1 LIMIT 2`,
    [cleanSlug]
  );

  if (rows.length === 0) {
    return { available: true };
  }

  const match = rows[0];
  if (expectedId && match.id === expectedId && rows.length === 1) {
    return { available: true };
  }

  return {
    available: false,
    conflictId: match.id,
    error: `Conflicto de identidad: el slug "${cleanSlug}" ya está vinculado a otro negocio (${match.id}) en la tabla negocios.`,
  };
}

/**
 * Sincroniza un registro de Prisma `Restaurant` hacia la tabla `negocios`
 * conservando exactamente el mismo UUID (`id`) y `slug`, evitando duplicados
 * y detectando conflictos de `id` o `slug` sin ocultarlos.
 * Si se pasa `options.tx` (transacción Prisma), todas las lecturas/escrituras
 * se ejecutan dentro de esa misma transacción PostgreSQL.
 */
export async function syncRestaurantToNegocio(
  input: SyncNegocioInput,
  options: { mode?: "create" | "sync"; tx?: PrismaSqlRunner } = {}
): Promise<SyncNegocioResult> {
  const mode = options.mode || "sync";
  const tx = options.tx;
  const id = String(input.id || "").trim();
  const cleanSlug = String(input.slug || "").toLowerCase().trim();
  const nombre = String(input.name || "").trim() || "Comercio";
  const numeroMesas = resolveNumeroMesas(input.tablesConfig);

  if (!UUID_REGEX.test(id)) {
    return {
      ok: false,
      conflict: true,
      error: `Identificador de restaurante inválido para vincular con negocios: "${id}".`,
    };
  }

  if (!cleanSlug) {
    return {
      ok: false,
      conflict: true,
      error: "El slug del restaurante no puede estar vacío al sincronizar con negocios.",
    };
  }

  if (!tx) {
    await ensureDbTables();
  }

  const rows = await queryNegocios(
    `SELECT id::text AS id, nombre, slug, numero_mesas
     FROM negocios
     WHERE id::text = $1 OR slug = $2`,
    [id, cleanSlug],
    tx
  );

  if (rows.length > 1) {
    return {
      ok: false,
      conflict: true,
      error: `Conflicto de duplicidad en negocios: existen ${rows.length} registros compitiendo por id "${id}" o slug "${cleanSlug}".`,
    };
  }

  if (rows.length === 1) {
    const existing = rows[0];

    if (existing.id !== id) {
      return {
        ok: false,
        conflict: true,
        error: `Conflicto de slug en negocios: "${cleanSlug}" ya pertenece al negocio ${existing.id} (esperado ${id}).`,
      };
    }

    if (mode === "create" && existing.slug && existing.slug !== cleanSlug) {
      return {
        ok: false,
        conflict: true,
        error: `Conflicto de id en negocios: el UUID ${id} ya existe con otro slug ("${existing.slug}").`,
      };
    }

    if (
      existing.nombre === nombre &&
      existing.slug === cleanSlug &&
      Number(existing.numero_mesas || 10) === numeroMesas
    ) {
      return {
        ok: true,
        action: "noop",
        negocioId: existing.id,
      };
    }

    await executeNegocios(
      `UPDATE negocios
       SET nombre = $2, slug = $3, numero_mesas = $4
       WHERE id = $1::uuid`,
      [id, nombre, cleanSlug, numeroMesas],
      tx
    );

    return {
      ok: true,
      action: "updated",
      negocioId: id,
    };
  }

  await executeNegocios(
    `INSERT INTO negocios (id, nombre, slug, numero_mesas)
     VALUES ($1::uuid, $2, $3, $4)`,
    [id, nombre, cleanSlug, numeroMesas],
    tx
  );

  return {
    ok: true,
    action: "inserted",
    negocioId: id,
  };
}
