import assert from "node:assert";
import { isPathInsideBusinessSpace, shouldUseHistoryBackOnExit } from "./smart-exit";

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
  console.log("🧪 PRUEBAS SMART EXIT BUTTON (SLUG-AWARE)");
  console.log("==========================================");

  test("Con referrer '/narcisa-de-jesus-demo-montanita/conchas-asadas-precio-simulado' y slug 'narcisa-de-jesus-demo-montanita' debe ir a fallbackUrl (no history.back)", () => {
    const useBack = shouldUseHistoryBackOnExit({
      referrer: "https://menuqr.ubicame.cc/narcisa-de-jesus-demo-montanita/conchas-asadas-precio-simulado",
      currentHost: "menuqr.ubicame.cc",
      historyLength: 3,
      slug: "narcisa-de-jesus-demo-montanita",
    });
    assert.strictEqual(useBack, false);

    const useBackRel = shouldUseHistoryBackOnExit({
      referrer: "/narcisa-de-jesus-demo-montanita/conchas-asadas-precio-simulado",
      currentHost: "menuqr.ubicame.cc",
      historyLength: 2,
      slug: "narcisa-de-jesus-demo-montanita",
    });
    assert.strictEqual(useBackRel, false);
  });

  test("Con referrer en la raíz del negocio o rastreo/mesas del mismo slug va a fallbackUrl", () => {
    assert.strictEqual(
      shouldUseHistoryBackOnExit({
        referrer: "https://menuqr.ubicame.cc/narcisa-de-jesus-demo-montanita",
        currentHost: "menuqr.ubicame.cc",
        historyLength: 2,
        slug: "narcisa-de-jesus-demo-montanita",
      }),
      false
    );
    assert.strictEqual(
      shouldUseHistoryBackOnExit({
        referrer: "https://menuqr.ubicame.cc/narcisa-de-jesus-demo-montanita/rastreo?order=1",
        currentHost: "menuqr.ubicame.cc",
        historyLength: 2,
        slug: "narcisa-de-jesus-demo-montanita",
      }),
      false
    );
  });

  test("Con referrer en vertical prefijada (/ctalo/<slug>/...) va a fallbackUrl", () => {
    assert.strictEqual(
      isPathInsideBusinessSpace("/ctalo/mi-tienda/producto-1", "mi-tienda"),
      true
    );
    assert.strictEqual(
      shouldUseHistoryBackOnExit({
        referrer: "https://menuqr.ubicame.cc/ctalo/mi-tienda/producto-1",
        currentHost: "menuqr.ubicame.cc",
        historyLength: 4,
        slug: "mi-tienda",
      }),
      false
    );
  });

  test("Con referrer de vitrina/marketplace del mismo host usa history.back()", () => {
    assert.strictEqual(
      shouldUseHistoryBackOnExit({
        referrer: "https://menuqr.ubicame.cc/menuqr",
        currentHost: "menuqr.ubicame.cc",
        historyLength: 2,
        slug: "narcisa-de-jesus-demo-montanita",
      }),
      true
    );
    assert.strictEqual(
      shouldUseHistoryBackOnExit({
        referrer: "https://menuqr.ubicame.cc/restaurantes/santa-elena/montanita",
        currentHost: "menuqr.ubicame.cc",
        historyLength: 2,
        slug: "narcisa-de-jesus-demo-montanita",
      }),
      true
    );
  });

  test("No confunde prefijos similares ni permite host externo o history.length <= 1", () => {
    assert.strictEqual(
      isPathInsideBusinessSpace("/narcisa-de-jesus-demo-montanita-2", "narcisa-de-jesus-demo-montanita"),
      false
    );
    assert.strictEqual(
      shouldUseHistoryBackOnExit({
        referrer: "https://google.com/search?q=menuqr.ubicame.cc",
        currentHost: "menuqr.ubicame.cc",
        historyLength: 3,
        slug: "narcisa-de-jesus-demo-montanita",
      }),
      false
    );
    assert.strictEqual(
      shouldUseHistoryBackOnExit({
        referrer: "https://menuqr.ubicame.cc/menuqr",
        currentHost: "menuqr.ubicame.cc",
        historyLength: 1,
        slug: "narcisa-de-jesus-demo-montanita",
      }),
      false
    );
  });

  console.log(`\n🎉 PRUEBAS SMART EXIT COMPLETADAS (${passed}/5)`);
}

runTests();
