import { validatePinFormat, hashPin, isHashedPin } from "@/lib/security-pins";

export interface SecurityCustomLabels {
  kitchenPin?: string;
  kitchenPinHash?: string | null;
  kitchenPinRequired?: boolean;
  waiterPinRequired?: boolean;
  [key: string]: unknown;
}

export interface KitchenSecurityUpdateInput {
  kitchenPin?: string;
  clearKitchenPin?: boolean;
  kitchenPinRequired?: boolean;
  waiterPinRequired?: boolean;
}

export type KitchenSecurityUpdateResult =
  | {
      ok: true;
      customObj: SecurityCustomLabels;
      kitchenSecurity: {
        kitchenPinSet: boolean;
        kitchenPinRequired: boolean;
        waiterPinRequired: boolean;
      };
    }
  | {
      ok: false;
      error: string;
    };

/**
 * Aplica actualizaciones de seguridad de Cocina (KDS) y Mesas sobre customLabels
 * sin borrar un kitchenPinHash existente cuando solo se alterna kitchenPinRequired.
 */
export function applyKitchenSecurityUpdate(
  current: SecurityCustomLabels,
  data: KitchenSecurityUpdateInput
): KitchenSecurityUpdateResult {
  const nextObj: SecurityCustomLabels = { ...current };

  if (data.clearKitchenPin) {
    delete nextObj.kitchenPin;
    nextObj.kitchenPinHash = null;
    nextObj.kitchenPinRequired = false;
  } else if (data.kitchenPin !== undefined) {
    const p = data.kitchenPin.trim();
    if (p.length > 0) {
      const pinVal = validatePinFormat(p);
      if (!pinVal.valid || !pinVal.cleanPin) {
        return { ok: false, error: pinVal.error || "PIN de cocina inválido." };
      }
      nextObj.kitchenPinHash = hashPin(pinVal.cleanPin);
      delete nextObj.kitchenPin;
    }
  }

  const hasKitchenHash = Boolean(
    nextObj.kitchenPinHash && isHashedPin(String(nextObj.kitchenPinHash))
  );

  if (data.kitchenPinRequired !== undefined) {
    nextObj.kitchenPinRequired = Boolean(data.kitchenPinRequired && hasKitchenHash);
  }

  if (data.waiterPinRequired !== undefined) {
    nextObj.waiterPinRequired = Boolean(data.waiterPinRequired);
  }

  return {
    ok: true,
    customObj: nextObj,
    kitchenSecurity: {
      kitchenPinSet: hasKitchenHash,
      kitchenPinRequired: Boolean(nextObj.kitchenPinRequired && hasKitchenHash),
      waiterPinRequired: nextObj.waiterPinRequired !== false,
    },
  };
}
