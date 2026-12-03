import { isDeliveryTableName } from "./module-flags";

export interface CajaChargesInput {
  selectedOrder?: {
    mesa?: string | null;
    items?: Array<{ precio?: number | string | null; cantidad?: number | string | null }>;
    metadata?: unknown;
  } | null;
  saleModality: "MESA" | "LLEVAR" | "DOMICILIO" | string;
  ivaOnTable?: boolean | null;
  ivaOnTakeout?: boolean | null;
  serviceOnTable?: boolean | null;
  serviceOnTakeout?: boolean | null;
  ivaPercent?: number | null;
  servicePercent?: number | null;
  itemsSubtotal: number;
  sessionItemsCount: number;
  selectedOrderDeliveryCost: number;
  saleDeliveryCost: number;
}

export interface CajaChargesResult {
  isTable: boolean;
  subtotal: number;
  iva: number;
  service: number;
  deliveryCost: number;
  ivaRate: number;
  serviceRate: number;
  total: number;
}

export function isCajaTableChannel(
  selectedOrderMesa: string | null | undefined,
  hasSelectedOrder: boolean,
  saleModality: string
): boolean {
  if (hasSelectedOrder) {
    return (
      !isDeliveryTableName(selectedOrderMesa) &&
      !String(selectedOrderMesa || "").toLowerCase().includes("llevar")
    );
  }
  return saleModality === "MESA";
}

export function computeCajaChargesBreakdown(input: CajaChargesInput): CajaChargesResult {
  const { selectedOrder, saleModality } = input;
  const isTable = isCajaTableChannel(selectedOrder?.mesa, Boolean(selectedOrder), saleModality);

  const ivaIncluded =
    input.ivaOnTable === true
      ? true
      : input.ivaOnTable === false
      ? false
      : isTable
      ? (input.ivaOnTable ?? true)
      : (input.ivaOnTakeout ?? true);

  const serviceIncluded =
    input.serviceOnTable === true
      ? true
      : input.serviceOnTable === false
      ? false
      : isTable
      ? (input.serviceOnTable ?? true)
      : (input.serviceOnTakeout ?? true);

  const orderItemsSum = selectedOrder
    ? (selectedOrder.items || []).reduce(
        (acc, it) => acc + (Number(it.precio) || 0) * (Number(it.cantidad) || 1),
        0
      )
    : 0;

  const baseAmount =
    input.sessionItemsCount > 0
      ? input.itemsSubtotal
      : selectedOrder
      ? orderItemsSum
      : input.itemsSubtotal;

  let meta: Record<string, unknown> = {};
  if (selectedOrder?.metadata) {
    try {
      meta =
        typeof selectedOrder.metadata === "string"
          ? JSON.parse(selectedOrder.metadata)
          : (selectedOrder.metadata as Record<string, unknown>);
    } catch {}
  }

  const ivaRate = input.ivaPercent ?? 15;
  const serviceRate = input.servicePercent ?? 10;

  const isOrderItemsModified = Boolean(
    selectedOrder &&
      input.sessionItemsCount > 0 &&
      Math.abs(input.itemsSubtotal - orderItemsSum) > 0.01
  );

  const baseCents = Math.round(baseAmount * 100);
  const iva =
    !isOrderItemsModified && typeof meta?.iva === "number" && meta.iva > 0
      ? meta.iva
      : !ivaIncluded && ivaRate > 0
      ? Math.round(baseCents * (ivaRate / 100)) / 100
      : 0;

  const service =
    !isOrderItemsModified &&
    typeof meta?.service_charge === "number" &&
    meta.service_charge > 0
      ? meta.service_charge
      : isTable && !serviceIncluded && serviceRate > 0
      ? Math.round(baseCents * (serviceRate / 100)) / 100
      : 0;

  const deliveryCost = selectedOrder
    ? input.selectedOrderDeliveryCost
    : saleModality === "DOMICILIO"
    ? Number(input.saleDeliveryCost) || 0
    : 0;

  const total = Math.round((baseAmount + deliveryCost + iva + service) * 100) / 100;

  return {
    isTable,
    subtotal: baseAmount,
    iva,
    service,
    deliveryCost,
    ivaRate,
    serviceRate,
    total,
  };
}
