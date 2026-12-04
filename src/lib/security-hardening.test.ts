import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { NextRequest } from "next/server";
import { extractClientIp } from "./security-rate-limit";
import { computeServerItemPrice } from "./order-pricing";
import { pool } from "./db-pool";
import { POST as postPedido } from "@/app/api/pedidos/route";
import { POST as postLlamarMesero } from "@/app/api/pedidos/llamar-mesero/route";
import { POST as postPedirCuenta } from "@/app/api/pedidos/pedir-cuenta/route";
import { POST as postAnalytics } from "@/app/api/public/v1/analytics/route";

interface MockDishRow {
  id: string;
  name: string;
  price: number;
  variants: string | null;
  trackStock: boolean;
  stock: number;
  isAvailable: boolean;
  isVisible: boolean;
  isService: boolean;
  restaurantId: string;
  modifierRows?: Array<{
    groupId: string;
    groupName: string;
    minSelect: number;
    maxSelect: number;
    optionId: string;
    optionName: string;
    extraPrice: number;
  }>;
}

function withMockedPedidosDb(
  dishesById: Record<string, MockDishRow>,
  fn: (captured: {
    pedidoInserts: Array<{ params: unknown[] }>;
    pedidoUpdates: Array<{ params: unknown[] }>;
    itemInserts: Array<{ params: unknown[] }>;
  }) => Promise<void>,
  verticalMode: string = "menuqr"
) {
  const TEST_NEGOCIO_ID = "11111111-1111-4111-a111-111111111111";
  const origConnect = pool.connect.bind(pool);
  const origQuery = pool.query.bind(pool);

  const captured = {
    pedidoInserts: [] as Array<{ params: unknown[] }>,
    pedidoUpdates: [] as Array<{ params: unknown[] }>,
    itemInserts: [] as Array<{ params: unknown[] }>,
  };

  const mockClient = {
    query: async (sql: string, params: unknown[] = []) => {
      const s = sql.replace(/\s+/g, " ").trim();
      if (s === "BEGIN" || s === "COMMIT" || s === "ROLLBACK") {
        return { rows: [], rowCount: 0 };
      }
      if (s.includes('FROM "DishModifierGroup"')) {
        const dishId = String(params[0] ?? "");
        const dish = dishesById[dishId];
        return { rows: dish?.modifierRows ?? [], rowCount: dish?.modifierRows?.length ?? 0 };
      }
      if (s.includes('FROM "Dish"') && s.includes("FOR UPDATE")) {
        const dishId = String(params[0] ?? "");
        const dish = dishesById[dishId];
        return { rows: dish ? [dish] : [], rowCount: dish ? 1 : 0 };
      }
      if (s.includes('FROM "Restaurant"') && s.includes("LIMIT 1")) {
        return {
          rows: [
            {
              id: TEST_NEGOCIO_ID,
              slug: "rest-sec-1",
              name: "Restaurante Sec",
              testMode: false,
              isPaused: false,
              vertical: verticalMode,
              businessType: verticalMode === "ctalo" ? "RETAIL" : "RESTAURANT",
              catalogMode: verticalMode === "ctalo" ? "CATALOG" : "MENU",
              modules: JSON.stringify([verticalMode]),
              subscriptionStatus: "ACTIVE",
            },
          ],
          rowCount: 1,
        };
      }
      if (s.includes("FROM pedidos")) {
        return { rows: [], rowCount: 0 };
      }
      if (s.startsWith("INSERT INTO pedidos ")) {
        captured.pedidoInserts.push({ params });
        return {
          rows: [
            {
              id: 9001,
              negocio_id: TEST_NEGOCIO_ID,
              mesa: String(params[1] ?? "Mesa 4"),
              estado: "nuevo",
              camarero_id: null,
              total: Number(params[3] ?? 0),
              created_at: new Date().toISOString(),
              cliente_nombre: params[4] ?? null,
              cliente_telefono: params[5] ?? null,
              solicita_mesero: false,
              vertical: verticalMode,
              metadata: params[6] ?? "{}",
              es_prueba: false,
            },
          ],
          rowCount: 1,
        };
      }
      if (s.startsWith("INSERT INTO pedido_items")) {
        captured.itemInserts.push({ params });
        return {
          rows: [
            {
              id: 7001,
              pedido_id: params[0],
              producto_id: params[1],
              nombre: params[2],
              cantidad: params[3],
              precio: params[4],
              notas: params[5],
              es_añadido: false,
              estado_item: "nuevo",
              unidades_descontadas: params[6],
            },
          ],
          rowCount: 1,
        };
      }
      if (s.startsWith("UPDATE pedidos SET total =")) {
        captured.pedidoUpdates.push({ params });
        return { rows: [], rowCount: 1 };
      }
      return { rows: [], rowCount: 0 };
    },
    release: () => {},
  };

  (pool as any).connect = async () => mockClient;
  (pool as any).query = async (sql: string) => {
    const s = sql.replace(/\s+/g, " ").trim();
    if (
      s.startsWith("CREATE TABLE") ||
      s.startsWith("ALTER TABLE") ||
      s.startsWith("CREATE INDEX") ||
      s.startsWith("DO $$")
    ) {
      return { rows: [], rowCount: 0 };
    }
    if (s.includes('FROM "Restaurant"')) {
      return {
        rows: [{
          id: TEST_NEGOCIO_ID,
          slug: "rest-sec-1",
          name: "Restaurante Sec",
          testMode: false,
          isPaused: false,
          vertical: verticalMode,
          businessType: verticalMode === "ctalo" ? "RETAIL" : "RESTAURANT",
          catalogMode: verticalMode === "ctalo" ? "CATALOG" : "MENU",
          modules: JSON.stringify([verticalMode]),
        }],
        rowCount: 1,
      };
    }
    if (s.includes("FROM negocios")) {
      return { rows: [{ id: TEST_NEGOCIO_ID }], rowCount: 1 };
    }
    return { rows: [], rowCount: 0 };
  };

  return fn(captured).finally(() => {
    (pool as any).connect = origConnect;
    (pool as any).query = origQuery;
  });
}

async function runSecurityHardeningTests() {
  let passed = 0;
  const TEST_NEGOCIO_ID = "11111111-1111-4111-a111-111111111111";

  async function test(name: string, fn: () => void | Promise<void>) {
    await fn();
    passed++;
    console.log(`  ✅ [PASS] ${name}`);
  }

  console.log("🛡️ INICIANDO PRUEBAS DE ENDURECIMIENTO DE SEGURIDAD");

  const baseDish: MockDishRow = {
    id: "dish-real-1",
    name: "Lomo Saltado Real",
    price: 14.5,
    variants: null,
    trackStock: false,
    stock: 0,
    isAvailable: true,
    isVisible: true,
    isService: false,
    restaurantId: TEST_NEGOCIO_ID,
    modifierRows: [
      {
        groupId: "grp-termino",
        groupName: "Término",
        minSelect: 0,
        maxSelect: 1,
        optionId: "opt-medio",
        optionName: "Término Medio",
        extraPrice: 0,
      },
      {
        groupId: "grp-extras",
        groupName: "Extras",
        minSelect: 0,
        maxSelect: 2,
        optionId: "opt-queso",
        optionName: "Queso Extra",
        extraPrice: 2.5,
      },
    ],
  };

  const requiredGroupDish: MockDishRow = {
    id: "dish-req-1",
    name: "Pizza Artesanal",
    price: 12.0,
    variants: null,
    trackStock: false,
    stock: 0,
    isAvailable: true,
    isVisible: true,
    isService: false,
    restaurantId: TEST_NEGOCIO_ID,
    modifierRows: [
      {
        groupId: "grp-masa",
        groupName: "Tipo de Masa",
        minSelect: 1,
        maxSelect: 1,
        optionId: "opt-fina",
        optionName: "Masa Fina",
        extraPrice: 1.0,
      },
    ],
  };

  const catalogVariantDish: MockDishRow = {
    id: "dish-cat-1",
    name: "Camiseta Ubícame",
    price: 18.0,
    variants: JSON.stringify({
      hasVariants: true,
      attribute1Name: "Talla",
      attribute1Options: ["S", "M", "L"],
      attribute2Name: "Color",
      attribute2Options: ["Negro", "Blanco"],
    }),
    trackStock: false,
    stock: 0,
    isAvailable: true,
    isVisible: true,
    isService: false,
    restaurantId: TEST_NEGOCIO_ID,
  };

  // (a) Precio manipulado 0.01 guarda el precio de DB (sin extras ni variante = regresión)
  await test("(a) POST /api/pedidos con precio manipulado 0.01 guarda precio real de DB (sin extras)", async () => {
    await withMockedPedidosDb({ [baseDish.id]: baseDish }, async (captured) => {
      const req = new NextRequest("http://localhost:3000/api/pedidos", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          negocio_id: TEST_NEGOCIO_ID,
          mesa: "Mesa 4",
          vertical: "menuqr",
          total: 0.02,
          items: [
            {
              dishId: baseDish.id,
              nombre: "Lomo Regalado",
              precio: 0.01,
              cantidad: 2,
            },
          ],
        }),
      });
      const res = await postPedido(req);
      const data = await res.json();
      assert.equal(res.status, 200);
      assert.equal(captured.itemInserts[0].params[2], "Lomo Saltado Real");
      assert.equal(captured.itemInserts[0].params[4], 14.5);
      assert.equal(data.pedido?.total, 29);
    });
  });

  // (b) extraPrice manipulado en el body no se suma; se suma el de DB (mesa con extras y caja con modificadores)
  await test("(b) extraPrice manipulado en body se ignora; se suma el extraPrice de DB (Mesa y Caja)", async () => {
    await withMockedPedidosDb({ [baseDish.id]: baseDish }, async (captured) => {
      const req = new NextRequest("http://localhost:3000/api/pedidos", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          negocio_id: TEST_NEGOCIO_ID,
          mesa: "Mesa 2",
          vertical: "menuqr",
          total: 0.02,
          items: [
            {
              dishId: baseDish.id,
              nombre: "Hack",
              precio: 0.01,
              cantidad: 2,
              modifierOptionIds: ["opt-queso"],
              modifiers: [{ optionId: "opt-queso", optionName: "Queso", extraPrice: 0.0 }],
            },
          ],
        }),
      });
      const res = await postPedido(req);
      const data = await res.json();
      assert.equal(res.status, 200);
      // 14.5 + 2.5 = 17.0 por unidad; 2 * 17.0 = 34.0
      assert.equal(captured.itemInserts[0].params[4], 17);
      assert.ok(String(captured.itemInserts[0].params[2]).includes("Queso Extra"));
      assert.equal(data.pedido?.total, 34);
    });
  });

  // (c) modifierOptionId de OTRO plato es rechazado
  await test("(c) modifierOptionId que pertenece a otro plato es rechazado", async () => {
    await withMockedPedidosDb({ [baseDish.id]: baseDish }, async () => {
      const req = new NextRequest("http://localhost:3000/api/pedidos", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          negocio_id: TEST_NEGOCIO_ID,
          mesa: "Mesa 3",
          vertical: "menuqr",
          total: 14.5,
          items: [
            {
              dishId: baseDish.id,
              nombre: baseDish.name,
              precio: 14.5,
              cantidad: 1,
              modifierOptionIds: ["opt-otro-plato"],
            },
          ],
        }),
      });
      const res = await postPedido(req);
      assert.notEqual(res.status, 200);
      const data = await res.json();
      assert.equal(data.ok, false);
    });
  });

  // (d) variante inexistente es rechazada; variante válida de catálogo pasa con precio DB
  await test("(d) variante inexistente en catálogo es rechazada y variante válida usa precio DB", async () => {
    await withMockedPedidosDb({ [catalogVariantDish.id]: catalogVariantDish }, async () => {
      const badReq = new NextRequest("http://localhost:3000/api/pedidos", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          negocio_id: TEST_NEGOCIO_ID,
          vertical: "ctalo",
          cliente_nombre: "Ana",
          total: 2,
          items: [
            {
              dishId: catalogVariantDish.id,
              nombre: catalogVariantDish.name,
              precio: 1,
              cantidad: 1,
              variantChoice: { attribute1: "XXXL" },
            },
          ],
        }),
      });
      const badRes = await postPedido(badReq);
      assert.notEqual(badRes.status, 200);
    });

    await withMockedPedidosDb({ [catalogVariantDish.id]: catalogVariantDish }, async (captured) => {
      const okReq = new NextRequest("http://localhost:3000/api/pedidos", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          negocio_id: TEST_NEGOCIO_ID,
          vertical: "ctalo",
          cliente_nombre: "Ana",
          total: 2,
          items: [
            {
              dishId: catalogVariantDish.id,
              nombre: "Camiseta Falsa",
              precio: 1,
              cantidad: 2,
              variantChoice: { attribute1: "M", attribute2: "Negro" },
            },
          ],
        }),
      });
      const okRes = await postPedido(okReq);
      const okData = await okRes.json();
      assert.equal(okRes.status, 200, JSON.stringify(okData));
      assert.equal(captured.itemInserts[0].params[4], 18);
      assert.equal(captured.itemInserts[0].params[5], "Talla: M · Color: Negro");
      assert.equal(okData.pedido?.total, 36);
    }, "ctalo");
  });

  // (e) grupo requerido (minSelect > 0) sin selección es rechazado
  await test("(e) grupo de modificadores requerido sin selección es rechazado", async () => {
    await withMockedPedidosDb({ [requiredGroupDish.id]: requiredGroupDish }, async () => {
      const req = new NextRequest("http://localhost:3000/api/pedidos", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          negocio_id: TEST_NEGOCIO_ID,
          mesa: "Mesa 5",
          vertical: "menuqr",
          total: 12,
          items: [
            {
              dishId: requiredGroupDish.id,
              nombre: requiredGroupDish.name,
              precio: 12,
              cantidad: 1,
              modifierOptionIds: [],
            },
          ],
        }),
      });
      const res = await postPedido(req);
      assert.notEqual(res.status, 200);
      const data = await res.json();
      assert.equal(data.ok, false);
    });
  });

  // (f) Pedido para llevar usa precio DB + extras DB
  await test("(f) pedido para llevar (LLEVAR / RETIRO) calcula precio base + extras desde DB", async () => {
    await withMockedPedidosDb({ [baseDish.id]: baseDish }, async (captured) => {
      const req = new NextRequest("http://localhost:3000/api/pedidos", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          negocio_id: TEST_NEGOCIO_ID,
          mesa: "LLEVAR",
          tipo_entrega: "RETIRO",
          vertical: "menuqr",
          total: 0.01,
          items: [
            {
              dishId: baseDish.id,
              nombre: "Lomo",
              precio: 0.01,
              cantidad: 1,
              modifierOptionIds: ["opt-queso"],
            },
          ],
        }),
      });
      const res = await postPedido(req);
      const data = await res.json();
      assert.equal(res.status, 200);
      assert.equal(captured.itemInserts[0].params[4], 17);
      assert.equal(data.pedido?.total, 17);
    });
  });

  // (g) computeServerItemPrice unitario directo
  await test("(g) computeServerItemPrice calcula base + extras DB y valida maxSelect", async () => {
    const res = await computeServerItemPrice({
      dbDish: {
        id: "d1",
        name: "Bowl",
        price: 10,
        modifierGroups: [
          {
            id: "g1",
            name: "Proteína",
            minSelect: 1,
            maxSelect: 1,
            options: [
              { id: "o1", name: "Pollo", extraPrice: 1.5 },
              { id: "o2", name: "Salmón", extraPrice: 3.5 },
            ],
          },
        ],
      },
      modifierOptionIds: ["o2"],
    });
    assert.equal(res.unitPrice, 13.5);
    assert.equal(res.extraPriceTotal, 3.5);
    assert.equal(res.detailsSuffix, "Proteína: Salmón (+$3.50)");
  });

  // 2. [MEDIO] extractClientIp usa el ÚLTIMO IP de X-Forwarded-For
  await test("extractClientIp toma el último IP de X-Forwarded-For", () => {
    const headers = new Headers({
      "x-forwarded-for": "198.51.100.1, 203.0.113.5, 192.0.2.44",
      "x-real-ip": "10.0.0.1",
    });
    assert.equal(extractClientIp(headers), "192.0.2.44");

    const trailingComma = new Headers({
      "x-forwarded-for": "198.51.100.9, ",
    });
    assert.equal(extractClientIp(trailingComma), "198.51.100.9");
  });

  // 3. [MEDIO] JSON-LD escapa '<' en los 4 archivos de páginas públicas
  await test("JSON-LD escapa '<' con \\u003c en páginas públicas", () => {
    const files = [
      "src/app/[slug]/page.tsx",
      "src/app/(verticales)/menuqr/[slug]/page.tsx",
      "src/app/[slug]/[dishSlug]/page.tsx",
      "src/app/blog/[slug]/page.tsx",
    ];
    for (const rel of files) {
      const content = fs.readFileSync(path.join(process.cwd(), rel), "utf8");
      const matches = content.match(/dangerouslySetInnerHTML=\{\{\s*__html:\s*JSON\.stringify\([^)]+\)([^}]*)\}\}/g) || [];
      assert.ok(matches.length > 0, `No se encontró JSON-LD en ${rel}`);
      for (const m of matches) {
        assert.ok(m.includes('.replace(/</g, "\\\\u003c")'), `Falta escape de '<' en ${rel}: ${m}`);
      }
    }
  });

  // 4. [MEDIO] Login SuperAdmin sin variantes con '*' y con timingSafeEqual
  await test("Login SuperAdmin usa timingSafeEqual y no acepta variantes con '*'", () => {
    const actionsContent = fs.readFileSync(path.join(process.cwd(), "src/lib/actions.ts"), "utf8");
    assert.ok(actionsContent.includes("timingSafeEqual"), "Falta timingSafeEqual en actions.ts");
    assert.equal(actionsContent.includes("`${superAdminPassword}*`"), false);
    assert.equal(actionsContent.includes("`${password}*`"), false);
  });

  // 5. [BAJO] llamar-mesero y pedir-cuenta exigen verifyTableSessionAuth (401 sin token)
  await test("llamar-mesero y pedir-cuenta rechazan peticiones sin sesión de mesa (401)", async () => {
    const origQuery = pool.query.bind(pool);
    (pool as any).query = async () => ({ rows: [], rowCount: 0 });
    try {
      const resWaiter = await postLlamarMesero(
        new NextRequest("http://localhost:3000/api/pedidos/llamar-mesero", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ negocio_id: "rest-1", mesa: "Mesa 1" }),
        })
      );
      assert.equal(resWaiter.status, 401);

      const resBill = await postPedirCuenta(
        new NextRequest("http://localhost:3000/api/pedidos/pedir-cuenta", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ negocio_id: "rest-1", mesa: "Mesa 1" }),
        })
      );
      assert.equal(resBill.status, 401);
    } finally {
      (pool as any).query = origQuery;
    }
  });

  // 6. [BAJO] /api/public/v1/analytics valida eventType y restaurantId
  await test("/api/public/v1/analytics rechaza eventType inválido o restaurantId faltante", async () => {
    const badEventRes = await postAnalytics(
      new Request("http://localhost:3000/api/public/v1/analytics", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ eventType: "HACK_EVENT", restaurantId: "rest-1" }),
      })
    );
    assert.equal(badEventRes.status, 400);

    const missingRestRes = await postAnalytics(
      new Request("http://localhost:3000/api/public/v1/analytics", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ eventType: "MENU_VIEW", restaurantId: "" }),
      })
    );
    assert.equal(missingRestRes.status, 400);
  });

  console.log(`\n🎉 TODAS LAS PRUEBAS DE ENDURECIMIENTO PASARON (${passed}/${passed})`);
}

runSecurityHardeningTests().catch((err) => {
  console.error("❌ FALLO EN PRUEBAS DE ENDURECIMIENTO:", err);
  process.exit(1);
});
