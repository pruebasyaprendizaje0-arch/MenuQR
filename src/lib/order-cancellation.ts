import type { PoolClient } from "pg";

export interface CancelOrderTxParams {
  orderId: string;
  motivo?: string | null;
  canceladoPor?: string | null;
  isTest?: boolean;
}

export interface CancelOrderTxResult {
  alreadyCancelled: boolean;
  mesa: string;
  negocioId: string | null;
  updatedDishesForSocket: Array<{
    id: string;
    stock: number;
    isAvailable: boolean;
    trackStock: boolean;
  }>;
  pedidoTotal: number;
  pedidoMetadata: any;
}

/**
 * Cancela un pedido de forma atómica e idempotente dentro de una transacción PostgreSQL:
 * - Sincroniza `pedidos`, `pedido_items`, `"Order"` y `"OrderItem"`.
 * - Preserva los registros en el historial (no borra filas).
 * - Devuelve stock una sola vez únicamente para líneas no aceptadas por cocina y solo si `!isTest`.
 */
export async function cancelOrderInTransaction(
  client: PoolClient,
  params: CancelOrderTxParams
): Promise<CancelOrderTxResult> {
  const { orderId, motivo, canceladoPor } = params;
  const effectiveMotivo = motivo || "Pedido cancelado";
  const effectiveCanceladoPor = canceladoPor || "sistema";

  // 1. Bloquear "Order" y `pedidos` (si existe) en orden determinístico
  const { rows: prismaOrderRows } = await client.query(
    `SELECT id, "restaurantId", "tableName", status, "isTest"
     FROM "Order"
     WHERE id = $1
     FOR UPDATE`,
    [orderId]
  );
  const prismaOrder = prismaOrderRows[0] || null;

  const { rows: pedidoRows } = await client.query(
    `SELECT id, negocio_id, mesa, estado, total::float, metadata, es_prueba
     FROM pedidos
     WHERE id = $1::uuid
     FOR UPDATE`,
    [orderId]
  );
  const existingPedido = pedidoRows[0] || null;

  const isTestOrder = Boolean(params.isTest ?? prismaOrder?.isTest ?? existingPedido?.es_prueba);
  const mesa = existingPedido?.mesa || prismaOrder?.tableName || "Mesa";
  const negocioId = existingPedido?.negocio_id || prismaOrder?.restaurantId || null;

  const wasAlreadyCancelled =
    (existingPedido ? existingPedido.estado === "cancelado" : true) &&
    (prismaOrder ? prismaOrder.status === "CANCELLED" : true);

  // Si ambos ya estaban cancelados, no devolver stock ni re-cancelar
  if (
    (existingPedido && existingPedido.estado === "cancelado") ||
    (!existingPedido && prismaOrder && prismaOrder.status === "CANCELLED")
  ) {
    // Asegurar coherencia si solo uno estaba cancelado (sin devolver stock nuevamente)
    if (existingPedido && existingPedido.estado !== "cancelado") {
      await client.query(
        `UPDATE pedidos
         SET estado = 'cancelado',
             total = 0,
             motivo_cancelacion = COALESCE($1, motivo_cancelacion, 'Pedido cancelado'),
             cancelado_por = COALESCE($2, cancelado_por, 'sistema'),
             cancelado_at = COALESCE(cancelado_at, NOW())
         WHERE id = $3::uuid`,
        [effectiveMotivo, effectiveCanceladoPor, orderId]
      );
      await client.query(
        `UPDATE pedido_items
         SET estado_item = 'cancelado',
             motivo_cancelacion = COALESCE($1, 'Pedido cancelado'),
             cancelado_por = COALESCE($2, 'sistema'),
             cancelado_at = COALESCE(cancelado_at, NOW())
         WHERE pedido_id = $3::uuid AND (estado_item IS NULL OR estado_item != 'cancelado')`,
        [effectiveMotivo, effectiveCanceladoPor, orderId]
      );
    }
    if (prismaOrder && prismaOrder.status !== "CANCELLED") {
      await client.query(
        `UPDATE "OrderItem" SET "lineStatus" = 'CANCELLED' WHERE "orderId" = $1`,
        [orderId]
      );
      await client.query(
        `UPDATE "Order"
         SET status = 'CANCELLED', total = 0, subtotal = 0, iva = 0, "serviceCharge" = 0, "updatedAt" = NOW()
         WHERE id = $1`,
        [orderId]
      );
    }

    return {
      alreadyCancelled: wasAlreadyCancelled || Boolean(existingPedido?.estado === "cancelado") || Boolean(prismaOrder?.status === "CANCELLED"),
      mesa,
      negocioId,
      updatedDishesForSocket: [],
      pedidoTotal: 0,
      pedidoMetadata: existingPedido?.metadata || {},
    };
  }

  const returnUnitsByDish = new Map<string, number>();

  if (existingPedido) {
    // Devolver stock ÚNICAMENTE de líneas NO aceptadas por cocina
    const { rows: activeItems } = await client.query(
      `SELECT id, producto_id, cantidad, unidades_descontadas, estado_item, es_añadido
       FROM pedido_items
       WHERE pedido_id = $1::uuid AND (estado_item IS NULL OR estado_item != 'cancelado')
       ORDER BY id ASC
       FOR UPDATE`,
      [orderId]
    );

    if (!isTestOrder) {
      for (const it of activeItems) {
        const isLineAccepted =
          it.estado_item === "en_cocina" ||
          it.estado_item === "preparando" ||
          it.estado_item === "listo" ||
          (!it.es_añadido && (
            existingPedido.estado === "en_cocina" ||
            existingPedido.estado === "preparando" ||
            existingPedido.estado === "listo"
          ));
        if (!isLineAccepted && it.producto_id && typeof it.unidades_descontadas === "number" && it.unidades_descontadas > 0) {
          const qty = Math.min(Number(it.cantidad) || 1, Number(it.unidades_descontadas));
          if (qty > 0) {
            returnUnitsByDish.set(it.producto_id, (returnUnitsByDish.get(it.producto_id) || 0) + qty);
          }
        }
      }
    }
  } else if (prismaOrder && !isTestOrder) {
    // Pedido aún no despachado a `pedidos`, pero sí creado en `"Order"` / `"OrderItem"`
    const { rows: orderItems } = await client.query(
      `SELECT id, "dishId", "unitsDeducted", "lineStatus"
       FROM "OrderItem"
       WHERE "orderId" = $1 AND ("lineStatus" IS NULL OR "lineStatus" != 'CANCELLED')
       ORDER BY id ASC
       FOR UPDATE`,
      [orderId]
    );
    for (const it of orderItems) {
      if (it.dishId && typeof it.unitsDeducted === "number" && it.unitsDeducted > 0) {
        returnUnitsByDish.set(it.dishId, (returnUnitsByDish.get(it.dishId) || 0) + Number(it.unitsDeducted));
      }
    }
  }

  const updatedDishesForSocket: CancelOrderTxResult["updatedDishesForSocket"] = [];
  if (!isTestOrder && returnUnitsByDish.size > 0) {
    const sortedDishIds = Array.from(returnUnitsByDish.keys()).sort();
    for (const dishId of sortedDishIds) {
      const qty = returnUnitsByDish.get(dishId) || 0;
      const { rows: dishRows } = await client.query(
        `SELECT id, stock, "trackStock", "isAvailable"
         FROM "Dish"
         WHERE id = $1
         LIMIT 1
         FOR UPDATE`,
        [dishId]
      );
      if (dishRows.length > 0) {
        const dish = dishRows[0];
        if (dish.trackStock && typeof dish.stock === "number" && qty > 0) {
          const newStock = dish.stock + qty;
          await client.query(
            `UPDATE "Dish" SET stock = $1, "isAvailable" = true WHERE id = $2`,
            [newStock, dish.id]
          );
          updatedDishesForSocket.push({
            id: dish.id,
            stock: newStock,
            isAvailable: true,
            trackStock: true,
          });
        }
      }
    }
  }

  let cancelMeta: any = {};
  if (existingPedido) {
    try {
      cancelMeta =
        typeof existingPedido.metadata === "string"
          ? JSON.parse(existingPedido.metadata)
          : (existingPedido.metadata || {});
    } catch {}
    cancelMeta.subtotal = 0;
    cancelMeta.iva = 0;
    cancelMeta.service_charge = 0;

    await client.query(
      `UPDATE pedidos
       SET estado = 'cancelado',
           total = 0,
           metadata = $1,
           motivo_cancelacion = COALESCE($2, motivo_cancelacion, 'Pedido cancelado'),
           cancelado_por = COALESCE($3, cancelado_por, 'sistema'),
           cancelado_at = COALESCE(cancelado_at, NOW())
       WHERE id = $4::uuid`,
      [JSON.stringify(cancelMeta), effectiveMotivo, effectiveCanceladoPor, orderId]
    );

    await client.query(
      `UPDATE pedido_items
       SET estado_item = 'cancelado',
           motivo_cancelacion = COALESCE($1, 'Pedido cancelado'),
           cancelado_por = COALESCE($2, 'sistema'),
           cancelado_at = COALESCE(cancelado_at, NOW())
       WHERE pedido_id = $3::uuid AND (estado_item IS NULL OR estado_item != 'cancelado')`,
      [effectiveMotivo, effectiveCanceladoPor, orderId]
    );
  }

  if (prismaOrder) {
    await client.query(
      `UPDATE "OrderItem"
       SET "lineStatus" = 'CANCELLED'
       WHERE "orderId" = $1`,
      [orderId]
    );
    await client.query(
      `UPDATE "Order"
       SET status = 'CANCELLED',
           total = 0,
           subtotal = 0,
           iva = 0,
           "serviceCharge" = 0,
           "updatedAt" = NOW()
       WHERE id = $1`,
      [orderId]
    );
  }

  return {
    alreadyCancelled: false,
    mesa,
    negocioId,
    updatedDishesForSocket,
    pedidoTotal: 0,
    pedidoMetadata: cancelMeta,
  };
}
