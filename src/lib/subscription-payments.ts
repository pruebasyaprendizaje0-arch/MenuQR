export type SubscriptionPaymentMethod = "transferencia" | "deuna" | "cortesia";

export interface SubscriptionPaymentSummaryItem {
  status: string;
  amount: number;
  method: string;
  plan?: string | null;
}

export interface ApprovedPaymentRestoreInput {
  startsAt?: Date | string | null;
  approvedAt?: Date | string | null;
}

export interface RemainingApprovedPaymentItem {
  plan?: string | null;
  expiresAt?: Date | string | null;
}

export function isValidSubscriptionPaymentMethod(
  method: string
): method is SubscriptionPaymentMethod {
  return method === "transferencia" || method === "deuna" || method === "cortesia";
}

export function formatSubscriptionMethodLabel(method: string | null | undefined): string {
  if (!method) return "";
  if (method.trim().toLowerCase() === "cortesia") {
    return "CORTESÍA";
  }
  return method;
}

export function calculateSubscriptionSummary(
  paymentList: SubscriptionPaymentSummaryItem[]
): {
  approvedRevenue: number;
  cortesiaCount: number;
  proCount: number;
  eliteCount: number;
} {
  const approved = paymentList.filter((p) => p.status === "APPROVED");
  const cortesiaCount = approved.filter(
    (p) => p.method?.trim().toLowerCase() === "cortesia"
  ).length;
  const approvedRevenue = approved
    .filter((p) => p.method?.trim().toLowerCase() !== "cortesia")
    .reduce((sum, p) => sum + (Number(p.amount) || 0), 0);

  const proCount = approved.filter(
    (p) => p.plan === "PRO" || (!p.plan && p.amount < 20)
  ).length;
  const eliteCount = approved.filter(
    (p) => p.plan === "ELITE" || (!p.plan && p.amount >= 20)
  ).length;

  return {
    approvedRevenue,
    cortesiaCount,
    proCount,
    eliteCount,
  };
}

/**
 * Calcula el plan y trialEndsAt a restaurar cuando se revierte un pago APROBADO.
 * Si existen otros pagos aprobados previos, restaura el último vigente;
 * si no, vuelve a FREE (conservando trialEndsAt solo si ya había un trial futuro previo).
 */
export function computeRestoredSubscriptionState(
  revertedPayment: ApprovedPaymentRestoreInput,
  remainingApprovedPayments: RemainingApprovedPaymentItem[]
): {
  plan: "FREE" | "PRO" | "ELITE";
  trialEndsAt: Date | null;
} {
  if (remainingApprovedPayments.length > 0) {
    const latest = remainingApprovedPayments[0];
    const plan = latest.plan === "ELITE" ? "ELITE" : "PRO";
    const expiresAt = latest.expiresAt ? new Date(latest.expiresAt) : null;
    return {
      plan,
      trialEndsAt: expiresAt && !Number.isNaN(expiresAt.getTime()) ? expiresAt : null,
    };
  }

  const startsAt = revertedPayment.startsAt ? new Date(revertedPayment.startsAt) : null;
  const approvedAt = revertedPayment.approvedAt ? new Date(revertedPayment.approvedAt) : null;
  const hadPriorFutureTrial =
    startsAt &&
    approvedAt &&
    !Number.isNaN(startsAt.getTime()) &&
    !Number.isNaN(approvedAt.getTime()) &&
    startsAt.getTime() - approvedAt.getTime() > 60_000;

  return {
    plan: "FREE",
    trialEndsAt: hadPriorFutureTrial ? startsAt : null,
  };
}
