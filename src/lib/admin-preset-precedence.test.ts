import assert from "node:assert";
import { resolveAdminInitialPreset, resolveBusinessVertical } from "./business-labels";

function runTests() {
  let passed = 0;
  function test(name: string, fn: () => void) {
    try {
      fn();
      console.log(`  ✅ [PASS] ${name}`);
      passed++;
    } catch (err) {
      console.error(`  ❌ [FAIL] ${name}`, err);
      process.exitCode = 1;
    }
  }

  console.log("==========================================");
  console.log("🧪 PRUEBAS PRECEDENCIA PRESET ADMIN");
  console.log("==========================================");

  test("Negocio llamado 'Cabaña X' con vertical 'menuqr' guardado inicializa preset en RESTAURANT (no RESERVAS)", () => {
    const customLabels = JSON.stringify({ vertical: "menuqr", businessSubType: "RESTAURANT" });
    const preset = resolveAdminInitialPreset({
      name: "Cabaña X",
      businessType: "RESTAURANT",
      customLabels,
    });
    assert.strictEqual(preset, "RESTAURANT");
    assert.strictEqual(
      resolveBusinessVertical({ name: "Cabaña X", customLabels }),
      "restaurante"
    );
  });

  test("Negocio llamado 'Hotel El Sol' con vertical explícito 'citas' o 'ctalo' respeta customLabels", () => {
    assert.strictEqual(
      resolveAdminInitialPreset({
        name: "Hotel El Sol",
        businessType: "SERVICES",
        customLabels: JSON.stringify({ vertical: "citas" }),
      }),
      "CITAS"
    );
    assert.strictEqual(
      resolveAdminInitialPreset({
        name: "Hostal Boutique",
        businessType: "RETAIL",
        customLabels: JSON.stringify({ vertical: "ctalo" }),
      }),
      "RETAIL"
    );
  });

  test("Sin vertical guardado en customLabels, la heurística por nombre sigue aplicando RESERVAS", () => {
    assert.strictEqual(
      resolveAdminInitialPreset({
        name: "Cabaña D' Rocio",
        businessType: "RESTAURANT",
        customLabels: "{}",
      }),
      "RESERVAS"
    );
    assert.strictEqual(
      resolveAdminInitialPreset({
        name: "Glamping Vista",
        businessType: "RESTAURANT",
        customLabels: null,
      }),
      "RESERVAS"
    );
  });

  console.log(`\n🎉 PRUEBAS PRECEDENCIA PRESET COMPLETADAS (${passed}/3)`);
}

runTests();
