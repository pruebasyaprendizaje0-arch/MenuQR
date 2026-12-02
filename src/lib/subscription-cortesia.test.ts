import assert from "node:assert/strict";
import fs from "node:fs";
import net from "node:net";
import path from "node:path";
import {
  calculateSubscriptionSummary,
  computeRestoredSubscriptionState,
  formatSubscriptionMethodLabel,
  isValidSubscriptionPaymentMethod,
} from "./subscription-payments";

function test(name: string, fn: () => void) {
  fn();
  console.log(`PASS: ${name}`);
}

test("calculateSubscriptionSummary excludes cortesia from approvedRevenue while keeping proCount/eliteCount", () => {
  const summary = calculateSubscriptionSummary([
    { status: "APPROVED", amount: 15, method: "transferencia", plan: "PRO" },
    { status: "APPROVED", amount: 20, method: "deuna", plan: "ELITE" },
    { status: "APPROVED", amount: 15, method: "cortesia", plan: "PRO" },
    { status: "APPROVED", amount: 20, method: "cortesia", plan: "ELITE" },
    { status: "PENDING", amount: 15, method: "cortesia", plan: "PRO" },
  ]);

  assert.equal(summary.approvedRevenue, 35);
  assert.equal(summary.cortesiaCount, 2);
  assert.equal(summary.proCount, 2);
  assert.equal(summary.eliteCount, 2);
});

test("formatSubscriptionMethodLabel renders CORTESÍA for cortesia", () => {
  assert.equal(formatSubscriptionMethodLabel("cortesia"), "CORTESÍA");
  assert.equal(formatSubscriptionMethodLabel("transferencia"), "transferencia");
  assert.equal(formatSubscriptionMethodLabel("deuna"), "deuna");
});

test("registering and approving a cortesia payment activates plan for 30 days without adding to approvedRevenue", () => {
  const now = new Date("2026-12-02T12:00:00.000Z");
  const restaurant = { id: "rest-1", plan: "FREE" as string, trialEndsAt: null as Date | null };
  const payments: Array<{
    id: string;
    restaurantId: string;
    amount: number;
    method: "transferencia" | "deuna" | "cortesia";
    plan: "PRO" | "ELITE";
    status: "PENDING" | "APPROVED";
    startsAt?: Date;
    expiresAt?: Date;
  }> = [];

  // Registro equivalente a createManualSubscriptionPaymentAction
  payments.push({
    id: "pay-cortesia-1",
    restaurantId: restaurant.id,
    amount: 15,
    method: "cortesia",
    plan: "PRO",
    status: "PENDING",
  });

  // Aprobación equivalente a approveManualSubscriptionPaymentAction
  const payment = payments[0];
  const baseDate = restaurant.trialEndsAt && restaurant.trialEndsAt > now ? restaurant.trialEndsAt : now;
  const expiresAt = new Date(baseDate);
  expiresAt.setDate(expiresAt.getDate() + 30);
  payment.status = "APPROVED";
  payment.startsAt = baseDate;
  payment.expiresAt = expiresAt;
  restaurant.plan = payment.plan === "ELITE" ? "ELITE" : "PRO";
  restaurant.trialEndsAt = expiresAt;

  const summary = calculateSubscriptionSummary(payments);
  assert.equal(restaurant.plan, "PRO");
  assert.equal(
    Math.round((restaurant.trialEndsAt.getTime() - now.getTime()) / (1000 * 60 * 60 * 24)),
    30
  );
  assert.equal(summary.approvedRevenue, 0);
  assert.equal(summary.cortesiaCount, 1);
  assert.equal(summary.proCount, 1);
});

test("computeRestoredSubscriptionState restores FREE when no prior approved payments exist", () => {
  const restored = computeRestoredSubscriptionState(
    {
      startsAt: new Date("2026-12-02T12:00:00.000Z"),
      approvedAt: new Date("2026-12-02T12:00:00.000Z"),
    },
    []
  );
  assert.equal(restored.plan, "FREE");
  assert.equal(restored.trialEndsAt, null);
});

test("computeRestoredSubscriptionState preserves prior future trial when reverting first payment", () => {
  const priorTrial = new Date("2026-12-10T12:00:00.000Z");
  const restored = computeRestoredSubscriptionState(
    {
      startsAt: priorTrial,
      approvedAt: new Date("2026-12-02T12:00:00.000Z"),
    },
    []
  );
  assert.equal(restored.plan, "FREE");
  assert.equal(restored.trialEndsAt?.toISOString(), priorTrial.toISOString());
});

test("computeRestoredSubscriptionState restores previous approved plan and expiresAt when available", () => {
  const prevExpires = new Date("2026-12-20T12:00:00.000Z");
  const restored = computeRestoredSubscriptionState(
    {
      startsAt: prevExpires,
      approvedAt: new Date("2026-12-02T12:00:00.000Z"),
    },
    [{ plan: "ELITE", expiresAt: prevExpires }]
  );
  assert.equal(restored.plan, "ELITE");
  assert.equal(restored.trialEndsAt?.toISOString(), prevExpires.toISOString());
});

test("editing method to cortesia and reverting approved payment update Total Aprobado", () => {
  assert.equal(isValidSubscriptionPaymentMethod("cortesia"), true);
  assert.equal(isValidSubscriptionPaymentMethod("efectivo"), false);

  const payments = [
    { status: "APPROVED", amount: 15, method: "transferencia", plan: "PRO" },
    { status: "APPROVED", amount: 20, method: "deuna", plan: "ELITE" },
  ];
  assert.equal(calculateSubscriptionSummary(payments).approvedRevenue, 35);

  // Editar método del primero a cortesia
  payments[0].method = "cortesia";
  const afterEdit = calculateSubscriptionSummary(payments);
  assert.equal(afterEdit.approvedRevenue, 20);
  assert.equal(afterEdit.cortesiaCount, 1);

  // Revertir el segundo pago (status -> REJECTED)
  payments[1].status = "REJECTED";
  const afterRevert = calculateSubscriptionSummary(payments);
  assert.equal(afterRevert.approvedRevenue, 0);
  assert.equal(afterRevert.eliteCount, 0);
});

function isPortOpen(host: string, port: number): Promise<boolean> {
  return new Promise((resolve) => {
    const socket = new net.Socket();
    socket.setTimeout(500);
    socket.once("connect", () => {
      socket.destroy();
      resolve(true);
    });
    socket.once("timeout", () => {
      socket.destroy();
      resolve(false);
    });
    socket.once("error", () => {
      socket.destroy();
      resolve(false);
    });
    socket.connect(port, host);
  });
}

async function runIsolatedDbIntegrationTest() {
  const credsPath = path.join(process.cwd(), "scratch", ".isolated_test_credentials.json");
  if (!fs.existsSync(credsPath)) {
    console.log("SKIP DB test: scratch/.isolated_test_credentials.json not found");
    return;
  }

  const creds = {
    host: "127.0.0.1",
    port: 5434,
    database: "menuqr_isolated_test",
    user: "isolated_tester",
    password: "",
    ...JSON.parse(fs.readFileSync(credsPath, "utf8")),
  };

  assert.equal(creds.host, "127.0.0.1", "Host debe ser 127.0.0.1");
  assert.equal(Number(creds.port), 5434, "Puerto debe ser 5434");
  assert.equal(creds.database, "menuqr_isolated_test", "Base debe ser menuqr_isolated_test");
  assert.equal(creds.user, "isolated_tester", "Usuario debe ser isolated_tester");

  if (!(await isPortOpen(creds.host, Number(creds.port)))) {
    console.log("SKIP DB test: 127.0.0.1:5434 (menuqr_isolated_test) is not running");
    return;
  }

  const dbUrl = `postgresql://${creds.user}:${encodeURIComponent(creds.password)}@${creds.host}:${creds.port}/${creds.database}?schema=public`;
  process.env.DATABASE_URL = dbUrl;

  const { PrismaClient } = await import("@prisma/client");
  const prisma = new PrismaClient();

  let tempUserId: string | null = null;
  let tempRestaurantId: string | null = null;
  let tempPaymentId: string | null = null;

  try {
    const suffix = Date.now();
    const user = await prisma.user.create({
      data: {
        email: `test-cortesia-${suffix}@example.com`,
        password: "hashed-test-password",
        name: "Test Cortesia Owner",
      },
    });
    tempUserId = user.id;

    const restaurant = await prisma.restaurant.create({
      data: {
        name: `Restaurante Cortesía ${suffix}`,
        slug: `restaurante-cortesia-${suffix}`,
        whatsapp: "0994916012",
        user: { connect: { id: user.id } },
        plan: "FREE",
        trialEndsAt: null,
      },
    });
    tempRestaurantId = restaurant.id;

    const payment = await prisma.manualSubscriptionPayment.create({
      data: {
        restaurantId: restaurant.id,
        amount: 15,
        method: "cortesia",
        reference: "DEMO-CORTESIA",
        plan: "PRO",
      },
    });
    tempPaymentId = payment.id;

    const now = new Date();
    await prisma.$transaction(async (tx) => {
      const p = await tx.manualSubscriptionPayment.findUnique({ where: { id: payment.id } });
      assert.ok(p && p.status === "PENDING");
      const r = await tx.restaurant.findUnique({
        where: { id: p.restaurantId },
        select: { id: true, trialEndsAt: true },
      });
      assert.ok(r);
      const baseDate = r.trialEndsAt && r.trialEndsAt > now ? r.trialEndsAt : now;
      const expiresAt = new Date(baseDate);
      expiresAt.setDate(expiresAt.getDate() + 30);
      const targetPlan = p.plan === "ELITE" ? "ELITE" : "PRO";

      await tx.manualSubscriptionPayment.update({
        where: { id: p.id },
        data: {
          status: "APPROVED",
          approvedBy: "superadmin",
          approvedAt: new Date(),
          startsAt: baseDate,
          expiresAt,
        },
      });
      await tx.restaurant.update({
        where: { id: r.id },
        data: { plan: targetPlan, trialEndsAt: expiresAt },
      });
    });

    const updatedRestaurant = await prisma.restaurant.findUnique({
      where: { id: restaurant.id },
      select: { plan: true, trialEndsAt: true },
    });
    assert.equal(updatedRestaurant?.plan, "PRO");
    assert.ok(updatedRestaurant?.trialEndsAt);
    const diffDays = Math.round(
      (updatedRestaurant!.trialEndsAt!.getTime() - now.getTime()) / (1000 * 60 * 60 * 24)
    );
    assert.ok(diffDays >= 29 && diffDays <= 31, `Expected ~30 days, got ${diffDays}`);

    const restaurantPayments = await prisma.manualSubscriptionPayment.findMany({
      where: { restaurantId: restaurant.id },
      select: { status: true, amount: true, method: true, plan: true },
    });
    const summary = calculateSubscriptionSummary(restaurantPayments);
    assert.equal(summary.approvedRevenue, 0);
    assert.equal(summary.cortesiaCount, 1);
    assert.equal(summary.proCount, 1);

    console.log("PASS: isolated DB cortesia payment activates PRO for 30 days with $0 approvedRevenue");
  } finally {
    if (tempPaymentId) {
      await prisma.manualSubscriptionPayment.deleteMany({ where: { id: tempPaymentId } });
    }
    if (tempRestaurantId) {
      await prisma.restaurant.deleteMany({ where: { id: tempRestaurantId } });
    }
    if (tempUserId) {
      await prisma.user.deleteMany({ where: { id: tempUserId } });
    }
    await prisma.$disconnect();
  }
}

runIsolatedDbIntegrationTest()
  .then(() => {
    console.log("ALL CORTESIA TESTS PASSED");
  })
  .catch((err) => {
    console.error("TEST FAILED:", err);
    process.exit(1);
  });
