export type SubscriptionPaymentMethod = "transferencia" | "deuna" | "cortesia";

export interface SubscriptionPaymentSummaryItem {
  status: string;
  amount: number;
  method: string;
  plan?: string | null;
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
