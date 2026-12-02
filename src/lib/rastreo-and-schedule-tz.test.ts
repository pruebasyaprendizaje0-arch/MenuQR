import assert from "node:assert";
import { formatCustomerPaymentDetails } from "./tracking-format";
import { DEFAULT_BUSINESS_TIMEZONE, isRestaurantOpen } from "./schedule";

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
  console.log("🧪 PRUEBAS RASTREO Y ZONA HORARIA SCHEDULE");
  console.log("==========================================");

  // 1. Rastreo: ocultar JSON interno crudo
  test("formatCustomerPaymentDetails oculta JSON interno crudo (exige_prepago, pago_confirmado, pago_confirmado_por, pricing_snapshot)", () => {
    const rawInternal = JSON.stringify({
      exige_prepago: true,
      pago_confirmado: true,
      pago_confirmado_por: "admin@negocio.com",
      pricing_version: "v4_tax_base",
      pricing_snapshot: { ivaPercent: 15, ivaIncluded: true },
    });
    assert.strictEqual(formatCustomerPaymentDetails(rawInternal), null);
    assert.strictEqual(
      formatCustomerPaymentDetails("pago_confirmado_por: admin@negocio.com"),
      null
    );
  });

  test("formatCustomerPaymentDetails extrae { text } de producción si viene junto a metadatos internos y oculta claves no reconocidas", () => {
    const prodPayload = JSON.stringify({
      text: "Pago móvil Deuna (Banco Pichincha)",
      exige_prepago: true,
      pago_confirmado: false,
      pago_confirmado_por: "admin@negocio.com",
    });
    assert.strictEqual(
      formatCustomerPaymentDetails(prodPayload),
      "Pago móvil Deuna (Banco Pichincha)"
    );

    const unknownKeyPayload = JSON.stringify({
      other_internal_key: "No debe mostrarse",
      exige_prepago: true,
    });
    assert.strictEqual(formatCustomerPaymentDetails(unknownKeyPayload), null);
  });

  test("formatCustomerPaymentDetails conserva texto legible plano, es idempotente y descarta vacíos", () => {
    const legacyPlain = "Pago móvil Deuna (Banco Pichincha)";
    const once = formatCustomerPaymentDetails(`  ${legacyPlain}  `);
    const twice = formatCustomerPaymentDetails(once);
    assert.strictEqual(once, legacyPlain);
    assert.strictEqual(twice, legacyPlain, "Debe ser idempotente sobre texto ya formateado");

    const rawJson = JSON.stringify({ exige_prepago: false, pago_confirmado: false });
    assert.strictEqual(formatCustomerPaymentDetails(formatCustomerPaymentDetails(rawJson)), null);
    assert.strictEqual(formatCustomerPaymentDetails(null), null);
    assert.strictEqual(formatCustomerPaymentDetails("   "), null);
  });

  // 2. Schedule: cálculo SSR consistente en America/Guayaquil (UTC-5)
  const schedule08to22 = JSON.stringify({
    monday: { active: true, open: "08:00", close: "22:00" },
    tuesday: { active: true, open: "08:00", close: "22:00" },
    wednesday: { active: true, open: "08:00", close: "22:00" },
    thursday: { active: true, open: "08:00", close: "22:00" },
    friday: { active: true, open: "08:00", close: "22:00" },
    saturday: { active: true, open: "08:00", close: "22:00" },
    sunday: { active: true, open: "08:00", close: "22:00" },
  });

  test("isRestaurantOpen usa America/Guayaquil por defecto (20:30 Ecuador = 01:30 UTC del día siguiente -> ABIERTO)", () => {
    assert.strictEqual(DEFAULT_BUSINESS_TIMEZONE, "America/Guayaquil");
    // 2026-12-02T01:30:00Z = 2026-12-01 20:30 en America/Guayaquil
    const utcNight = new Date("2026-12-02T01:30:00.000Z");
    const res = isRestaurantOpen({ localSchedule: schedule08to22 }, "local", utcNight);
    assert.strictEqual(res.isOpen, true, `Debe estar abierto a las 20:30 Ecuador; reason=${res.reason}`);
    assert.strictEqual(res.scheduleText, "Martes: 08:00 - 22:00");
  });

  test("isRestaurantOpen usa America/Guayaquil (06:30 Ecuador = 11:30 UTC -> CERRADO)", () => {
    // 2026-12-01T11:30:00Z = 2026-12-01 06:30 en America/Guayaquil
    const utcMorning = new Date("2026-12-01T11:30:00.000Z");
    const res = isRestaurantOpen({ localSchedule: schedule08to22 }, "local", utcMorning);
    assert.strictEqual(res.isOpen, false);
    assert.ok(res.reason?.includes("Fuera de horario"));
  });

  test("isRestaurantOpen evalúa fechas bloqueadas en calendario de America/Guayaquil aunque UTC ya sea día siguiente", () => {
    const blocked = JSON.stringify([
      { id: "b1", date: "2026-12-01", reason: "Feriado local", fullDay: true },
    ]);
    // 2026-12-02T01:30:00Z sigue siendo 2026-12-01 en America/Guayaquil
    const utcNextDay = new Date("2026-12-02T01:30:00.000Z");
    const res = isRestaurantOpen(
      { localSchedule: schedule08to22, blockedDates: blocked },
      "local",
      utcNextDay
    );
    assert.strictEqual(res.isOpen, false);
    assert.strictEqual(res.isBlocked, true);
  });

  console.log(`\n🎉 PRUEBAS RASTREO Y SCHEDULE TZ COMPLETADAS (${passed}/6)`);
}

runTests();
