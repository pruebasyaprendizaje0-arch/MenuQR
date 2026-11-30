export type TableFinalizedReason = "pagado" | "cancelado";

export interface TableFinalizedModalState {
  reason: TableFinalizedReason;
  title: string;
  icon: string;
  celebrate: boolean;
  message: string;
  buttonLabel: string;
  showPassCard: boolean;
}

export type TableOrderPillKind =
  | "mesero"
  | "por_pagar"
  | "listo"
  | "en_cocina"
  | "pendiente_cocina"
  | "desconocido";

export interface TableOrderStatusPresentation {
  kind: TableOrderPillKind;
  pillLabel: string;
  passOrderStatus: string;
}

/**
 * Determina la presentación coherente (título, icono, cuerpo y estilo) del modal de cierre de mesa
 * según el motivo real (`pagado` frente a `cancelado`), evitando títulos o iconos de celebración al cancelar.
 */
export function getTableFinalizedModalState(
  estado: string | null | undefined,
  activeMesa: string | number
): TableFinalizedModalState {
  const normalized = typeof estado === "string" ? estado.trim().toLowerCase() : "";
  if (normalized === "pagado") {
    return {
      reason: "pagado",
      title: "¡Cuenta Pagada y Cerrada!",
      icon: "🎉",
      celebrate: true,
      message: `🎉 ¡La cuenta de la Mesa #${activeMesa} ha sido pagada y cerrada con éxito! Muchas gracias por visitarnos.`,
      buttonLabel: "¡Muchas Gracias! Cerrar",
      showPassCard: true,
    };
  }

  return {
    reason: "cancelado",
    title: "Pedido cancelado",
    icon: "ℹ️",
    celebrate: false,
    message: `La comanda de la Mesa #${activeMesa} fue cancelada por el restaurante.`,
    buttonLabel: "Cerrar",
    showPassCard: false,
  };
}

/**
 * Mapea el estado real recibido desde `/api/pedidos` para la pastilla de mesa y Ubícame Pass.
 * Separa explícitamente `nuevo`/`pendiente` ("Pendiente de cocina") de `en_cocina` ("En Cocina")
 * y nunca convierte estados desconocidos o nulos en una aceptación de cocina.
 */
export function getTableOrderStatusPresentation(
  order: { estado?: string | null; solicita_mesero?: boolean | null } | null | undefined
): TableOrderStatusPresentation {
  const rawEstado = typeof order?.estado === "string" ? order.estado.trim().toLowerCase() : "";

  let passOrderStatus = "Estado por confirmar";
  if (rawEstado === "listo") {
    passOrderStatus = "¡Listo en Mesa!";
  } else if (rawEstado === "por_pagar") {
    passOrderStatus = "Por Pagar";
  } else if (rawEstado === "en_cocina" || rawEstado === "preparando") {
    passOrderStatus = "En Cocina";
  } else if (rawEstado === "nuevo" || rawEstado === "pendiente" || rawEstado === "pendiente_despacho") {
    passOrderStatus = "Pendiente de cocina";
  } else if (rawEstado === "pagado") {
    passOrderStatus = "Pagado";
  } else if (rawEstado === "cancelado") {
    passOrderStatus = "Cancelado";
  } else if (order?.solicita_mesero) {
    passOrderStatus = "Mesero llamado";
  }

  if (order?.solicita_mesero) {
    return {
      kind: "mesero",
      pillLabel: "¡Mesero Llamado!",
      passOrderStatus,
    };
  }

  if (rawEstado === "por_pagar") {
    return {
      kind: "por_pagar",
      pillLabel: "💳 Por Pagar",
      passOrderStatus,
    };
  }

  if (rawEstado === "listo") {
    return {
      kind: "listo",
      pillLabel: "🍽️ ¡Listo en Mesa!",
      passOrderStatus,
    };
  }

  if (rawEstado === "en_cocina" || rawEstado === "preparando") {
    return {
      kind: "en_cocina",
      pillLabel: "🍳 En Cocina",
      passOrderStatus,
    };
  }

  if (rawEstado === "nuevo" || rawEstado === "pendiente" || rawEstado === "pendiente_despacho") {
    return {
      kind: "pendiente_cocina",
      pillLabel: "⏳ Pendiente de cocina",
      passOrderStatus,
    };
  }

  return {
    kind: "desconocido",
    pillLabel: "🕒 Estado por confirmar",
    passOrderStatus,
  };
}
