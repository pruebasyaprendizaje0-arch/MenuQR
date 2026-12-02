import assert from "node:assert/strict";
import { applyKitchenSecurityUpdate } from "./kitchen-security";
import { buildItemModifierDetails } from "./order-item-modifiers";
import { getStaffRoleDisplay, getStaffRoleLabel } from "./staff-roles";
import { hashPin } from "./security-pins";

function test(name: string, fn: () => void) {
  fn();
  console.log(`PASS: ${name}`);
}

test("applyKitchenSecurityUpdate preserves kitchenPinHash when toggling kitchenPinRequired off and on", () => {
  const existingHash = hashPin("1234");
  const initial = {
    kitchenPinHash: existingHash,
    kitchenPinRequired: true,
    waiterPinRequired: true,
  };

  // Turn OFF without re-entering PIN
  const offRes = applyKitchenSecurityUpdate(initial, {
    kitchenPinRequired: false,
    waiterPinRequired: true,
  });
  assert.equal(offRes.ok, true);
  if (!offRes.ok) return;
  assert.equal(offRes.customObj.kitchenPinHash, existingHash);
  assert.equal(offRes.kitchenSecurity.kitchenPinSet, true);
  assert.equal(offRes.kitchenSecurity.kitchenPinRequired, false);

  // Even empty string kitchenPin without clearKitchenPin must not wipe existing hash
  const emptyPinRes = applyKitchenSecurityUpdate(offRes.customObj, {
    kitchenPin: "",
    kitchenPinRequired: true,
  });
  assert.equal(emptyPinRes.ok, true);
  if (!emptyPinRes.ok) return;
  assert.equal(emptyPinRes.customObj.kitchenPinHash, existingHash);
  assert.equal(emptyPinRes.kitchenSecurity.kitchenPinSet, true);
  assert.equal(emptyPinRes.kitchenSecurity.kitchenPinRequired, true);

  // Explicit clearKitchenPin wipes hash and disables requirement
  const clearRes = applyKitchenSecurityUpdate(emptyPinRes.customObj, {
    clearKitchenPin: true,
    kitchenPinRequired: true,
  });
  assert.equal(clearRes.ok, true);
  if (!clearRes.ok) return;
  assert.equal(clearRes.customObj.kitchenPinHash, null);
  assert.equal(clearRes.kitchenSecurity.kitchenPinSet, false);
  assert.equal(clearRes.kitchenSecurity.kitchenPinRequired, false);
});

test("buildItemModifierDetails deduplicates modifier text echoed in notes", () => {
  const res = buildItemModifierDetails(
    [{ groupName: "Extras para tu Pizza", optionName: "Queso extra", extraPrice: 1.5 }],
    "Extras para tu Pizza: Queso extra (+$1.50)"
  );
  assert.equal(res.extraPriceTotal, 1.5);
  assert.deepEqual(res.modifierDetails, ["Extras para tu Pizza: Queso extra (+$1.50)"]);
});

test("buildItemModifierDetails keeps non-duplicate custom note segments alongside modifiers", () => {
  const res = buildItemModifierDetails(
    [{ groupName: "Extras para tu Pizza", optionName: "Queso extra", extraPrice: 1.5 }],
    "Extras para tu Pizza: Queso extra (+$1.50) · Sin cebolla"
  );
  assert.equal(res.extraPriceTotal, 1.5);
  assert.deepEqual(res.modifierDetails, [
    "Extras para tu Pizza: Queso extra (+$1.50)",
    "Nota: Sin cebolla",
  ]);
});

test("buildItemModifierDetails preserves plain note when no modifiers exist", () => {
  const res = buildItemModifierDetails([], "Sin cebolla");
  assert.equal(res.extraPriceTotal, 0);
  assert.deepEqual(res.modifierDetails, ["Nota: Sin cebolla"]);
});

test("getStaffRoleLabel maps staff roles accurately instead of hardcoding Camarero registrado", () => {
  assert.equal(getStaffRoleLabel("MESERO"), "Mesero");
  assert.equal(getStaffRoleLabel("CAJERO"), "Cajero POS");
  assert.equal(getStaffRoleLabel("REPARTIDOR"), "Repartidor");
  assert.equal(getStaffRoleLabel("COCINA"), "Cocina");
  assert.equal(getStaffRoleLabel("ADMIN"), "Administrador");
  assert.equal(getStaffRoleLabel(null), "Mesero");
  assert.equal(getStaffRoleDisplay("CAJERO").dotClass, "bg-amber-400");
});

console.log("ALL TESTS PASSED");
