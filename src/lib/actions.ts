"use server";

import { prismaControl, prismaTenant, prisma } from "@/lib/db";
import { getUserSession, setUserSession, clearUserSession, getSuperAdminSession, setSuperAdminSession, clearSuperAdminSession, refreshUserSession } from "@/lib/auth";
import bcrypt from "bcryptjs";
import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { cookies, headers } from "next/headers";
import {
  extractClientIp,
  verifyDoubleRateLimit,
  recordDoubleFailedAttempt,
  clearDoubleRateLimit,
  SUPERADMIN_LOGIN_LIMIT,
} from "@/lib/security-rate-limit";
import { join } from "path";
import { randomBytes, createHash, timingSafeEqual } from "crypto";

function isExactSecretMatch(input: string, expected?: string | null): boolean {
  if (!expected) return false;
  return timingSafeEqual(
    createHash("sha256").update(input).digest(),
    createHash("sha256").update(expected).digest()
  );
}
import { signKdsDispatchToken, signTableSessionToken, verifyTableSessionToken } from "@/lib/jwt";
import { sendPasswordResetEmail } from "@/lib/email";
import { recordSlugChange, sanitizeSlug } from "@/lib/slugs";
import { buildItemModifierDetails } from "@/lib/order-item-modifiers";
import { computeServerItemPrice } from "@/lib/order-pricing";
import {
  computeRestoredSubscriptionState,
  isValidSubscriptionPaymentMethod,
  type SubscriptionPaymentMethod,
} from "@/lib/subscription-payments";
import { trackAnalyticsEvent } from "@/lib/analytics";
import { saveUploadedFile } from "@/lib/storage";
import { normalizeVerticalConfig } from "@/lib/business-labels";
import { checkNegocioSlugAvailable, syncRestaurantToNegocio } from "@/lib/negocios-sync";
import {
  assertDailyMenuVisibleLimitTx,
  CONCURRENT_CATEGORY_CHANGE_ERR,
  lockCategoriesInOrderTx,
  lockDishesInOrderTx,
  MAX_VISIBLE_DAILY_MENU_DISHES,
  runWithLockRetry,
} from "@/lib/daily-menu";
import { sanitizeMapEmbedUrl } from "@/lib/map-utils";
import { pool, ensureDbTables } from "@/lib/db-pool";
import { parseDishImages, serializeDishImages } from "@/lib/dish-images";
import {
  buildPricingSnapshot,
  calculateV4OrderTotals,
  extractPricingSnapshot,
  attachPricingSnapshot,
  stripClientPricingFields,
} from "@/lib/order-pricing";
import { emitStockActualizado, emitProductoActualizado, emitPedidoCancelado } from "@/lib/socket-server";
import { cancelOrderInTransaction } from "@/lib/order-cancellation";
import { notificarSuperAdmin } from "@/lib/telegramAdmin";


/**
 * Validates external image HTTP/HTTPS URLs (strictly rejecting JavaScript, local paths, or malformed protocols)
 */
export async function validateExternalImageUrl(
  url: string | null | undefined,
  options?: { allowLegacyUploads?: boolean }
): Promise<{ isValid: boolean; cleanUrl: string | null; error?: string }> {
  if (!url || typeof url !== "string") {
    return { isValid: true, cleanUrl: null };
  }

  const cleanUrl = url.trim();
  if (!cleanUrl) {
    return { isValid: true, cleanUrl: null };
  }

  if (cleanUrl.startsWith("/uploads/") || cleanUrl.startsWith("uploads/")) {
    const formatted = cleanUrl.startsWith("/") ? cleanUrl : `/${cleanUrl}`;
    return { isValid: true, cleanUrl: formatted };
  }

  if (!/^https?:\/\//i.test(cleanUrl)) {
    return { isValid: false, cleanUrl: null, error: "La URL de la imagen debe comenzar con http:// o https://" };
  }

  try {
    const parsed = new URL(cleanUrl);
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
      return { isValid: false, cleanUrl: null, error: "Sólo se permiten protocolos HTTP y HTTPS." };
    }
    return { isValid: true, cleanUrl: parsed.toString() };
  } catch {
    return { isValid: false, cleanUrl: null, error: "El formato de la URL de la imagen es inválido." };
  }
}

/**
 * Multi-tenant Authorization Helper: Verifies that the current user owns the restaurant

 * or is logged in as a SuperAdmin.
 */
export async function verifyRestaurantOwnership(restaurantId: string): Promise<{ authorized: boolean; userId?: string; error?: string }> {
  const isSuperAdmin = await getSuperAdminSession();
  if (isSuperAdmin) {
    return { authorized: true };
  }

  const session = await getUserSession();
  if (!session || !session.userId) {
    return { authorized: false, error: "No autenticado. Por favor inicie sesión." };
  }

  const restaurant = await prisma.restaurant.findUnique({
    where: { id: restaurantId },
    select: { id: true, userId: true },
  });

  if (!restaurant) {
    return { authorized: false, error: "Restaurante no encontrado." };
  }

  if (restaurant.userId !== session.userId) {
    console.warn(`[Security Alert] User ${session.userId} attempted unauthorized action on Restaurant ${restaurantId}`);
    return { authorized: false, error: "No tiene permisos para modificar este restaurante." };
  }

  return { authorized: true, userId: session.userId };
}

// Authentication Actions (SaaS Multi-tenant)
export async function loginUserAction(prevState: unknown, formData: FormData) {
  try {
    const email = formData.get("email") as string;
    const password = formData.get("password") as string;

    if (!email || !password) {
      return { error: "Por favor complete todos los campos." };
    }

    const cleanEmail = email.toLowerCase().trim();

    // Check SuperAdmin login via environment variables with rate limiting
    const superAdminEmail = (process.env.SUPER_ADMIN_EMAIL || "").toLowerCase().trim();
    const superAdminPassword = process.env.SUPER_ADMIN_PASSWORD || "";
    if (superAdminEmail && cleanEmail === superAdminEmail) {
      let clientIp = "127.0.0.1";
      try {
        const headerList = await headers();
        clientIp = extractClientIp(headerList);
      } catch {}

      const entityKey = `superadmin:${cleanEmail}`;
      const rateCheck = verifyDoubleRateLimit(entityKey, clientIp, SUPERADMIN_LOGIN_LIMIT);
      if (!rateCheck.allowed) {
        return { error: rateCheck.error || "Acceso temporalmente bloqueado por demasiados intentos fallidos." };
      }

      const isSuperAdminPass = isExactSecretMatch(password, superAdminPassword);

      if (isSuperAdminPass) {
        clearDoubleRateLimit(entityKey, clientIp);
        try {
          await setSuperAdminSession();
          redirect("/super-admin");
        } catch (saError: any) {
          if (saError?.digest?.startsWith("NEXT_REDIRECT") || saError?.message?.includes("NEXT_REDIRECT")) {
            throw saError;
          }
          console.error("Error en Auth (SuperAdmin Session):", saError);
          return { error: "Error al establecer sesión de SuperAdmin." };
        }
      } else {
        const failResult = recordDoubleFailedAttempt(entityKey, clientIp, SUPERADMIN_LOGIN_LIMIT);
        console.warn(`[Auth Warning] Intento de login SuperAdmin fallido desde /login para: ${cleanEmail}`);
        if (!failResult.allowed) {
          return { error: failResult.error || "Demasiados intentos fallidos. Acceso bloqueado temporalmente." };
        }
        return { error: "Correo o contraseña incorrectos." };
      }
    }

    let user: any = null;
    try {
      user = await prismaControl.user.findUnique({
        where: { email: cleanEmail },
      });
    } catch (dbErr) {
      console.error("Error en Auth (Base de datos Prisma):", dbErr);
      return { error: "No se pudo conectar con la base de datos. Por favor intenta nuevamente en unos momentos." };
    }

    if (!user) {
      console.warn(`[Auth Warning] Intento de login con correo no existente: ${cleanEmail}`);
      return { error: "Correo o contraseña incorrectos." };
    }

    let passwordMatch = false;
    try {
      passwordMatch = bcrypt.compareSync(password, user.password);
    } catch (bcryptErr) {
      console.error("Error en Auth (Verificación de contraseña bcrypt):", bcryptErr);
      return { error: "Ocurrió un error al verificar las credenciales." };
    }

    const isSuperAdminEnvPass = isExactSecretMatch(password, superAdminPassword);

    if (!passwordMatch && cleanEmail === superAdminEmail && isSuperAdminEnvPass) {
      passwordMatch = true;
      try {
        await prismaControl.user.update({
          where: { id: user.id },
          data: { password: bcrypt.hashSync(password, 10) }
        });
      } catch {}
    }

    if (!passwordMatch) {
      return { error: "Correo o contraseña incorrectos." };
    }

    let initialRestId: string | undefined;
    try {
      const firstRest = await prismaTenant.restaurant.findFirst({
        where: { userId: user.id },
        orderBy: { createdAt: "asc" },
        select: { id: true }
      });
      initialRestId = firstRest?.id;
    } catch {}

    try {
      await setUserSession(user.id, user.email, initialRestId);
    } catch (sessionErr) {
      console.error("Error en Auth (Creación de sesión JWT):", sessionErr);
      return { error: "No se pudo iniciar la sesión. Por favor reintenta." };
    }

    redirect("/admin");
  } catch (error: any) {
    if (error?.digest?.startsWith("NEXT_REDIRECT") || error?.message?.includes("NEXT_REDIRECT")) {
      throw error;
    }
    console.error("Error en Auth:", error);
    return { error: "Ocurrió un error inesperado al iniciar sesión. Por favor reintenta." };
  }
}

export async function registerUserAction(prevState: unknown, formData: FormData) {
  try {
    const name = formData.get("name") as string;
    const email = formData.get("email") as string;
    const password = formData.get("password") as string;
    const restaurantName = formData.get("restaurantName") as string;
    const province = formData.get("province") as string;
    const canton = formData.get("canton") as string;
    const parroquia = formData.get("parroquia") as string;
    const acceptTerms = formData.get("acceptTerms");
    const sector = (formData.get("sector") as string) || "";

    if (!name || !email || !password || !restaurantName || !province || !canton || !parroquia) {
      return { error: "Por favor complete todos los campos requeridos de ubicación." };
    }

    if (!acceptTerms || (acceptTerms !== "on" && acceptTerms !== "true")) {
      return { error: "Debe aceptar los Términos y Condiciones y la Política de Privacidad de acuerdo a la legislación ecuatoriana para registrarse." };
    }

    const cleanEmail = email.toLowerCase().trim();

    let existingUser: any = null;
    try {
      existingUser = await prismaControl.user.findUnique({
        where: { email: cleanEmail }
      });
    } catch (dbErr) {
      console.error("Database connection error during register check:", dbErr);
      return { error: "No se pudo conectar a la base de datos. Por favor reintenta en unos segundos." };
    }

    if (existingUser) {
      return { error: "El correo electrónico ya está registrado." };
    }

    const hashedPassword = bcrypt.hashSync(password, 10);

    let baseSlug = restaurantName
      .toLowerCase()
      .normalize("NFD")
      .replace(/[\u0300-\u036f]/g, "")
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/(^-|-$)+/g, "");

    if (!baseSlug) {
      baseSlug = "mi-restaurante";
    }

    let cleanSlug = baseSlug;
    let isSlugTaken = true;
    let attempt = 0;

    while (isSlugTaken) {
      let existingRestaurant: any = null;
      try {
        existingRestaurant = await prismaTenant.restaurant.findUnique({
          where: { slug: cleanSlug }
        });
      } catch (dbErr) {
        console.error("Database error checking slug:", dbErr);
        isSlugTaken = false;
        break;
      }
      if (!existingRestaurant) {
        isSlugTaken = false;
      } else {
        attempt++;
        cleanSlug = `${baseSlug}-${attempt}`;
      }
    }

    const trialEndsAt = new Date();
    trialEndsAt.setDate(trialEndsAt.getDate() + 30);

    const user = await prismaControl.user.create({
      data: {
        name,
        email: cleanEmail,
        password: hashedPassword,
      },
    });

    const localityParts = [province, canton, parroquia, sector].filter(Boolean);
    const locality = localityParts.length > 0 ? localityParts.join(", ") : null;

    const businessTypeInput = ((formData.get("businessType") as string) || "RESTAURANT").toUpperCase();
    let businessType: "RESTAURANT" | "RETAIL" | "SERVICES" | "GENERAL_CATALOG" = "RESTAURANT";
    if (businessTypeInput === "RETAIL" || businessTypeInput === "GENERAL_CATALOG" || businessTypeInput === "CATALOG") {
      businessType = "RETAIL";
    } else if (["SERVICES", "CITAS", "RESERVAS"].includes(businessTypeInput)) {
      businessType = "SERVICES";
    }
    const catalogMode = businessType === "RESTAURANT" ? "MENU" : "CATALOG";
    const enableTableOrdering = businessType === "RESTAURANT";
    let customLabelsInitial: string | null = null;
    if (businessTypeInput === "RESERVAS") {
      customLabelsInitial = JSON.stringify({
        vertical: "reservas",
        businessSubType: "RESERVAS",
        items: "Cabañas / Habitaciones",
        itemSingle: "Cabaña",
        categories: "Tipos de Alojamiento",
        amenities: [
          "📶 WiFi de Alta Velocidad",
          "🔥 Chimenea / Fogata a Leña",
          "🛁 Jacuzzi Privado",
          "🚗 Parqueadero Gratuito",
          "🐾 Pet Friendly",
          "☕ Desayuno Artesanal",
        ],
        availableExtras: [
          { id: "ext-1", name: "Desayuno Campestre Tradicional", price: 6.5, perPerson: true },
          { id: "ext-2", name: "Cesta de Leña Seca para Fogata", price: 5.0, perPerson: false },
          { id: "ext-3", name: "Sesión Privada de Jacuzzi con Sales", price: 20.0, perPerson: false },
          { id: "ext-4", name: "Paseo a Caballo Guiado (1 hora)", price: 15.0, perPerson: true },
        ],
      });
    } else if (businessTypeInput === "CITAS") {
      customLabelsInitial = JSON.stringify({
        vertical: "citas",
        businessSubType: "CITAS",
        items: "Servicios",
        itemSingle: "Servicio",
        categories: "Especialidades",
      });
    } else if (businessTypeInput === "SERVICES") {
      customLabelsInitial = JSON.stringify({
        vertical: "servicios",
        businessSubType: "SERVICIOS",
        items: "Servicios Técnicos",
        itemSingle: "Servicio",
        categories: "Especialidades Técnicas",
      });
    } else if (businessTypeInput === "RETAIL" || businessTypeInput === "GENERAL_CATALOG" || businessTypeInput === "CATALOG") {
      customLabelsInitial = JSON.stringify({
        vertical: "ctalo",
        businessSubType: "RETAIL",
        items: "Productos",
        itemSingle: "Producto",
        categories: "Categorías",
      });
    } else {
      customLabelsInitial = JSON.stringify({
        vertical: "menuqr",
        businessSubType: "RESTAURANT",
        items: "Platos",
        itemSingle: "Plato",
        categories: "Categorías",
      });
    }

    const slugCheck = await checkNegocioSlugAvailable(cleanSlug);
    if (!slugCheck.available) {
      return { error: slugCheck.error || "El identificador (slug) ya está en uso en negocios." };
    }

    const createdRestaurant = await prismaTenant.restaurant.create({
      data: {
        userId: user.id,
        name: restaurantName,
        slug: cleanSlug,
        whatsapp: "",
        locality,
        trialEndsAt,
        leadStatus: "EN_DEMO",
        businessType,
        catalogMode,
        enableTableOrdering,
        customLabels: customLabelsInitial,
      },
    });

    const syncRes = await syncRestaurantToNegocio(
      {
        id: createdRestaurant.id,
        name: createdRestaurant.name,
        slug: createdRestaurant.slug,
        tablesConfig: createdRestaurant.tablesConfig,
      },
      { mode: "create" }
    );
    if (!syncRes.ok) {
      await prismaTenant.restaurant.delete({ where: { id: createdRestaurant.id } }).catch(() => {});
      return { error: syncRes.error || "No se pudo vincular el negocio en cocina." };
    }

    const telefono =
      (formData.get("whatsapp") as string) ||
      (formData.get("telefono") as string) ||
      (formData.get("phone") as string) ||
      "";

    notificarSuperAdmin({
      mensaje: `🚀 Nuevo comercio registrado en plataforma. WhatsApp: ${telefono || "No especificado"}`,
      cliente: restaurantName || "Nuevo Comercio",
    });

    await setUserSession(user.id, user.email);
    redirect("/admin");
  } catch (error: any) {
    if (error?.digest?.startsWith("NEXT_REDIRECT") || error?.message?.includes("NEXT_REDIRECT")) {
      throw error;
    }
    console.error("Error in registerUserAction:", error);
    notificarSuperAdmin({
      mensaje: `⚠️ Error Crítico en registerUserAction: ${error?.message || "Fallo desconocido"}`,
      cliente: "Alerta Servidor",
    });
    return { error: "Ocurrió un error inesperado al registrar el usuario. Por favor reintente." };
  }
}

export async function logoutUserAction() {
  const isSuperAdmin = await getSuperAdminSession();
  await clearUserSession();
  if (isSuperAdmin) {
    redirect("/super-admin");
  } else {
    redirect("/");
  }
}

// Restaurant Action
export async function updateRestaurantAction(restaurantId: string, formData: FormData) {
  await refreshUserSession();
  const auth = await verifyRestaurantOwnership(restaurantId);
  if (!auth.authorized) return { error: auth.error };

  const name = formData.get("name") as string;
  const slug = formData.get("slug") as string;
  const whatsappNumber = formData.get("whatsappNumber") as string;
  const themeColor = formData.get("themeColor") as string;

  const instagram = formData.get("instagram") as string;
  const facebook = formData.get("facebook") as string;
  const tiktok = formData.get("tiktok") as string;
  const address = formData.get("address") as string;
  const slogan = formData.get("slogan") as string;
  const description = formData.get("description") as string;
  const locality = formData.get("locality") as string;
  const specialty = formData.get("specialty") as string;
  const services = formData.get("services") as string;
  const contactNumbers = formData.get("contactNumbers") as string;
  const ubicameUrl = formData.get("ubicameUrl") as string;
  const reservationUrl = formData.get("reservationUrl") as string;
  const mapEmbedUrl = formData.get("mapEmbedUrl") as string;

  const province = formData.get("province") as string;
  const city = formData.get("city") as string;
  const parish = formData.get("parish") as string;
  const sector = formData.get("sector") as string;
  const latInput = formData.get("latitude") as string;
  const lngInput = formData.get("longitude") as string;
  const latitude = latInput !== null && latInput !== "" && !isNaN(parseFloat(latInput)) ? parseFloat(latInput) : null;
  const longitude = lngInput !== null && lngInput !== "" && !isNaN(parseFloat(lngInput)) ? parseFloat(lngInput) : null;

  const priceRange = formData.get("priceRange") as string;
  const googleBusinessUrl = formData.get("googleBusinessUrl") as string;

  const seoTitle = formData.get("seoTitle") as string;
  const seoDescription = formData.get("seoDescription") as string;
  const seoKeywords = formData.get("seoKeywords") as string;
  const seoImage = formData.get("seoImage") as string;
  const customFaq = formData.get("customFaq") as string;

  const bankName = formData.get("bankName") as string;
  const bankAccountType = formData.get("bankAccountType") as string;
  const bankAccountNumber = formData.get("bankAccountNumber") as string;
  const bankAccountName = formData.get("bankAccountName") as string;
  const bankAccountDocument = formData.get("bankAccountDocument") as string;
  const bankAccountEmail = formData.get("bankAccountEmail") as string;

  const logoFile = formData.get("logoFile") as File | null;
  const logoUrlInput = formData.get("logoUrl") as string;
  let logoUrl: string | null = null;

  const coverFile = formData.get("coverFile") as File | null;
  const coverUrlInput = formData.get("coverUrl") as string;
  let coverUrl: string | null = null;

  const paymentQrFile = formData.get("paymentQrFile") as File | null;
  const paymentQrUrlInput = formData.get("paymentQrUrl") as string;
  let paymentQrUrl: string | null = null;

  const payphoneQrFile = formData.get("payphoneQrFile") as File | null;
  const payphoneQrUrlInput = formData.get("payphoneQrUrl") as string;
  let payphoneQrUrl: string | null = null;

  const deunaPhone = (formData.get("deunaPhone") as string)?.trim() || null;
  const payphoneUrl = (formData.get("payphoneUrl") as string)?.trim() || null;
  const payphonePhone = (formData.get("payphonePhone") as string)?.trim() || null;

  const currentRestaurant = await prisma.restaurant.findUnique({
    where: { id: restaurantId },
    select: { 
      slug: true, 
      logoUrl: true, 
      coverUrl: true, 
      qrCobroUrl: true, 
      payphoneQrUrl: true,
      deunaPhone: true,
      payphoneUrl: true,
      payphonePhone: true,
      seoImage: true,
      ivaPercent: true,
      servicePercent: true,
      deliveryCost: true,
      deliveryEnabled: true,
      ivaOnTable: true,
      ivaOnTakeout: true,
      serviceOnTable: true,
      serviceOnTakeout: true,
      deliveryRates: true,
      bankName: true,
      bankAccountNumber: true,
      schedule: true,
      localSchedule: true,
      deliverySchedule: true,
      blockedDates: true,
      structuredSchedule: true,
    },
  });

  const ivaPercentInput = formData.get("ivaPercent") as string;
  const servicePercentInput = formData.get("servicePercent") as string;
  const deliveryCostInput = formData.get("deliveryCost") as string;
  const ivaPercent = ivaPercentInput ? parseFloat(ivaPercentInput) : (currentRestaurant?.ivaPercent ?? 15.0);
  const servicePercent = servicePercentInput ? parseFloat(servicePercentInput) : (currentRestaurant?.servicePercent ?? 10.0);
  const deliveryCost = deliveryCostInput ? parseFloat(deliveryCostInput) : (currentRestaurant?.deliveryCost ?? 0.0);

  const ivaOnTable = formData.has("ivaOnTable") ? formData.get("ivaOnTable") === "true" : (currentRestaurant?.ivaOnTable ?? false);
  const ivaOnTakeout = formData.has("ivaOnTakeout") ? formData.get("ivaOnTakeout") === "true" : (currentRestaurant?.ivaOnTakeout ?? false);
  const serviceOnTable = formData.has("serviceOnTable") ? formData.get("serviceOnTable") === "true" : (currentRestaurant?.serviceOnTable ?? false);
  const serviceOnTakeout = formData.has("serviceOnTakeout") ? formData.get("serviceOnTakeout") === "true" : (currentRestaurant?.serviceOnTakeout ?? false);
  const deliveryEnabled = formData.has("deliveryEnabled") 
    ? (formData.get("deliveryEnabled") === "true" || formData.get("deliveryEnabled") === "on") 
    : (currentRestaurant?.deliveryEnabled ?? false);

  const scheduleInput = formData.get("schedule") as string;
  const localScheduleInput = formData.get("localSchedule") as string;
  const deliveryScheduleInput = formData.get("deliverySchedule") as string;
  const blockedDatesInput = formData.get("blockedDates") as string;
  const structuredScheduleInput = formData.get("structuredSchedule") as string;

  const schedule = formData.has("schedule") ? (scheduleInput || null) : (currentRestaurant?.schedule || null);
  const localSchedule = formData.has("localSchedule") ? (localScheduleInput || null) : (currentRestaurant?.localSchedule || null);
  const deliverySchedule = formData.has("deliverySchedule") ? (deliveryScheduleInput || null) : (currentRestaurant?.deliverySchedule || null);
  const blockedDates = formData.has("blockedDates") ? (blockedDatesInput || null) : (currentRestaurant?.blockedDates || null);
  const structuredSchedule = formData.has("structuredSchedule") ? (structuredScheduleInput || null) : (currentRestaurant?.structuredSchedule || null);
  const deliveryRates = formData.has("deliveryRates") ? (formData.get("deliveryRates") as string) : (currentRestaurant?.deliveryRates || null);

  if (logoFile && logoFile.size > 0) {
    const uploadedLogo = await saveUploadedFile(logoFile);
    if (!uploadedLogo) {
      return { error: "La imagen supera 5MB o no es válida (JPG, PNG, WebP o GIF)." };
    }
    logoUrl = uploadedLogo;
  } else if (logoUrlInput && logoUrlInput.trim() !== "") {
    const isSameAsCurrent = logoUrlInput.trim() === currentRestaurant?.logoUrl;
    const val = await validateExternalImageUrl(logoUrlInput, { allowLegacyUploads: isSameAsCurrent });
    if (!val.isValid) {
      return { error: val.error || "URL de logo inválida." };
    }
    logoUrl = val.cleanUrl;
  }

  if (coverFile && coverFile.size > 0) {
    const uploadedCover = await saveUploadedFile(coverFile);
    if (!uploadedCover) {
      return { error: "La imagen supera 5MB o no es válida (JPG, PNG, WebP o GIF)." };
    }
    coverUrl = uploadedCover;
  } else if (coverUrlInput && coverUrlInput.trim() !== "") {
    const isSameAsCurrent = coverUrlInput.trim() === currentRestaurant?.coverUrl;
    const val = await validateExternalImageUrl(coverUrlInput, { allowLegacyUploads: isSameAsCurrent });
    if (!val.isValid) {
      return { error: val.error || "URL de portada inválida." };
    }
    coverUrl = val.cleanUrl;
  }

  if (paymentQrFile && paymentQrFile.size > 0) {
    const uploadedPaymentQr = await saveUploadedFile(paymentQrFile);
    if (!uploadedPaymentQr) {
      return { error: "La imagen supera 5MB o no es válida (JPG, PNG, WebP o GIF)." };
    }
    paymentQrUrl = uploadedPaymentQr;
  } else if (paymentQrUrlInput && paymentQrUrlInput.trim() !== "") {
    const isSameAsCurrent = paymentQrUrlInput.trim() === currentRestaurant?.qrCobroUrl;
    const val = await validateExternalImageUrl(paymentQrUrlInput, { allowLegacyUploads: isSameAsCurrent });
    if (!val.isValid) {
      return { error: val.error || "URL de QR de pago inválida." };
    }
    paymentQrUrl = val.cleanUrl;
  }

  if (payphoneQrFile && payphoneQrFile.size > 0) {
    const uploadedPayphoneQr = await saveUploadedFile(payphoneQrFile);
    if (!uploadedPayphoneQr) {
      return { error: "La imagen supera 5MB o no es válida (JPG, PNG, WebP o GIF)." };
    }
    payphoneQrUrl = uploadedPayphoneQr;
  } else if (payphoneQrUrlInput && payphoneQrUrlInput.trim() !== "") {
    const isSameAsCurrent = payphoneQrUrlInput.trim() === (currentRestaurant as any)?.payphoneQrUrl;
    const val = await validateExternalImageUrl(payphoneQrUrlInput, { allowLegacyUploads: isSameAsCurrent });
    if (!val.isValid) {
      return { error: val.error || "URL de QR de Payphone inválida." };
    }
    payphoneQrUrl = val.cleanUrl;
  }

  let cleanSeoImage: string | null = null;
  if (seoImage && seoImage.trim() !== "") {
    const isSameAsCurrent = seoImage.trim() === currentRestaurant?.seoImage;
    const val = await validateExternalImageUrl(seoImage, { allowLegacyUploads: isSameAsCurrent });
    if (!val.isValid) {
      return { error: val.error || "URL de imagen SEO inválida." };
    }
    cleanSeoImage = val.cleanUrl;
  }

  const newSlug = slug.toLowerCase().trim();

  if (currentRestaurant && currentRestaurant.slug !== newSlug) {
    const slugCheck = await checkNegocioSlugAvailable(newSlug, restaurantId);
    if (!slugCheck.available) {
      return { error: slugCheck.error || "El identificador (slug) ya está en uso por otro negocio." };
    }
  }

  const customLabelsParam = formData.get("customLabels") as string || null;

  let parsedCustomLabels: any = {};
  try {
    parsedCustomLabels = customLabelsParam ? JSON.parse(customLabelsParam) : {};
  } catch {}

  const verticalSource =
    (formData.get("businessType") as string) ||
    parsedCustomLabels.businessSubType ||
    parsedCustomLabels.vertical ||
    "RESTAURANT";
  const normalizedVertical = normalizeVerticalConfig(verticalSource);
  const businessType = normalizedVertical.businessType;
  const catalogMode =
    (formData.get("catalogMode") as any) || normalizedVertical.catalogMode;
  const enableTableOrdering = formData.has("enableTableOrdering")
    ? (formData.get("enableTableOrdering") === "true" || formData.get("enableTableOrdering") === "on")
    : normalizedVertical.enableTableOrdering;
  const enableDeliveryParam = formData.has("enableDelivery")
    ? (formData.get("enableDelivery") === "true" || formData.get("enableDelivery") === "on")
    : true;
  const enablePickupParam = formData.has("enablePickup")
    ? (formData.get("enablePickup") === "true" || formData.get("enablePickup") === "on")
    : true;

  parsedCustomLabels.vertical = normalizedVertical.customVertical;
  parsedCustomLabels.businessSubType = normalizedVertical.businessSubType;

  const prepagoDelivery = formData.has("prepagoDelivery")
    ? (formData.get("prepagoDelivery") === "true" || formData.get("prepagoDelivery") === "on")
    : Boolean(parsedCustomLabels.prepagoDelivery);

  const prepagoTakeout = formData.has("prepagoTakeout")
    ? (formData.get("prepagoTakeout") === "true" || formData.get("prepagoTakeout") === "on")
    : Boolean(parsedCustomLabels.prepagoTakeout);

  // Condición 2: Si exige prepago, solo se puede activar si hay al menos un método de pago anticipado configurado
  if (prepagoDelivery || prepagoTakeout) {
    const hasDeuna = Boolean(
      paymentQrUrl ||
      paymentQrUrlInput ||
      deunaPhone ||
      currentRestaurant?.qrCobroUrl ||
      currentRestaurant?.deunaPhone
    );
    const hasPayphone = Boolean(
      payphoneQrUrl ||
      payphoneQrUrlInput ||
      payphoneUrl ||
      payphonePhone ||
      (currentRestaurant as any)?.payphoneUrl ||
      (currentRestaurant as any)?.payphonePhone ||
      (currentRestaurant as any)?.payphoneQrUrl
    );
    const hasBank = Boolean(
      (bankName && bankAccountNumber) ||
      (currentRestaurant?.bankName && currentRestaurant?.bankAccountNumber)
    );

    if (!hasDeuna && !hasPayphone && !hasBank) {
      return {
        error: "Para exigir prepago en Domicilio o Retiro, primero debes configurar al menos un método de pago anticipado (Deuna, Payphone o Cuenta Bancaria).",
      };
    }
  }

  parsedCustomLabels.prepagoDelivery = prepagoDelivery;
  parsedCustomLabels.prepagoTakeout = prepagoTakeout;
  const finalCustomLabels = JSON.stringify(parsedCustomLabels);

  await ensureDbTables();
  let updatedRestaurant;
  try {
    updatedRestaurant = await prisma.$transaction(async (tx) => {
      const updated = await tx.restaurant.update({
        where: { id: restaurantId },
        data: {
      name,
      slug: newSlug,
      whatsapp: whatsappNumber,
      themeColor,
      logoUrl: logoUrl || null,
      coverUrl: coverUrl || null,
      qrCobroUrl: paymentQrUrl || null,
      deunaPhone: deunaPhone || null,
      payphoneUrl: payphoneUrl || null,
      payphonePhone: payphonePhone || null,
      payphoneQrUrl: payphoneQrUrl || null,
      instagram: instagram || null,
      facebook: facebook || null,
      tiktok: tiktok || null,
      address: address || null,
      slogan: slogan || null,
      description: description || null,
      locality: locality || null,
      schedule: schedule || null,
      localSchedule: localSchedule || null,
      deliverySchedule: deliverySchedule || null,
      blockedDates: blockedDates || null,
      specialty: specialty || null,
      services: services || null,
      contactNumbers: contactNumbers || null,
      ubicameUrl: ubicameUrl?.trim() || "https://ubicame.info",
      reservationUrl: reservationUrl?.trim() || "https://reservaciones.ubicame.cc",
      mapEmbedUrl: sanitizeMapEmbedUrl(mapEmbedUrl),
      province: province || null,
      city: city || null,
      parish: parish || null,
      sector: sector || null,
      latitude,
      longitude,
      structuredSchedule: structuredSchedule || null,
      priceRange: priceRange || "$$",
      googleBusinessUrl: googleBusinessUrl || null,
      seoTitle: seoTitle || null,
      seoDescription: seoDescription || null,
      seoKeywords: seoKeywords || null,
      seoImage: cleanSeoImage || null,
      customFaq: customFaq || null,
      bankName: bankName || null,
      bankAccountType: bankAccountType || null,
      bankAccountNumber: bankAccountNumber || null,
      bankAccountName: bankAccountName || null,
      bankAccountDocument: bankAccountDocument || null,
      bankAccountEmail: bankAccountEmail || null,
      ivaPercent,
      servicePercent,
      deliveryCost,
      deliveryEnabled,
      deliveryRates: deliveryRates || null,
      ivaOnTable,
      ivaOnTakeout,
      serviceOnTable,
      serviceOnTakeout,

      // Parámetros Multi-Negocio
      businessType,
      catalogMode,
      enableTableOrdering,
      enableDelivery: enableDeliveryParam,
      enablePickup: enablePickupParam,
      customLabels: finalCustomLabels,
        },
      });

      const syncRes = await syncRestaurantToNegocio(
        {
          id: updated.id,
          name: updated.name,
          slug: updated.slug,
          tablesConfig: updated.tablesConfig,
        },
        { mode: "sync", tx }
      );
      if (!syncRes.ok) {
        throw new Error(syncRes.error || "No se pudo sincronizar la identidad del negocio.");
      }

      return updated;
    });
  } catch (err: any) {
    return { error: err?.message || "No se pudo sincronizar la identidad del negocio." };
  }

  if (currentRestaurant && currentRestaurant.slug !== updatedRestaurant.slug) {
    await recordSlugChange(restaurantId, currentRestaurant.slug, updatedRestaurant.slug);
  }

  revalidatePath("/admin");
  revalidatePath(`/${slug}`);
  revalidatePath(`/ctalo/${slug}`);
  return { success: true };
}

export async function updateRestaurantSchedulesAction(
  restaurantId: string,
  data: {
    schedule?: string | null;
    localSchedule?: string | null;
    deliverySchedule?: string | null;
    blockedDates?: string | null;
  }
) {
  try {
    await refreshUserSession();
    const auth = await verifyRestaurantOwnership(restaurantId);
    if (!auth.authorized) return { error: auth.error };

    const restaurant = await prisma.restaurant.update({
      where: { id: restaurantId },
      data: {
        ...(data.schedule !== undefined ? { schedule: data.schedule } : {}),
        localSchedule: data.localSchedule || null,
        structuredSchedule: data.localSchedule || null,
        deliverySchedule: data.deliverySchedule || null,
        blockedDates: data.blockedDates || null,
      },
    });

    revalidatePath("/admin");
    revalidatePath(`/${restaurant.slug}`);
    return { success: true };
  } catch (error) {
    console.error("Error updating restaurant schedules:", error);
    return { error: "No se pudieron actualizar los horarios y fechas de cierre." };
  }
}

export async function updateLogoDirectAction(restaurantId: string, formData: FormData) {
  await refreshUserSession();
  const auth = await verifyRestaurantOwnership(restaurantId);
  if (!auth.authorized) return { error: auth.error };

  const logoFile = formData.get("logoFile") as File | null;
  const logoUrlInput = formData.get("logoUrl") as string;
  let finalLogo: string | null = null;

  if (logoFile && logoFile.size > 0) {
    const uploadedLogo = await saveUploadedFile(logoFile);
    if (!uploadedLogo) {
      return { error: "La imagen supera 5MB o no es válida (JPG, PNG, WebP o GIF)." };
    }
    finalLogo = uploadedLogo;
  } else if (logoUrlInput && logoUrlInput.trim() !== "") {
    const val = await validateExternalImageUrl(logoUrlInput);
    if (!val.isValid) {
      return { error: val.error || "URL de logo inválida." };
    }
    finalLogo = val.cleanUrl;
  }

  if (!finalLogo) {
    return { error: "No se pudo actualizar el logo. Por favor proporciona una URL válida." };
  }

  const updated = await prisma.restaurant.update({
    where: { id: restaurantId },
    data: { logoUrl: finalLogo },
  });

  revalidatePath("/admin");
  revalidatePath(`/${updated.slug}`);
  return { success: true, logoUrl: finalLogo };
}

export async function updateCoverDirectAction(restaurantId: string, formData: FormData) {
  await refreshUserSession();
  const auth = await verifyRestaurantOwnership(restaurantId);
  if (!auth.authorized) return { error: auth.error };

  const coverFile = formData.get("coverFile") as File | null;
  const coverUrlInput = formData.get("coverUrl") as string;
  let finalCover: string | null = null;

  if (coverFile && coverFile.size > 0) {
    const uploadedCover = await saveUploadedFile(coverFile);
    if (!uploadedCover) {
      return { error: "La imagen supera 5MB o no es válida (JPG, PNG, WebP o GIF)." };
    }
    finalCover = uploadedCover;
  } else if (coverUrlInput && coverUrlInput.trim() !== "") {
    const val = await validateExternalImageUrl(coverUrlInput);
    if (!val.isValid) {
      return { error: val.error || "URL de portada inválida." };
    }
    finalCover = val.cleanUrl;
  }

  if (!finalCover) {
    return { error: "No se pudo actualizar la portada. Por favor proporciona una URL válida." };
  }

  const updated = await prisma.restaurant.update({
    where: { id: restaurantId },
    data: {
      coverUrl: finalCover
    },
  });

  revalidatePath("/admin");
  revalidatePath(`/${updated.slug}`);
  return { success: true, coverUrl: finalCover };
}

// Category Actions
export async function createCategoryAction(restaurantId: string, formData: FormData) {
  await refreshUserSession();
  const auth = await verifyRestaurantOwnership(restaurantId);
  if (!auth.authorized) return { error: auth.error };

  const name = formData.get("name") as string;
  const order = parseInt(formData.get("order") as string || "0", 10);
  const rawAspect = (formData.get("imageAspectRatio") as string) || "DEFAULT";
  const imageAspectRatio = rawAspect === "1:1" || rawAspect === "9:16" ? rawAspect : "DEFAULT";

  try {
    await prisma.category.create({
      data: {
        name,
        order,
        imageAspectRatio,
        restaurantId,
      },
    });
  } catch (err: any) {
    if (err?.name === "PrismaClientValidationError" || err?.message?.includes("imageAspectRatio")) {
      const newId = crypto.randomUUID();
      await prisma.$executeRaw`
        INSERT INTO "Category" ("id", "name", "order", "imageAspectRatio", "restaurantId", "createdAt", "updatedAt")
        VALUES (${newId}, ${name}, ${order}, ${imageAspectRatio}, ${restaurantId}, NOW(), NOW())
      `;
    } else {
      throw err;
    }
  }

  const restaurant = await prisma.restaurant.findUnique({ where: { id: restaurantId } });
  if (restaurant) revalidatePath(`/${restaurant.slug}`);
  revalidatePath("/admin");
  return { success: true };
}

export async function updateCategoryAction(categoryId: string, formData: FormData) {
  await refreshUserSession();
  const categoryPre = await prisma.category.findUnique({
    where: { id: categoryId },
    select: { id: true, restaurantId: true },
  });
  if (!categoryPre) return { error: "Categoría no encontrada." };

  const auth = await verifyRestaurantOwnership(categoryPre.restaurantId);
  if (!auth.authorized) return { error: auth.error };

  const name = (formData.get("name") as string)?.trim();
  if (!name) return { error: "El nombre de la categoría es obligatorio." };
  const order = parseInt((formData.get("order") as string) || "0", 10);
  const rawAspect = (formData.get("imageAspectRatio") as string) || "DEFAULT";
  const imageAspectRatio = rawAspect === "1:1" || rawAspect === "9:16" ? rawAspect : "DEFAULT";

  try {
    const updated = await prisma.$transaction(async (tx) => {
      await assertDailyMenuVisibleLimitTx(tx, {
        categoryId,
        restaurantId: categoryPre.restaurantId,
        incomingVisibleCount: 0,
        enforceCurrentCount: true,
        overrideCategoryName: name,
      });

      return tx.category.update({
        where: { id: categoryId },
        data: {
          name,
          order,
          imageAspectRatio,
        },
        include: { restaurant: true },
      });
    });

    if (updated?.restaurant?.slug) {
      revalidatePath(`/${updated.restaurant.slug}`);
    }
    revalidatePath("/admin");
    return { success: true };
  } catch (err: any) {
    return { error: err?.message || "No se pudo actualizar la categoría." };
  }
}

export async function deleteCategoryAction(categoryId: string) {
  await refreshUserSession();
  const category = await prisma.category.findUnique({
    where: { id: categoryId },
    select: { id: true, restaurantId: true },
  });
  if (!category) return { error: "Categoría no encontrada." };

  const auth = await verifyRestaurantOwnership(category.restaurantId);
  if (!auth.authorized) return { error: auth.error };

  const deleted = await prisma.category.delete({
    where: { id: categoryId },
    include: { restaurant: true },
  });

  revalidatePath(`/${deleted.restaurant.slug}`);
  revalidatePath("/admin");
  return { success: true };
}

export async function moveCategoryOrderAction(categoryId: string, direction: "up" | "down") {
  await refreshUserSession();
  const category = await prisma.category.findUnique({
    where: { id: categoryId },
    select: { id: true, restaurantId: true, order: true },
  });
  if (!category) return { error: "Categoría no encontrada." };

  const auth = await verifyRestaurantOwnership(category.restaurantId);
  if (!auth.authorized) return { error: auth.error };

  const allCategories = await prisma.category.findMany({
    where: { restaurantId: category.restaurantId },
    orderBy: [
      { order: "asc" },
      { createdAt: "asc" }
    ],
  });

  const currentIndex = allCategories.findIndex((c) => c.id === categoryId);
  if (currentIndex === -1) return { error: "Categoría no encontrada en la lista." };

  const targetIndex = direction === "up" ? currentIndex - 1 : currentIndex + 1;
  if (targetIndex < 0 || targetIndex >= allCategories.length) {
    return { success: true };
  }

  const reordered = [...allCategories];
  const [moved] = reordered.splice(currentIndex, 1);
  reordered.splice(targetIndex, 0, moved);

  await prisma.$transaction(
    reordered.map((cat, idx) =>
      prisma.category.update({
        where: { id: cat.id },
        data: { order: idx + 1 },
      })
    )
  );

  const restaurant = await prisma.restaurant.findUnique({ where: { id: category.restaurantId } });
  if (restaurant) revalidatePath(`/${restaurant.slug}`);
  revalidatePath("/admin");

  return { success: true };
}

export async function reorderCategoriesAction(restaurantId: string, orderedCategoryIds: string[]) {
  await refreshUserSession();
  const auth = await verifyRestaurantOwnership(restaurantId);
  if (!auth.authorized) return { error: auth.error };

  await prisma.$transaction(
    orderedCategoryIds.map((id, index) =>
      prisma.category.update({
        where: { id, restaurantId },
        data: { order: index + 1 },
      })
    )
  );

  const restaurant = await prisma.restaurant.findUnique({ where: { id: restaurantId } });
  if (restaurant) revalidatePath(`/${restaurant.slug}`);
  revalidatePath("/admin");

  return { success: true };
}

// Dish Actions
export async function uploadDishSlotImageAction(restaurantId: string, formData: FormData) {
  await refreshUserSession();
  const auth = await verifyRestaurantOwnership(restaurantId);
  if (!auth.authorized) return { error: auth.error };

  const dishFile = formData.get("dishFile") as File | null;
  if (!dishFile || dishFile.size <= 0) {
    return { error: "Selecciona una imagen válida para subir." };
  }

  const uploadedImage = await saveUploadedFile(dishFile);
  if (!uploadedImage) {
    return {
      error:
        "No se pudo guardar la imagen subida. Verifica que sea JPG, PNG, WebP o GIF válida (máx. 5 MB).",
    };
  }

  return { success: true, url: uploadedImage };
}

export async function createDishAction(categoryId: string, formData: FormData) {
  await refreshUserSession();
  const category = await prisma.category.findUnique({
    where: { id: categoryId },
    include: { restaurant: true },
  });

  if (!category) return { error: "Categoría no encontrada." };

  const auth = await verifyRestaurantOwnership(category.restaurantId);
  if (!auth.authorized) return { error: auth.error };

  const name = formData.get("name") as string;
  const description = formData.get("description") as string;
  const price = parseFloat(formData.get("price") as string || "0");
  const isAvailable = formData.get("isAvailable") === "true";

  const dishFile = formData.get("dishFile") as File | null;
  const imageUrlInput = formData.get("imageUrl") as string;
  let finalImageUrl: string | null = null;

  if (dishFile && dishFile.size > 0) {
    const uploadedImage = await saveUploadedFile(dishFile);
    if (!uploadedImage) {
      return {
        error:
          "No se pudo guardar la imagen subida. Verifica que sea JPG, PNG, WebP o GIF válida (máx. 5 MB).",
      };
    }
    finalImageUrl = uploadedImage;
  } else if (imageUrlInput && imageUrlInput.trim() !== "") {
    const rawList = parseDishImages(imageUrlInput);
    if (rawList.length > 0) {
      const validatedList: string[] = [];
      for (const item of rawList) {
        const val = await validateExternalImageUrl(item);
        if (!val.isValid) {
          return { error: val.error || `URL de imagen inválida: ${item}` };
        }
        if (val.cleanUrl) {
          validatedList.push(val.cleanUrl);
        }
      }
      finalImageUrl = serializeDishImages(validatedList);
    }
  }

  const sku = (formData.get("sku") as string)?.trim() || null;
  const barcode = (formData.get("barcode") as string)?.trim() || null;
  const costPriceRaw = formData.get("costPrice") as string;
  const costPrice = costPriceRaw !== null && costPriceRaw !== undefined && costPriceRaw.trim() !== "" ? parseFloat(costPriceRaw) : 0.0;
  const supplierId = (formData.get("supplierId") as string)?.trim() || null;
  const stockRaw = formData.get("stock") as string;
  const stock = stockRaw !== null && stockRaw !== undefined && stockRaw.trim() !== "" ? parseInt(stockRaw, 10) : null;
  const minStockRaw = formData.get("minStock") as string;
  const minStock = minStockRaw !== null && minStockRaw !== undefined && minStockRaw.trim() !== "" ? parseInt(minStockRaw, 10) : 0;
  const trackStock = formData.get("trackStock") === "true";
  const isService = formData.get("isService") === "true";
  const vatRateRaw = formData.get("vatRate") as string;
  const vatRate = vatRateRaw === "ZERO" || vatRateRaw === "EXEMPT" ? (vatRateRaw as "ZERO" | "EXEMPT") : "STANDARD";
  const hasIce = formData.get("hasIce") === "true";
  const variants = (formData.get("variants") as string)?.trim() || null;

  // Si trackStock está activo y el stock indicado es 0 o menor, se marca no disponible de inicio
  const effectiveIsAvailable = trackStock && typeof stock === "number" && stock <= 0 ? false : isAvailable;
  const isVisibleRaw = formData.get("isVisible");
  const isVisible = isVisibleRaw === "false" ? false : true;

  const createData: any = {
    name,
    description,
    price,
    costPrice: isNaN(costPrice as number) ? 0.0 : costPrice,
    supplierId,
    barcode,
    imageUrl: finalImageUrl || null,
    isAvailable: effectiveIsAvailable,
    isVisible,
    sku,
    stock: isNaN(stock as number) ? null : stock,
    minStock: isNaN(minStock as number) ? 0 : minStock,
    trackStock,
    isService,
    vatRate,
    hasIce,
    variants,
    categoryId,
    restaurantId: category.restaurantId,
  };

  let createdDish: any;
  try {
    createdDish = await prisma.$transaction(async (tx) => {
      await assertDailyMenuVisibleLimitTx(tx, {
        categoryId,
        restaurantId: category.restaurantId,
        incomingVisibleCount: isVisible ? 1 : 0,
      });

      return tx.dish.create({
        data: createData,
      });
    });
  } catch (err: any) {
    return { error: err?.message || "No se pudo crear el plato." };
  }

  revalidatePath(`/${category.restaurant.slug}`);
  revalidatePath("/admin");
  return { success: true };
}

/**
 * Acciones exclusivas para el Tablero Exprés de Menú / Almuerzo del Día (Máximo 4 platos)
 */
export async function createDailyMenuCategoryAction(restaurantId: string) {
  await refreshUserSession();
  const auth = await verifyRestaurantOwnership(restaurantId);
  if (!auth.authorized) return { error: auth.error };

  // Verificar si ya existe una categoría que corresponda a Menú del Día
  const existing = await prisma.category.findFirst({
    where: {
      restaurantId,
      OR: [
        { name: { contains: "Menú del Día", mode: "insensitive" } },
        { name: { contains: "Menu del Dia", mode: "insensitive" } },
        { name: { contains: "Almuerzo", mode: "insensitive" } },
        { name: { contains: "Plato del Día", mode: "insensitive" } },
      ],
    },
  });

  if (existing) {
    return { success: true, category: existing };
  }

  // Crear la categoría en orden 0 para que se muestre primero en la carta digital
  const category = await prisma.category.create({
    data: {
      name: "Menú del Día",
      order: 0,
      restaurantId,
    },
  });

  revalidatePath("/admin");
  return { success: true, category };
}

export async function saveDailyMenuDishAction(formData: FormData) {
  await refreshUserSession();

  const restaurantId = formData.get("restaurantId") as string;
  const categoryId = formData.get("categoryId") as string;
  const dishId = (formData.get("dishId") as string)?.trim() || null;
  const name = (formData.get("name") as string)?.trim();
  const description = (formData.get("description") as string)?.trim() || "";
  const price = parseFloat((formData.get("price") as string) || "0");
  const isAvailableRaw = formData.get("isAvailable");
  const isVisibleRaw = formData.get("isVisible");
  const trackStockRaw = formData.get("trackStock");
  const stockRaw = formData.get("stock");
  const existingImageUrlInput = (formData.get("existingImageUrl") as string)?.trim() || null;
  const dishFile = formData.get("dishFile") as File | null;

  if (!restaurantId || !categoryId) {
    return { error: "Faltan identificadores de restaurante o categoría." };
  }

  if (!name) {
    return { error: "El nombre del menú del día es obligatorio." };
  }

  const auth = await verifyRestaurantOwnership(restaurantId);
  if (!auth.authorized) return { error: auth.error };

  const category = await prisma.category.findFirst({
    where: { id: categoryId, restaurantId },
    include: { restaurant: true },
  });

  if (!category) {
    return { error: "Categoría no encontrada o no pertenece al restaurante." };
  }

  let existing: any = null;
  if (dishId) {
    existing = await prisma.dish.findFirst({
      where: { id: dishId, restaurantId },
    });
    if (!existing) {
      return { error: "El plato a actualizar no existe." };
    }
  }

  const nextIsAvailable =
    isAvailableRaw === "true"
      ? true
      : isAvailableRaw === "false"
      ? false
      : existing
      ? existing.isAvailable
      : true;

  const nextIsVisible =
    isVisibleRaw === "true"
      ? true
      : isVisibleRaw === "false"
      ? false
      : existing
      ? existing.isVisible
      : true;

  let finalImageUrl: string | null = existing ? existing.imageUrl : existingImageUrlInput;

  // Al reemplazar foto: guardar primero el archivo nuevo; si falla, conservar la referencia anterior y devolver error.
  // No se borra físicamente la imagen anterior en este lote.
  if (dishFile && dishFile.size > 0) {
    const uploaded = await saveUploadedFile(dishFile);
    if (!uploaded) {
      return {
        error:
          "No se pudo guardar la nueva foto. Se conservó la imagen anterior.",
      };
    }
    finalImageUrl = uploaded;
  }

  try {
    const savedDish = await runWithLockRetry(() =>
      prisma.$transaction(async (tx) => {
        let lockedDish: {
          id: string;
          categoryId: string;
          isAvailable: boolean;
          isVisible: boolean;
          imageUrl: string | null;
        } | null = null;

        if (dishId) {
          const preDish = await tx.dish.findFirst({
            where: { id: dishId, restaurantId },
            select: { id: true, categoryId: true },
          });
          if (!preDish) {
            throw new Error("El plato a actualizar no existe.");
          }

          await lockCategoriesInOrderTx(tx, restaurantId, [preDish.categoryId]);
          const lockedMap = await lockDishesInOrderTx(tx, restaurantId, [dishId]);
          const d = lockedMap.get(dishId);
          if (!d) {
            throw new Error("El plato a actualizar no existe.");
          }
          if (d.categoryId !== preDish.categoryId) {
            throw new Error(CONCURRENT_CATEGORY_CHANGE_ERR);
          }
          lockedDish = d;
        }

        const effectiveAvailable =
          isAvailableRaw === "true"
            ? true
            : isAvailableRaw === "false"
            ? false
            : lockedDish
            ? lockedDish.isAvailable
            : true;

        const effectiveVisible =
          isVisibleRaw === "true"
            ? true
            : isVisibleRaw === "false"
            ? false
            : lockedDish
            ? lockedDish.isVisible
            : true;

        const targetCategoryId = lockedDish ? lockedDish.categoryId : categoryId;

        await assertDailyMenuVisibleLimitTx(tx, {
          categoryId: targetCategoryId,
          restaurantId,
          excludeDishIds: dishId ? [dishId] : [],
          incomingVisibleCount: effectiveVisible ? 1 : 0,
        });

        if (dishId) {
          return tx.dish.update({
            where: { id: dishId },
            data: {
              name,
              description,
              price: isNaN(price) ? 0 : price,
              isAvailable: effectiveAvailable,
              isVisible: effectiveVisible,
              imageUrl: finalImageUrl,
            },
          });
        }

        const createTrackStock = trackStockRaw === "true";
        let createStock: number | null = null;
        if (createTrackStock) {
          const parsedStr = typeof stockRaw === "string" ? stockRaw.trim() : "";
          if (!/^\d+$/.test(parsedStr)) {
            throw new Error("Ingresa un número entero válido (0 o mayor) para las porciones.");
          }
          createStock = Number(parsedStr);
        }
        const createAvailable =
          createTrackStock && createStock === 0 ? false : effectiveAvailable;

        return tx.dish.create({
          data: {
            name,
            description,
            price: isNaN(price) ? 0 : price,
            isAvailable: createAvailable,
            isVisible: effectiveVisible,
            trackStock: createTrackStock,
            stock: createStock,
            imageUrl: finalImageUrl,
            categoryId,
            restaurantId,
          },
        });
      })
    );

    if (category.restaurant?.slug) {
      revalidatePath(`/${category.restaurant.slug}`);
    }
    revalidatePath("/admin");

    return { success: true, dish: savedDish };
  } catch (err: any) {
    return {
      error:
        err?.message ||
        "No se pudo guardar el plato en la base de datos. Se conservó la referencia anterior.",
    };
  }
}

export async function toggleDailyMenuDishVisibilityAction(
  dishId: string,
  restaurantId: string,
  isVisible: boolean
) {
  await refreshUserSession();
  const auth = await verifyRestaurantOwnership(restaurantId);
  if (!auth.authorized) return { error: auth.error };

  try {
    const updatedDish = await runWithLockRetry(() =>
      prisma.$transaction(async (tx) => {
        const preDish = await tx.dish.findFirst({
          where: { id: dishId, restaurantId },
          select: { id: true, categoryId: true },
        });
        if (!preDish) {
          throw new Error("Plato no encontrado o no pertenece a este negocio.");
        }

        await lockCategoriesInOrderTx(tx, restaurantId, [preDish.categoryId]);
        const lockedMap = await lockDishesInOrderTx(tx, restaurantId, [dishId]);
        const dish = lockedMap.get(dishId);
        if (!dish) {
          throw new Error("Plato no encontrado o no pertenece a este negocio.");
        }
        if (dish.categoryId !== preDish.categoryId) {
          throw new Error(CONCURRENT_CATEGORY_CHANGE_ERR);
        }

        if (isVisible) {
          await assertDailyMenuVisibleLimitTx(tx, {
            categoryId: dish.categoryId,
            restaurantId,
            excludeDishIds: [dish.id],
            incomingVisibleCount: 1,
          });
        }

        const updated = await tx.dish.update({
          where: { id: dish.id },
          data: { isVisible },
          include: { restaurant: { select: { slug: true } } },
        });

        return { updated, slug: updated.restaurant?.slug };
      })
    );

    if (updatedDish.slug) {
      revalidatePath(`/${updatedDish.slug}`);
    }
    revalidatePath("/admin");

    return { success: true, dish: updatedDish.updated };
  } catch (err: any) {
    return {
      error: err?.message || "No se pudo actualizar la visibilidad del plato.",
    };
  }
}

export async function saveDailyMenuAvailabilityAction(params: {
  dishId: string;
  restaurantId: string;
  isAvailable: boolean;
  trackStock: boolean;
  stock: number | null;
  expectedIsAvailable: boolean;
  expectedTrackStock: boolean;
  expectedStock: number | null;
}) {
  await refreshUserSession();
  const {
    dishId,
    restaurantId,
    isAvailable,
    trackStock,
    stock,
    expectedIsAvailable,
    expectedTrackStock,
    expectedStock,
  } = params;

  const auth = await verifyRestaurantOwnership(restaurantId);
  if (!auth.authorized) return { error: auth.error };

  if (trackStock) {
    if (typeof stock !== "number" || !Number.isInteger(stock) || stock < 0) {
      return {
        error: "Ingresa un número entero válido (0 o mayor) para las porciones restantes.",
      };
    }
  }

  try {
    const res = await runWithLockRetry(() =>
      prisma.$transaction(async (tx) => {
        const preDish = await tx.dish.findFirst({
          where: { id: dishId, restaurantId },
          select: { id: true, categoryId: true },
        });
        if (!preDish) {
          throw new Error("Plato no encontrado o no pertenece a este negocio.");
        }

        await lockCategoriesInOrderTx(tx, restaurantId, [preDish.categoryId]);

        const lockedRows = await tx.$queryRaw<
          Array<{
            id: string;
            categoryId: string;
            isAvailable: boolean;
            trackStock: boolean;
            stock: number | null;
          }>
        >`
          SELECT id, "categoryId", "isAvailable", "trackStock", stock
          FROM "Dish"
          WHERE id = ${dishId} AND "restaurantId" = ${restaurantId}
          LIMIT 1
          FOR UPDATE
        `;
        const lockedDish = lockedRows[0];
        if (!lockedDish) {
          throw new Error("Plato no encontrado o no pertenece a este negocio.");
        }
        if (lockedDish.categoryId !== preDish.categoryId) {
          throw new Error(CONCURRENT_CATEGORY_CHANGE_ERR);
        }

        // Comparación transaccional completa del snapshot que originó el borrador (trackStock, stock e isAvailable)
        const actualTrack = lockedDish.trackStock === true;
        const actualStock = lockedDish.stock ?? null;
        const actualAvail = lockedDish.isAvailable !== false;
        const expStock = expectedStock ?? null;

        if (
          actualTrack !== Boolean(expectedTrackStock) ||
          actualStock !== expStock ||
          actualAvail !== Boolean(expectedIsAvailable)
        ) {
          return {
            conflict: true as const,
            currentStock: actualStock,
            currentIsAvailable: actualAvail,
            currentTrackStock: actualTrack,
            error: `Conflicto: la disponibilidad o porciones cambiaron en el servidor (${
              actualTrack ? `Conteo: ${actualStock ?? 0}` : "Manual"
            }, ${actualAvail ? "Disponible" : "Agotado"}). Revisa el estado actual antes de volver a guardar.`,
          };
        }

        // Cambiar a Manual conserva inactiva la cantidad almacenada; con conteo, 0 deja agotado
        const effectiveAvailable =
          trackStock && (stock ?? 0) <= 0 ? false : Boolean(isAvailable);

        const updatePayload: Record<string, any> = {
          trackStock,
          isAvailable: effectiveAvailable,
        };
        if (trackStock) {
          updatePayload.stock = stock;
        }

        const updated = await tx.dish.update({
          where: { id: lockedDish.id },
          data: updatePayload,
          include: { restaurant: { select: { slug: true } } },
        });

        return {
          conflict: false as const,
          dish: updated,
          slug: updated.restaurant?.slug,
        };
      })
    );

    if (res.conflict) {
      return {
        conflict: true,
        currentStock: res.currentStock,
        currentIsAvailable: res.currentIsAvailable,
        currentTrackStock: res.currentTrackStock,
        error: res.error,
      };
    }

    try {
      emitStockActualizado(restaurantId, [
        {
          id: res.dish.id,
          name: res.dish.name,
          newStock: res.dish.stock,
          isAvailable: res.dish.isAvailable,
        },
      ]);
      emitProductoActualizado(restaurantId, {
        id: res.dish.id,
        name: res.dish.name,
        stock: res.dish.stock,
        isAvailable: res.dish.isAvailable,
        trackStock: res.dish.trackStock,
      });
    } catch {}

    if (res.slug) {
      revalidatePath(`/${res.slug}`);
    }
    revalidatePath("/admin");

    return { success: true, dish: res.dish };
  } catch (err: any) {
    return {
      error:
        err?.message ||
        "No se pudo guardar la disponibilidad y porciones del plato.",
    };
  }
}

export async function toggleAllDailyMenuDishesAction(
  categoryId: string,
  restaurantId: string,
  isAvailable: boolean
) {
  await refreshUserSession();
  const auth = await verifyRestaurantOwnership(restaurantId);
  if (!auth.authorized) return { error: auth.error };

  const category = await prisma.category.findFirst({
    where: { id: categoryId, restaurantId },
    select: { id: true },
  });
  if (!category) return { error: "Categoría no encontrada o no pertenece a este negocio." };

  await prisma.dish.updateMany({
    where: { categoryId, restaurantId },
    data: { isAvailable },
  });

  const restaurant = await prisma.restaurant.findUnique({
    where: { id: restaurantId },
    select: { slug: true },
  });

  if (restaurant?.slug) {
    revalidatePath(`/${restaurant.slug}`);
  }
  revalidatePath("/admin");

  return { success: true };
}

export async function deleteDailyMenuDishAction(dishId: string, restaurantId: string) {
  await refreshUserSession();
  const auth = await verifyRestaurantOwnership(restaurantId);
  if (!auth.authorized) return { error: auth.error };

  const dish = await prisma.dish.findFirst({
    where: { id: dishId, restaurantId },
    include: { restaurant: true },
  });

  if (!dish) return { error: "Plato no encontrado." };

  await prisma.dish.delete({
    where: { id: dishId },
  });

  if (dish.restaurant?.slug) {
    revalidatePath(`/${dish.restaurant.slug}`);
  }
  revalidatePath("/admin");

  return { success: true };
}

import { parsePriceValue, fixMojibake } from "@/lib/batch-dishes-parser";

export interface BatchDishInput {
  name: string;
  description?: string;
  price: number;
  costPrice?: number;
  categoryName: string;
  isAvailable?: boolean;
  imageUrl?: string;
  supplierId?: string | null;
  stock?: number | null;
  minStock?: number;
  trackStock?: boolean;
  barcode?: string | null;
  sku?: string | null;
}

export async function createBatchDishesAction(
  restaurantId: string,
  dishes: BatchDishInput[],
  options?: { mode?: "create_only" | "update_existing" }
) {
  await refreshUserSession();
  const auth = await verifyRestaurantOwnership(restaurantId);
  if (!auth.authorized) return { error: auth.error };

  const importMode = options?.mode === "update_existing" ? "update_existing" : "create_only";

  if (!Array.isArray(dishes) || dishes.length === 0) {
    return { error: "No se proporcionaron platos para importar." };
  }

  // Filter valid dishes with non-empty name
  const validDishes = dishes
    .map((d) => ({
      ...d,
      name: fixMojibake(d.name || "").trim(),
      description: d.description ? fixMojibake(d.description).trim() : undefined,
      categoryName: fixMojibake(d.categoryName || "General").trim(),
    }))
    .filter((d) => d.name.length > 0);

  if (validDishes.length === 0) {
    return { error: "Ningún registro contiene un nombre de plato válido." };
  }

  // Fetch current categories for this restaurant
  const existingCategories = await prisma.category.findMany({
    where: { restaurantId },
    orderBy: { order: "asc" },
  });

  const categoryMap = new Map<string, string>();
  existingCategories.forEach((cat) => {
    categoryMap.set(cat.name.trim().toLowerCase(), cat.id);
  });

  let nextOrder = existingCategories.length > 0 
    ? Math.max(...existingCategories.map((c) => c.order)) + 1 
    : 0;

  // Identify categories that need to be created
  const newCategoriesToCreate: string[] = [];
  for (const item of validDishes) {
    const rawCat = (item.categoryName || "General").trim();
    if (rawCat && !categoryMap.has(rawCat.toLowerCase()) && !newCategoriesToCreate.includes(rawCat)) {
      newCategoriesToCreate.push(rawCat);
    }
  }

  // Run in database transaction
  let result: {
    count: number;
    createdCount: number;
    updatedCount: number;
    createdCategoriesCount: number;
  };
  try {
    result = await prisma.$transaction(async (tx) => {
      // 1. Create missing categories
      for (const catName of newCategoriesToCreate) {
        const created = await tx.category.create({
          data: {
            name: catName,
            order: nextOrder++,
            restaurantId,
          },
        });
        categoryMap.set(catName.trim().toLowerCase(), created.id);
      }

      // 2. Prepare dish records
      const dishesData = validDishes.map((item) => {
        const rawCat = (item.categoryName || "General").trim();
        const catId = categoryMap.get(rawCat.toLowerCase()) || existingCategories[0]?.id;

        const cleanPrice = parsePriceValue(item.price);
        const cleanCost = typeof item.costPrice === "number" ? Math.max(0, item.costPrice) : 0;
        const cleanStock = typeof item.stock === "number" ? Math.max(0, item.stock) : null;
        const cleanMinStock = typeof item.minStock === "number" ? Math.max(0, item.minStock) : 0;
        const trackStock = typeof item.trackStock === "boolean" ? item.trackStock : (cleanStock !== null);

        return {
          name: item.name.trim(),
          description: item.description?.trim() || null,
          price: cleanPrice,
          costPrice: cleanCost,
          supplierId: item.supplierId || null,
          stock: cleanStock,
          minStock: cleanMinStock,
          trackStock,
          barcode: item.barcode || null,
          sku: item.sku || null,
          imageUrl: item.imageUrl?.trim() || null,
          isAvailable: item.isAvailable !== false,
          isVisible: (item as any).isVisible !== false,
          categoryId: catId!,
          restaurantId,
        };
      });

      if (importMode === "update_existing") {
        const existingDishes = await tx.dish.findMany({
          where: { restaurantId },
          select: {
            id: true,
            name: true,
            categoryId: true,
            imageUrl: true,
            isVisible: true,
          },
        });

        const byCatAndName = new Map<string, typeof existingDishes[number]>();
        const byName = new Map<string, typeof existingDishes[number]>();
        for (const ed of existingDishes) {
          const normName = ed.name.trim().toLowerCase();
          byCatAndName.set(`${ed.categoryId}::${normName}`, ed);
          if (!byName.has(normName)) {
            byName.set(normName, ed);
          }
        }

        const dedupedIncoming = new Map<string, typeof dishesData[number]>();
        for (const d of dishesData) {
          dedupedIncoming.set(d.name.trim().toLowerCase(), d);
        }

        const toCreate: typeof dishesData = [];
        let updatedCount = 0;

        for (const [normName, d] of dedupedIncoming.entries()) {
          const existing = byCatAndName.get(`${d.categoryId}::${normName}`) || byName.get(normName);
          if (existing) {
            await tx.dish.update({
              where: { id: existing.id },
              data: {
                name: d.name,
                description: d.description,
                price: d.price,
                costPrice: d.costPrice,
                supplierId: d.supplierId,
                stock: d.stock,
                minStock: d.minStock,
                trackStock: d.trackStock,
                barcode: d.barcode,
                sku: d.sku,
                imageUrl: d.imageUrl || existing.imageUrl,
                isAvailable: d.isAvailable,
                categoryId: d.categoryId,
              },
            });
            updatedCount++;
          } else {
            toCreate.push(d);
          }
        }

        const visibleByCategory = new Map<string, number>();
        for (const d of toCreate) {
          if (d.isVisible) {
            visibleByCategory.set(d.categoryId, (visibleByCategory.get(d.categoryId) || 0) + 1);
          }
        }
        const sortedVisibleEntries = Array.from(visibleByCategory.entries()).sort(([a], [b]) =>
          a.localeCompare(b)
        );
        for (const [catId, count] of sortedVisibleEntries) {
          await assertDailyMenuVisibleLimitTx(tx, {
            categoryId: catId,
            restaurantId,
            incomingVisibleCount: count,
          });
        }

        if (toCreate.length > 0) {
          await tx.dish.createMany({ data: toCreate });
        }

        return {
          count: updatedCount + toCreate.length,
          createdCount: toCreate.length,
          updatedCount,
          createdCategoriesCount: newCategoriesToCreate.length,
        };
      }

      const visibleByCategory = new Map<string, number>();
      for (const d of dishesData) {
        if (d.isVisible) {
          visibleByCategory.set(d.categoryId, (visibleByCategory.get(d.categoryId) || 0) + 1);
        }
      }
      const sortedVisibleEntries = Array.from(visibleByCategory.entries()).sort(([a], [b]) =>
        a.localeCompare(b)
      );
      for (const [catId, count] of sortedVisibleEntries) {
        await assertDailyMenuVisibleLimitTx(tx, {
          categoryId: catId,
          restaurantId,
          incomingVisibleCount: count,
        });
      }

      // 3. Insert dishes in bulk
      await tx.dish.createMany({
        data: dishesData,
      });

      return {
        count: dishesData.length,
        createdCount: dishesData.length,
        updatedCount: 0,
        createdCategoriesCount: newCategoriesToCreate.length,
      };
    });
  } catch (err: any) {
    return { error: err?.message || "No se pudo completar la importación en lote." };
  }

  const restaurant = await prisma.restaurant.findUnique({
    where: { id: restaurantId },
    select: { slug: true },
  });

  if (restaurant?.slug) {
    revalidatePath(`/${restaurant.slug}`);
  }
  revalidatePath("/admin");

  return { 
    success: true, 
    count: result.count,
    createdCount: result.createdCount,
    updatedCount: result.updatedCount,
    createdCategoriesCount: result.createdCategoriesCount 
  };
}

export async function updateDishAction(dishId: string, formData: FormData) {
  await refreshUserSession();
  const dish = await prisma.dish.findUnique({
    where: { id: dishId },
    select: { id: true, restaurantId: true, imageUrl: true, categoryId: true, isVisible: true },
  });
  if (!dish) return { error: "Plato no encontrado." };

  const auth = await verifyRestaurantOwnership(dish.restaurantId);
  if (!auth.authorized) return { error: auth.error };

  const name = formData.get("name") as string;
  const description = formData.get("description") as string;
  const price = parseFloat(formData.get("price") as string || "0");
  const isAvailable = formData.get("isAvailable") === "true";
  const categoryId = formData.get("categoryId") as string;
  const isVisibleRaw = formData.get("isVisible");
  const nextIsVisible =
    isVisibleRaw === "true" ? true : isVisibleRaw === "false" ? false : dish.isVisible;

  const dishFile = formData.get("dishFile") as File | null;
  const imageUrlInput = formData.get("imageUrl") as string;
  const clearImage = formData.get("clearImage") === "true";
  let finalImageUrl: string | null = clearImage ? null : dish.imageUrl;

  if (dishFile && dishFile.size > 0) {
    const uploadedImage = await saveUploadedFile(dishFile);
    if (!uploadedImage) {
      return {
        error:
          "No se pudo guardar la imagen subida. Se conservó la foto anterior.",
      };
    }
    finalImageUrl = uploadedImage;
  } else if (imageUrlInput && imageUrlInput.trim() !== "") {
    const rawList = parseDishImages(imageUrlInput);
    const existingList = parseDishImages(dish.imageUrl);
    if (rawList.length > 0) {
      const validatedList: string[] = [];
      for (const item of rawList) {
        const isSameAsExisting = existingList.includes(item.trim()) || item.trim() === dish.imageUrl;
        const val = await validateExternalImageUrl(item, { allowLegacyUploads: isSameAsExisting });
        if (!val.isValid) {
          return { error: val.error || `URL de imagen inválida: ${item}` };
        }
        if (val.cleanUrl) {
          validatedList.push(val.cleanUrl);
        }
      }
      finalImageUrl = serializeDishImages(validatedList);
    }
  }

  const sku = (formData.get("sku") as string)?.trim() || null;
  const barcode = (formData.get("barcode") as string)?.trim() || null;
  const costPriceRaw = formData.get("costPrice") as string;
  const costPrice = costPriceRaw !== null && costPriceRaw !== undefined && costPriceRaw.trim() !== "" ? parseFloat(costPriceRaw) : 0.0;
  const supplierIdRaw = formData.get("supplierId");
  const supplierId = supplierIdRaw !== null && supplierIdRaw !== undefined ? (supplierIdRaw as string).trim() || null : undefined;
  const stockRaw = formData.get("stock") as string;
  const stock = stockRaw !== null && stockRaw !== undefined && stockRaw.trim() !== "" ? parseInt(stockRaw, 10) : null;
  const minStockRaw = formData.get("minStock") as string;
  const minStock = minStockRaw !== null && minStockRaw !== undefined && minStockRaw.trim() !== "" ? parseInt(minStockRaw, 10) : 0;
  const trackStock = formData.get("trackStock") === "true";
  const isService = formData.get("isService") === "true";
  const vatRateRaw = formData.get("vatRate") as string;
  const vatRate = vatRateRaw === "ZERO" || vatRateRaw === "EXEMPT" ? (vatRateRaw as "ZERO" | "EXEMPT") : (vatRateRaw === "STANDARD" ? "STANDARD" : undefined);
  const hasIceRaw = formData.get("hasIce");
  const hasIce = hasIceRaw !== null ? hasIceRaw === "true" : undefined;
  const variants = (formData.get("variants") as string)?.trim() || null;

  // Si trackStock está activo y el stock indicado es 0 o menor, se marca agotado
  const effectiveIsAvailable = trackStock && typeof stock === "number" && stock <= 0 ? false : isAvailable;

  const updateData: {
    name: string;
    description: string;
    price: number;
    costPrice?: number | null;
    supplierId?: string | null;
    barcode?: string | null;
    imageUrl: string | null;
    isAvailable: boolean;
    sku?: string | null;
    stock?: number | null;
    minStock?: number | null;
    trackStock?: boolean;
    isService?: boolean;
    vatRate?: any;
    hasIce?: boolean;
    variants?: string | null;
    categoryId?: string;
  } = {
    name,
    description,
    price,
    costPrice: isNaN(costPrice as number) ? 0.0 : costPrice,
    barcode,
    imageUrl: finalImageUrl || null,
    isAvailable: effectiveIsAvailable,
    sku,
    stock: isNaN(stock as number) ? null : stock,
    minStock: isNaN(minStock as number) ? 0 : minStock,
    trackStock,
    isService,
    variants,
  };

  if (vatRate !== undefined) {
    updateData.vatRate = vatRate;
  }
  if (hasIce !== undefined) {
    updateData.hasIce = hasIce;
  }

  if (supplierId !== undefined) {
    updateData.supplierId = supplierId;
  }

  let updated: any;
  try {
    updated = await runWithLockRetry(() =>
      prisma.$transaction(async (tx) => {
        const preDish = await tx.dish.findFirst({
          where: { id: dishId, restaurantId: dish.restaurantId },
          select: { id: true, categoryId: true },
        });
        if (!preDish) {
          throw new Error("Plato no encontrado o sin permisos.");
        }

        let targetCategoryId = preDish.categoryId;
        const txUpdateData: Record<string, any> = { ...updateData };

        if (categoryId) {
          const category = await tx.category.findFirst({
            where: { id: categoryId, restaurantId: dish.restaurantId },
            select: { id: true },
          });
          if (category) {
            txUpdateData.categoryId = category.id;
            targetCategoryId = category.id;
          }
        }

        await lockCategoriesInOrderTx(tx, dish.restaurantId, [
          preDish.categoryId,
          targetCategoryId,
        ]);

        const lockedMap = await lockDishesInOrderTx(tx, dish.restaurantId, [dishId]);
        const lockedDish = lockedMap.get(dishId);
        if (!lockedDish) {
          throw new Error("Plato no encontrado o sin permisos.");
        }
        if (lockedDish.categoryId !== preDish.categoryId) {
          throw new Error(CONCURRENT_CATEGORY_CHANGE_ERR);
        }

        const effectiveIsVisible =
          isVisibleRaw === null ? lockedDish.isVisible : nextIsVisible;
        txUpdateData.isVisible = effectiveIsVisible;

        if (effectiveIsVisible) {
          await assertDailyMenuVisibleLimitTx(tx, {
            categoryId: targetCategoryId,
            restaurantId: dish.restaurantId,
            excludeDishIds: preDish.categoryId === targetCategoryId ? [dishId] : [],
            incomingVisibleCount: 1,
            additionalLockCategoryIds: [preDish.categoryId],
          });
        }

        return tx.dish.update({
          where: { id: dishId },
          data: txUpdateData,
          include: {
            category: {
              include: { restaurant: true },
            },
          },
        });
      })
    );
  } catch (err: any) {
    return { error: err?.message || "No se pudo actualizar el plato." };
  }

  revalidatePath(`/${updated.category.restaurant.slug}`);
  revalidatePath("/admin");
  return { success: true };
}

export async function deleteDishAction(dishId: string) {
  await refreshUserSession();
  const dish = await prisma.dish.findUnique({
    where: { id: dishId },
    select: { id: true, restaurantId: true },
  });
  if (!dish) return { error: "Plato no encontrado." };

  const auth = await verifyRestaurantOwnership(dish.restaurantId);
  if (!auth.authorized) return { error: auth.error };

  const deleted = await prisma.dish.delete({
    where: { id: dishId },
    include: {
      category: {
        include: { restaurant: true },
      },
    },
  });

  revalidatePath(`/${deleted.category.restaurant.slug}`);
  revalidatePath("/admin");
  return { success: true };
}

export async function toggleDishAvailabilityAction(dishId: string, isAvailable: boolean) {
  try {
    await refreshUserSession();
    const dish = await prisma.dish.findUnique({
      where: { id: dishId },
      select: { id: true, restaurantId: true },
    });
    if (!dish) return { error: "El plato no existe o ya fue eliminado." };

    const auth = await verifyRestaurantOwnership(dish.restaurantId);
    if (!auth.authorized) return { error: auth.error };

    const updated = await prisma.dish.update({
      where: { id: dishId },
      data: { isAvailable },
      include: {
        category: {
          include: { restaurant: true },
        },
      },
    });

    revalidatePath(`/${updated.category.restaurant.slug}`);
    revalidatePath("/admin");
    revalidatePath("/caja");
    return { success: true };
  } catch (error) {
    console.error("Error toggling dish availability:", error);
    return { error: "El plato no existe o ya fue eliminado." };
  }
}

export async function quickUpdateDishStockAction(dishId: string, newStock: number) {
  try {
    await refreshUserSession();
    const dish = await prisma.dish.findUnique({
      where: { id: dishId },
      include: {
        category: {
          include: { restaurant: true },
        },
      },
    });
    if (!dish) return { error: "El plato no existe o ya fue eliminado." };

    const auth = await verifyRestaurantOwnership(dish.restaurantId);
    if (!auth.authorized) return { error: auth.error };

    const parsedStock = Math.max(0, Math.floor(newStock));
    const isNowAvailable = parsedStock > 0;

    let updated: any;
    try {
      updated = await prisma.dish.update({
        where: { id: dishId },
        data: {
          stock: parsedStock,
          trackStock: true,
          isAvailable: isNowAvailable,
        },
        include: {
          category: {
            include: { restaurant: true },
          },
        },
      });
    } catch (err: any) {
      if (err?.name === "PrismaClientValidationError" || err?.message?.includes("Unknown argument")) {
        updated = await prisma.dish.update({
          where: { id: dishId },
          data: {
            stock: parsedStock,
            isAvailable: isNowAvailable,
          },
          include: {
            category: {
              include: { restaurant: true },
            },
          },
        });
        try {
          await prisma.$executeRawUnsafe(
            `UPDATE "Dish" SET "trackStock" = true WHERE "id" = $1`,
            dishId
          );
        } catch (rawErr) {
          console.warn("Could not execute fallback raw update for trackStock:", rawErr);
        }
      } else {
        throw err;
      }
    }

    revalidatePath(`/${updated.category.restaurant.slug}`);
    revalidatePath("/admin");
    revalidatePath("/caja");
    return { success: true, dish: updated };
  } catch (error) {
    console.error("Error actualizando stock rápido:", error);
    return { error: "No se pudo actualizar el stock del plato." };
  }
}

// Super Admin Actions
export async function superAdminLoginAction(prevState: unknown, formData: FormData) {
  try {
    const email = formData.get("email") as string;
    const password = formData.get("password") as string;
    const superAdminEmail = (process.env.SUPER_ADMIN_EMAIL || "").toLowerCase().trim();
    const superAdminPassword = process.env.SUPER_ADMIN_PASSWORD;

    if (!superAdminEmail || !superAdminPassword) {
      console.error("Error en Auth: Faltan variables de entorno SUPER_ADMIN_EMAIL o SUPER_ADMIN_PASSWORD en el servidor de producción.");
      return { error: "Configuración de SuperAdmin no disponible en el servidor." };
    }

    if (!email || !password) {
      return { error: "Por favor complete todos los campos." };
    }

    const cleanEmail = email.toLowerCase().trim();

    // Obtener IP del cliente y verificar rate limit estricto anti fuerza bruta
    let clientIp = "127.0.0.1";
    try {
      const headerList = await headers();
      clientIp = extractClientIp(headerList);
    } catch {}

    const entityKey = `superadmin:${cleanEmail}`;
    const rateCheck = verifyDoubleRateLimit(entityKey, clientIp, SUPERADMIN_LOGIN_LIMIT);
    if (!rateCheck.allowed) {
      return { error: rateCheck.error || "Acceso temporalmente bloqueado por demasiados intentos fallidos." };
    }

    const isPassValid = isExactSecretMatch(password, superAdminPassword);

    if (cleanEmail !== superAdminEmail || !isPassValid) {
      const failResult = recordDoubleFailedAttempt(entityKey, clientIp, SUPERADMIN_LOGIN_LIMIT);
      console.warn(`[Auth Warning] Intento de login SuperAdmin fallido para: ${cleanEmail}`);
      if (!failResult.allowed) {
        return { error: failResult.error || "Demasiados intentos fallidos. Acceso bloqueado temporalmente." };
      }
      const remainingMsg = failResult.remainingAttempts > 0 && failResult.remainingAttempts <= 3
        ? ` (${failResult.remainingAttempts} intento${failResult.remainingAttempts > 1 ? "s" : ""} restante${failResult.remainingAttempts > 1 ? "s" : ""})`
        : "";
      return { error: `Correo o contraseña incorrectos${remainingMsg}.` };
    }

    // Éxito: limpiar contadores de rate limit
    clearDoubleRateLimit(entityKey, clientIp);

    try {
      await setSuperAdminSession();
    } catch (saSessionErr) {
      console.error("Error en Auth (Sesión SuperAdmin JWT):", saSessionErr);
      return { error: "No se pudo crear la sesión de SuperAdmin." };
    }

    redirect("/super-admin");
  } catch (error: any) {
    if (error?.digest?.startsWith("NEXT_REDIRECT") || error?.message?.includes("NEXT_REDIRECT")) {
      throw error;
    }
    console.error("Error en Auth:", error);
    return { error: "Ocurrió un error inesperado al iniciar sesión como SuperAdmin." };
  }
}

export async function superAdminLogoutAction() {
  try {
    await clearSuperAdminSession();
    redirect("/");
  } catch (error: any) {
    if (error?.digest?.startsWith("NEXT_REDIRECT") || error?.message?.includes("NEXT_REDIRECT")) {
      throw error;
    }
    console.error("Error in superAdminLogoutAction:", error);
  }
}

export async function extendTrialAction(
  restaurantId: string, 
  days: number,
  options?: {
    setLeadStatusDemo?: boolean;
    note?: string;
  }
) {
  const isSuperAdmin = await getSuperAdminSession();
  if (!isSuperAdmin) {
    return { error: "No autorizado. Acción reservada para SuperAdmin." };
  }

  const numDays = Math.round(Number(days));
  if (isNaN(numDays) || numDays < 1 || numDays > 30) {
    return { error: "Solo se puede extender o renovar entre 1 y 30 días por operación." };
  }

  const restaurant = await prisma.restaurant.findUnique({
    where: { id: restaurantId }
  });

  if (!restaurant) return { error: "Restaurante no encontrado." };

  const currentEnd = restaurant.trialEndsAt ? new Date(restaurant.trialEndsAt) : new Date();
  const now = new Date();
  const baseDate = currentEnd > now ? new Date(currentEnd) : new Date(now);
  baseDate.setDate(baseDate.getDate() + numDays);

  const shouldSetDemo = options?.setLeadStatusDemo ?? true;
  const updateData: Record<string, any> = { 
    trialEndsAt: baseDate,
    isSuspended: false,
  };
  if (shouldSetDemo) {
    updateData.leadStatus = "EN_DEMO";
  }

  await prisma.restaurant.update({
    where: { id: restaurantId },
    data: updateData
  });

  // Limpiar automáticamente notificaciones obsoletas de suspensión o vencimiento pasado
  try {
    await prisma.inAppNotification.updateMany({
      where: {
        restaurantId,
        type: { in: ["SUSPENDED", "WARNING_EXPIRING"] },
        dismissedAt: null,
      },
      data: {
        dismissedAt: new Date(),
      },
    });
  } catch (notifErr) {
    console.warn("No se pudieron descartar notificaciones obsoletas de expiración:", notifErr);
  }

  try {
    const formattedDate = baseDate.toLocaleDateString("es-EC", {
      year: "numeric",
      month: "short",
      day: "numeric",
    });
    await prismaControl.crmNote.create({
      data: {
        restaurantId,
        author: "SuperAdmin",
        content: options?.note || `Demo extendida / renovada por +${numDays} días (vigente hasta: ${formattedDate}).`,
      }
    });
  } catch (crmErr) {
    console.warn("No se pudo registrar la nota CRM para la extensión de demo:", crmErr);
  }

  revalidatePath("/super-admin");
  revalidatePath(`/${restaurant.slug}`);
  return { 
    success: true, 
    newTrialEndsAt: baseDate.toISOString(),
    leadStatus: shouldSetDemo ? "EN_DEMO" : restaurant.leadStatus,
    daysAdded: numDays,
  };
}

export async function renewRestaurantDemoAction(restaurantId: string, days: number = 30) {
  const safeDays = Math.min(Math.max(1, Math.round(Number(days) || 30)), 30);
  return extendTrialAction(restaurantId, safeDays, {
    setLeadStatusDemo: true,
    note: `Renovación formal de categoría DEMO por +${safeDays} días renovables.`
  });
}

export async function deleteRestaurantAction(restaurantId: string) {
  const isSuperAdmin = await getSuperAdminSession();
  if (!isSuperAdmin) {
    return { error: "No autorizado. Acción reservada para SuperAdmin." };
  }

  const restaurant = await prisma.restaurant.findUnique({
    where: { id: restaurantId }
  });

  if (!restaurant) return { error: "Restaurante no encontrado." };

  const userId = restaurant.userId;

  await prisma.restaurant.delete({
    where: { id: restaurantId }
  });

  const remainingRestaurants = await prisma.restaurant.count({
    where: { userId }
  });

  if (remainingRestaurants === 0) {
    try {
      await prismaControl.user.delete({
        where: { id: userId }
      });
    } catch (e) {
      console.warn("Could not delete user after restaurant deletion", e);
    }
  }

  revalidatePath("/super-admin");
  return { success: true };
}

export async function superAdminCreateRestaurantAction(data: {
  userName: string;
  email: string;
  password?: string;
  restaurantName: string;
  whatsapp: string;
  province: string;
  canton: string;
  parroquia: string;
  sector?: string;
  plan?: "FREE" | "PRO" | "ELITE";
  existingUserId?: string;
  vertical?: "restaurante" | "retail" | "servicios" | "citas" | "reservas";
}) {
  try {
    const isSuperAdmin = await getSuperAdminSession();
    if (!isSuperAdmin) {
      return { error: "No autorizado. Acción reservada para SuperAdmin." };
    }

    const rawWhatsapp = typeof data.whatsapp === "string" ? data.whatsapp.trim() : "";
    if (rawWhatsapp.length > 0) {
      const digitsOnly = rawWhatsapp.replace(/\D/g, "");
      if (/[^0-9+\-\s()]/.test(rawWhatsapp) || digitsOnly.length < 7 || digitsOnly.length > 15) {
        return { error: "El número de WhatsApp debe contener entre 7 y 15 dígitos válidos (o dejarse vacío)." };
      }
    }

    const cleanEmail = data.email.toLowerCase().trim();
    let assignedUserId = data.existingUserId || "";

    if (!assignedUserId) {
      let existingUser: any = null;
      try {
        existingUser = await prismaControl.user.findUnique({
          where: { email: cleanEmail }
        });
      } catch (dbErr: any) {
        console.error("Database error in superAdminCreateRestaurantAction:", dbErr);
        return { error: `Error al verificar el correo de usuario (${dbErr?.message || "fallo de BD"}).` };
      }

      if (existingUser) {
        assignedUserId = existingUser.id;
      } else {
        const hashedPassword = bcrypt.hashSync(data.password || "123456", 10);
        const user = await prismaControl.user.create({
          data: {
            name: data.userName || "Propietario",
            email: cleanEmail,
            password: hashedPassword,
          }
        });
        assignedUserId = user.id;
      }
    }

    let baseSlug = sanitizeSlug(data.restaurantName);
    if (!baseSlug) baseSlug = "negocio";

    let cleanSlug = baseSlug;
    let isSlugTaken = true;
    let attempt = 0;

    while (isSlugTaken) {
      let existingRestaurant: any = null;
      try {
        existingRestaurant = await prismaTenant.restaurant.findUnique({
          where: { slug: cleanSlug }
        });
      } catch (e) {
        isSlugTaken = false;
        break;
      }
      if (!existingRestaurant) {
        isSlugTaken = false;
      } else {
        attempt++;
        cleanSlug = `${baseSlug}-${attempt}`;
      }
    }

    const localityParts = [data.province, data.canton, data.parroquia, data.sector].filter(Boolean);
    const locality = localityParts.length > 0 ? localityParts.join(", ") : null;

    const normalizedVertical = normalizeVerticalConfig(data.vertical || "restaurante");
    const businessType = normalizedVertical.businessType;
    const catalogMode = normalizedVertical.catalogMode;
    const enableTableOrdering = normalizedVertical.enableTableOrdering;

    const customLabels = JSON.stringify({
      vertical: normalizedVertical.customVertical,
      businessSubType: normalizedVertical.businessSubType,
    });

    const defaultTrial = new Date();
    defaultTrial.setDate(defaultTrial.getDate() + 30);
    const trialEndsAt = (data as any).trialEndsAt ? new Date((data as any).trialEndsAt) : defaultTrial;

    const slugCheck = await checkNegocioSlugAvailable(cleanSlug);
    if (!slugCheck.available) {
      return { error: slugCheck.error || "El identificador (slug) ya está en uso en negocios." };
    }

    const createdRestaurant = await prismaTenant.restaurant.create({
      data: {
        userId: assignedUserId,
        name: data.restaurantName,
        slug: cleanSlug,
        whatsapp: rawWhatsapp,
        locality,
        province: data.province || null,
        city: data.canton || null,
        parish: data.parroquia || null,
        sector: data.sector || null,
        plan: data.plan || "FREE",
        leadStatus: (data as any).leadStatus || "EN_DEMO",
        trialEndsAt,
        businessType,
        catalogMode,
        enableTableOrdering,
        customLabels,
      }
    });

    const syncRes = await syncRestaurantToNegocio(
      {
        id: createdRestaurant.id,
        name: createdRestaurant.name,
        slug: createdRestaurant.slug,
        tablesConfig: createdRestaurant.tablesConfig,
      },
      { mode: "create" }
    );
    if (!syncRes.ok) {
      await prismaTenant.restaurant.delete({ where: { id: createdRestaurant.id } }).catch(() => {});
      return { error: syncRes.error || "No se pudo vincular el negocio en cocina." };
    }

    revalidatePath("/super-admin");
    return { success: true };
  } catch (error: any) {
    console.error("Error creating restaurant as super admin:", error);
    return { error: error?.message || "No se pudo crear el negocio. Revisa la conexión con la base de datos." };
  }
}

export async function superAdminUpdateRestaurantAction(
  restaurantId: string,
  data: {
    userName: string;
    email: string;
    restaurantName: string;
    slug: string;
    whatsapp: string;
    locality?: string;
    address?: string;
    slogan?: string;
    description?: string;
    schedule?: string;
    specialty?: string;
    plan: "FREE" | "PRO" | "ELITE";
    bankName?: string;
    bankAccountType?: string;
    bankAccountNumber?: string;
    bankAccountName?: string;
    bankAccountDocument?: string;
    bankAccountEmail?: string;
    instagram?: string;
    facebook?: string;
    tiktok?: string;
    ubicameUrl?: string;
    reservationUrl?: string;
    vertical?: "restaurante" | "retail" | "servicios" | "citas" | "reservas";
  }
) {
  const isSuperAdmin = await getSuperAdminSession();
  if (!isSuperAdmin) {
    return { error: "No autorizado. Acción reservada para SuperAdmin." };
  }

  const restaurant = await prismaTenant.restaurant.findUnique({
    where: { id: restaurantId }
  });

  if (!restaurant) {
    return { error: "Restaurante no encontrado." };
  }

  const ownerUser = await prismaControl.user.findUnique({
    where: { id: restaurant.userId }
  });

  const cleanEmail = data.email.toLowerCase().trim();
  const cleanSlug = sanitizeSlug(data.slug);
  const rawWhatsapp = typeof data.whatsapp === "string" ? data.whatsapp.trim() : "";

  if (!cleanSlug) {
    return { error: "El identificador (slug) no puede quedar vacío." };
  }

  if (rawWhatsapp.length > 0) {
    const digitsOnly = rawWhatsapp.replace(/\D/g, "");
    if (/[^0-9+\-\s()]/.test(rawWhatsapp) || digitsOnly.length < 7 || digitsOnly.length > 15) {
      return { error: "El número de WhatsApp debe contener entre 7 y 15 dígitos válidos (o dejarse vacío)." };
    }
  }

  if (cleanSlug !== restaurant.slug) {
    const existingSlug = await prismaTenant.restaurant.findUnique({
      where: { slug: cleanSlug }
    });
    if (existingSlug && existingSlug.id !== restaurantId) {
      return { error: "El identificador (slug) ya está en uso por otro restaurante." };
    }
    const slugCheck = await checkNegocioSlugAvailable(cleanSlug, restaurantId);
    if (!slugCheck.available) {
      return { error: slugCheck.error || "El identificador (slug) ya está en uso en negocios." };
    }
  }

  let finalUserId = restaurant.userId;

  if (cleanEmail && (!ownerUser || cleanEmail !== ownerUser.email)) {
    const targetUser = await prismaControl.user.findUnique({
      where: { email: cleanEmail }
    });
    if (targetUser) {
      finalUserId = targetUser.id;
    } else if (ownerUser) {
      await prismaControl.user.update({
        where: { id: ownerUser.id },
        data: {
          name: data.userName,
          email: cleanEmail,
        }
      });
    } else {
      const newUser = await prismaControl.user.create({
        data: {
          name: data.userName || "Propietario",
          email: cleanEmail,
          password: bcrypt.hashSync("123456", 10),
        }
      });
      finalUserId = newUser.id;
    }
  } else if (ownerUser && data.userName) {
    await prismaControl.user.update({
      where: { id: ownerUser.id },
      data: { name: data.userName }
    });
  }

  const futureTrial = new Date();
  futureTrial.setFullYear(futureTrial.getFullYear() + 1);

  let businessTypeUpdate: any = undefined;
  let catalogModeUpdate: any = undefined;
  let enableTableOrderingUpdate: boolean | undefined = undefined;
  let customLabelsUpdate: any = undefined;

  if (data.vertical) {
    const normalizedVertical = normalizeVerticalConfig(data.vertical);
    businessTypeUpdate = normalizedVertical.businessType;
    catalogModeUpdate = normalizedVertical.catalogMode;
    enableTableOrderingUpdate = normalizedVertical.enableTableOrdering;

    let existingCustom: any = {};
    if (restaurant.customLabels) {
      try {
        existingCustom = typeof restaurant.customLabels === "string" ? JSON.parse(restaurant.customLabels) : restaurant.customLabels;
      } catch {}
    }
    existingCustom.vertical = normalizedVertical.customVertical;
    existingCustom.businessSubType = normalizedVertical.businessSubType;
    customLabelsUpdate = JSON.stringify(existingCustom);
  }

  await ensureDbTables();
  let updatedRestaurant;
  try {
    updatedRestaurant = await prismaTenant.$transaction(async (tx) => {
      const updated = await tx.restaurant.update({
        where: { id: restaurantId },
        data: {
      userId: finalUserId,
      name: data.restaurantName,
      slug: cleanSlug,
      whatsapp: rawWhatsapp,
      locality: data.locality || null,
      address: data.address || null,
      slogan: data.slogan || null,
      description: data.description || null,
      schedule: data.schedule || null,
      specialty: data.specialty || null,
      plan: data.plan,
      ...(data.plan === "PRO" || data.plan === "ELITE" ? { trialEndsAt: futureTrial } : {}),
      ...(businessTypeUpdate ? { businessType: businessTypeUpdate } : {}),
      ...(catalogModeUpdate ? { catalogMode: catalogModeUpdate } : {}),
      ...(typeof enableTableOrderingUpdate === "boolean" ? { enableTableOrdering: enableTableOrderingUpdate } : {}),
      ...(customLabelsUpdate ? { customLabels: customLabelsUpdate } : {}),
      bankName: data.bankName || null,
      bankAccountType: data.bankAccountType || null,
      bankAccountNumber: data.bankAccountNumber || null,
      bankAccountName: data.bankAccountName || null,
      bankAccountDocument: data.bankAccountDocument || null,
      bankAccountEmail: data.bankAccountEmail || null,
      instagram: data.instagram || null,
      facebook: data.facebook || null,
      tiktok: data.tiktok || null,
      ubicameUrl: data.ubicameUrl?.trim() || "https://ubicame.info",
      reservationUrl: data.reservationUrl?.trim() || "https://reservaciones.ubicame.cc",
        }
      });

      const syncRes = await syncRestaurantToNegocio(
        {
          id: updated.id,
          name: updated.name,
          slug: updated.slug,
          tablesConfig: updated.tablesConfig,
        },
        { mode: "sync", tx }
      );
      if (!syncRes.ok) {
        throw new Error(syncRes.error || "No se pudo sincronizar la identidad del negocio.");
      }

      return updated;
    });
  } catch (err: any) {
    return { error: err?.message || "No se pudo sincronizar la identidad del negocio." };
  }

  if (cleanSlug !== restaurant.slug) {
    await recordSlugChange(restaurant.id, restaurant.slug, updatedRestaurant.slug);
  }

  revalidatePath("/super-admin");
  revalidatePath(`/${updatedRestaurant.slug}`);
  revalidatePath("/admin");
  return { success: true };
}

export async function reassignRestaurantOwnerAction(restaurantId: string, ownerEmailOrUserId: string) {
  const isSuperAdmin = await getSuperAdminSession();
  if (!isSuperAdmin) return { error: "No autorizado. Acción reservada para SuperAdmin." };

  if (!ownerEmailOrUserId || !ownerEmailOrUserId.trim()) {
    return { error: "Por favor proporciona un correo o ID de usuario válido." };
  }

  const cleanTarget = ownerEmailOrUserId.trim();

  let targetUser = await prismaControl.user.findFirst({
    where: {
      OR: [
        { id: cleanTarget },
        { email: cleanTarget.toLowerCase() }
      ]
    }
  });

  if (!targetUser) {
    if (cleanTarget.includes("@")) {
      // Auto-crear usuario para el cliente si aún no está registrado
      const temporaryPassword = bcrypt.hashSync("123456", 10);
      targetUser = await prismaControl.user.create({
        data: {
          name: cleanTarget.split("@")[0] || "Cliente",
          email: cleanTarget.toLowerCase(),
          password: temporaryPassword,
        }
      });
    } else {
      return { error: `No se encontró ningún usuario registrado con el correo o ID "${cleanTarget}".` };
    }
  }

  const updatedRestaurant = await prismaTenant.restaurant.update({
    where: { id: restaurantId },
    data: { userId: targetUser.id }
  });

  revalidatePath("/super-admin");
  revalidatePath(`/${updatedRestaurant.slug}`);
  revalidatePath("/admin");

  return {
    success: true,
    message: `Negocio "${updatedRestaurant.name}" adjudicado con éxito al usuario ${targetUser.email} (${targetUser.name}).`
  };
}

export async function impersonateUserAction(userId: string, restaurantId?: string) {
  const isSuperAdmin = await getSuperAdminSession();
  if (!isSuperAdmin) {
    return { error: "No autorizado. Acción reservada para SuperAdmin." };
  }

  let user = null;
  let targetRestaurant = null;

  if (restaurantId) {
    targetRestaurant = await prismaTenant.restaurant.findUnique({
      where: { id: restaurantId },
      select: { id: true, userId: true, name: true }
    });
    if (targetRestaurant?.userId) {
      user = await prismaControl.user.findUnique({
        where: { id: targetRestaurant.userId }
      });
    }
  }

  if (!user && userId) {
    user = await prismaControl.user.findUnique({
      where: { id: userId }
    });
  }

  if (!user) return { error: "Usuario no encontrado para asistir este restaurante." };

  const finalRestId = restaurantId || targetRestaurant?.id;
  await setUserSession(user.id, user.email, finalRestId);
  redirect("/admin");
}

export async function switchActiveRestaurantAction(restaurantId: string) {
  const session = await getUserSession();
  if (!session) {
    return { error: "Sesión no válida o expirada." };
  }

  const isSuperAdmin = await getSuperAdminSession();
  let restaurant = null;

  if (isSuperAdmin) {
    restaurant = await prismaTenant.restaurant.findUnique({
      where: { id: restaurantId },
      select: { id: true, userId: true, name: true, slug: true }
    });
  } else {
    restaurant = await prismaTenant.restaurant.findFirst({
      where: { id: restaurantId, userId: session.userId },
      select: { id: true, userId: true, name: true, slug: true }
    });
  }

  if (!restaurant) {
    return { error: "Negocio no encontrado o no tienes permisos sobre él." };
  }

  const cookieStore = await cookies();
  cookieStore.set("active_restaurant_id", restaurant.id, {
    httpOnly: true,
    secure: process.env.NODE_ENV === "production",
    sameSite: "lax",
    maxAge: 60 * 60 * 24 * 7,
    path: "/",
  });

  const targetUserId = (isSuperAdmin && restaurant.userId) ? restaurant.userId : session.userId;
  let targetEmail = session.email;
  if (isSuperAdmin && restaurant.userId && restaurant.userId !== session.userId) {
    const ownerUser = await prismaControl.user.findUnique({
      where: { id: restaurant.userId },
      select: { email: true }
    });
    if (ownerUser?.email) {
      targetEmail = ownerUser.email;
    }
  }

  await setUserSession(targetUserId, targetEmail, restaurant.id);
  revalidatePath("/admin");
  revalidatePath("/cocina");
  revalidatePath("/mesas");
  return { success: true, restaurantName: restaurant.name, slug: restaurant.slug };
}

export async function changeUserPlanAction(restaurantId: string, plan: "FREE" | "PRO" | "ELITE") {
  const isSuperAdmin = await getSuperAdminSession();
  if (!isSuperAdmin) {
    return { error: "No autorizado. Acción reservada para SuperAdmin." };
  }

  const restaurant = await prismaTenant.restaurant.update({
    where: { id: restaurantId },
    data: { plan }
  });

  revalidatePath("/super-admin");
  revalidatePath(`/${restaurant.slug}`);
  return { success: true };
}

export async function toggleWhatsAppBotAction(restaurantId: string, enabled: boolean) {
  const isSuperAdmin = await getSuperAdminSession();
  if (!isSuperAdmin) {
    return { error: "No autorizado. Acción reservada para SuperAdmin." };
  }

  const restaurant = await prismaTenant.restaurant.update({
    where: { id: restaurantId },
    data: { whatsappBotEnabled: enabled }
  });

  revalidatePath("/super-admin");
  revalidatePath(`/${restaurant.slug}`);
  return { success: true, enabled: restaurant.whatsappBotEnabled };
}

export async function getWhatsAppInstanceStatusAction(_restaurantId: string) {
  return { success: true, state: "close" as const };
}

export async function getWhatsAppQRCodeAction(_restaurantId: string) {
  return { error: "WhatsApp Evolution integration disabled." };
}

export async function disconnectWhatsAppInstanceAction(_restaurantId: string) {
  return { success: true };
}




export async function createManualSubscriptionPaymentAction(input: {
  restaurantId: string;
  amount: number;
  method: "transferencia" | "deuna" | "cortesia";
  reference?: string;
  receiptUrl?: string;
  notes?: string;
  plan?: "PRO" | "ELITE";
}) {
  const isSuperAdmin = await getSuperAdminSession();
  if (!isSuperAdmin) {
    const auth = await verifyRestaurantOwnership(input.restaurantId);
    if (!auth.authorized) return { error: auth.error };
  }
  const isCortesia = input.method === "cortesia";
  if (
    !input.restaurantId ||
    !Number.isFinite(input.amount) ||
    (isCortesia ? input.amount < 0 : input.amount <= 0)
  ) {
    return { error: "Restaurante e importe válido son obligatorios." };
  }
  const restaurant = await prismaTenant.restaurant.findUnique({ where: { id: input.restaurantId }, select: { id: true, name: true } });
  if (!restaurant) return { error: "Restaurante no encontrado." };

  const payment = await prismaTenant.manualSubscriptionPayment.create({
    data: {
      restaurantId: input.restaurantId,
      amount: Math.round(input.amount * 100) / 100,
      method: input.method,
      reference: input.reference?.trim() || null,
      receiptUrl: input.receiptUrl?.trim() || null,
      notes: input.notes?.trim() || null,
      plan: input.plan === "ELITE" ? "ELITE" : "PRO",
    },
  });
  revalidatePath("/super-admin");
  notificarSuperAdmin({
    mensaje: `💳 Nuevo comprobante de pago registrado ($${input.amount ? input.amount.toFixed(2) : "15.00"} USD). Requiere verificación.`,
    cliente: restaurant.name || "Cliente Registrado",
  });

  return { success: true, paymentId: payment.id };
}

export async function approveManualSubscriptionPaymentAction(paymentId: string) {
  const isSuperAdmin = await getSuperAdminSession();
  if (!isSuperAdmin) return { error: "No autorizado." };
  if (!paymentId) return { error: "Pago inválido." };

  const approvedBy = "superadmin";
  const result = await prismaTenant.$transaction(async (tx) => {
    const payment = await tx.manualSubscriptionPayment.findUnique({ where: { id: paymentId } });
    if (!payment) throw new Error("Pago no encontrado.");
    if (payment.status !== "PENDING") throw new Error("Este pago ya fue procesado.");
    const restaurant = await tx.restaurant.findUnique({ where: { id: payment.restaurantId }, select: { id: true, slug: true, trialEndsAt: true } });
    if (!restaurant) throw new Error("Restaurante no encontrado.");
    const baseDate = restaurant.trialEndsAt && restaurant.trialEndsAt > new Date() ? restaurant.trialEndsAt : new Date();
    const expiresAt = new Date(baseDate);
    expiresAt.setDate(expiresAt.getDate() + 30);
    const targetPlan = payment.plan === "ELITE" ? "ELITE" : "PRO";
    await tx.manualSubscriptionPayment.update({
      where: { id: payment.id },
      data: { status: "APPROVED", approvedBy, approvedAt: new Date(), startsAt: baseDate, expiresAt },
    });
    await tx.restaurant.update({ where: { id: restaurant.id }, data: { plan: targetPlan, trialEndsAt: expiresAt } });
    return { slug: restaurant.slug, expiresAt };
  });
  revalidatePath("/super-admin");
  revalidatePath(`/admin`);
  revalidatePath(`/${result.slug}`);
  return { success: true, expiresAt: result.expiresAt.toISOString() };
}

export async function rejectManualSubscriptionPaymentAction(paymentId: string, notes?: string) {
  const isSuperAdmin = await getSuperAdminSession();
  if (!isSuperAdmin) return { error: "No autorizado." };
  const payment = await prismaTenant.manualSubscriptionPayment.findUnique({ where: { id: paymentId }, select: { status: true } });
  if (!payment) return { error: "Pago no encontrado." };
  if (payment.status !== "PENDING") return { error: "Este pago ya fue procesado." };
  await prismaTenant.manualSubscriptionPayment.update({ where: { id: paymentId }, data: { status: "REJECTED", notes: notes?.trim() || null } });
  revalidatePath("/super-admin");
  return { success: true };
}

export async function revertManualSubscriptionPaymentAction(paymentId: string, reason?: string) {
  const isSuperAdmin = await getSuperAdminSession();
  if (!isSuperAdmin) return { error: "No autorizado." };
  if (!paymentId) return { error: "Pago inválido." };

  try {
    const result = await prismaTenant.$transaction(async (tx) => {
      const payment = await tx.manualSubscriptionPayment.findUnique({ where: { id: paymentId } });
      if (!payment) throw new Error("Pago no encontrado.");
      if (payment.status !== "APPROVED") {
        throw new Error("Solo se pueden revertir pagos en estado APROBADO.");
      }

      const restaurant = await tx.restaurant.findUnique({
        where: { id: payment.restaurantId },
        select: { id: true, slug: true },
      });
      if (!restaurant) throw new Error("Restaurante no encontrado.");

      const remainingApproved = await tx.manualSubscriptionPayment.findMany({
        where: {
          restaurantId: payment.restaurantId,
          status: "APPROVED",
          id: { not: payment.id },
        },
        orderBy: [{ approvedAt: "desc" }, { createdAt: "desc" }],
        select: { plan: true, expiresAt: true },
      });

      const restored = computeRestoredSubscriptionState(
        { startsAt: payment.startsAt, approvedAt: payment.approvedAt },
        remainingApproved
      );

      const revertTag = reason?.trim()
        ? `[Revertido] ${reason.trim()}`
        : "[Revertido por superadmin]";
      const nextNotes = payment.notes?.trim()
        ? `${payment.notes.trim()} · ${revertTag}`
        : revertTag;

      await tx.manualSubscriptionPayment.update({
        where: { id: payment.id },
        data: {
          status: "REJECTED",
          notes: nextNotes,
        },
      });

      await tx.restaurant.update({
        where: { id: restaurant.id },
        data: {
          plan: restored.plan,
          trialEndsAt: restored.trialEndsAt,
        },
      });

      return {
        slug: restaurant.slug,
        restoredPlan: restored.plan,
        restoredTrialEndsAt: restored.trialEndsAt ? restored.trialEndsAt.toISOString() : null,
        notes: nextNotes,
      };
    });

    revalidatePath("/super-admin");
    revalidatePath("/admin");
    revalidatePath(`/${result.slug}`);
    return {
      success: true,
      restoredPlan: result.restoredPlan,
      restoredTrialEndsAt: result.restoredTrialEndsAt,
      notes: result.notes,
    };
  } catch (err: unknown) {
    return { error: err instanceof Error ? err.message : "Error al revertir el pago." };
  }
}

export async function updateManualSubscriptionPaymentMethodAction(
  paymentId: string,
  method: SubscriptionPaymentMethod
) {
  const isSuperAdmin = await getSuperAdminSession();
  if (!isSuperAdmin) return { error: "No autorizado." };
  if (!paymentId || !isValidSubscriptionPaymentMethod(method)) {
    return { error: "Método de pago inválido." };
  }

  const payment = await prismaTenant.manualSubscriptionPayment.findUnique({
    where: { id: paymentId },
    select: { id: true, status: true },
  });
  if (!payment) return { error: "Pago no encontrado." };
  if (payment.status !== "APPROVED") {
    return { error: "Solo se puede editar el método en pagos aprobados." };
  }

  await prismaTenant.manualSubscriptionPayment.update({
    where: { id: paymentId },
    data: { method },
  });

  revalidatePath("/super-admin");
  return { success: true, method };
}

export async function subscribeToPremiumAction(
  restaurantId: string,
  paymentData?: {
    cardHolderName?: string;
    cardNumberLast4?: string;
    cardDocId?: string;
  }
) {
  void restaurantId;
  void paymentData;
  return {
    error: "El pago con tarjeta está deshabilitado mientras se integra dLocal. Usa transferencia o Deuna y solicita la verificación manual.",
    message: undefined,
    plan: "FREE" as const,
    trialEndsAt: null,
  };
}

export async function resetUserPasswordAction(userId: string, newPassword: string) {
  const isSuperAdmin = await getSuperAdminSession();
  if (!isSuperAdmin) {
    return { error: "No autorizado. Acción reservada para SuperAdmin." };
  }

  if (!newPassword || newPassword.length < 6) {
    return { error: "La contraseña debe tener al menos 6 caracteres." };
  }

  const hashedPassword = bcrypt.hashSync(newPassword, 10);
  await prismaControl.user.update({
    where: { id: userId },
    data: { password: hashedPassword }
  });

  return { success: true };
}

export async function updateSystemSettingAction(key: string, value: string) {
  const isSuperAdmin = await getSuperAdminSession();
  if (!isSuperAdmin) {
    return { error: "No autorizado. Acción reservada para SuperAdmin." };
  }

  if (key === "subscription_payment_qr_url" && value.trim()) {
    try {
      const parsed = new URL(value.trim());
      if (parsed.protocol !== "https:") {
        return { error: "La URL del QR de suscripciones debe usar HTTPS." };
      }
    } catch {
      return { error: "La URL del QR de suscripciones no es válida." };
    }
  }

  await prismaControl.systemSetting.upsert({
    where: { key },
    update: { value },
    create: { key, value }
  });
  revalidatePath("/");
  revalidatePath("/super-admin");
  return { success: true };
}

export async function createOrderAction(data: {
  orderId?: string;
  clientSecret?: string;
  restaurantId: string;
  tableName: string;
  customerName?: string;
  customerPhone?: string;
  customerAddress?: string;
  subtotal?: number;
  iva?: number;
  serviceCharge?: number;
  tip?: number;
  deliveryCost?: number;
  deliveryKmRateId?: string;
  seasonRateName?: string;
  seasonRateAmount?: number;
  couponCode?: string;
  discountAmount?: number;
  total?: number;
  paymentMethod: string;
  paymentDetails?: string;
  isRound?: boolean;
  tableSessionToken?: string;
  parentOrderId?: string;
  roundAttemptId?: string;
  items: { 
    dishId: string; 
    dishName?: string; 
    price?: number; 
    quantity: number;
    modifierOptionIds?: string[];
    modifiers?: Array<{
      groupId?: string;
      groupName?: string;
      optionId?: string;
      optionName: string;
      extraPrice?: number;
    }>;
    notes?: string;
  }[];
}) {
  let finalTotal = 0;
  let verifiedOrderItems: Array<{ dishId: string; dishName: string; price: number; quantity: number; notes?: string | null; unitsDeducted: number }> = [];

  const areOrderItemsCanonicallyIdentical = (
    reqItems: Array<{ dishName: string; price: number; quantity: number; notes?: string | null }>,
    existItems: Array<{ dishName: string; price: number; quantity: number; notes?: string | null }>
  ): boolean => {
    if (!reqItems || !existItems) return false;
    if (reqItems.length !== existItems.length) return false;
    const sortKey = (it: { dishName: string; price: number; notes?: string | null }) =>
      `${(it.dishName || "").trim()}__${Number(it.price || 0).toFixed(2)}__${(it.notes || "").trim()}`;

    const sortedReq = [...reqItems].sort((a, b) => sortKey(a).localeCompare(sortKey(b)));
    const sortedExist = [...existItems].sort((a, b) => sortKey(a).localeCompare(sortKey(b)));

    for (let i = 0; i < sortedReq.length; i++) {
      const r = sortedReq[i];
      const e = sortedExist[i];
      if (r.dishName.trim() !== e.dishName.trim()) return false;
      if (Math.abs(Number(r.price) - Number(e.price)) > 0.01) return false;
      if (r.quantity !== e.quantity) return false;
      if ((r.notes || "").trim() !== ((e as any).notes || "").trim()) return false;
    }
    return true;
  };

  try {
    if (!data.restaurantId || typeof data.restaurantId !== "string") {
      return { error: "ID de restaurante inválido.", errorCode: "INVALID_INPUT" };
    }

    if (!data.items || !Array.isArray(data.items) || data.items.length === 0) {
      return { error: "El pedido debe contener al menos un producto.", errorCode: "INVALID_INPUT" };
    }

    const rawMethod = (data.paymentMethod || "").trim().toLowerCase();
    const validMethods = ["cash", "efectivo", "qr", "deuna", "payphone", "transferencia", "transfer", "tarjeta", "card"];
    if (!rawMethod || !validMethods.includes(rawMethod)) {
      return { error: "Método de pago no válido.", errorCode: "INVALID_INPUT" };
    }

    const computedClaimHash = data.clientSecret
      ? createHash("sha256").update(data.clientSecret).digest("hex")
      : null;

    const rawTableName = (data.tableName || "Mesa Sin Número").trim();
    const isTableOrder = !rawTableName.toLowerCase().includes("domicilio") && !rawTableName.toLowerCase().includes("llevar");

    // =========================================================================
    // CASO 1: RONDA EXTRA / AÑADIDO AUTORIZADO A COMANDA EXISTENTE
    // =========================================================================
    if (data.isRound || data.parentOrderId) {
      if (!isTableOrder) {
        return {
          error: "Las rondas adicionales solo están permitidas para consumo en mesa.",
          errorCode: "INVALID_INPUT",
        };
      }

      let tokenCandidate = data.tableSessionToken;
      if (!tokenCandidate) {
        try {
          const cookieStore = await cookies();
          tokenCandidate = cookieStore.get("table_session")?.value;
        } catch {}
      }

      const decoded = tokenCandidate ? verifyTableSessionToken(tokenCandidate) : null;
      if (!decoded) {
        return {
          error: "No autorizado para añadir rondas a esta comanda. Se requiere sesión activa de la mesa.",
          errorCode: "UNAUTHORIZED_ROUND",
        };
      }

      const cleanMesaStr = (m: string) => String(m || "").replace(/^(mesa\s*#?|#)/i, "").trim().toLowerCase();
      if (
        decoded.negocioId !== data.restaurantId ||
        cleanMesaStr(decoded.mesa) !== cleanMesaStr(rawTableName)
      ) {
        return {
          error: "La sesión de mesa no corresponde a este restaurante o mesa.",
          errorCode: "UNAUTHORIZED_ROUND",
        };
      }

      const targetOrderId = decoded.orderId;
      if (!targetOrderId || (data.parentOrderId && data.parentOrderId !== targetOrderId)) {
        return {
          error: "La ronda no coincide con la comanda activa de su sesión.",
          errorCode: "UNAUTHORIZED_ROUND",
        };
      }

      const existingComanda = await prisma.order.findUnique({
        where: { id: targetOrderId },
        include: { items: true },
      });

      if (!existingComanda || existingComanda.restaurantId !== data.restaurantId) {
        return {
          error: "Comanda no encontrada o no pertenece a este restaurante.",
          errorCode: "UNAUTHORIZED_ROUND",
        };
      }

      if (existingComanda.status === "COMPLETED" || existingComanda.status === "CANCELLED") {
        return {
          error: "La comanda de esta mesa ya ha sido cerrada o pagada.",
          errorCode: "ORDER_CLOSED",
        };
      }

      // Idempotencia de la ronda: Si el intento ya fue procesado, devolver la orden sin duplicar
      let roundMeta: { details?: string; roundAttempts?: string[] } = {};
      try {
        if (existingComanda.paymentDetails && existingComanda.paymentDetails.startsWith("{")) {
          roundMeta = JSON.parse(existingComanda.paymentDetails);
        }
      } catch {}

      const existingAttempts = Array.isArray(roundMeta.roundAttempts) ? roundMeta.roundAttempts : [];
      const roundKey = String(data.roundAttemptId || (data.orderId !== targetOrderId ? data.orderId : "") || data.clientSecret || "").trim();

      if (roundKey && existingAttempts.includes(roundKey)) {
        const dispatchToken = signKdsDispatchToken({
          orderId: existingComanda.id,
          restaurantId: existingComanda.restaurantId,
          total: existingComanda.total,
          orderNumber: existingComanda.orderNumber || 1,
          purpose: "kds_dispatch",
        });
        return {
          success: true,
          orderId: existingComanda.id,
          orderNumber: existingComanda.orderNumber || 1,
          dispatchToken,
          isRetry: true,
          isRound: true,
          tableSessionToken: tokenCandidate,
          subtotal: existingComanda.subtotal,
          iva: existingComanda.iva,
          serviceCharge: existingComanda.serviceCharge,
          deliveryCost: existingComanda.deliveryCost,
          tip: existingComanda.tip,
          total: existingComanda.total,
        };
      }

      // Validar platos de la ronda
      const restaurant = await prisma.restaurant.findUnique({
        where: { id: data.restaurantId },
      });

      if (!restaurant) {
        return { error: "Restaurante no encontrado.", errorCode: "INVALID_INPUT" };
      }

      const dishIds = Array.from(new Set(data.items.map((i) => i.dishId).filter(Boolean))).sort();
      if (dishIds.length === 0) {
        return { error: "Los productos del pedido deben incluir un ID de plato válido.", errorCode: "INVALID_INPUT" };
      }

      const dbDishes = await prisma.dish.findMany({
        where: { id: { in: dishIds } },
        include: { modifierGroups: { include: { options: true } } },
      });
      const dishMap = new Map(dbDishes.map((d) => [d.id, d]));

      let roundSubtotal = 0;
      const verifiedRoundItems: Array<{ dishId: string; dishName: string; price: number; quantity: number; notes?: string | null; unitsDeducted: number }> = [];

      for (const item of data.items) {
        if (
          typeof item.quantity !== "number" ||
          !Number.isInteger(item.quantity) ||
          item.quantity <= 0 ||
          item.quantity > 50 ||
          !Number.isFinite(item.quantity)
        ) {
          return { error: "Cantidad inválida. Cada producto debe tener una cantidad entera entre 1 y 50." };
        }

        const dbDish = dishMap.get(item.dishId);
        if (!dbDish) {
          return { error: "Uno o más productos del pedido no existen.", errorCode: "INVALID_INPUT" };
        }

        if (dbDish.restaurantId !== data.restaurantId) {
          return { error: `El producto "${dbDish.name}" no pertenece a este restaurante.`, errorCode: "INVALID_INPUT" };
        }

        // Availability & Visibility check
        if (!dbDish.isVisible) {
          return { error: `El producto "${dbDish.name}" está oculto y no está disponible para ordenar.`, errorCode: "INVALID_INPUT" };
        }
        if (!dbDish.isAvailable) {
          return { error: `El producto "${dbDish.name}" no está disponible actualmente.`, errorCode: "INVALID_INPUT" };
        }

        // Stock check estricto: solo aplica si el producto tiene control de inventario activo (trackStock === true)
        if (dbDish.trackStock === true) {
          if (dbDish.stock === null || dbDish.stock === undefined || typeof dbDish.stock !== "number") {
            return {
              error: `No se puede procesar el pedido: El producto "${dbDish.name}" no tiene el stock configurado en el sistema.`,
              errorCode: "INVALID_INPUT",
            };
          }
          const availableStock = dbDish.stock;
          if (availableStock <= 0 || !dbDish.isAvailable) {
            return { error: `El producto "${dbDish.name}" se encuentra agotado.`, errorCode: "INVALID_INPUT" };
          }
          if (item.quantity > availableStock) {
            return {
              error: `Solo quedan ${availableStock} unidad(es) de "${dbDish.name}". Por favor ajusta la cantidad en tu orden.`,
              errorCode: "INVALID_INPUT",
            };
          }
        }

        const optionIds = Array.isArray(item.modifierOptionIds)
          ? item.modifierOptionIds
          : Array.isArray(item.modifiers)
          ? item.modifiers.map((m) => m.optionId).filter((id): id is string => typeof id === "string" && id.trim().length > 0)
          : [];

        let serverPrice = Number(dbDish.price) || 0;
        let dbSuffix = "";
        try {
          const pricing = await computeServerItemPrice({
            dbDish: {
              id: dbDish.id,
              name: dbDish.name,
              price: dbDish.price,
              variants: dbDish.variants,
              modifierGroups: (dbDish.modifierGroups || []).map((g) => ({
                id: g.id,
                name: g.name,
                minSelect: g.minSelect,
                maxSelect: g.maxSelect,
                options: (g.options || []).map((o) => ({
                  id: o.id,
                  name: o.name,
                  extraPrice: Number(o.extraPrice) || 0,
                })),
              })),
            },
            modifierOptionIds: optionIds,
          });
          serverPrice = pricing.unitPrice;
          dbSuffix = pricing.detailsSuffix;
        } catch (pricingErr: any) {
          return {
            error: pricingErr?.message || "Modificadores inválidos en el producto.",
            errorCode: "INVALID_INPUT",
          };
        }

        const { modifierDetails } = buildItemModifierDetails(item.modifiers, item.notes);
        const notesList = dbSuffix ? [dbSuffix] : modifierDetails;

        roundSubtotal += serverPrice * item.quantity;
        const fullDishName = notesList.length > 0
          ? `${dbDish.name} [${notesList.join(" · ")}]`
          : dbDish.name;

        const unitsDeducted = (dbDish.trackStock && typeof dbDish.stock === "number") ? item.quantity : 0;

        verifiedRoundItems.push({
          dishId: item.dishId,
          dishName: fullDishName,
          price: serverPrice,
          quantity: item.quantity,
          notes: notesList.length > 0 ? notesList.join(" · ") : null,
          unitsDeducted,
        });
      }

      const roundNum = (val: number) => Math.round((val + Number.EPSILON) * 100) / 100;
      const addedSubtotal = roundNum(roundSubtotal);

      const txOutcome = await prisma.$transaction(async (tx) => {
        // 1. Orden global canónico de bloqueos: pedidos FOR UPDATE (si existe) -> "Order" FOR UPDATE -> "Dish" FOR UPDATE.
        // Previene ciclos/deadlocks con POST /api/pedidos, cancelar-item y reconcileUndispatchedOrders.
        await tx.$queryRaw`
          SELECT id FROM pedidos WHERE id = ${existingComanda.id}::uuid FOR UPDATE
        `;
        const lockedOrders: any[] = await tx.$queryRaw`
          SELECT id, "restaurantId", status, "isTest", "orderNumber",
                 subtotal::float AS subtotal, iva::float AS iva, "serviceCharge"::float AS "serviceCharge",
                 "deliveryCost"::float AS "deliveryCost", "discountAmount"::float AS "discountAmount",
                 "seasonRateAmount"::float AS "seasonRateAmount", tip::float AS tip, total::float AS total,
                 "paymentDetails"
          FROM "Order"
          WHERE id = ${existingComanda.id}
          FOR UPDATE
        `;
        const lockedOrder = lockedOrders[0];
        if (!lockedOrder || lockedOrder.restaurantId !== data.restaurantId) {
          return {
            aborted: { error: "Comanda no encontrada o no pertenece a este restaurante.", errorCode: "UNAUTHORIZED_ROUND" },
          };
        }
        if (lockedOrder.status === "COMPLETED" || lockedOrder.status === "CANCELLED") {
          return {
            aborted: { error: "La comanda de esta mesa ya ha sido cerrada o pagada.", errorCode: "ORDER_CLOSED" },
          };
        }

        let freshRoundMeta: { details?: string; roundAttempts?: string[]; pendingRoundAttempts?: Record<string, string[]> } = {};
        try {
          if (lockedOrder.paymentDetails && String(lockedOrder.paymentDetails).startsWith("{")) {
            freshRoundMeta = JSON.parse(lockedOrder.paymentDetails);
          }
        } catch {}

        const freshAttempts = Array.isArray(freshRoundMeta.roundAttempts) ? freshRoundMeta.roundAttempts : [];
        if (roundKey && freshAttempts.includes(roundKey)) {
          const dispatchToken = signKdsDispatchToken({
            orderId: lockedOrder.id,
            restaurantId: lockedOrder.restaurantId,
            total: lockedOrder.total,
            orderNumber: lockedOrder.orderNumber || 1,
            purpose: "kds_dispatch",
          });
          return {
            retryResult: {
              success: true as const,
              orderId: String(lockedOrder.id),
              orderNumber: Number(lockedOrder.orderNumber) || 1,
              dispatchToken,
              isRetry: true,
              isRound: true,
              tableSessionToken: tokenCandidate,
              subtotal: Number(lockedOrder.subtotal) || 0,
              iva: Number(lockedOrder.iva) || 0,
              serviceCharge: Number(lockedOrder.serviceCharge) || 0,
              deliveryCost: Number(lockedOrder.deliveryCost) || 0,
              tip: Number(lockedOrder.tip) || 0,
              total: Number(lockedOrder.total) || 0,
            },
          };
        }

        // 2. Bloqueo pesimista canónico de "Dish" (orden "Order" -> "Dish") y verificación de inventario
        const roundQtyByDish = new Map<string, number>();
        for (const item of data.items) {
          roundQtyByDish.set(item.dishId, (roundQtyByDish.get(item.dishId) || 0) + item.quantity);
        }
        const sortedRoundDishIds = Array.from(roundQtyByDish.keys()).sort();

        const actualDeductedByDish = new Map<string, number>();
        for (const dishId of sortedRoundDishIds) {
          const requiredQty = roundQtyByDish.get(dishId) || 0;
          const lockedDishes: any[] = await tx.$queryRaw`
            SELECT id, name, stock, "trackStock", "isAvailable", "restaurantId"
            FROM "Dish"
            WHERE id = ${dishId}
            FOR UPDATE
          `;
          const freshDish = lockedDishes[0];
          if (!freshDish) {
            throw new Error(`Uno o más productos de la ronda no existen.`);
          }
          if (freshDish.restaurantId !== data.restaurantId) {
            throw new Error(`El producto "${freshDish.name}" no pertenece a este restaurante.`);
          }
          if (!freshDish.isAvailable) {
            throw new Error(`El producto "${freshDish.name}" no está disponible actualmente.`);
          }

          if (freshDish.trackStock === true) {
            if (freshDish.stock === null || freshDish.stock === undefined || typeof freshDish.stock !== "number") {
              throw new Error(`El producto "${freshDish.name}" no tiene el stock configurado en el sistema.`);
            }
            if (freshDish.stock <= 0) {
              throw new Error(`El producto "${freshDish.name}" se encuentra agotado.`);
            }
            if (freshDish.stock < requiredQty) {
              throw new Error(
                `Solo quedan ${freshDish.stock} unidad(es) de "${freshDish.name}". Por favor ajusta la cantidad en tu orden.`
              );
            }

            const isTestRound = Boolean(lockedOrder.isTest);
            if (!isTestRound) {
              const updatedStock = freshDish.stock - requiredQty;
              await tx.dish.update({
                where: { id: freshDish.id },
                data: {
                  stock: updatedStock,
                  isAvailable: updatedStock > 0,
                },
              });
              actualDeductedByDish.set(dishId, requiredQty);
            } else {
              actualDeductedByDish.set(dishId, 0);
            }
          } else {
            actualDeductedByDish.set(dishId, 0);
          }
        }

        // 3. Recalcular totales y metadatos de ronda sobre el estado fresco bloqueado
        const newSubtotal = roundNum((Number(lockedOrder.subtotal) || 0) + addedSubtotal);
        const existingSnapshot = extractPricingSnapshot(freshRoundMeta);
        let newIva: number;
        let newService: number;
        let newTotal: number;

        if (existingSnapshot) {
          const v4Round = calculateV4OrderTotals({
            itemsSubtotal: newSubtotal,
            isTable: isTableOrder,
            snapshot: existingSnapshot,
            hasActiveItems: true,
            discountAmount: lockedOrder.discountAmount || 0,
            seasonRateAmount: lockedOrder.seasonRateAmount || 0,
            deliveryCost: lockedOrder.deliveryCost || 0,
            tip: lockedOrder.tip || 0,
          });
          newIva = v4Round.iva;
          newService = v4Round.serviceCharge;
          newTotal = v4Round.total;
        } else {
          const ivaPercent = restaurant.ivaPercent || 0;
          const servicePercent = restaurant.servicePercent || 0;
          const ivaIncluded = restaurant.ivaOnTable ?? false;
          const serviceIncluded = restaurant.serviceOnTable ?? false;
          newIva = (ivaPercent > 0 && !ivaIncluded) ? roundNum(newSubtotal * (ivaPercent / 100)) : 0;
          newService = (isTableOrder && servicePercent > 0 && !serviceIncluded) ? roundNum(newSubtotal * (servicePercent / 100)) : 0;
          newTotal = roundNum(
            newSubtotal - (lockedOrder.discountAmount || 0) + (lockedOrder.seasonRateAmount || 0) + newIva + newService + (lockedOrder.deliveryCost || 0) + (lockedOrder.tip || 0)
          );
        }

        // 4. Insertar OrderItem registrando el descuento REALMENTE ejecutado bajo bloqueo
        const createdRoundItems: Array<{ id: string; dishId: string | null; unitsDeducted: number | null; dishName: string; price: number; quantity: number; notes: string | null }> = [];
        for (const it of verifiedRoundItems) {
          const dishDeducted = actualDeductedByDish.get(it.dishId) ?? 0;
          const lineUnitsDeducted = dishDeducted > 0 ? it.quantity : 0;
          const itemCreated = await tx.orderItem.create({
            data: {
              orderId: lockedOrder.id,
              dishId: it.dishId,
              unitsDeducted: lineUnitsDeducted,
              dishName: it.dishName,
              price: it.price,
              quantity: it.quantity,
              notes: it.notes,
              sourcePedidoItemId: null,
              lineStatus: "ACTIVE",
            },
          });
          createdRoundItems.push(itemCreated);
        }

        const updatedAttempts = roundKey ? [...freshAttempts, roundKey] : freshAttempts;
        const existingPendingMap =
          freshRoundMeta && typeof freshRoundMeta.pendingRoundAttempts === "object" && freshRoundMeta.pendingRoundAttempts !== null
            ? { ...freshRoundMeta.pendingRoundAttempts }
            : {};
        if (roundKey) {
          existingPendingMap[roundKey] = createdRoundItems.map((i) => i.id);
        }
        const finalRoundPaymentDetails = JSON.stringify({
          ...stripClientPricingFields(freshRoundMeta),
          ...(existingSnapshot ? { pricing_version: existingSnapshot.pricingVersion, pricing_snapshot: existingSnapshot } : {}),
          details: data.paymentDetails || freshRoundMeta.details || null,
          roundAttempts: updatedAttempts,
          pendingRoundAttempts: existingPendingMap,
        });

        await tx.order.update({
          where: { id: lockedOrder.id },
          data: {
            subtotal: newSubtotal,
            iva: newIva,
            serviceCharge: newService,
            total: newTotal,
            paymentDetails: finalRoundPaymentDetails,
            kdsDispatched: false,
          },
        });

        return {
          created: {
            orderId: String(lockedOrder.id),
            orderNumber: Number(lockedOrder.orderNumber) || 1,
            createdRoundItems,
            newSubtotal,
            newIva,
            newService,
            newTotal,
          },
        };
      });

      if ("aborted" in txOutcome && txOutcome.aborted) {
        return { error: txOutcome.aborted.error, errorCode: txOutcome.aborted.errorCode };
      }
      if ("retryResult" in txOutcome && txOutcome.retryResult) {
        return txOutcome.retryResult;
      }

      const { orderId: finalRoundOrderId, orderNumber: finalRoundOrderNumber, createdRoundItems, newSubtotal, newIva, newService, newTotal } = txOutcome.created!;
      const dispatchToken = signKdsDispatchToken({
        orderId: finalRoundOrderId,
        restaurantId: existingComanda.restaurantId,
        total: newTotal,
        orderNumber: finalRoundOrderNumber,
        purpose: "kds_dispatch",
      });

      return {
        success: true,
        orderId: finalRoundOrderId,
        orderNumber: finalRoundOrderNumber,
        dispatchToken,
        isRound: true,
        isRetry: false,
        tableSessionToken: tokenCandidate,
        items: createdRoundItems.map((i) => ({
          id: i.id,
          orderItemId: i.id,
          dishId: i.dishId,
          unitsDeducted: i.unitsDeducted,
          dishName: i.dishName,
          price: i.price,
          quantity: i.quantity,
          notes: i.notes,
        })),
        subtotal: newSubtotal,
        iva: newIva,
        serviceCharge: newService,
        total: newTotal,
      };
    }

    const resolveExistingOrderRecovery = (
      existing: any,
      expectedTotal: number | undefined,
      itemsToCheck: Array<{ dishName: string; price: number; quantity: number; notes?: string | null }>,
      requireAllDishNames: boolean
    ): any => {
      if (existing.restaurantId !== data.restaurantId) {
        return { error: "Acceso no autorizado al pedido especificado.", errorCode: "UNAUTHORIZED" as const };
      }
      if (existing.status === "CANCELLED") {
        return {
          error: "No se puede recuperar ni despachar un pedido que ha sido cancelado.",
          errorCode: "ORDER_CANCELLED" as const,
          orderNumber: existing.orderNumber || undefined,
        };
      }
      const existingClaim = existing.claimHash;
      if (!data.clientSecret || !computedClaimHash || !existingClaim || existingClaim !== computedClaimHash) {
        return {
          error: "Credencial de capacidad (clientSecret/claimHash) obligatoria y coincidente requerida para recuperar el pedido.",
          errorCode: "AUTH_CONFLICT" as const,
        };
      }
      if (typeof expectedTotal === "number" && Math.abs(existing.total - expectedTotal) > 0.02) {
        return {
          error: "Conflicto de idempotencia: el total no coincide con el pedido previamente creado.",
          errorCode: "IDEMPOTENCY_CONFLICT" as const,
        };
      }
      const existingMethod = (existing.paymentMethod || "").trim().toLowerCase();
      if (existingMethod && existingMethod !== rawMethod) {
        return {
          error: `Conflicto de idempotencia: el pedido ya está registrado con método de pago "${existing.paymentMethod}" y no coincide con "${rawMethod}".`,
          errorCode: "IDEMPOTENCY_CONFLICT" as const,
        };
      }
      if (!requireAllDishNames || itemsToCheck.every((it) => Boolean(it.dishName))) {
        if (!areOrderItemsCanonicallyIdentical(itemsToCheck, existing.items)) {
          return {
            error: "Conflicto de idempotencia: los productos, cantidades o notas cambiaron para la misma clave de pedido.",
            errorCode: "IDEMPOTENCY_CONFLICT" as const,
          };
        }
      }
      const dispatchToken = signKdsDispatchToken({
        orderId: existing.id,
        restaurantId: existing.restaurantId,
        total: existing.total,
        orderNumber: existing.orderNumber || 1,
        purpose: "kds_dispatch",
      });
      return {
        success: true as const,
        orderId: existing.id,
        orderNumber: existing.orderNumber || 1,
        dispatchToken,
        isRetry: true as const,
        subtotal: existing.subtotal,
        discountAmount: existing.discountAmount,
        seasonRateAmount: existing.seasonRateAmount,
        seasonRateName: existing.seasonRateName,
        iva: existing.iva,
        serviceCharge: existing.serviceCharge,
        deliveryCost: existing.deliveryCost,
        tip: existing.tip,
        total: existing.total,
      };
    };

    // COMPROBACIÓN TEMPRANA DE IDEMPOTENCIA / RECUPERACIÓN:
    // Si viene un orderId de una compra incierta y ya existe en la base de datos,
    // debemos recuperarlo antes de fallar por stock agotado (que fue consumido por esta misma orden)
    // o por cupón de un solo uso (que fue canjeado por esta misma orden).
    if (data.orderId && typeof data.orderId === "string") {
      const existingEarly = await prisma.order.findUnique({
        where: { id: data.orderId },
        include: { items: true },
      });
      if (existingEarly) {
        const candidateItems = data.items.map((it) => {
          let price = typeof it.price === "number" ? it.price : 0;
          const { extraPriceTotal, modifierDetails } = buildItemModifierDetails(it.modifiers, it.notes);
          price += extraPriceTotal;
          const baseName = (it.dishName || "").trim();
          const fullName = modifierDetails.length > 0 && baseName
            ? `${baseName} [${modifierDetails.join(" · ")}]`
            : baseName;
          return {
            dishName: fullName,
            price,
            quantity: it.quantity,
            notes: modifierDetails.length > 0 ? modifierDetails.join(" · ") : (it.notes || null),
          };
        });
        return resolveExistingOrderRecovery(existingEarly, data.total, candidateItems, true);
      }
    }

    const restaurant = await prisma.restaurant.findUnique({
      where: { id: data.restaurantId },
      include: {
        seasonRates: {
          where: { isActive: true },
        },
      },
    });

    if (!restaurant) {
      return { error: "Restaurante no encontrado.", errorCode: "INVALID_INPUT" };
    }

    // Map & lookup dishes by dishId
    const dishIds = Array.from(new Set(data.items.map((i) => i.dishId).filter(Boolean))).sort();
    if (dishIds.length === 0) {
      return { error: "Los productos del pedido deben incluir un ID de plato válido.", errorCode: "INVALID_INPUT" };
    }

    const dbDishes = await prisma.dish.findMany({
      where: {
        id: { in: dishIds },
      },
      include: { modifierGroups: { include: { options: true } } },
    });

    const dishMap = new Map(dbDishes.map((d) => [d.id, d]));

    let calculatedSubtotal = 0;
    verifiedOrderItems = [];

    for (const item of data.items) {
      if (
        typeof item.quantity !== "number" ||
        !Number.isInteger(item.quantity) ||
        item.quantity <= 0 ||
        item.quantity > 50 ||
        !Number.isFinite(item.quantity)
      ) {
        return { error: "Cantidad inválida. Cada producto debe tener una cantidad entera entre 1 y 50." };
      }

      const dbDish = dishMap.get(item.dishId);
      if (!dbDish) {
        return { error: `Uno o más productos del pedido no existen.`, errorCode: "INVALID_INPUT" };
      }

      // Multi-tenant protection (PASO 15)
      if (dbDish.restaurantId !== data.restaurantId) {
        return { error: `El producto "${dbDish.name}" no pertenece a este restaurante.`, errorCode: "INVALID_INPUT" };
      }

      // Availability & Visibility check
      if (!dbDish.isVisible) {
        return { error: `El producto "${dbDish.name}" está oculto y no está disponible para ordenar.`, errorCode: "INVALID_INPUT" };
      }
      if (!dbDish.isAvailable) {
        return { error: `El producto "${dbDish.name}" no está disponible actualmente.`, errorCode: "INVALID_INPUT" };
      }

      // Stock check estricto para platos: solo aplica si el producto tiene control de inventario activo (trackStock === true)
      if (dbDish.trackStock === true) {
        if (dbDish.stock === null || dbDish.stock === undefined || typeof dbDish.stock !== "number") {
          return {
            error: `No se puede procesar el pedido: El producto "${dbDish.name}" no tiene el stock configurado en el sistema.`,
            errorCode: "INVALID_INPUT",
          };
        }
        const availableStock = dbDish.stock;
        if (availableStock <= 0 || !dbDish.isAvailable) {
          return { error: `El producto "${dbDish.name}" se encuentra agotado.`, errorCode: "INVALID_INPUT" };
        }
        if (item.quantity > availableStock) {
          return {
            error: `Solo quedan ${availableStock} unidad(es) de "${dbDish.name}". Por favor ajusta la cantidad en tu orden.`,
            errorCode: "INVALID_INPUT",
          };
        }
      }

      const optionIds = Array.isArray(item.modifierOptionIds)
        ? item.modifierOptionIds
        : Array.isArray(item.modifiers)
        ? item.modifiers.map((m) => m.optionId).filter((id): id is string => typeof id === "string" && id.trim().length > 0)
        : [];

      let serverPrice = Number(dbDish.price) || 0;
      let dbSuffix = "";
      try {
        const pricing = await computeServerItemPrice({
          dbDish: {
            id: dbDish.id,
            name: dbDish.name,
            price: dbDish.price,
            variants: dbDish.variants,
            modifierGroups: (dbDish.modifierGroups || []).map((g) => ({
              id: g.id,
              name: g.name,
              minSelect: g.minSelect,
              maxSelect: g.maxSelect,
              options: (g.options || []).map((o) => ({
                id: o.id,
                name: o.name,
                extraPrice: Number(o.extraPrice) || 0,
              })),
            })),
          },
          modifierOptionIds: optionIds,
        });
        serverPrice = pricing.unitPrice;
        dbSuffix = pricing.detailsSuffix;
      } catch (pricingErr: any) {
        return {
          error: pricingErr?.message || "Modificadores inválidos en el producto.",
          errorCode: "INVALID_INPUT",
        };
      }

      const { modifierDetails } = buildItemModifierDetails(item.modifiers, item.notes);
      const notesList = dbSuffix ? [dbSuffix] : modifierDetails;

      calculatedSubtotal += serverPrice * item.quantity;

      const fullDishName = notesList.length > 0
        ? `${dbDish.name} [${notesList.join(" · ")}]`
        : dbDish.name;

      const unitsDeducted = (dbDish.trackStock && typeof dbDish.stock === "number") ? item.quantity : 0;

      verifiedOrderItems.push({
        dishId: item.dishId,
        dishName: fullDishName,
        price: serverPrice,
        quantity: item.quantity,
        notes: notesList.length > 0 ? notesList.join(" · ") : null,
        unitsDeducted,
      });
    }

    // Coupon re-validation (PASO 10)
    let calculatedDiscount = 0;
    let verifiedCouponCode: string | null = null;

    if (data.couponCode && data.couponCode.trim()) {
      const cleanCode = data.couponCode.trim().toUpperCase();
      const coupon = await prisma.coupon.findFirst({
        where: {
          restaurantId: data.restaurantId,
          code: cleanCode,
        },
      });

      if (coupon && coupon.isActive) {
        if (coupon.expiresAt && new Date() > new Date(coupon.expiresAt)) {
          return { error: "El cupón ha expirado.", errorCode: "INVALID_INPUT" };
        }

        if (coupon.maxUses !== null && coupon.usedCount >= coupon.maxUses) {
          return { error: "El cupón ha alcanzado su límite máximo de usos.", errorCode: "INVALID_INPUT" };
        }

        if (calculatedSubtotal < coupon.minOrder) {
          return {
            error: `Este cupón requiere un consumo mínimo de $${coupon.minOrder.toFixed(2)}. Tu subtotal real es $${calculatedSubtotal.toFixed(2)}.`,
            errorCode: "INVALID_INPUT",
          };
        }

        verifiedCouponCode = coupon.code;
        if (coupon.discountType === "PERCENTAGE") {
          calculatedDiscount = (calculatedSubtotal * coupon.discountValue) / 100;
        } else {
          calculatedDiscount = Math.min(calculatedSubtotal, coupon.discountValue);
        }
        calculatedDiscount = Math.min(calculatedSubtotal, calculatedDiscount);
      } else {
        // Verificar en RuletaGiro
        const ruletaGiro = await (prisma as any).ruletaGiro.findFirst({
          where: {
            restaurantId: data.restaurantId,
            codigoCupon: cleanCode,
          },
        });

        if (ruletaGiro) {
          if (ruletaGiro.estado === "CANJEADO") {
            return { error: `Este cupón de la ruleta (${cleanCode}) ya fue canjeado.`, errorCode: "INVALID_INPUT" };
          }
          if (ruletaGiro.estado === "EXPIRADO" || new Date() > new Date(ruletaGiro.fechaExpiracion)) {
            return { error: "Este cupón de la ruleta ha expirado.", errorCode: "INVALID_INPUT" };
          }

          verifiedCouponCode = ruletaGiro.codigoCupon;
          let discVal = Number(ruletaGiro.premioValor) || 0;

          if (ruletaGiro.premioTipo === "monto") {
            calculatedDiscount = Math.min(calculatedSubtotal, discVal);
          } else if (ruletaGiro.premioTipo === "descuento") {
            if (discVal <= 0) {
              const match = ruletaGiro.premioLabel.match(/(\d+)%/);
              discVal = match ? Number(match[1]) : 10;
            }
            calculatedDiscount = (calculatedSubtotal * discVal) / 100;
          } else {
            // Postre, bebida, regalo
            calculatedDiscount = 0;
          }
          calculatedDiscount = Math.min(calculatedSubtotal, calculatedDiscount);
        } else {
          return { error: "El cupón ingresado no existe o está inactivo.", errorCode: "INVALID_INPUT" };
        }
      }
    }

    const subtotalAfterCoupon = Math.max(0, calculatedSubtotal - calculatedDiscount);

    // Season rates calculation
    const targetDateStr = new Date().toISOString().split("T")[0];
    const activeRate = (restaurant.seasonRates || []).find((r) => {
      const startStr = new Date(r.startDate).toISOString().split("T")[0];
      const endStr = new Date(r.endDate).toISOString().split("T")[0];
      return r.isActive && targetDateStr >= startStr && targetDateStr <= endStr;
    });

    let calculatedSeasonBonus = 0;
    let calculatedSeasonName: string | null = null;

    if (activeRate) {
      calculatedSeasonName = activeRate.name;
      calculatedSeasonBonus = (subtotalAfterCoupon * (activeRate.percentageBonus / 100)) + activeRate.fixedBonus;
    }

    // Taxes & Service Charge (PASO 6 & 7 - Unified v4_tax_base Rules)
    const pricingSnapshot = buildPricingSnapshot(restaurant, isTableOrder);
    let calculatedDeliveryCost = 0;
    if (rawTableName === "Domicilio") {
      if (restaurant.deliveryRates) {
        try {
          const rates = JSON.parse(restaurant.deliveryRates);
          if (Array.isArray(rates) && rates.length > 0) {
            let selectedRate = null;
            if (data.deliveryKmRateId) {
              selectedRate = rates.find((r: any) => r.id === data.deliveryKmRateId);
            }
            if (!selectedRate) {
              selectedRate = rates[0];
            }
            if (selectedRate) {
              const minOrder = typeof selectedRate.minOrder === "number" ? selectedRate.minOrder : (typeof selectedRate.minPurchase === "number" ? selectedRate.minPurchase : 0);
              if (calculatedSubtotal < minOrder) {
                return { error: `Para la zona de envío seleccionada, el consumo mínimo es de $${minOrder.toFixed(2)}.`, errorCode: "INVALID_INPUT" };
              }
              calculatedDeliveryCost = typeof selectedRate.price === "number" ? selectedRate.price : 0;
            } else {
              calculatedDeliveryCost = restaurant.deliveryCost;
            }
          } else {
            calculatedDeliveryCost = restaurant.deliveryCost;
          }
        } catch (e) {
          calculatedDeliveryCost = restaurant.deliveryCost;
        }
      } else {
        calculatedDeliveryCost = restaurant.deliveryCost;
      }
    }

    // Tip validation (PASO 9)
    let calculatedTip = 0;
    if (typeof data.tip === "number" && Number.isFinite(data.tip) && data.tip >= 0) {
      calculatedTip = Math.min(data.tip, 500);
    }

    // Rounding numbers (v4 integer-cent half-up)
    const v4Create = calculateV4OrderTotals({
      itemsSubtotal: calculatedSubtotal,
      isTable: isTableOrder,
      snapshot: pricingSnapshot,
      hasActiveItems: true,
      discountAmount: calculatedDiscount,
      seasonRateAmount: calculatedSeasonBonus,
      deliveryCost: calculatedDeliveryCost,
      tip: calculatedTip,
    });

    const finalSubtotal = v4Create.subtotal;
    const finalDiscount = v4Create.discountAmount;
    const finalSeasonBonus = v4Create.seasonRateAmount;
    const finalIva = v4Create.iva;
    const finalService = v4Create.serviceCharge;
    const finalDelivery = v4Create.deliveryCost;
    const finalTip = v4Create.tip;
    finalTotal = v4Create.total;

    // Save order within transaction (PASO 23)
    const updatedDishesForSocket: any[] = [];
    const orderOutcome = await prisma.$transaction(async (tx) => {
      if (data.orderId && typeof data.orderId === "string") {
        const existingInTx = await tx.order.findUnique({
          where: { id: data.orderId },
          include: { items: true },
        });
        if (existingInTx) {
          return {
            resolved: resolveExistingOrderRecovery(existingInTx, finalTotal, verifiedOrderItems, false),
          };
        }
      }

      const rest = await tx.restaurant.findUnique({
        where: { id: data.restaurantId },
        select: { testMode: true, customLabels: true },
      });
      const isTestOrder = rest?.testMode ?? false;

      let cLabels: any = {};
      try {
        cLabels = rest?.customLabels ? JSON.parse(rest.customLabels) : {};
      } catch {}

      const isDeliveryOrder = rawTableName.toLowerCase().includes("domicilio");
      const isTakeoutOrder = rawTableName.toLowerCase().includes("llevar");
      const exigePrepago = !data.isRound && (
        (isDeliveryOrder && cLabels.prepagoDelivery === true) ||
        (isTakeoutOrder && cLabels.prepagoTakeout === true)
      );

      // Condición 1 & 2: Si el negocio exige prepago, verificar que no se haya intentado saltar con efectivo contraentrega
      if (exigePrepago) {
        const isAdvanceMethod = rawMethod === "deuna" || rawMethod === "payphone" || rawMethod === "qr" || rawMethod === "transferencia" || rawMethod === "transfer" || rawMethod === "tarjeta" || rawMethod === "card";
        if (!isAdvanceMethod) {
          return {
            aborted: {
              error: "Este restaurante exige pago anticipado para esta modalidad. Debe seleccionar un método de pago válido (Deuna, Payphone o Transferencia).",
              errorCode: "PREPAGO_REQUERIDO" as const,
            },
          };
        }
      }

      let pDetailsObj: any = {};
      try {
        pDetailsObj = data.paymentDetails && data.paymentDetails.startsWith("{") ? JSON.parse(data.paymentDetails) : { text: data.paymentDetails };
      } catch {
        pDetailsObj = { text: data.paymentDetails };
      }
      pDetailsObj = stripClientPricingFields(pDetailsObj);
      pDetailsObj.exige_prepago = Boolean(exigePrepago);
      pDetailsObj.pago_confirmado = false;
      pDetailsObj.pago_estado = exigePrepago ? "pendiente_prepago" : "pendiente";
      const paymentDetailsJson = JSON.stringify(attachPricingSnapshot(pDetailsObj, pricingSnapshot));

      // Descontar inventario de forma atómica con verificación en caliente para evitar sobreventa
      // Orden canónico estricto de IDs para eliminar interbloqueos (deadlocks)
      const qtyByDish = new Map<string, number>();
      for (const item of data.items) {
        qtyByDish.set(item.dishId, (qtyByDish.get(item.dishId) || 0) + item.quantity);
      }
      const sortedOrderDishIds = Array.from(qtyByDish.keys()).sort();

      const actualDeductedByDish = new Map<string, number>();
      for (const dishId of sortedOrderDishIds) {
        const requiredQty = qtyByDish.get(dishId) || 0;
        const lockedDishes: any[] = await tx.$queryRaw`
          SELECT id, name, stock, "trackStock", "isAvailable", "restaurantId"
          FROM "Dish"
          WHERE id = ${dishId}
          FOR UPDATE
        `;
        const freshDish = lockedDishes[0];

        if (!freshDish) {
          throw new Error(`Uno o más productos del pedido no existen.`);
        }
        if (freshDish.restaurantId !== data.restaurantId) {
          throw new Error(`El producto "${freshDish.name}" no pertenece a este restaurante.`);
        }
        if (!freshDish.isAvailable) {
          throw new Error(`El producto "${freshDish.name}" no está disponible actualmente.`);
        }

        if (freshDish.trackStock === true) {
          if (freshDish.stock === null || freshDish.stock === undefined || typeof freshDish.stock !== "number") {
            throw new Error(`El producto "${freshDish.name}" no tiene el stock configurado en el sistema.`);
          }
          if (freshDish.stock <= 0) {
            throw new Error(`El producto "${freshDish.name}" se acaba de agotar.`);
          }
          if (freshDish.stock < requiredQty) {
            throw new Error(
              `Solo quedan ${freshDish.stock} unidad(es) de "${freshDish.name}". Por favor ajusta tu pedido.`
            );
          }

          if (!isTestOrder) {
            const updatedStock = freshDish.stock - requiredQty;
            const isStillAvailable = updatedStock > 0;

            await tx.dish.update({
              where: { id: freshDish.id },
              data: {
                stock: updatedStock,
                isAvailable: isStillAvailable,
              },
            });

            actualDeductedByDish.set(dishId, requiredQty);
            updatedDishesForSocket.push({
              id: freshDish.id,
              name: freshDish.name,
              stock: updatedStock,
              isAvailable: isStillAvailable,
              trackStock: true,
            });
          } else {
            // Modo DEMO autorizado por el restaurante: no altera stock ni disponibilidad real
            actualDeductedByDish.set(dishId, 0);
          }
        } else {
          // trackStock === false: producto sin control de inventario (incluso si tiene stock numérico)
          actualDeductedByDish.set(dishId, 0);
        }
      }

      const newOrder = await tx.order.create({
        data: {
          id: data.orderId || undefined,
          claimHash: computedClaimHash || null,
          kdsDispatched: false,
          restaurantId: data.restaurantId,
          tableName: rawTableName,
          customerName: data.customerName?.slice(0, 200) || null,
          customerPhone: data.customerPhone?.slice(0, 50) || null,
          customerAddress: data.customerAddress?.slice(0, 500) || null,
          subtotal: finalSubtotal,
          iva: finalIva,
          serviceCharge: finalService,
          tip: finalTip,
          deliveryCost: finalDelivery,
          seasonRateName: calculatedSeasonName,
          seasonRateAmount: finalSeasonBonus,
          couponCode: verifiedCouponCode,
          discountAmount: finalDiscount,
          total: finalTotal,
          paymentMethod: rawMethod,
          paymentDetails: paymentDetailsJson,
          isTest: isTestOrder,
          items: {
            create: verifiedOrderItems.map((item) => {
              const dishDeducted = actualDeductedByDish.get(item.dishId) ?? 0;
              const lineUnitsDeducted = dishDeducted > 0 ? item.quantity : 0;
              return {
                dishId: item.dishId,
                unitsDeducted: lineUnitsDeducted,
                dishName: item.dishName,
                price: item.price,
                quantity: item.quantity,
                notes: item.notes || null,
                sourcePedidoItemId: null,
                lineStatus: "ACTIVE",
              };
            }),
          },
        },
        include: { items: true },
      });

      // An open table bill is a visit snapshot. New orders are explicitly linked
      // so they are included without mixing an earlier closed visit at the same table.
      if (rawTableName !== "Domicilio") {
        const fourHoursAgo = new Date(Date.now() - 4 * 60 * 60 * 1000);
        const openSession = await tx.tableSession.findFirst({
          where: {
            restaurantId: data.restaurantId,
            tableName: rawTableName,
            status: { in: ["OPEN", "PARTIALLY_PAID"] },
            createdAt: { gte: fourHoursAgo }
          },
          orderBy: { createdAt: "desc" },
        });
        if (openSession) {
          await tx.tableSessionOrder.create({ data: { tableSessionId: openSession.id, orderId: newOrder.id } });
          await tx.tableSession.update({ where: { id: openSession.id }, data: { totalAmount: openSession.totalAmount + finalTotal } });
        }
      }

      if (verifiedCouponCode) {
        await tx.coupon.updateMany({
          where: { restaurantId: data.restaurantId, code: verifiedCouponCode },
          data: { usedCount: { increment: 1 } },
        });
        await (tx as any).ruletaGiro.updateMany({
          where: { restaurantId: data.restaurantId, codigoCupon: verifiedCouponCode },
          data: { estado: "CANJEADO", fechaCanjeo: new Date() },
        });
      }

      if (data.customerPhone && data.customerPhone.trim()) {
        const rawPhone = data.customerPhone.trim().slice(0, 50);
        const cleanDigits = rawPhone.replace(/\D/g, "");

        const phoneVariants = Array.from(
          new Set([
            rawPhone,
            cleanDigits,
            `+${cleanDigits}`,
            cleanDigits.startsWith("593") ? `0${cleanDigits.slice(3)}` : null,
            cleanDigits.startsWith("0") ? `593${cleanDigits.slice(1)}` : null,
            cleanDigits.startsWith("0") ? `+593${cleanDigits.slice(1)}` : null,
          ].filter(Boolean) as string[])
        );

        const existing = await tx.customer.findFirst({
          where: {
            restaurantId: data.restaurantId,
            phone: { in: phoneVariants },
          },
        });
        const earnedPoints = Math.max(1, Math.floor(finalTotal));

        if (existing) {
          const newOrdersCount = existing.totalOrders + 1;
          const newCategory = newOrdersCount >= 5 ? "VIP" : newOrdersCount >= 2 ? "FRECUENTE" : existing.category;
          
          let meta: any = {};
          try {
            if (existing.notes && existing.notes.trim().startsWith("{") && existing.notes.trim().endsWith("}")) {
              meta = JSON.parse(existing.notes);
            } else if (existing.notes) {
              meta = { customNotes: existing.notes };
            }
          } catch {
            meta = { customNotes: existing.notes || "" };
          }
          meta.points = (typeof meta.points === "number" ? meta.points : 0) + earnedPoints;

          await tx.customer.update({
            where: { id: existing.id },
            data: {
              name: data.customerName?.slice(0, 200) || existing.name,
              address: data.customerAddress?.slice(0, 500) || existing.address,
              totalOrders: newOrdersCount,
              totalSpent: existing.totalSpent + finalTotal,
              category: newCategory,
              notes: JSON.stringify(meta),
              lastOrderAt: new Date(),
            },
          });
        } else {
          const initialMeta = JSON.stringify({
            dietary: [],
            allergies: "",
            birthDate: "",
            points: earnedPoints,
            favoriteDish: "",
            customNotes: "",
          });
          await tx.customer.create({
            data: {
              restaurantId: data.restaurantId,
              name: data.customerName?.slice(0, 200) || "Cliente",
              phone: rawPhone,
              address: data.customerAddress?.slice(0, 500) || null,
              totalOrders: 1,
              totalSpent: finalTotal,
              category: "NUEVO",
              notes: initialMeta,
              lastOrderAt: new Date(),
            },
          });
        }
      }

      return { created: newOrder };
    });

    if ("resolved" in orderOutcome && orderOutcome.resolved) {
      return orderOutcome.resolved;
    }
    if ("aborted" in orderOutcome && orderOutcome.aborted) {
      return { error: orderOutcome.aborted.error, errorCode: orderOutcome.aborted.errorCode };
    }
    const order = orderOutcome.created!;

    try {
      revalidatePath(`/admin`);
      revalidatePath(`/caja`);
      revalidatePath(`/${restaurant.slug}`);
      revalidatePath(`/ctalo/${restaurant.slug}`);
      revalidatePath(`/${restaurant.slug}/rastreo`);
      revalidatePath(`/${restaurant.slug}/repartidor`);
      revalidatePath(`/cocina`);

      if (updatedDishesForSocket.length > 0) {
        emitStockActualizado(data.restaurantId, updatedDishesForSocket);
        for (const ud of updatedDishesForSocket) {
          emitProductoActualizado(data.restaurantId, ud);
        }
      }
    } catch {
      // Safe fallback when executed outside Next request context
    }

    const dispatchToken = signKdsDispatchToken({
      orderId: order.id,
      restaurantId: order.restaurantId,
      total: order.total,
      orderNumber: order.orderNumber || 1,
      purpose: "kds_dispatch",
    });

    let tableSessionToken: string | undefined;
    if (isTableOrder && order?.id) {
      const cleanMesaStr = rawTableName.replace(/^(mesa\s*#?|#)/i, "").trim();
      tableSessionToken = signTableSessionToken({
        negocioId: restaurant.id,
        mesa: cleanMesaStr,
        orderId: order.id,
        customerName: data.customerName?.trim() || undefined,
        createdAt: Date.now(),
      });
      try {
        const cookieStore = await cookies();
        cookieStore.set("table_session", tableSessionToken, {
          httpOnly: true,
          secure: process.env.NODE_ENV === "production",
          path: "/",
          sameSite: "lax",
          maxAge: 12 * 3600,
        });
      } catch {}
    }

    return {
      success: true,
      orderId: order.id,
      orderNumber: order.orderNumber || 1,
      dispatchToken,
      tableSessionToken,
      items: (order.items || []).map((i: any) => ({
        id: i.id,
        orderItemId: i.id,
        dishId: i.dishId,
        unitsDeducted: i.unitsDeducted,
        dishName: i.dishName,
        price: i.price,
        quantity: i.quantity,
        notes: i.notes,
      })),
      subtotal: finalSubtotal,
      discountAmount: finalDiscount,
      seasonRateAmount: finalSeasonBonus,
      seasonRateName: calculatedSeasonName,
      iva: finalIva,
      serviceCharge: finalService,
      deliveryCost: finalDelivery,
      tip: finalTip,
      total: finalTotal,
    };
  } catch (error: any) {
    const errorTarget = error?.meta?.target;
    // P2002 debe aceptar ÚNICAMENTE la constraint exacta de identidad de Order (Order_pkey o campo id).
    // Falla de forma cerrada si target es ausente, si contiene campos adicionales o si es otra constraint.
    const isExactOrderIdentityConstraint =
      (Array.isArray(errorTarget) && errorTarget.length === 1 && (errorTarget[0] === "id" || errorTarget[0] === "Order_pkey")) ||
      (typeof errorTarget === "string" && (errorTarget === "id" || errorTarget === "Order_pkey"));

    if (error?.code === "P2002" && data.orderId && isExactOrderIdentityConstraint) {
      try {
        const existing = await prisma.order.findUnique({
          where: { id: data.orderId },
          include: { items: true },
        });
        if (existing) {
          const rawMethodForRace = (data.paymentMethod || "").trim().toLowerCase();
          if (existing.restaurantId !== data.restaurantId) {
            return { error: "Acceso no autorizado al pedido especificado.", errorCode: "UNAUTHORIZED" };
          }
          if (existing.status === "CANCELLED") {
            return { error: "No se puede recuperar ni despachar un pedido que ha sido cancelado.", errorCode: "ORDER_CANCELLED" };
          }
          const computedClaimHash = data.clientSecret
            ? createHash("sha256").update(data.clientSecret).digest("hex")
            : null;
          const existingClaim = existing.claimHash;
          if (!data.clientSecret || !computedClaimHash || !existingClaim || existingClaim !== computedClaimHash) {
            return { error: "Credencial de capacidad (clientSecret/claimHash) obligatoria y coincidente requerida para recuperar el pedido.", errorCode: "AUTH_CONFLICT" };
          }
          const existingMethodRace = (existing.paymentMethod || "").trim().toLowerCase();
          if (existingMethodRace && rawMethodForRace && existingMethodRace !== rawMethodForRace) {
            return {
              error: `Conflicto de concurrencia: el pedido ya está registrado con método de pago "${existing.paymentMethod}" y no coincide con "${rawMethodForRace}".`,
              errorCode: "IDEMPOTENCY_CONFLICT",
            };
          }
          if (Math.abs(existing.total - finalTotal) > 0.02) {
            return { error: "Conflicto de concurrencia: el total no coincide.", errorCode: "IDEMPOTENCY_CONFLICT" };
          }
          if (!areOrderItemsCanonicallyIdentical(verifiedOrderItems, existing.items)) {
            return { error: "Conflicto de concurrencia: los productos o notas del pedido concurrente no coinciden con la solicitud.", errorCode: "IDEMPOTENCY_CONFLICT" };
          }
          const dispatchToken = signKdsDispatchToken({
            orderId: existing.id,
            restaurantId: existing.restaurantId,
            total: existing.total,
            orderNumber: existing.orderNumber || 1,
            purpose: "kds_dispatch",
          });
          return {
            success: true,
            orderId: existing.id,
            orderNumber: existing.orderNumber || 1,
            dispatchToken,
            isRetry: true,
          };
        }
      } catch (raceErr) {
        console.error("Error en recuperación de carrera P2002:", raceErr);
      }
    }
    console.error("Error creating order:", error);
    return { error: error?.message || "No se pudo guardar el pedido.", errorCode: "TRANSITIONAL_ERROR" };
  }
}

export async function updateOrderStatusAction(
  orderId: string,
  status: string,
  driverData?: { driverName?: string; driverPhone?: string }
) {
  try {
    await refreshUserSession();
    const order = await prisma.order.findUnique({
      where: { id: orderId },
      select: { id: true, restaurantId: true, isTest: true, restaurant: { select: { slug: true } } }
    });

    if (!order) {
      return { error: "Pedido no encontrado." };
    }

    const auth = await verifyRestaurantOwnership(order.restaurantId);
    if (!auth.authorized) return { error: auth.error };

    if (status === "CANCELLED") {
      await ensureDbTables();
      const client = await pool.connect();
      let cancelRes;
      try {
        await client.query("BEGIN");
        cancelRes = await cancelOrderInTransaction(client, {
          orderId,
          motivo: "Cancelado desde administración",
          canceladoPor: "admin",
          isTest: Boolean(order.isTest),
        });
        await client.query("COMMIT");
      } catch (txErr) {
        await client.query("ROLLBACK");
        throw txErr;
      } finally {
        client.release();
      }

      if (!cancelRes.alreadyCancelled) {
        emitPedidoCancelado(order.restaurantId, {
          pedido_id: orderId,
          mesa: cancelRes.mesa,
          motivo: "Cancelado desde administración",
          cancelado_por: "admin",
        });
        if (cancelRes.updatedDishesForSocket.length > 0) {
          emitStockActualizado(order.restaurantId, cancelRes.updatedDishesForSocket);
          for (const ud of cancelRes.updatedDishesForSocket) {
            emitProductoActualizado(order.restaurantId, ud);
          }
        }
      }

      revalidatePath(`/admin`);
      revalidatePath(`/caja`);
      revalidatePath(`/cocina`);
      revalidatePath(`/${order.restaurant.slug}`);
      revalidatePath(`/${order.restaurant.slug}/rastreo`);
      revalidatePath(`/${order.restaurant.slug}/repartidor`);
      return { success: true };
    }

    const updateData: any = { status };
    if (driverData?.driverName !== undefined) {
      updateData.driverName = driverData.driverName;
    }
    if (driverData?.driverPhone !== undefined) {
      updateData.driverPhone = driverData.driverPhone;
    }

    const updatedOrder = await prisma.order.update({
      where: { id: orderId },
      data: updateData,
      select: {
        id: true,
        orderNumber: true,
        customerPhone: true,
        restaurantId: true,
        restaurant: { select: { slug: true } }
      }
    });

    revalidatePath(`/admin`);
    revalidatePath(`/${updatedOrder.restaurant.slug}`);
    revalidatePath(`/${updatedOrder.restaurant.slug}/rastreo`);
    revalidatePath(`/${updatedOrder.restaurant.slug}/repartidor`);
    return { success: true };

  } catch (error) {
    console.error("Error updating order status:", error);
    return { error: "No se pudo actualizar el estado del pedido." };
  }
}

export async function getOrderTrackingAction(restaurantSlug?: string | null, querySearch?: string | null) {
  try {
    if (!querySearch || !querySearch.trim()) {
      return { error: "Por favor ingrese un número de pedido o teléfono." };
    }

    const cleanQuery = querySearch.trim().replace(/^#/, "");
    const isNumeric = /^\d+$/.test(cleanQuery);
    const parsedNumber = isNumeric ? parseInt(cleanQuery, 10) : null;

    const whereClause: any = {};

    if (restaurantSlug) {
      const restaurant = await prisma.restaurant.findUnique({
        where: { slug: restaurantSlug }
      });

      if (!restaurant) {
        return { error: "Restaurante no encontrado." };
      }

      whereClause.restaurantId = restaurant.id;
    }

    const OR_CONDITIONS: any[] = [];
    if (parsedNumber !== null && !isNaN(parsedNumber)) {
      OR_CONDITIONS.push({ orderNumber: parsedNumber });
    }
    OR_CONDITIONS.push({ id: cleanQuery });
    OR_CONDITIONS.push({ customerPhone: { contains: cleanQuery } });

    whereClause.OR = OR_CONDITIONS;

    const orders = await prisma.order.findMany({
      where: whereClause,
      orderBy: { createdAt: "desc" },
      take: 5,
      select: {
        id: true,
        orderNumber: true,
        tableName: true,
        customerName: true,
        customerPhone: true,
        customerAddress: true,
        driverName: true,
        driverPhone: true,
        status: true,
        subtotal: true,
        iva: true,
        serviceCharge: true,
        tip: true,
        deliveryCost: true,
        total: true,
        paymentMethod: true,
        paymentDetails: true,
        createdAt: true,
        updatedAt: true,
        items: {
          select: {
            id: true,
            dishName: true,
            price: true,
            quantity: true,
          },
        },
        restaurant: {
          select: {
            id: true,
            name: true,
            slug: true,
            logoUrl: true,
            whatsapp: true,
            themeColor: true,
            address: true,
            qrCobroUrl: true,
            bankName: true,
            bankAccountType: true,
            bankAccountNumber: true,
            bankAccountName: true,
            bankAccountDocument: true,
            bankAccountEmail: true,
          }
        }
      }
    });

    if (!orders || orders.length === 0) {
      return { error: `No se encontraron pedidos con el número o teléfono "${querySearch}". Verifique la información e intente nuevamente.` };
    }

    const { formatCustomerPaymentDetails } = await import("@/lib/tracking-format");
    const sanitizedOrders = orders.map((o) => ({
      ...o,
      paymentDetails: formatCustomerPaymentDetails(o.paymentDetails),
    }));

    return { success: true, orders: sanitizedOrders };
  } catch (error) {
    console.error("Error fetching order tracking:", error);
    return { error: "Ocurrió un error al buscar la información del pedido." };
  }
}

export async function getDeliveryOrdersAction(restaurantSlug: string) {
  try {
    const restaurant = await prisma.restaurant.findUnique({
      where: { slug: restaurantSlug },
      select: { id: true, name: true, slug: true, whatsapp: true, logoUrl: true, themeColor: true }
    });

    if (!restaurant) {
      return { error: "Restaurante no encontrado." };
    }

    const auth = await verifyRestaurantOwnership(restaurant.id);
    if (!auth.authorized) return { error: auth.error };

    const orders = await prisma.order.findMany({
      where: {
        restaurantId: restaurant.id,
        OR: [
          { tableName: { equals: "Domicilio", mode: "insensitive" } },
          { tableName: { equals: "DELIVERY", mode: "insensitive" } },
          { tableName: { equals: "Mesa Domicilio", mode: "insensitive" } },
        ],
        status: { in: ["PENDING", "PREPARING", "READY", "IN_TRANSIT", "DELIVERED"] }
      },
      orderBy: { createdAt: "desc" },
      take: 50,
      include: {
        items: true,
      }
    });

    const { formatCustomerPaymentDetails } = await import("@/lib/tracking-format");
    const serializedOrders = orders.map((o: any) => ({
      ...o,
      paymentDetails: formatCustomerPaymentDetails(o.paymentDetails),
      createdAt: typeof o.createdAt === "string" ? o.createdAt : o.createdAt.toISOString(),
      updatedAt: typeof o.updatedAt === "string" ? o.updatedAt : o.updatedAt.toISOString(),
      items: o.items || [],
    }));

    return { success: true, restaurant, orders: serializedOrders };
  } catch (error) {
    console.error("Error fetching delivery orders:", error);
    return { error: "No se pudieron cargar los pedidos a domicilio." };
  }
}

export async function updateRestaurantTablesAction(restaurantId: string, tablesConfig: string) {
  try {
    await refreshUserSession();
    const auth = await verifyRestaurantOwnership(restaurantId);
    if (!auth.authorized) return { error: auth.error };

    const restaurant = await prisma.restaurant.update({
      where: { id: restaurantId },
      data: { tablesConfig }
    });

    revalidatePath(`/admin`);
    revalidatePath(`/${restaurant.slug}`);
    return { success: true };
  } catch (error) {
    console.error("Error updating tables config:", error);
    return { error: "No se pudo actualizar la configuración de mesas." };
  }
}

export async function updateRestaurantChargesConfigAction(
  restaurantId: string,
  data: {
    ivaPercent: number;
    servicePercent: number;
    deliveryCost: number;
    deliveryEnabled: boolean;
    deliveryRates?: string | null;
    ivaOnTable: boolean;
    ivaOnTakeout: boolean;
    serviceOnTable: boolean;
    serviceOnTakeout: boolean;
  }
) {
  try {
    await refreshUserSession();
    const auth = await verifyRestaurantOwnership(restaurantId);
    if (!auth.authorized) return { error: auth.error };

    const restaurant = await prisma.restaurant.update({
      where: { id: restaurantId },
      data: {
        ivaPercent: data.ivaPercent,
        servicePercent: data.servicePercent,
        deliveryCost: data.deliveryCost,
        deliveryEnabled: data.deliveryEnabled,
        deliveryRates: data.deliveryRates || null,
        ivaOnTable: data.ivaOnTable,
        ivaOnTakeout: data.ivaOnTakeout,
        serviceOnTable: data.serviceOnTable,
        serviceOnTakeout: data.serviceOnTakeout,
      }
    });

    revalidatePath(`/admin`);
    revalidatePath(`/${restaurant.slug}`);
    revalidatePath(`/ctalo/${restaurant.slug}`);
    return { success: true };
  } catch (error) {
    console.error("Error updating charges config:", error);
    return { error: "No se pudo actualizar la configuración de recargos." };
  }
}

// Password Recovery Actions
export async function requestPasswordResetAction(prevState: unknown, formData: FormData) {
  const email = formData.get("email") as string;
  if (!email) {
    return { error: "Por favor ingresa un correo electrónico." };
  }

  const cleanEmail = email.toLowerCase().trim();

  const user = await prismaControl.user.findUnique({
    where: { email: cleanEmail },
  });

  if (!user) {
    return {
      success: true,
      message: "Si tu correo está registrado, recibirás un mensaje con las instrucciones para restablecer tu contraseña.",
    };
  }

  const token = randomBytes(32).toString("hex");
  const expiry = new Date(Date.now() + 60 * 60 * 1000);

  await prismaControl.user.update({
    where: { id: user.id },
    data: {
      resetToken: token,
      resetTokenExpiry: expiry,
    },
  });

  const emailResult = await sendPasswordResetEmail(cleanEmail, token);

  if (!emailResult.success) {
    return { error: emailResult.error || "Ocurrió un error al enviar el correo de recuperación." };
  }

  return {
    success: true,
    message: "Si tu correo está registrado, recibirás un mensaje con las instrucciones para restablecer tu contraseña.",
  };
}

export async function resetPasswordAction(prevState: unknown, formData: FormData) {
  const token = formData.get("token") as string;
  const password = formData.get("password") as string;
  const confirmPassword = formData.get("confirmPassword") as string;

  if (!token) {
    return { error: "El token de recuperación es inválido o no existe." };
  }

  if (!password || !confirmPassword) {
    return { error: "Por favor complete todos los campos." };
  }

  if (password.length < 6) {
    return { error: "La contraseña debe tener al menos 6 caracteres." };
  }

  if (password !== confirmPassword) {
    return { error: "Las contraseñas no coinciden." };
  }

  const user = await prismaControl.user.findFirst({
    where: {
      resetToken: token,
      resetTokenExpiry: {
        gt: new Date(),
      },
    },
  });

  if (!user) {
    return { error: "El enlace de recuperación es inválido o ha expirado. Por favor solicita uno nuevo." };
  }

  const hashedPassword = bcrypt.hashSync(password, 10);

  await prismaControl.user.update({
    where: { id: user.id },
    data: {
      password: hashedPassword,
      resetToken: null,
      resetTokenExpiry: null,
    },
  });

  return {
    success: true,
    message: "¡Tu contraseña ha sido actualizada con éxito! Ya puedes iniciar sesión.",
  };
}

// CRM Server Actions
export async function updateRestaurantLeadStatusAction(
  restaurantId: string,
  leadStatus: string,
  nextFollowUpAt?: string | null
) {
  const isSuperAdmin = await getSuperAdminSession();
  if (!isSuperAdmin) return { error: "No autorizado. Acción reservada para SuperAdmin." };

  try {
    const dataToUpdate: Record<string, any> = { leadStatus };
    if (nextFollowUpAt !== undefined) {
      dataToUpdate.nextFollowUpAt = nextFollowUpAt ? new Date(nextFollowUpAt) : null;
    }

    let updatedTrialEndsAt: string | undefined = undefined;

    // Si se califica como EN_DEMO y la fecha de prueba está vencida o vacía, activamos automáticamente 30 días de demo
    if (leadStatus === "EN_DEMO") {
      const current = await prismaTenant.restaurant.findUnique({
        where: { id: restaurantId },
        select: { trialEndsAt: true, slug: true }
      });
      if (current && (!current.trialEndsAt || new Date(current.trialEndsAt) <= new Date())) {
        const newTrial = new Date();
        newTrial.setDate(newTrial.getDate() + 30);
        dataToUpdate.trialEndsAt = newTrial;
        dataToUpdate.isSuspended = false;
        updatedTrialEndsAt = newTrial.toISOString();

        try {
          const dateStr = newTrial.toLocaleDateString("es-EC", { year: "numeric", month: "short", day: "numeric" });
          await prismaControl.crmNote.create({
            data: {
              restaurantId,
              author: "SuperAdmin",
              content: `Calificado como DEMO ACTIVA. Se activaron 30 días de prueba iniciales (vigente hasta: ${dateStr}).`,
            }
          });
        } catch (noteErr) {
          console.warn("No se pudo registrar nota al calificar como EN_DEMO:", noteErr);
        }
      }
    }

    const updated = await prismaTenant.restaurant.update({
      where: { id: restaurantId },
      data: dataToUpdate,
    });

    revalidatePath("/super-admin");
    if (updated?.slug) {
      revalidatePath(`/${updated.slug}`);
    }
    return { success: true, updatedTrialEndsAt };
  } catch (error: any) {
    console.error("Error in updateRestaurantLeadStatusAction:", error);
    return { error: error?.message || "Error al actualizar etapa CRM del negocio." };
  }
}

export async function addCrmNoteAction(
  target: { restaurantId?: string; leadId?: string },
  content: string
) {
  const isSuperAdmin = await getSuperAdminSession();
  if (!isSuperAdmin) return { error: "No autorizado. Acción reservada para SuperAdmin." };

  if (!content.trim()) return { error: "El contenido de la nota no puede estar vacío." };

  try {
    await prismaControl.crmNote.create({
      data: {
        restaurantId: target.restaurantId || null,
        leadId: target.leadId || null,
        content: content.trim(),
        author: "SuperAdmin",
      },
    });

    revalidatePath("/super-admin");
    return { success: true };
  } catch (error: any) {
    console.error("Error in addCrmNoteAction:", error);
    return { error: error?.message || "Error al guardar nota CRM." };
  }
}

export async function createProspectLeadAction(data: {
  name: string;
  ownerName?: string;
  phone: string;
  email?: string;
  city?: string;
  notes?: string;
  nextFollowUpAt?: string;
}) {
  const isSuperAdmin = await getSuperAdminSession();
  if (!isSuperAdmin) return { error: "No autorizado. Acción reservada para SuperAdmin." };

  if (!data.name || !data.phone) {
    return { error: "El nombre del negocio y el teléfono son requeridos." };
  }

  await prismaControl.lead.create({
    data: {
      name: data.name.trim(),
      ownerName: data.ownerName?.trim() || null,
      phone: data.phone.trim(),
      email: data.email?.toLowerCase().trim() || null,
      city: data.city?.trim() || null,
      notes: data.notes?.trim() || null,
      nextFollowUpAt: data.nextFollowUpAt ? new Date(data.nextFollowUpAt) : null,
    },
  });

  revalidatePath("/super-admin");
  return { success: true };
}

export async function updateProspectLeadAction(
  leadId: string,
  data: {
    name: string;
    ownerName?: string;
    phone: string;
    email?: string;
    city?: string;
    status?: string;
    notes?: string;
    nextFollowUpAt?: string | null;
  }
) {
  const isSuperAdmin = await getSuperAdminSession();
  if (!isSuperAdmin) return { error: "No autorizado. Acción reservada para SuperAdmin." };

  await prismaControl.lead.update({
    where: { id: leadId },
    data: {
      name: data.name.trim(),
      ownerName: data.ownerName?.trim() || null,
      phone: data.phone.trim(),
      email: data.email?.toLowerCase().trim() || null,
      city: data.city?.trim() || null,
      status: data.status || "NUEVO",
      notes: data.notes?.trim() || null,
      nextFollowUpAt: data.nextFollowUpAt ? new Date(data.nextFollowUpAt) : null,
    },
  });

  revalidatePath("/super-admin");
  return { success: true };
}

export async function deleteProspectLeadAction(leadId: string) {
  const isSuperAdmin = await getSuperAdminSession();
  if (!isSuperAdmin) return { error: "No autorizado. Acción reservada para SuperAdmin." };

  await prismaControl.lead.delete({
    where: { id: leadId },
  });

  revalidatePath("/super-admin");
  return { success: true };
}

export async function convertProspectToRestaurantAction(leadId: string, password: string) {
  const isSuperAdmin = await getSuperAdminSession();
  if (!isSuperAdmin) return { error: "No autorizado. Acción reservada para SuperAdmin." };

  const lead = await prismaControl.lead.findUnique({
    where: { id: leadId },
  });

  if (!lead) return { error: "Prospecto no encontrado." };

  const email = lead.email || `lead-${lead.id.substring(0, 6)}@menuqrpro.com`;
  const ownerName = lead.ownerName || lead.name;

  const existingUser = await prismaControl.user.findUnique({
    where: { email },
  });

  if (existingUser) {
    return { error: "El correo ya está registrado en el sistema. Utiliza otro correo." };
  }

  const res = await superAdminCreateRestaurantAction({
    userName: ownerName,
    email,
    password,
    restaurantName: lead.name,
    whatsapp: lead.phone,
    province: lead.city || "Ecuador",
    canton: lead.city || "Ciudad",
    parroquia: "Centro",
    plan: "FREE",
  });

  if (res.error) return { error: res.error };

  await prismaControl.lead.update({
    where: { id: leadId },
    data: { status: "CONVERTIDO" },
  });

  revalidatePath("/super-admin");
  return { success: true };
}

// Season & Holiday Rates Server Actions
export async function createSeasonRateAction(
  restaurantId: string,
  data: {
    name: string;
    startDate: string;
    endDate: string;
    percentageBonus: number;
    fixedBonus: number;
    isHoliday: boolean;
  }
) {
  await refreshUserSession();
  const auth = await verifyRestaurantOwnership(restaurantId);
  if (!auth.authorized) return { error: auth.error };

  if (!data.name || !data.startDate || !data.endDate) {
    return { error: "El nombre de la tarifa y las fechas de inicio y fin son obligatorios." };
  }

  const rate = await prisma.seasonRate.create({
    data: {
      restaurantId,
      name: data.name.trim(),
      startDate: new Date(data.startDate),
      endDate: new Date(data.endDate),
      percentageBonus: data.percentageBonus || 0,
      fixedBonus: data.fixedBonus || 0,
      isHoliday: data.isHoliday || false,
      isActive: true,
    },
    include: {
      restaurant: { select: { slug: true } },
    },
  });

  revalidatePath("/admin");
  revalidatePath(`/${rate.restaurant.slug}`);
  return { success: true };
}

export async function updateSeasonRateAction(
  rateId: string,
  data: {
    name: string;
    startDate: string;
    endDate: string;
    percentageBonus: number;
    fixedBonus: number;
    isHoliday: boolean;
  }
) {
  await refreshUserSession();
  const rate = await prisma.seasonRate.findUnique({
    where: { id: rateId },
    select: { id: true, restaurantId: true },
  });
  if (!rate) return { error: "Tarifa no encontrada." };

  const auth = await verifyRestaurantOwnership(rate.restaurantId);
  if (!auth.authorized) return { error: auth.error };

  const updatedRate = await prisma.seasonRate.update({
    where: { id: rateId },
    data: {
      name: data.name.trim(),
      startDate: new Date(data.startDate),
      endDate: new Date(data.endDate),
      percentageBonus: data.percentageBonus || 0,
      fixedBonus: data.fixedBonus || 0,
      isHoliday: data.isHoliday || false,
    },
    include: {
      restaurant: { select: { slug: true } },
    },
  });

  revalidatePath("/admin");
  revalidatePath(`/${updatedRate.restaurant.slug}`);
  return { success: true };
}

export async function deleteSeasonRateAction(rateId: string) {
  await refreshUserSession();
  const rate = await prisma.seasonRate.findUnique({
    where: { id: rateId },
    select: { id: true, restaurantId: true },
  });
  if (!rate) return { error: "Tarifa no encontrada." };

  const auth = await verifyRestaurantOwnership(rate.restaurantId);
  if (!auth.authorized) return { error: auth.error };

  const deleted = await prisma.seasonRate.delete({
    where: { id: rateId },
    include: {
      restaurant: { select: { slug: true } },
    },
  });

  revalidatePath("/admin");
  revalidatePath(`/${deleted.restaurant.slug}`);
  return { success: true };
}

export async function toggleSeasonRateAction(rateId: string, isActive: boolean) {
  await refreshUserSession();
  const rate = await prisma.seasonRate.findUnique({
    where: { id: rateId },
    select: { id: true, restaurantId: true },
  });
  if (!rate) return { error: "Tarifa no encontrada." };

  const auth = await verifyRestaurantOwnership(rate.restaurantId);
  if (!auth.authorized) return { error: auth.error };

  const updated = await prisma.seasonRate.update({
    where: { id: rateId },
    data: { isActive },
    include: {
      restaurant: { select: { slug: true } },
    },
  });

  revalidatePath("/admin");
  revalidatePath(`/${updated.restaurant.slug}`);
  return { success: true };
}

// CRM Customer Actions
export async function createCustomerAction(data: {
  restaurantId: string;
  name: string;
  phone: string;
  email?: string;
  address?: string;
  city?: string;
  category?: string;
  notes?: string;
}) {
  await refreshUserSession();
  const auth = await verifyRestaurantOwnership(data.restaurantId);
  if (!auth.authorized) return { error: auth.error };

  try {
    const customer = await prisma.customer.create({
      data: {
        restaurantId: data.restaurantId,
        name: data.name,
        phone: data.phone,
        email: data.email || null,
        address: data.address || null,
        city: data.city || null,
        category: data.category || "NUEVO",
        notes: data.notes || null,
      },
    });

    revalidatePath("/admin");
    return { success: true, customer };
  } catch (error) {
    console.error("Error creating customer:", error);
    return { error: "No se pudo registrar el cliente." };
  }
}

export async function updateCustomerAction(
  customerId: string,
  data: {
    name?: string;
    phone?: string;
    email?: string;
    address?: string;
    city?: string;
    category?: string;
    notes?: string;
  }
) {
  await refreshUserSession();
  const customer = await prisma.customer.findUnique({
    where: { id: customerId },
    select: { id: true, restaurantId: true },
  });
  if (!customer) return { error: "Cliente no encontrado." };

  const auth = await verifyRestaurantOwnership(customer.restaurantId);
  if (!auth.authorized) return { error: auth.error };

  try {
    const updated = await prisma.customer.update({
      where: { id: customerId },
      data: {
        name: data.name,
        phone: data.phone,
        email: data.email || null,
        address: data.address || null,
        city: data.city || null,
        category: data.category,
        notes: data.notes || null,
      },
    });

    revalidatePath("/admin");
    return { success: true, customer: updated };
  } catch (error) {
    console.error("Error updating customer:", error);
    return { error: "No se pudo actualizar el cliente." };
  }
}

/**
 * Agrega una nota cronológica de evolución / consulta clínica al expediente del paciente
 */
export async function addCustomerEvolutionNoteAction(
  customerId: string,
  data: {
    note: string;
    author?: string;
  }
) {
  await refreshUserSession();
  const customer = await prisma.customer.findUnique({
    where: { id: customerId },
    select: { id: true, restaurantId: true, notes: true },
  });
  if (!customer) return { error: "Cliente / Paciente no encontrado." };

  const auth = await verifyRestaurantOwnership(customer.restaurantId);
  if (!auth.authorized) return { error: auth.error };

  const noteText = (data.note || "").trim();
  if (!noteText) {
    return { error: "La nota de consulta no puede estar vacía." };
  }

  try {
    let meta: any = {};
    if (customer.notes) {
      try {
        const trimmed = customer.notes.trim();
        if (trimmed.startsWith("{") && trimmed.endsWith("}")) {
          meta = JSON.parse(trimmed);
        } else {
          meta = { customNotes: customer.notes };
        }
      } catch {
        meta = { customNotes: customer.notes };
      }
    }

    const newNote = {
      id: `evo-${Date.now()}-${Math.random().toString(36).substring(2, 7)}`,
      date: new Date().toISOString(),
      author: (data.author || "Especialista").trim(),
      note: noteText,
    };

    const existingNotes = Array.isArray(meta.evolutionNotes) ? meta.evolutionNotes : [];
    meta.evolutionNotes = [newNote, ...existingNotes];

    const updated = await prisma.customer.update({
      where: { id: customerId },
      data: {
        notes: JSON.stringify(meta),
      },
    });

    revalidatePath("/admin");
    return { success: true, newNote, evolutionNotes: meta.evolutionNotes, customer: updated };
  } catch (error: any) {
    console.error("Error adding customer evolution note:", error);
    return { error: "No se pudo guardar la nota de evolución." };
  }
}

export async function deleteCustomerAction(customerId: string) {
  await refreshUserSession();
  const customer = await prisma.customer.findUnique({
    where: { id: customerId },
    select: { id: true, restaurantId: true },
  });
  if (!customer) return { error: "Cliente no encontrado." };

  const auth = await verifyRestaurantOwnership(customer.restaurantId);
  if (!auth.authorized) return { error: auth.error };

  try {
    await prisma.customer.delete({
      where: { id: customerId },
    });

    revalidatePath("/admin");
    return { success: true };
  } catch (error) {
    console.error("Error deleting customer:", error);
    return { error: "No se pudo eliminar el cliente." };
  }
}

export async function importCustomersAction(
  restaurantId: string,
  customers: {
    name: string;
    phone: string;
    email?: string;
    address?: string;
    city?: string;
    category?: string;
    notes?: string;
  }[]
) {
  await refreshUserSession();
  const auth = await verifyRestaurantOwnership(restaurantId);
  if (!auth.authorized) return { error: auth.error };

  let importedCount = 0;
  let updatedCount = 0;

  try {
    for (const item of customers) {
      if (!item.name || !item.phone) continue;
      const cleanPhone = item.phone.trim();
      if (!cleanPhone) continue;

      const existing = await prisma.customer.findFirst({
        where: { restaurantId, phone: cleanPhone },
      });

      if (existing) {
        await prisma.customer.update({
          where: { id: existing.id },
          data: {
            name: item.name.trim() || existing.name,
            email: item.email?.trim() || existing.email,
            address: item.address?.trim() || existing.address,
            city: item.city?.trim() || existing.city,
            notes: item.notes?.trim() || existing.notes,
          },
        });
        updatedCount++;
      } else {
        await prisma.customer.create({
          data: {
            restaurantId,
            name: item.name.trim(),
            phone: cleanPhone,
            email: item.email?.trim() || null,
            address: item.address?.trim() || null,
            city: item.city?.trim() || null,
            category: item.category || "NUEVO",
            notes: item.notes?.trim() || null,
          },
        });
        importedCount++;
      }
    }

    revalidatePath("/admin");
    return { success: true, importedCount, updatedCount };
  } catch (error) {
    console.error("Error importing customers:", error);
    return { error: "Ocurrió un error al importar la lista de contactos." };
  }
}

// Coupon System Server Actions
export async function getRestaurantCouponsAction(restaurantId: string) {
  try {
    const auth = await verifyRestaurantOwnership(restaurantId);
    if (!auth.authorized) return { coupons: [], error: auth.error };

    const coupons = await prisma.coupon.findMany({
      where: { restaurantId },
      orderBy: { createdAt: "desc" },
    });
    return { coupons };
  } catch (error: any) {
    console.error("Error fetching coupons:", error);
    return { coupons: [], error: error?.message || "No se pudieron obtener los cupones." };
  }
}

export async function createCouponAction(
  restaurantId: string,
  data: {
    code: string;
    discountType: "PERCENTAGE" | "FIXED";
    discountValue: number;
    minOrder?: number;
    maxUses?: number | null;
    expiresAt?: string | null;
  }
) {
  try {
    await refreshUserSession();
    const auth = await verifyRestaurantOwnership(restaurantId);
    if (!auth.authorized) return { error: auth.error };

    const cleanCode = data.code.trim().toUpperCase();

    if (!cleanCode) {
      return { error: "El código del cupón es obligatorio." };
    }

    if (data.discountValue <= 0) {
      return { error: "El valor del descuento debe ser mayor a 0." };
    }

    if (data.discountType === "PERCENTAGE" && data.discountValue > 100) {
      return { error: "El porcentaje de descuento no puede ser mayor al 100%." };
    }

    const existing = await prisma.coupon.findFirst({
      where: {
        restaurantId,
        code: cleanCode,
      },
    });

    if (existing) {
      return { error: `Ya existe un cupón con el código "${cleanCode}" para este restaurante.` };
    }

    let parsedExpiresAt: Date | null = null;
    if (data.expiresAt && typeof data.expiresAt === "string" && data.expiresAt.trim() !== "") {
      const d = new Date(data.expiresAt);
      if (!isNaN(d.getTime())) {
        parsedExpiresAt = d;
      }
    }

    const coupon = await prisma.coupon.create({
      data: {
        restaurantId,
        code: cleanCode,
        discountType: data.discountType,
        discountValue: Number(data.discountValue),
        minOrder: Number(data.minOrder) || 0,
        maxUses: data.maxUses ? Math.max(1, Number(data.maxUses)) : null,
        expiresAt: parsedExpiresAt,
      },
    });

    revalidatePath("/admin");
    return { success: true, coupon };
  } catch (error: any) {
    console.error("Error creating coupon:", error);
    return { error: error?.message || "No se pudo crear el cupón de descuento." };
  }
}

export async function deleteCouponAction(couponId: string, restaurantId: string) {
  try {
    await refreshUserSession();
    const auth = await verifyRestaurantOwnership(restaurantId);
    if (!auth.authorized) return { error: auth.error };

    await prisma.coupon.deleteMany({
      where: { id: couponId, restaurantId },
    });
    revalidatePath("/admin");
    return { success: true };
  } catch (error: any) {
    console.error("Error deleting coupon:", error);
    return { error: error?.message || "No se pudo eliminar el cupón." };
  }
}

export async function toggleCouponStatusAction(couponId: string, restaurantId: string) {
  try {
    await refreshUserSession();
    const auth = await verifyRestaurantOwnership(restaurantId);
    if (!auth.authorized) return { error: auth.error };

    const coupon = await prisma.coupon.findFirst({
      where: { id: couponId, restaurantId },
    });
    if (!coupon) return { error: "Cupón no encontrado." };

    await prisma.coupon.update({
      where: { id: couponId },
      data: { isActive: !coupon.isActive },
    });
    revalidatePath("/admin");
    return { success: true };
  } catch (error: any) {
    console.error("Error toggling coupon status:", error);
    return { error: error?.message || "No se pudo actualizar el estado del cupón." };
  }
}

export async function validateCouponAction(restaurantId: string, code: string, subtotal: number) {
  const cleanCode = code.trim().toUpperCase();
  if (!cleanCode) return { error: "Ingresa un código de cupón." };

  try {
    const coupon = await prisma.coupon.findFirst({
      where: {
        restaurantId,
        code: cleanCode,
      },
    });

    if (!coupon || !coupon.isActive) {
      // 2. Si no se encontró en cupones regulares, buscar en RuletaGiro
      const giroDelegate = (prisma as any).ruletaGiro;
      const ruletaGiro = giroDelegate?.findFirst
        ? await giroDelegate.findFirst({
            where: {
              restaurantId,
              codigoCupon: cleanCode,
            },
          })
        : null;

      if (ruletaGiro) {
        if (ruletaGiro.estado === "CANJEADO") {
          return { error: `Este cupón de la ruleta (${cleanCode}) ya fue canjeado.` };
        }
        if (ruletaGiro.estado === "EXPIRADO" || new Date() > new Date(ruletaGiro.fechaExpiracion)) {
          return { error: `Este cupón de la ruleta ha expirado.` };
        }

        let discountAmount = 0;
        let discountType = "PERCENTAGE";
        let discountValue = Number(ruletaGiro.premioValor) || 0;

        if (ruletaGiro.premioTipo === "monto") {
          discountType = "FIXED";
          discountAmount = Math.min(subtotal, discountValue);
        } else if (ruletaGiro.premioTipo === "descuento") {
          discountType = "PERCENTAGE";
          if (discountValue <= 0) {
            const match = ruletaGiro.premioLabel.match(/(\d+)%/);
            discountValue = match ? Number(match[1]) : 10;
          }
          discountAmount = (subtotal * discountValue) / 100;
        } else {
          // Postre, bebida, 2x1, producto de regalo
          discountType = "GIFT";
          discountAmount = 0;
        }

        return {
          success: true,
          coupon: {
            code: ruletaGiro.codigoCupon,
            discountType,
            discountValue,
            discountAmount: Number(discountAmount.toFixed(2)),
            label: ruletaGiro.premioLabel,
          },
        };
      }

      return { error: "El cupón ingresado no existe o no es válido para este restaurante." };
    }

    if (coupon.expiresAt && new Date() > new Date(coupon.expiresAt)) {
      return { error: "El cupón ha expirado." };
    }

    if (coupon.maxUses !== null && coupon.usedCount >= coupon.maxUses) {
      return { error: "El cupón ha alcanzado su límite máximo de usos." };
    }

    if (subtotal < coupon.minOrder) {
      return {
        error: `Este cupón requiere un consumo mínimo de $${coupon.minOrder.toFixed(2)}. Tu subtotal actual es de $${subtotal.toFixed(2)}.`,
      };
    }

    let discountAmount = 0;
    if (coupon.discountType === "PERCENTAGE") {
      discountAmount = (subtotal * coupon.discountValue) / 100;
    } else {
      discountAmount = Math.min(subtotal, coupon.discountValue);
    }

    return {
      success: true,
      coupon: {
        code: coupon.code,
        discountType: coupon.discountType,
        discountValue: coupon.discountValue,
        discountAmount: Number(discountAmount.toFixed(2)),
      },
    };
  } catch (error: any) {
    console.error("Error validating coupon:", error);
    return { error: error?.message || "No se pudo validar el cupón." };
  }
}

/**
 * Retrieves aggregated visit/traffic analytics for a restaurant
 */
export async function getRestaurantVisitStatsAction(restaurantId: string) {
  try {
    const auth = await verifyRestaurantOwnership(restaurantId);
    if (!auth.authorized) {
      return { error: auth.error || "No autorizado para ver estadísticas de este restaurante." };
    }

    const startOfToday = new Date();
    startOfToday.setHours(0, 0, 0, 0);

    const sevenDaysAgo = new Date();
    sevenDaysAgo.setDate(sevenDaysAgo.getDate() - 7);

    const thirtyDaysAgo = new Date();
    thirtyDaysAgo.setDate(thirtyDaysAgo.getDate() - 30);

    const [totalVisits, todayVisits, weekVisits, monthVisits] = await Promise.all([
      prismaTenant.analyticsEvent.count({
        where: {
          restaurantId,
          eventType: { in: ["RESTAURANT_VIEW", "MENU_VIEW", "QR_SCAN"] },
        },
      }),
      prismaTenant.analyticsEvent.count({
        where: {
          restaurantId,
          eventType: { in: ["RESTAURANT_VIEW", "MENU_VIEW", "QR_SCAN"] },
          createdAt: { gte: startOfToday },
        },
      }),
      prismaTenant.analyticsEvent.count({
        where: {
          restaurantId,
          eventType: { in: ["RESTAURANT_VIEW", "MENU_VIEW", "QR_SCAN"] },
          createdAt: { gte: sevenDaysAgo },
        },
      }),
      prismaTenant.analyticsEvent.count({
        where: {
          restaurantId,
          eventType: { in: ["RESTAURANT_VIEW", "MENU_VIEW", "QR_SCAN"] },
          createdAt: { gte: thirtyDaysAgo },
        },
      }),
    ]);

    return {
      success: true,
      stats: {
        total: totalVisits,
        today: todayVisits,
        week: weekVisits,
        month: monthVisits,
      },
    };
  } catch (error: any) {
    console.error("Error fetching visit stats:", error);
    return { error: "No se pudieron obtener las estadísticas de visitas." };
  }
}

/**
 * Alterna entre Modo Pruebas (Sandbox) y Modo Real (Producción)
 */
export async function toggleRestaurantTestModeAction(restaurantId: string, testMode: boolean) {
  try {
    const auth = await verifyRestaurantOwnership(restaurantId);
    if (!auth.authorized) {
      return { error: auth.error || "No autorizado para cambiar el modo del restaurante." };
    }

    await prismaTenant.restaurant.update({
      where: { id: restaurantId },
      data: { testMode },
    });

    revalidatePath("/admin");
    return { success: true, testMode };
  } catch (error: any) {
    console.error("Error al alternar modo de pruebas:", error);
    return { error: error?.message || "No se pudo actualizar el modo del restaurante." };
  }
}

/**
 * Elimina de forma segura y permanente los datos de prueba (pedidos y analítica de prueba)
 * SIN tocar menús, platos, camareros, logos ni configuraciones.
 */
export async function purgeTestDataAction(restaurantId: string) {
  try {
    const auth = await verifyRestaurantOwnership(restaurantId);
    if (!auth.authorized) {
      return { error: auth.error || "No autorizado para purgar datos de este restaurante." };
    }

    // 1. Eliminar pedidos de prueba en PostgreSQL pool (cascada a pedido_items)
    await pool.query(
      `DELETE FROM pedidos WHERE negocio_id = $1 AND (es_prueba = true OR es_prueba IS NULL)`,
      [restaurantId]
    );

    // 2. Eliminar órdenes de prueba en Prisma (cascada a OrderItem y TableSessionOrder)
    await prismaTenant.order.deleteMany({
      where: {
        restaurantId,
        isTest: true,
      },
    });

    // 3. Eliminar eventos de analítica de prueba en Prisma
    await prismaTenant.analyticsEvent.deleteMany({
      where: {
        restaurantId,
        isTest: true,
      },
    });

    // 4. Eliminar sesiones de mesa de prueba
    await prismaTenant.tableSession.deleteMany({
      where: {
        restaurantId,
        isTest: true,
      },
    });

    revalidatePath("/admin");
    return { success: true };
  } catch (error: any) {
    console.error("Error al purgar datos de prueba:", error);
    return { error: error?.message || "No se pudieron eliminar los datos de prueba." };
  }
}

/**
 * Genera el paquete de datos completo para exportar el respaldo a Excel (.xlsx)
 */
export async function getComprehensiveBusinessBackupAction(
  restaurantId: string,
  filter?: "REAL" | "TEST" | "ALL"
) {
  try {
    const auth = await verifyRestaurantOwnership(restaurantId);
    if (!auth.authorized) {
      return { error: auth.error || "No autorizado." };
    }

    const mode = filter || "ALL";
    const orderWhere: any = { restaurantId };
    if (mode === "REAL") orderWhere.isTest = false;
    if (mode === "TEST") orderWhere.isTest = true;

    const [orders, analyticsEvents, waiterResults] = await Promise.all([
      prismaTenant.order.findMany({
        where: orderWhere,
        orderBy: { createdAt: "desc" },
        include: { items: true },
      }),
      prismaTenant.analyticsEvent.findMany({
        where: {
          restaurantId,
          ...(mode === "REAL" ? { isTest: false } : mode === "TEST" ? { isTest: true } : {}),
        },
        orderBy: { createdAt: "desc" },
        take: 3000,
      }),
      pool.query(
        `SELECT 
          c.nombre as camarero_nombre,
          COUNT(p.id)::int as total_pedidos,
          COALESCE(SUM(p.total), 0)::float as total_facturado,
          COUNT(DISTINCT p.mesa)::int as mesas_atendidas
        FROM camareros c
        LEFT JOIN pedidos p ON p.camarero_id = c.id 
          AND p.negocio_id = $1 
          AND p.estado != 'cancelado'
          ${mode === "REAL" ? "AND (p.es_prueba IS FALSE OR p.es_prueba IS NULL)" : mode === "TEST" ? "AND p.es_prueba = true" : ""}
        WHERE c.negocio_id = $1
        GROUP BY c.id, c.nombre
        ORDER BY total_facturado DESC`,
        [restaurantId]
      ),
    ]);

    return {
      success: true,
      orders: orders.map((o) => ({
        id: o.id,
        orderNumber: o.orderNumber,
        createdAt: o.createdAt.toISOString(),
        tableName: o.tableName,
        customerName: o.customerName || "Cliente en Mesa",
        customerPhone: o.customerPhone || "N/A",
        status: o.status,
        subtotal: o.subtotal,
        iva: o.iva,
        serviceCharge: o.serviceCharge,
        tip: o.tip,
        deliveryCost: o.deliveryCost,
        discountAmount: o.discountAmount,
        total: o.total,
        paymentMethod: o.paymentMethod,
        isTest: o.isTest,
        items: o.items.map((i) => ({
          dishName: i.dishName,
          price: i.price,
          quantity: i.quantity,
          subtotal: i.price * i.quantity,
        })),
      })),
      waiters: waiterResults.rows,
      analytics: analyticsEvents.map((a) => ({
        id: a.id,
        eventType: a.eventType,
        isTest: a.isTest,
        createdAt: a.createdAt.toISOString(),
      })),
    };
  } catch (error: any) {
    console.error("Error obteniendo datos de respaldo:", error);
    return { error: error?.message || "Error al obtener los datos de respaldo." };
  }
}

export async function toggleRestaurantSuspensionAction(
  restaurantId: string,
  isSuspended: boolean,
  reason?: string
) {
  const isSuperAdmin = await getSuperAdminSession();
  if (!isSuperAdmin) {
    return { error: "No autorizado. Acción reservada para SuperAdmin." };
  }

  try {
    const updated = await prismaTenant.restaurant.update({
      where: { id: restaurantId },
      data: {
        isSuspended,
        suspendedReason: reason || null,
      },
    });

    revalidatePath("/super-admin");
    revalidatePath(`/${updated.slug}`);
    revalidatePath(`/ctalo/${updated.slug}`);
    return { success: true, isSuspended: updated.isSuspended };
  } catch (error: any) {
    console.error("Error toggling restaurant suspension:", error);
    return { error: error?.message || "Error al actualizar estado de suspensión del restaurante." };
  }
}

export async function createEliteTaskAction(data: {
  restaurantId: string;
  title: string;
  description?: string;
  requestType: string;
  priority: string;
  dueDate?: string;
  notes?: string;
}) {
  const isSuperAdmin = await getSuperAdminSession();
  if (!isSuperAdmin) {
    return { error: "No autorizado. Acción reservada para SuperAdmin." };
  }

  try {
    const task = await prismaTenant.eliteTask.create({
      data: {
        restaurantId: data.restaurantId,
        title: data.title,
        description: data.description || null,
        requestType: data.requestType || "CARGA_MENU",
        priority: data.priority || "MEDIA",
        status: "PENDIENTE",
        dueDate: data.dueDate ? new Date(data.dueDate) : null,
        notes: data.notes || null,
      },
      include: {
        restaurant: {
          select: { id: true, name: true, slug: true, plan: true },
        },
      },
    });

    revalidatePath("/super-admin");
    return { success: true, task };
  } catch (error: any) {
    console.error("Error creating elite task:", error);
    return { error: error?.message || "Error al crear tarea de soporte Elite." };
  }
}

export async function updateEliteTaskStatusAction(
  taskId: string,
  status: "PENDIENTE" | "EN_PROCESO" | "COMPLETADO",
  notes?: string
) {
  const isSuperAdmin = await getSuperAdminSession();
  if (!isSuperAdmin) {
    return { error: "No autorizado. Acción reservada para SuperAdmin." };
  }

  try {
    const isCompleted = status === "COMPLETADO";
    const updateData: any = {
      status,
      completedAt: isCompleted ? new Date() : null,
    };
    if (notes !== undefined) {
      updateData.notes = notes;
    }

    const task = await prismaTenant.eliteTask.update({
      where: { id: taskId },
      data: updateData,
    });

    if (isCompleted) {
      await prismaTenant.restaurant.update({
        where: { id: task.restaurantId },
        data: { lastMaintenanceAt: new Date() },
      });
    }

    revalidatePath("/super-admin");
    return { success: true, task };
  } catch (error: any) {
    console.error("Error updating elite task status:", error);
    return { error: error?.message || "Error al actualizar estado de la tarea Elite." };
  }
}

export async function deleteEliteTaskAction(taskId: string) {
  const isSuperAdmin = await getSuperAdminSession();
  if (!isSuperAdmin) {
    return { error: "No autorizado. Acción reservada para SuperAdmin." };
  }

  try {
    await prismaTenant.eliteTask.delete({
      where: { id: taskId },
    });

    revalidatePath("/super-admin");
    return { success: true };
  } catch (error: any) {
    console.error("Error deleting elite task:", error);
    return { error: error?.message || "Error al eliminar tarea Elite." };
  }
}

export async function superAdminToggleRestaurantModuleAction(
  restaurantId: string,
  moduleKey: "inventory" | "caja" | "ruleta",
  enable: boolean
) {
  const isSuperAdmin = await getSuperAdminSession();
  if (!isSuperAdmin) {
    return { error: "No autorizado. Acción reservada para SuperAdmin." };
  }

  if (!restaurantId || !moduleKey) {
    return { error: "Parámetros incompletos para actualizar módulo." };
  }

  try {
    const restaurant = await prismaTenant.restaurant.findUnique({
      where: { id: restaurantId },
      select: { id: true, slug: true, customLabels: true }
    });

    if (!restaurant) {
      return { error: "Negocio no encontrado." };
    }

    let customObj: any = {};
    if (restaurant.customLabels) {
      try {
        customObj = typeof restaurant.customLabels === "string" 
          ? JSON.parse(restaurant.customLabels) 
          : restaurant.customLabels;
      } catch (e) {
        customObj = {};
      }
    }

    let disabledModules: string[] = Array.isArray(customObj.disabledModules) 
      ? [...customObj.disabledModules] 
      : [];

    if (enable) {
      // Remove from disabledModules to activate
      disabledModules = disabledModules.filter((m) => m !== moduleKey);
    } else {
      // Add to disabledModules to deactivate
      if (!disabledModules.includes(moduleKey)) {
        disabledModules.push(moduleKey);
      }
    }

    customObj.disabledModules = disabledModules;

    const isInventoryOn = !disabledModules.includes("inventory");

    // Si Bodega (inventory) está habilitada en Super Admin,
    // garantizar que todos los platos comerciales (no servicios) tengan trackStock: true
    // y stock no nulo (mínimo 0) para que el inventario funcione de inmediato sin depender de Caja POS.
    if (isInventoryOn) {
      await prismaTenant.dish.updateMany({
        where: {
          restaurantId,
          isService: false,
          stock: null,
        },
        data: {
          stock: 0,
          trackStock: true,
        },
      });
      await prismaTenant.dish.updateMany({
        where: {
          restaurantId,
          isService: false,
          trackStock: false,
        },
        data: {
          trackStock: true,
        },
      });
    }

    await prismaTenant.restaurant.update({
      where: { id: restaurantId },
      data: {
        customLabels: JSON.stringify(customObj)
      }
    });

    revalidatePath("/super-admin");
    revalidatePath("/admin");
    revalidatePath("/caja");
    revalidatePath(`/${restaurant.slug}`);

    return { 
      success: true, 
      restaurantId, 
      moduleKey, 
      enabled: enable,
      disabledModules 
    };
  } catch (error: any) {
    console.error("Error in superAdminToggleRestaurantModuleAction:", error);
    return { error: error?.message || "Error al actualizar módulo en el negocio." };
  }
}

/**
 * ==========================================
 * EXPEDIENTE TÉCNICO Y CLÍNICO (VERTICAL CITAS)
 * ==========================================
 */

/**
 * Sube una foto para el expediente clínico/estético de la vertical citas
 */
export async function uploadCitasExpedientePhotoAction(
  formData: FormData
): Promise<{ success: boolean; url?: string; error?: string }> {
  try {
    await refreshUserSession();
    const file = formData.get("file") as File | null;
    if (!file || file.size === 0) {
      return { success: false, error: "No se proporcionó un archivo de imagen válido." };
    }
    const uploadedUrl = await saveUploadedFile(file);
    if (!uploadedUrl) {
      return {
        success: false,
        error: "No se pudo guardar la imagen (formato no permitido o tamaño mayor a 5MB).",
      };
    }
    return { success: true, url: uploadedUrl };
  } catch (err: any) {
    console.error("Error uploading citas photo:", err);
    return { success: false, error: err?.message || "Error al subir foto de expediente." };
  }
}

/**
 * Obtiene el historial de atenciones / citas de un paciente en la vertical citas
 */
export async function getCustomerCitasHistoryAction(restaurantId: string, phone: string) {
  try {
    await refreshUserSession();
    const auth = await verifyRestaurantOwnership(restaurantId);
    if (!auth.authorized) return { success: false, error: auth.error };

    const rawPhone = String(phone || "").trim();
    const cleanPhone = rawPhone.replace(/\D/g, "");
    if (!cleanPhone && !rawPhone) {
      return { success: true, appointments: [] };
    }

    await ensureDbTables();
    const { rows } = await pool.query(
      `SELECT id, mesa, estado, total::float as total, created_at, cliente_nombre, cliente_telefono, metadata
       FROM pedidos
       WHERE negocio_id = $1 
         AND vertical = 'citas'
         AND (
           cliente_telefono = $2 
           OR regexp_replace(COALESCE(cliente_telefono, ''), '\\D', '', 'g') = $3
         )
       ORDER BY created_at DESC
       LIMIT 50`,
      [restaurantId, rawPhone, cleanPhone]
    );

    const appointments = rows.map((r: any) => {
      let meta: any = {};
      try {
        meta = typeof r.metadata === "string" ? JSON.parse(r.metadata) : (r.metadata || {});
      } catch {}
      return {
        id: r.id,
        estado: r.estado,
        total: r.total,
        createdAt: r.created_at,
        fechaCita: meta.fecha_cita || null,
        horaCita: meta.hora_cita || null,
        servicioNombre: meta.servicio_nombre || "Servicio",
        especialistaNombre: meta.especialista_nombre || "Profesional",
        duracionMin: meta.duracion_min || 30,
        notasCita: meta.notas_cita || "",
        notasInternas: meta.notas_internas || "",
        cobradoEnCaja: Boolean(meta.cobrado_en_caja),
      };
    });

    return { success: true, appointments };
  } catch (err: any) {
    console.error("Error fetching patient appointments history:", err);
    return { success: false, error: err?.message || "Error al consultar historial del paciente." };
  }
}

/**
 * Guarda una nueva nota de evolución/técnica en el expediente del paciente
 */
export async function savePatientClinicalNoteAction(
  restaurantId: string,
  customerId: string,
  noteData: {
    note: string;
    specialistName?: string;
    beforePhoto?: string | null;
    afterPhoto?: string | null;
  }
) {
  try {
    await refreshUserSession();
    const auth = await verifyRestaurantOwnership(restaurantId);
    if (!auth.authorized) return { success: false, error: auth.error };

    const customer = await prisma.customer.findUnique({
      where: { id: customerId },
      select: { id: true, notes: true, restaurantId: true },
    });
    if (!customer || customer.restaurantId !== restaurantId) {
      return { success: false, error: "Paciente no encontrado." };
    }

    let meta: any = {};
    try {
      meta = typeof customer.notes === "string" ? JSON.parse(customer.notes) : {};
    } catch {
      meta = { customNotes: customer.notes || "" };
    }

    const clinicalNotes = Array.isArray(meta.clinicalNotes) ? meta.clinicalNotes : [];
    const newNote = {
      id: `note_${Date.now()}_${Math.random().toString(36).substring(2, 6)}`,
      date: new Date().toISOString(),
      note: noteData.note.trim(),
      specialistName: noteData.specialistName?.trim() || "Especialista",
      beforePhoto: noteData.beforePhoto || null,
      afterPhoto: noteData.afterPhoto || null,
      createdAt: new Date().toISOString(),
    };

    clinicalNotes.unshift(newNote);
    meta.clinicalNotes = clinicalNotes;

    const updated = await prisma.customer.update({
      where: { id: customerId },
      data: {
        notes: JSON.stringify(meta),
      },
    });

    revalidatePath("/admin");
    return { success: true, clinicalNotes, customer: updated };
  } catch (err: any) {
    console.error("Error saving patient clinical note:", err);
    return { success: false, error: err?.message || "Error al registrar nota clínica." };
  }
}


