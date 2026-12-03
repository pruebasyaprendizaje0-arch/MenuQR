export function getDisabledModules(customLabels: unknown): string[] {
  if (!customLabels) return [];
  try {
    const parsed =
      typeof customLabels === "string" ? JSON.parse(customLabels) : customLabels;
    if (parsed && typeof parsed === "object" && Array.isArray((parsed as { disabledModules?: unknown }).disabledModules)) {
      return (parsed as { disabledModules: unknown[] }).disabledModules.filter(
        (m): m is string => typeof m === "string"
      );
    }
  } catch {}
  return [];
}

export function isModuleEnabled(customLabels: unknown, moduleKey: string): boolean {
  return !getDisabledModules(customLabels).includes(moduleKey);
}

export function isStockControlEnabled(customLabels: unknown): boolean {
  return isModuleEnabled(customLabels, "inventory");
}

export function isRuletaModuleEnabled(customLabels: unknown): boolean {
  return isModuleEnabled(customLabels, "ruleta");
}

export const DELIVERY_TABLE_NAMES = [
  "Domicilio",
  "DELIVERY",
  "Delivery",
  "DOMICILIO",
  "domicilio",
  "delivery",
] as const;

export function isDeliveryTableName(tableName: string | null | undefined): boolean {
  if (!tableName) return false;
  const normalized = tableName.trim().toLowerCase();
  return normalized === "domicilio" || normalized === "delivery" || normalized === "mesa domicilio";
}

export function formatSyncedTableName(mesa?: string | null): string {
  if (!mesa) return "Mesa";
  const lower = mesa.toLowerCase();
  if (
    lower.includes("mesa") ||
    lower.includes("delivery") ||
    lower.includes("domicilio") ||
    lower.includes("llevar")
  ) {
    return mesa;
  }
  return `Mesa ${mesa}`;
}
