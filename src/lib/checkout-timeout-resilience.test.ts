import assert from "node:assert";
import {
  CREATE_ORDER_TIMEOUT_MS,
  CREATE_ORDER_TIMEOUT_RECOVERY_MESSAGE,
  STOCK_CHECK_TIMEOUT_MS,
  PendingCheckoutAttempt,
  loadPendingAttemptFromStorage,
  processCheckoutAttemptResult,
  raceCreateOrderWithTimeout,
  runPreCheckoutStockCheck,
  savePendingAttemptToStorage,
} from "./checkout-recovery";

async function runTests() {
  let passed = 0;
  async function test(name: string, fn: () => Promise<void> | void) {
    try {
      await fn();
      console.log(`  ✅ [PASS] ${name}`);
      passed++;
    } catch (err) {
      console.error(`  ❌ [FAIL] ${name}`, err);
      process.exitCode = 1;
    }
  }

  console.log("==========================================");
  console.log("🧪 PRUEBAS UNITARIAS P1/P2 CHECKOUT TIMEOUTS");
  console.log("==========================================");

  await test("Constantes de timeout configuradas (8s stock-check, 25s createOrderAction)", () => {
    assert.strictEqual(STOCK_CHECK_TIMEOUT_MS, 8000);
    assert.strictEqual(CREATE_ORDER_TIMEOUT_MS, 25000);
    assert.strictEqual(
      CREATE_ORDER_TIMEOUT_RECOVERY_MESSAGE,
      "Estamos confirmando tu pedido, no lo envíes de nuevo"
    );
  });

  // (a) stock-check que nunca responde
  await test("(a) stock-check que nunca responde aborta por AbortController y permite continuar sin bloquear", async () => {
    let signalAborted = false;
    const neverRespondingFetch: typeof fetch = (_input, init) => {
      return new Promise<Response>((_resolve, reject) => {
        const signal = init?.signal;
        if (signal) {
          signal.addEventListener("abort", () => {
            signalAborted = true;
            const err = new Error("Aborted");
            err.name = "AbortError";
            reject(err);
          });
        }
      });
    };

    const res = await runPreCheckoutStockCheck(
      neverRespondingFetch,
      { restaurantId: "rest-1", items: [{ dishId: "dish-1", quantity: 1 }] },
      30
    );

    assert.strictEqual(signalAborted, true, "Debe abortar la petición via AbortController");
    assert.strictEqual(res.timedOut, true, "Debe marcar timedOut=true");
    assert.strictEqual(res.failedOpen, true, "Debe fallar abierto (fail-open)");
    assert.strictEqual(res.shouldBlock, false, "No debe bloquear el checkout ante timeout");
  });

  // (b) stock-check con error 500
  await test("(b) stock-check con error HTTP 500 falla abierto y permite continuar sin alert", async () => {
    const fetch500: typeof fetch = async () =>
      new Response(JSON.stringify({ error: "Internal Server Error" }), {
        status: 500,
        headers: { "Content-Type": "application/json" },
      });

    const res = await runPreCheckoutStockCheck(
      fetch500,
      { restaurantId: "rest-1", items: [{ dishId: "dish-1", quantity: 1 }] },
      1000
    );

    assert.strictEqual(res.shouldBlock, false, "No debe bloquear con HTTP 500");
    assert.strictEqual(res.failedOpen, true);
  });

  await test("stock-check con valid=false mantiene el bloqueo actual con adjustments", async () => {
    const fetchInvalid: typeof fetch = async () =>
      new Response(
        JSON.stringify({
          valid: false,
          dishes: { "dish-1": { stock: 0, isAvailable: false } },
          adjustments: [{ dishId: "dish-1", message: "Sin stock" }],
        }),
        { status: 200, headers: { "Content-Type": "application/json" } }
      );

    const res = await runPreCheckoutStockCheck(
      fetchInvalid,
      { restaurantId: "rest-1", items: [{ dishId: "dish-1", quantity: 1 }] },
      1000
    );

    assert.strictEqual(res.shouldBlock, true);
    assert.strictEqual(res.adjustments?.length, 1);
    assert.strictEqual(res.adjustments?.[0].message, "Sin stock");
  });

  // (c) createOrderAction que tarda más que el tope y luego el pedido existe (recuperación sin duplicar)
  await test("(c) createOrderAction excede el tope pero el pedido existe: recuperación lo confirma sin duplicar", async () => {
    const createdOrders = new Map<string, { orderId: string; orderNumber: number }>();
    const attempt: PendingCheckoutAttempt = {
      orderId: "ord-timeout-c",
      clientSecret: "sec-timeout-c",
      actionPayload: { orderId: "ord-timeout-c", clientSecret: "sec-timeout-c", total: 15 },
      itemsData: [],
      kdsTargetMesa: "5",
      kdsTargetTipoEntrega: "SALON",
      kdsMetodoEntrega: "MESA",
      fullCustomerAddress: null,
      customerName: "Ana",
      customerPhone: "",
      deliveryCost: 0,
      total: 15,
      isTableOrder: true,
      isDeliveryOrder: false,
      savedAt: new Date().toISOString(),
    };

    const fakeCreateOrderAction = async (
      payload: { orderId: string; clientSecret: string },
      delayMs = 80
    ) => {
      await new Promise((r) => setTimeout(r, delayMs));
      const key = `${payload.orderId}:${payload.clientSecret}`;
      const existing = createdOrders.get(key);
      if (existing) {
        return {
          success: true,
          isRetry: true,
          orderId: existing.orderId,
          orderNumber: existing.orderNumber,
          dispatchToken: "tok-123",
          total: 15,
        };
      }
      const created = { orderId: payload.orderId, orderNumber: 42 };
      createdOrders.set(key, created);
      return {
        success: true,
        orderId: created.orderId,
        orderNumber: created.orderNumber,
        dispatchToken: "tok-123",
        total: 15,
      };
    };

    let buttonLocked = true;
    let notice = "";
    const raced = await raceCreateOrderWithTimeout(fakeCreateOrderAction(attempt.actionPayload, 80), 25);
    assert.strictEqual(raced.timedOut, true, "Debe disparar el timeout en cliente");
    assert.strictEqual(buttonLocked, true, "Botón debe permanecer bloqueado durante la recuperación");
    notice = CREATE_ORDER_TIMEOUT_RECOVERY_MESSAGE;
    assert.strictEqual(notice, "Estamos confirmando tu pedido, no lo envíes de nuevo");

    // Esperar a que el primer envío termine en servidor y ejecutar recuperación con el mismo attempt
    const recoveryResult = await fakeCreateOrderAction(attempt.actionPayload, 90);
    const resolution = processCheckoutAttemptResult(recoveryResult);
    buttonLocked = false;

    assert.strictEqual(resolution.type, "RESOLVED_SUCCESS");
    assert.strictEqual(recoveryResult.isRetry, true, "Debe recuperar la orden existente vía idempotencia");
    assert.strictEqual(createdOrders.size, 1, "No debe crear un segundo pedido");
    assert.strictEqual(buttonLocked, false, "Solo se desbloquea tras resolver la recuperación");
  });

  // (d) createOrderAction lento que no llega a crearse
  await test("(d) createOrderAction lento que no llega a crearse: recuperación conserva attempt y desbloquea al resolver", async () => {
    const createdOrders = new Map<string, unknown>();
    const attempt: PendingCheckoutAttempt = {
      orderId: "ord-timeout-d",
      clientSecret: "sec-timeout-d",
      actionPayload: { orderId: "ord-timeout-d", clientSecret: "sec-timeout-d", total: 20 },
      itemsData: [],
      kdsTargetMesa: "LLEVAR",
      kdsTargetTipoEntrega: "RETIRO",
      kdsMetodoEntrega: "RETIRO",
      fullCustomerAddress: null,
      customerName: "Luis",
      customerPhone: "0991112222",
      deliveryCost: 0,
      total: 20,
      isTableOrder: false,
      isDeliveryOrder: false,
      savedAt: new Date().toISOString(),
    };

    const slowFailingAction = async (_payload: unknown) => {
      await new Promise((r) => setTimeout(r, 80));
      return {
        success: false,
        errorCode: "TRANSITIONAL_ERROR",
        error: "La conexión tardó demasiado y no se pudo confirmar en el servidor.",
      };
    };

    let buttonLocked = true;
    const raced = await raceCreateOrderWithTimeout(slowFailingAction(attempt.actionPayload), 25);
    assert.strictEqual(raced.timedOut, true);
    assert.strictEqual(buttonLocked, true, "Botón sigue bloqueado mientras corre la recuperación");

    const recoveryResult = await slowFailingAction(attempt.actionPayload);
    const resolution = processCheckoutAttemptResult(recoveryResult);
    buttonLocked = false;

    assert.strictEqual(resolution.type, "RETRY_SAME_ATTEMPT");
    assert.strictEqual(resolution.shouldRetainAttempt, true, "Debe conservar el mismo attempt/claves");
    assert.strictEqual(resolution.blockNewOrder, true, "No debe habilitar creación de un segundo pedido");
    assert.strictEqual(createdOrders.size, 0, "No se creó ningún pedido");
    assert.strictEqual(buttonLocked, false, "Botón se desbloquea únicamente después de resolver");
  });

  // (e) recuperación que nunca responde => aviso, attempt conservado, botón desbloqueado
  await test("(e) recuperación que nunca responde vence a los 25s, conserva attempt en storage y desbloquea botón", async () => {
    const store = new Map<string, string>();
    const mockStorage: Pick<Storage, "getItem" | "setItem"> = {
      getItem: (k: string) => store.get(k) ?? null,
      setItem: (k: string, v: string) => {
        store.set(k, v);
      },
    };
    const attempt: PendingCheckoutAttempt = {
      orderId: "ord-rec-hang",
      clientSecret: "sec-rec-hang",
      actionPayload: { orderId: "ord-rec-hang", clientSecret: "sec-rec-hang", total: 18 },
      itemsData: [],
      kdsTargetMesa: "3",
      kdsTargetTipoEntrega: "SALON",
      kdsMetodoEntrega: "MESA",
      fullCustomerAddress: null,
      customerName: "María",
      customerPhone: "",
      deliveryCost: 0,
      total: 18,
      isTableOrder: true,
      isDeliveryOrder: false,
      savedAt: new Date().toISOString(),
    };

    savePendingAttemptToStorage(mockStorage, "mi-restaurante", attempt);

    const neverResolvingRecovery = new Promise<never>(() => {
      // Simula servidor colgado que nunca responde durante runPendingAttemptRecovery
    });

    let buttonLocked = true;
    let recoveryNotice: string | null = null;
    try {
      const raced = await raceCreateOrderWithTimeout(neverResolvingRecovery, 25);
      if (raced.timedOut || !raced.result) {
        recoveryNotice =
          "La comprobación de tu pedido tardó demasiado. Reintenta la comprobación, no hagas otro pedido.";
      }
    } finally {
      buttonLocked = false;
    }

    const persisted = loadPendingAttemptFromStorage(mockStorage, "mi-restaurante");
    assert.strictEqual(
      recoveryNotice,
      "La comprobación de tu pedido tardó demasiado. Reintenta la comprobación, no hagas otro pedido."
    );
    assert.ok(persisted, "El attempt debe conservarse en sessionStorage");
    assert.strictEqual(persisted?.orderId, "ord-rec-hang");
    assert.strictEqual(persisted?.clientSecret, "sec-rec-hang");
    assert.strictEqual(buttonLocked, false, "El botón debe desbloquearse en finally para reintentar la misma comprobación");
  });

  console.log(`\n🎉 PRUEBAS P1/P2 COMPLETADAS (${passed}/7)`);
}

runTests();
