import { verifyStaffToken, verifyToken, StaffRole } from "@/lib/jwt";
import { prisma } from "@/lib/db";
import { validateKitchenStaffTokenPolicy } from "@/lib/kitchen-token-check";

export interface SocketAuthResult {
  authorized: boolean;
  role?: StaffRole;
  negocioId?: string;
  userId?: string;
  reason?: string;
}

export function parseCookieHeader(cookieHeader?: string): Record<string, string> {
  const result: Record<string, string> = {};
  if (!cookieHeader) return result;
  const parts = cookieHeader.split(";");
  for (const part of parts) {
    const eqIdx = part.indexOf("=");
    if (eqIdx === -1) continue;
    const key = part.slice(0, eqIdx).trim();
    const rawVal = part.slice(eqIdx + 1).trim();
    if (!key) continue;
    try {
      result[key] = decodeURIComponent(rawVal);
    } catch {
      result[key] = rawVal;
    }
  }
  return result;
}

export async function authorizeSocketForNegocio(
  params: {
    cookieHeader?: string;
    authToken?: string;
    authorizationHeader?: string;
    staffHeader?: string;
  },
  targetNegocioId: string
): Promise<SocketAuthResult> {
  const cleanTarget = String(targetNegocioId || "").trim();
  if (!cleanTarget) {
    return { authorized: false, reason: "negocio_id es requerido." };
  }

  const cookies = parseCookieHeader(params.cookieHeader);

  // 1. SuperAdmin (cookie super_admin_session)
  const superAdminToken = cookies["super_admin_session"];
  if (superAdminToken) {
    const decodedSuper = verifyToken(superAdminToken);
    if (decodedSuper?.role === "superadmin") {
      return {
        authorized: true,
        role: "SUPERADMIN",
        negocioId: cleanTarget,
      };
    }
  }

  // 2. Staff tokens (Cocina PIN, Mesero PIN, Cajero, Admin staff token)
  const staffCandidates: string[] = [];
  if (params.authToken) staffCandidates.push(params.authToken.trim());
  if (params.staffHeader) staffCandidates.push(params.staffHeader.trim());
  if (params.authorizationHeader?.startsWith("Bearer ")) {
    staffCandidates.push(params.authorizationHeader.slice(7).trim());
  }
  if (cookies["staff_session"]) staffCandidates.push(cookies["staff_session"]);
  if (cookies["mesero_session"]) staffCandidates.push(cookies["mesero_session"]);
  for (const [k, v] of Object.entries(cookies)) {
    if (k.startsWith("cocina_session") && v) {
      staffCandidates.push(v);
    }
  }

  let sawForeignStaffToken = false;
  let kitchenPolicyReason: string | undefined;
  for (const candidate of staffCandidates) {
    if (!candidate) continue;
    const decoded = verifyStaffToken(candidate);
    if (!decoded) continue;
    if (decoded.negocioId === cleanTarget) {
      const kitchenCheck = await validateKitchenStaffTokenPolicy(decoded);
      if (!kitchenCheck.valid) {
        kitchenPolicyReason = kitchenCheck.reason;
        continue;
      }
      return {
        authorized: true,
        role: decoded.role,
        negocioId: cleanTarget,
      };
    }
    sawForeignStaffToken = true;
  }

  // 3. Propietario / Administrador (cookie session_token)
  const userCookie = cookies["session_token"];
  if (userCookie) {
    const decodedUser = verifyToken(userCookie);
    if (decodedUser?.userId) {
      if (decodedUser.restaurantId && decodedUser.restaurantId === cleanTarget) {
        return {
          authorized: true,
          role: "ADMIN",
          negocioId: cleanTarget,
          userId: decodedUser.userId,
        };
      }

      try {
        const owned = await prisma.restaurant.findFirst({
          where: { id: cleanTarget, userId: decodedUser.userId },
          select: { id: true },
        });
        if (owned) {
          return {
            authorized: true,
            role: "ADMIN",
            negocioId: cleanTarget,
            userId: decodedUser.userId,
          };
        }
      } catch {}

      return {
        authorized: false,
        reason: "No autorizado para acceder a la sala de otro negocio.",
      };
    }
  }

  if (kitchenPolicyReason) {
    return {
      authorized: false,
      reason: kitchenPolicyReason,
    };
  }

  if (sawForeignStaffToken) {
    return {
      authorized: false,
      reason: "Token de personal válido únicamente para otro negocio.",
    };
  }

  return {
    authorized: false,
    reason: "Credenciales de personal, propietario o superadmin requeridas.",
  };
}
