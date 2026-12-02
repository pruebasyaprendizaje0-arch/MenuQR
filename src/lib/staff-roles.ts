export interface StaffRoleDisplay {
  label: string;
  dotClass: string;
}

const ROLE_DISPLAY_MAP: Record<string, StaffRoleDisplay> = {
  MESERO: { label: "Mesero", dotClass: "bg-emerald-500" },
  CAJERO: { label: "Cajero POS", dotClass: "bg-amber-400" },
  REPARTIDOR: { label: "Repartidor", dotClass: "bg-sky-400" },
  COCINA: { label: "Cocina", dotClass: "bg-orange-400" },
  ADMIN: { label: "Administrador", dotClass: "bg-violet-400" },
};

export function getStaffRoleDisplay(rol?: string | null): StaffRoleDisplay {
  const normalized = typeof rol === "string" ? rol.trim().toUpperCase() : "";
  return ROLE_DISPLAY_MAP[normalized] ?? { label: "Mesero", dotClass: "bg-emerald-500" };
}

export function getStaffRoleLabel(rol?: string | null): string {
  return getStaffRoleDisplay(rol).label;
}
