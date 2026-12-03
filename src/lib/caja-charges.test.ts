import assert from "node:assert/strict";
import { computeCajaChargesBreakdown } from "./caja-charges";

function test(name: string, fn: () => void) {
  fn();
  console.log(`PASS: ${name}`);
}

test("domicilio (incluyendo Mesa Domicilio) con Servicio Adicional NO suma 10% en Caja (total idéntico al menú)", () => {
  for (const mesaLabel of ["Mesa Domicilio", "Domicilio", "DELIVERY"]) {
    const res = computeCajaChargesBreakdown({
      selectedOrder: {
        mesa: mesaLabel,
        items: [{ precio: 14.0, cantidad: 1 }],
        metadata: {},
      },
      saleModality: "MESA",
      ivaOnTable: true,
      serviceOnTable: false,
      ivaPercent: 15,
      servicePercent: 10,
      itemsSubtotal: 14.0,
      sessionItemsCount: 1,
      selectedOrderDeliveryCost: 2.34,
      saleDeliveryCost: 0,
    });

    assert.equal(res.isTable, false, `${mesaLabel} debe clasificarse como NO-mesa`);
    assert.equal(res.service, 0, `${mesaLabel} no debe sumar 10% de servicio`);
    assert.equal(res.total, 16.34, `${mesaLabel} debe mantener total exacto del menú ($16.34)`);
  }
});

test("llevar con Servicio Adicional NO suma 10% en Caja", () => {
  const res = computeCajaChargesBreakdown({
    selectedOrder: {
      mesa: "LLEVAR",
      items: [{ precio: 20.0, cantidad: 1 }],
      metadata: {},
    },
    saleModality: "MESA",
    ivaOnTable: true,
    serviceOnTable: false,
    ivaPercent: 15,
    servicePercent: 10,
    itemsSubtotal: 20.0,
    sessionItemsCount: 1,
    selectedOrderDeliveryCost: 0,
    saleDeliveryCost: 0,
  });

  assert.equal(res.isTable, false);
  assert.equal(res.service, 0);
  assert.equal(res.total, 20.0);
});

test("mesa con Servicio Adicional SÍ suma 10% sobre subtotal", () => {
  const res = computeCajaChargesBreakdown({
    selectedOrder: {
      mesa: "Mesa 3",
      items: [{ precio: 20.0, cantidad: 1 }],
      metadata: {},
    },
    saleModality: "MESA",
    ivaOnTable: true,
    serviceOnTable: false,
    ivaPercent: 15,
    servicePercent: 10,
    itemsSubtotal: 20.0,
    sessionItemsCount: 1,
    selectedOrderDeliveryCost: 0,
    saleDeliveryCost: 0,
  });

  assert.equal(res.isTable, true);
  assert.equal(res.service, 2.0);
  assert.equal(res.total, 22.0);
});

test("mesa y domicilio con Servicio Incluido no agregan recargo adicional", () => {
  const mesaRes = computeCajaChargesBreakdown({
    selectedOrder: {
      mesa: "Mesa 1",
      items: [{ precio: 20.0, cantidad: 1 }],
      metadata: {},
    },
    saleModality: "MESA",
    ivaOnTable: true,
    serviceOnTable: true,
    ivaPercent: 15,
    servicePercent: 10,
    itemsSubtotal: 20.0,
    sessionItemsCount: 1,
    selectedOrderDeliveryCost: 0,
    saleDeliveryCost: 0,
  });
  assert.equal(mesaRes.service, 0);
  assert.equal(mesaRes.total, 20.0);

  const delivRes = computeCajaChargesBreakdown({
    selectedOrder: {
      mesa: "Mesa Domicilio",
      items: [{ precio: 20.0, cantidad: 1 }],
      metadata: {},
    },
    saleModality: "DOMICILIO",
    ivaOnTable: true,
    serviceOnTable: true,
    ivaPercent: 15,
    servicePercent: 10,
    itemsSubtotal: 20.0,
    sessionItemsCount: 1,
    selectedOrderDeliveryCost: 2.0,
    saleDeliveryCost: 0,
  });
  assert.equal(delivRes.service, 0);
  assert.equal(delivRes.total, 22.0);
});

console.log("ALL CAJA CHARGES TESTS PASSED");
