export interface OrderItemModifierInput {
  groupName?: string;
  optionName: string;
  extraPrice?: number | string | null;
}

/**
 * Construye los detalles de modificadores y notas para un ítem de pedido,
 * evitando duplicar como "Nota: ..." lo que ya viene en item.modifiers.
 */
export function buildItemModifierDetails(
  modifiers: OrderItemModifierInput[] | undefined | null,
  notes: string | undefined | null
): {
  extraPriceTotal: number;
  modifierDetails: string[];
} {
  let extraPriceTotal = 0;
  const modifierEntries: string[] = [];

  if (Array.isArray(modifiers) && modifiers.length > 0) {
    for (const mod of modifiers) {
      const extra = Math.max(0, Number(mod.extraPrice) || 0);
      extraPriceTotal += extra;
      const groupPrefix = mod.groupName ? `${mod.groupName}: ` : "";
      const priceSuffix = extra > 0 ? ` (+$${extra.toFixed(2)})` : "";
      modifierEntries.push(`${groupPrefix}${mod.optionName}${priceSuffix}`);
    }
  }

  const modifierDetails = [...modifierEntries];
  const trimmedNotes = typeof notes === "string" ? notes.trim() : "";

  if (trimmedNotes) {
    if (modifierEntries.length === 0) {
      modifierDetails.push(`Nota: ${trimmedNotes}`);
    } else {
      const joinedModifiers = modifierEntries.join(" · ");
      if (trimmedNotes !== joinedModifiers) {
        const modSet = new Set(modifierEntries);
        const remaining = trimmedNotes
          .split(" · ")
          .map((part) => part.trim())
          .filter((part) => part.length > 0 && !modSet.has(part));
        if (remaining.length > 0) {
          modifierDetails.push(`Nota: ${remaining.join(" · ")}`);
        }
      }
    }
  }

  return { extraPriceTotal, modifierDetails };
}
