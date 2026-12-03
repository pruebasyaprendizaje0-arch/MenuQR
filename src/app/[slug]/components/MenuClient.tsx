"use client";

import { useState, useRef, useEffect, useMemo, useCallback } from "react";
import Link from "next/link";
import { createOrderAction, updateLogoDirectAction, updateCoverDirectAction, validateCouponAction } from "@/lib/actions";
import {
  PendingCheckoutAttempt,
  savePendingAttemptToStorage,
  loadPendingAttemptFromStorage,
  clearPendingAttemptFromStorage,
  processCheckoutAttemptResult,
  executeKdsDispatch,
  runPreCheckoutStockCheck,
  raceCreateOrderWithTimeout,
  CREATE_ORDER_TIMEOUT_MS,
  CREATE_ORDER_TIMEOUT_RECOVERY_MESSAGE,
  KdsDispatchPayload,
} from "@/lib/checkout-recovery";
import { SmartLogo, SmartCover } from "@/components/SmartImage";
import { compressImageToWebP } from "@/lib/image";
import { isRestaurantOpen, parseWeeklySchedule, WeeklySchedule } from "@/lib/schedule";
import { parseDishImages, getPrimaryDishImage } from "@/lib/dish-images";
import { BusinessCompactFooter } from "@/components/footer/BusinessCompactFooter";
import { syncTableOrderToPass } from "@/lib/ubicame-pass";
import { buildPricingSnapshot, calculateV4OrderTotals } from "@/lib/order-pricing";
import {
  getTableFinalizedModalState,
  getTableOrderStatusPresentation,
  type TableFinalizedModalState,
} from "@/lib/table-order-presentation";
import { 
  Utensils, 
  ShoppingCart, 
  Send, 
  Plus, 
  Minus, 
  Trash2, 
  QrCode, 
  DollarSign,
  MapPin,
  Truck,
  MessageSquare,
  LogOut,
  Sparkles,
  Clock,
  Phone,
  Globe,
  Store,
  BookOpen,
  Share2,
  Check,
  Camera,
  Upload,
  Loader2,
  Tag,
  ChevronDown,
  ChevronUp,
  CalendarCheck,
  Gift,
  Star,
  ArrowRight,
  Zap,
  Bell,
  X,
  CreditCard,
  ShieldCheck,
  ShoppingBag,
  Flame,
  Copy,
  ExternalLink,
  Heart,
} from "lucide-react";
import { SplitBillModal } from "./SplitBillModal";
import { sanitizeMapEmbedUrl } from "@/lib/map-utils";
import RuletaNegocio from "@/components/Ruleta/RuletaNegocio";
import { getBusinessLabels } from "@/lib/business-labels";
import { parseTableFromUrl } from "@/lib/table-token";
import { SmartExitButton } from "@/components/public/SmartExitButton";
import { GalleryCarousel } from "@/components/public/GalleryCarousel";
import { FloatingWhatsAppButton } from "@/components/public/FloatingWhatsAppButton";
import { BusinessCampaignSection } from "@/components/public/BusinessCampaignSection";
import { BusinessCampaignData } from "@/lib/campaign-types";
import { calculateItemPromoPrice } from "@/lib/campaign-utils";
import { normalizeSlug } from "@/lib/seo";

export interface DishModifierOptionItem {
  id: string;
  name: string;
  extraPrice: number;
}

export interface DishModifierGroupItem {
  id: string;
  name: string;
  minSelect: number;
  maxSelect: number;
  isRequired?: boolean;
  options: DishModifierOptionItem[];
}

export interface SelectedModifier {
  groupId: string;
  groupName: string;
  optionId: string;
  optionName: string;
  extraPrice: number;
}

type Dish = {
  id: string;
  name: string;
  slug?: string | null;
  description: string | null;
  price: number;
  imageUrl: string | null;
  isAvailable: boolean;
  stock?: number | null;
  minStock?: number | null;
  trackStock?: boolean;
  modifierGroups?: DishModifierGroupItem[];
};

type Category = {
  id: string;
  name: string;
  order: number;
  imageAspectRatio?: string | null;
  dishes: Dish[];
};

type Restaurant = {
  id: string;
  slug: string;
  name: string;
  logoUrl: string | null;
  coverUrl: string | null;
  isOwner?: boolean;
  businessType?: string | null;
  customLabels?: string | null;
  paymentQrUrl: string | null;
  whatsappNumber: string;
  themeColor: string;
  instagram: string | null;
  facebook: string | null;
  tiktok: string | null;
  address: string | null;
  slogan: string | null;
  description: string | null;
  locality: string | null;
  schedule: string | null;
  specialty: string | null;
  services: string | null;
  contactNumbers: string | null;
  ubicameUrl: string | null;
  reservationUrl?: string | null;
  mapEmbedUrl?: string | null;
  city?: string | null;
  province?: string | null;
  priceRange?: string | null;
  googleBusinessUrl?: string | null;
  structuredSchedule?: string | null;
  localSchedule?: string | null;
  deliverySchedule?: string | null;
  blockedDates?: string | null;
  tablesConfig: string;
  ivaPercent: number;
  servicePercent: number;
  deliveryCost: number;
  deliveryEnabled: boolean;
  deliveryRates?: string | null;
  bankName: string | null;
  bankAccountType: string | null;
  bankAccountNumber: string | null;
  bankAccountName: string | null;
  bankAccountDocument: string | null;
  bankAccountEmail: string | null;
  ivaOnTable: boolean;
  ivaOnTakeout: boolean;
  serviceOnTable: boolean;
  serviceOnTakeout: boolean;
  categories: Category[];
  seasonRates?: {
    id: string;
    name: string;
    startDate: string;
    endDate: string;
    percentageBonus: number;
    fixedBonus: number;
    isHoliday: boolean;
    isActive: boolean;
  }[];
  galleryImages?: string[] | null;
  campaigns?: BusinessCampaignData[] | null;
};

interface CartItem {
  itemKey?: string;
  dish: Dish;
  quantity: number;
  unitPrice?: number;
  selectedModifiers?: SelectedModifier[];
  modifiersNotes?: string;
}

function getMapIframeSrc(
  mapEmbedUrl?: string | null, 
  address?: string | null, 
  ubicameUrl?: string | null,
  googleBusinessUrl?: string | null,
  restaurantName?: string | null,
  city?: string | null,
  province?: string | null
): string | null {
  const sanitized = sanitizeMapEmbedUrl(mapEmbedUrl);
  if (sanitized) {
    return sanitized;
  }

  // Una ficha de Google Maps aporta el nombre del comercio, por lo que es
  // más fiable que convertir una dirección textual en un punto del mapa.
  const sanitizedGoogleBusiness = sanitizeMapEmbedUrl(googleBusinessUrl);
  if (sanitizedGoogleBusiness) {
    return sanitizedGoogleBusiness;
  }

  if (ubicameUrl && ubicameUrl.trim()) {
    const sanitizedUbicame = sanitizeMapEmbedUrl(ubicameUrl);
    if (sanitizedUbicame) return sanitizedUbicame;
  }

  if (address && address.trim()) {
    const queryParts = [address.trim()];
    if (city && !address.toLowerCase().includes(city.toLowerCase())) queryParts.push(city);
    if (province && !address.toLowerCase().includes(province.toLowerCase())) queryParts.push(province);
    queryParts.push("Ecuador");
    return `https://maps.google.com/maps?q=${encodeURIComponent(queryParts.join(", "))}&t=&z=15&ie=UTF8&iwloc=&output=embed`;
  }

  if (restaurantName && (city || province)) {
    const queryParts = [restaurantName, city, province, "Ecuador"].filter(Boolean);
    return `https://maps.google.com/maps?q=${encodeURIComponent(queryParts.join(", "))}&t=&z=15&ie=UTF8&iwloc=&output=embed`;
  }

  return null;
}

const formatPrice = (price: unknown): string => {
  const numericPrice = Number(price);
  return Number.isFinite(numericPrice) ? numericPrice.toFixed(2) : "0.00";
};

function ExpandableDescription({
  description,
  defaultText = "Nuestra receta clásica seleccionada.",
  className = "text-slate-400 text-xs mt-1.5 leading-relaxed",
  themeColor,
  threshold = 60,
}: {
  description?: string | null;
  defaultText?: string;
  className?: string;
  themeColor?: string;
  threshold?: number;
}) {
  const [isExpanded, setIsExpanded] = useState(false);
  const text = description || defaultText;
  const isLong = text.length > threshold;

  if (!isLong) {
    return <p className={className}>{text}</p>;
  }

  return (
    <div className="mt-1">
      <p className={`${className} ${!isExpanded ? "line-clamp-2" : ""}`}>
        {text}
      </p>
      <button
        type="button"
        onClick={(e) => {
          e.stopPropagation();
          setIsExpanded((prev) => !prev);
        }}
        className="text-[11px] font-bold mt-1 inline-flex items-center gap-0.5 hover:underline focus:outline-none transition-colors cursor-pointer"
        style={{ color: themeColor || "#f59e0b" }}
      >
        {isExpanded ? (
          <>
            Ver menos <ChevronUp className="h-3 w-3 inline shrink-0" />
          </>
        ) : (
          <>
            Ver más <ChevronDown className="h-3 w-3 inline shrink-0" />
          </>
        )}
      </button>
    </div>
  );
}

export function MenuClient({ restaurant, centralBranchId }: { restaurant: Restaurant; centralBranchId?: string }) {
  const [isMounted, setIsMounted] = useState(false);
  useEffect(() => {
    setIsMounted(true);
  }, []);

  const bLabels = useMemo(() => {
    return getBusinessLabels(restaurant.customLabels, restaurant.businessType || "RESTAURANT");
  }, [restaurant.customLabels, restaurant.businessType]);

  const isTableOrderingEnabled = Boolean(
    bLabels.isGastro && (restaurant as any).enableTableOrdering !== false
  );

  const galleryImages = useMemo(() => {
    // 1. Direct array passed from server
    if (Array.isArray(restaurant.galleryImages)) {
      const valid = restaurant.galleryImages
        .filter((u) => typeof u === "string" && u.trim().length > 0)
        .slice(0, 4);
      if (valid.length > 0) return valid;
    }

    // 2. Parse from customLabels
    let hasExplicitGalleryInCustomLabels = false;
    if (restaurant.customLabels) {
      try {
        const parsed = typeof restaurant.customLabels === "string" ? JSON.parse(restaurant.customLabels) : restaurant.customLabels;
        if (parsed && typeof parsed === "object" && "galleryImages" in parsed) {
          hasExplicitGalleryInCustomLabels = true;
          if (Array.isArray(parsed.galleryImages)) {
            const valid = parsed.galleryImages
              .filter((u: any) => typeof u === "string" && u.trim().length > 0)
              .slice(0, 4);
            if (valid.length > 0) return valid;
            return []; // explicitly cleared in admin
          }
        }
      } catch {}
    }

    if (hasExplicitGalleryInCustomLabels) return [];

    // 3. Fallback default dining & atmosphere photos for restaurants
    return [
      "https://images.unsplash.com/photo-1517248135467-4c7edcad34c4?w=1000&auto=format&fit=crop&q=80",
      "https://images.unsplash.com/photo-1555396273-367ea4eb4db5?w=1000&auto=format&fit=crop&q=80",
      "https://images.unsplash.com/photo-1550966871-3ed3cdb5ed0c?w=1000&auto=format&fit=crop&q=80",
      "https://images.unsplash.com/photo-1544025162-d76694265947?w=1000&auto=format&fit=crop&q=80",
    ];
  }, [restaurant.galleryImages, restaurant.customLabels]);

  const [currentTab, setCurrentTab] = useState<"profile" | "menu">("menu");
  const [isScheduleOpen, setIsScheduleOpen] = useState(false);

  const [activeCategory, setActiveCategory] = useState<string>("");
  const [cart, setCart] = useState<CartItem[]>([]);
  const [isCartOpen, setIsCartOpen] = useState(false);
  const [isCheckoutOpen, setIsCheckoutOpen] = useState(false);
  const [paymentMethod, setPaymentMethod] = useState<"cash" | "deuna" | "payphone" | "qr" | null>(null);
  const [cashBillAmount, setCashBillAmount] = useState<string>("exact");
  const [customCashAmount, setCustomCashAmount] = useState<string>("");
  const [copiedPhoneField, setCopiedPhoneField] = useState<string | null>(null);
  const [tipPercentage, setTipPercentage] = useState<number>(0);
  const [reservationDate, setReservationDate] = useState<string>(new Date().toISOString().split("T")[0]);
  const categoryRefs = useRef<{ [key: string]: HTMLDivElement | null }>({});

  // --- Modal de Personalización de Modificadores (Términos, Salsas y Extras) ---
  const [customizingDish, setCustomizingDish] = useState<Dish | null>(null);
  const [selectedModifiersState, setSelectedModifiersState] = useState<Record<string, string[]>>({});
  const [customizingQty, setCustomizingQty] = useState<number>(1);

  const openModifierModal = (dish: Dish) => {
    const initialSelected: Record<string, string[]> = {};
    for (const grp of dish.modifierGroups || []) {
      if (grp.minSelect === 1 && grp.maxSelect === 1 && grp.options.length > 0) {
        initialSelected[grp.id] = [grp.options[0].id];
      }
    }
    setSelectedModifiersState(initialSelected);
    setCustomizingQty(1);
    setCustomizingDish(dish);
  };

  const handleToggleModifierOption = (group: DishModifierGroupItem, option: DishModifierOptionItem) => {
    setSelectedModifiersState((prev) => {
      const current = prev[group.id] || [];
      if (group.maxSelect === 1) {
        return { ...prev, [group.id]: [option.id] };
      }
      if (current.includes(option.id)) {
        return { ...prev, [group.id]: current.filter((id) => id !== option.id) };
      }
      if (current.length >= group.maxSelect) {
        return prev;
      }
      return { ...prev, [group.id]: [...current, option.id] };
    });
  };

  const isCustomizationValid = useMemo(() => {
    if (!customizingDish || !customizingDish.modifierGroups) return true;
    for (const grp of customizingDish.modifierGroups) {
      if (grp.minSelect > 0) {
        const count = selectedModifiersState[grp.id]?.length || 0;
        if (count < grp.minSelect) {
          return false;
        }
      }
    }
    return true;
  }, [customizingDish, selectedModifiersState]);

  const [selectedTable, setSelectedTable] = useState<string>("");

  const effectiveModality: "domicilio" | "llevar" | "mesa" =
    selectedTable === "Domicilio"
      ? "domicilio"
      : !selectedTable || selectedTable === "Llevar"
      ? "llevar"
      : "mesa";

  const isPrepagoRequired = useMemo(() => {
    let customLabelsObj: any = {};
    try {
      customLabelsObj = typeof (restaurant as any).customLabels === "string"
        ? JSON.parse((restaurant as any).customLabels)
        : ((restaurant as any).customLabels || {});
    } catch {}

    if (effectiveModality === "domicilio") {
      return Boolean(customLabelsObj.prepagoDelivery);
    }
    if (effectiveModality === "llevar") {
      return Boolean(customLabelsObj.prepagoTakeout);
    }
    return false;
  }, [effectiveModality, restaurant]);

  const hasDeunaOrBankMethod = Boolean(
    restaurant.paymentQrUrl ||
    (restaurant as any).deunaPhone ||
    (restaurant.bankName && restaurant.bankAccountNumber)
  );
  const hasPayphoneMethod = Boolean(
    (restaurant as any).payphoneUrl ||
    (restaurant as any).payphonePhone ||
    (restaurant as any).payphoneQrUrl
  );
  const hasAnyPrepagoMethod = hasDeunaOrBankMethod || hasPayphoneMethod;
  const isPrepagoBlockedNoMethods = isPrepagoRequired && !hasAnyPrepagoMethod;

  useEffect(() => {
    if (isPrepagoRequired && paymentMethod === "cash") {
      setPaymentMethod(null);
    }
  }, [isPrepagoRequired, paymentMethod]);
  const [suggestedAspect, setSuggestedAspect] = useState<"1:1" | "9:16">(
    bLabels.suggestedAspectRatio || bLabels.imageAspectRatio || "1:1"
  );
  const [popularAspect, setPopularAspect] = useState<"1:1" | "9:16">(
    bLabels.popularAspectRatio || bLabels.imageAspectRatio || "1:1"
  );

  const handleSetSuggestedAspect = (aspect: "1:1" | "9:16") => {
    setSuggestedAspect(aspect);
    try {
      localStorage.setItem(`menuqr_suggested_aspect_${restaurant.slug}`, aspect);
    } catch {
      // ignore
    }
  };

  const handleSetPopularAspect = (aspect: "1:1" | "9:16") => {
    setPopularAspect(aspect);
    try {
      localStorage.setItem(`menuqr_popular_aspect_${restaurant.slug}`, aspect);
    } catch {
      // ignore
    }
  };
  const [deliveryAddress, setDeliveryAddress] = useState<string>("");
  const [deliveryReference, setDeliveryReference] = useState<string>("");
  const [customerName, setCustomerName] = useState<string>("");
  const [customerPhone, setCustomerPhone] = useState<string>("");
  const [isTableModalOpen, setIsTableModalOpen] = useState(false);
  const [isSplitModalOpen, setIsSplitModalOpen] = useState(false);
  const [isRuletaOpen, setIsRuletaOpen] = useState(false);
  const [isRuletaActiva, setIsRuletaActiva] = useState<boolean>(
    (restaurant as any).isRuletaActiva ?? true
  );
  const [ruletaContext, setRuletaContext] = useState<{ isPostCheckout?: boolean; orderNumber?: string | number } | null>(null);
  const [orderSuccessInfo, setOrderSuccessInfo] = useState<{ orderNumber: string | number } | null>(null);
  const [isGettingLocation, setIsGettingLocation] = useState(false);
  const isSubmittingOrderRef = useRef(false);
  const activeCheckoutKeysRef = useRef<{ orderId: string; secret: string } | null>(null);
  const pendingAttemptRef = useRef<PendingCheckoutAttempt | null>(null);
  const [isRestoringAttempt, setIsRestoringAttempt] = useState(true);
  const [isCheckingPreviousOrder, setIsCheckingPreviousOrder] = useState(false);
  const [checkoutBlockedMessage, setCheckoutBlockedMessage] = useState<string | null>(null);
  const [checkoutRejectionMessage, setCheckoutRejectionMessage] = useState<string | null>(null);
  const checkoutRejectionRef = useRef<HTMLDivElement | null>(null);
  const [checkoutRecoveryNotice, setCheckoutRecoveryNotice] = useState<string | null>(null);
  const [isPrepagoCorrectionMode, setIsPrepagoCorrectionMode] = useState(false);
  const [isSubmittingOrder, setIsSubmittingOrder] = useState(false);
  const [shareCopied, setShareCopied] = useState(false);

  useEffect(() => {
    if (checkoutRejectionMessage && checkoutRejectionRef.current) {
      checkoutRejectionRef.current.scrollIntoView({ behavior: "smooth", block: "nearest" });
    }
  }, [checkoutRejectionMessage]);

  useEffect(() => {
    setCheckoutRejectionMessage(null);
  }, [isCheckoutOpen, effectiveModality]);

  // Restauración atómica y efecto de recuperación de compra pendiente desde sessionStorage
  const businessStorageKey = restaurant.slug || restaurant.id;

  // Recuperador activo de compra incierta restaurada
  const runPendingAttemptRecovery = useCallback(async (attempt: PendingCheckoutAttempt) => {
    if (!attempt || !attempt.actionPayload) {
      setIsRestoringAttempt(false);
      return;
    }
    setIsCheckingPreviousOrder(true);
    isSubmittingOrderRef.current = true;
    try {
      const racedRecovery = await raceCreateOrderWithTimeout(
        createOrderAction(attempt.actionPayload),
        CREATE_ORDER_TIMEOUT_MS
      );
      if (racedRecovery.timedOut || !racedRecovery.result) {
        setCheckoutRecoveryNotice(
          "La comprobación de tu pedido tardó demasiado. Reintenta la comprobación, no hagas otro pedido."
        );
        return;
      }
      const recoveryResult = racedRecovery.result;
      const resolution = processCheckoutAttemptResult(recoveryResult);

      if (resolution.type === "RESOLVED_SUCCESS") {
        const effectiveDispatchToken = recoveryResult.dispatchToken || attempt.dispatchToken;
        if (!effectiveDispatchToken) {
          // Token ausente: despacho no confirmado. Conserva snapshot, claves y sessionStorage, muestra aviso no bloqueante y deja habilitado reintento.
          console.warn("[Checkout Recovery]", { orderId: attempt.orderId, stage: "missing_dispatch_token" });
          setCheckoutRecoveryNotice("Tu pedido está registrado, pero falta confirmar su envío a cocina. Reintenta la comprobación; no hagas otro pedido.");
          return;
        }

        const kdsPayload: KdsDispatchPayload = {
          order_id: recoveryResult.orderId || attempt.orderId,
          dispatch_token: effectiveDispatchToken,
          negocio_id: restaurant.id,
          slug: restaurant.slug,
          mesa: attempt.kdsTargetMesa,
          tipo_entrega: attempt.kdsTargetTipoEntrega,
          metodo_entrega: attempt.kdsMetodoEntrega,
          skip_stock_deduction: true,
          is_round: Boolean((recoveryResult as any).isRound || attempt.isRound),
          round_attempt_id: attempt.roundAttemptId || attempt.orderId,
          table_session_token: (recoveryResult as any).tableSessionToken || attempt.tableSessionToken,
          items: attempt.kdsItems || (attempt.itemsData || []).map((i: any, idx: number) => ({
            dishId: i.dishId || i.id,
            id: i.dishId || i.id,
            orderItemId: (recoveryResult as any)?.items?.[idx]?.id || i.orderItemId || i.id,
            nombre: i.dishName || i.nombre || i.name,
            cantidad: i.quantity || i.cantidad || 1,
            precio: i.price ?? i.precio ?? 0,
            notas: i.notes || i.modifiersNotes || null,
          })),
          cliente_nombre: attempt.customerName,
          cliente_telefono: attempt.customerPhone,
          cliente_direccion: attempt.fullCustomerAddress,
          costo_envio: attempt.deliveryCost,
          total: recoveryResult.total ?? attempt.total,
        };

        const kdsDispatchRes = await executeKdsDispatch(fetch, attempt.clientSecret, kdsPayload);

        if (!kdsDispatchRes.confirmed) {
          // Ante error HTTP, respuesta inválida, timeout o excepción, conserva el intento original y sus claves con aviso no bloqueante
          console.warn("[Checkout Recovery]", {
            orderId: attempt.orderId,
            stage: kdsDispatchRes.timedOut ? "kds_dispatch_timeout" : "kds_dispatch_unconfirmed",
          });
          setCheckoutRecoveryNotice(
            kdsDispatchRes.timedOut
              ? "La conexión con cocina tardó demasiado y no confirmó a tiempo. Tu pedido puede haberse registrado; reintenta la comprobación sin hacer otro pedido."
              : "Tu pedido está registrado, pero falta confirmar su envío a cocina. Reintenta la comprobación; no hagas otro pedido."
          );
          return;
        }

        if (kdsDispatchRes.pedido && attempt.isTableOrder) {
          setLiveTableOrder(kdsDispatchRes.pedido);
        }

        // CONFIRMACIÓN SATISFACTORIA:
        // Solo ahora se limpia el intento persistido, sus claves y snapshot
        try {
          if (typeof window !== "undefined" && window.sessionStorage) {
            clearPendingAttemptFromStorage(window.sessionStorage, restaurant.slug || restaurant.id);
          }
        } catch {}
        pendingAttemptRef.current = null;
        activeCheckoutKeysRef.current = null;
        setIsPrepagoCorrectionMode(false);
        setCheckoutRejectionMessage(null);
        setCheckoutRecoveryNotice(null);
        setCart([]);
        setIsCheckoutOpen(false);
        if (attempt.isRound) {
          setExtraRoundSuccessToast(true);
        } else {
          setOrderSuccessInfo({ orderNumber: recoveryResult.orderNumber || attempt.orderNumber || 1 });
        }
        return;
      }

      if (resolution.type === "BLOCKED_NEEDS_RESOLUTION") {
        setIsPrepagoCorrectionMode(false);
        setCheckoutBlockedMessage(resolution.userMessage);
        setIsCheckingPreviousOrder(false);
        setIsSubmittingOrder(false);
        isSubmittingOrderRef.current = false;
        setIsRestoringAttempt(false);
        return;
      }

      if (resolution.type === "PREPAGO_CORRECTION_REQUIRED") {
        // Conserva el mismo orderId, clientSecret, carrito y datos originales; solo habilita corregir el método de pago
        setIsPrepagoCorrectionMode(true);
        setCheckoutRejectionMessage(resolution.userMessage);
        if (hasDeunaOrBankMethod) {
          setPaymentMethod("deuna");
        } else if (hasPayphoneMethod) {
          setPaymentMethod("payphone");
        }
        setIsCheckingPreviousOrder(false);
        setIsSubmittingOrder(false);
        isSubmittingOrderRef.current = false;
        setIsRestoringAttempt(false);
        return;
      }

      if (resolution.type === "ORDER_WAS_CANCELLED") {
        try {
          if (typeof window !== "undefined" && window.sessionStorage) {
            clearPendingAttemptFromStorage(window.sessionStorage, restaurant.slug || restaurant.id);
          }
        } catch {}
        pendingAttemptRef.current = null;
        activeCheckoutKeysRef.current = null;
        setIsPrepagoCorrectionMode(false);
        setCheckoutBlockedMessage(null);
        setCheckoutRejectionMessage(null);
        setCheckoutRecoveryNotice(resolution.userMessage);
        return;
      }

      if (resolution.type === "DEFINITIVE_REJECTION") {
        if (typeof window !== "undefined" && window.sessionStorage) {
          clearPendingAttemptFromStorage(window.sessionStorage, restaurant.slug || restaurant.id);
        }
        pendingAttemptRef.current = null;
        activeCheckoutKeysRef.current = null;
        setIsPrepagoCorrectionMode(false);
        setCheckoutRejectionMessage(resolution.userMessage);
        setIsCheckingPreviousOrder(false);
        setIsSubmittingOrder(false);
        isSubmittingOrderRef.current = false;
        setIsRestoringAttempt(false);
        return;
      }

      // RETRY_SAME_ATTEMPT: error de red o transitorio
      // Se conserva el snapshot intacto y se rehabilita la acción con botón de reintento
      setCheckoutRecoveryNotice(resolution.userMessage);
    } catch (err: any) {
      const errRes = processCheckoutAttemptResult(err);
      console.warn("[Checkout Recovery]", { orderId: attempt.orderId, stage: "recovery_exception" });
      setCheckoutRecoveryNotice(errRes.userMessage);
    } finally {
      setIsCheckingPreviousOrder(false);
      setIsSubmittingOrder(false);
      isSubmittingOrderRef.current = false;
      setIsRestoringAttempt(false);
    }
  }, [restaurant.id, restaurant.slug, hasDeunaOrBankMethod, hasPayphoneMethod]);

  useEffect(() => {
    if (typeof window !== "undefined" && window.sessionStorage) {
      const restored = loadPendingAttemptFromStorage(window.sessionStorage, businessStorageKey);
      if (restored) {
        pendingAttemptRef.current = restored;
        activeCheckoutKeysRef.current = {
          orderId: restored.orderId,
          secret: restored.clientSecret,
        };
        // EFECTO ACTIVO DE RECUPERACIÓN TRAS RECARGA:
        // Inicia automáticamente la comprobación y recuperación sin duplicar compras
        runPendingAttemptRecovery(restored);
        return;
      }
    }
    setIsRestoringAttempt(false);
  }, [businessStorageKey, runPendingAttemptRecovery]);

  // Opción 3: Estado de Mesa Abierta Sincronizada Comensal ↔ Mesero
  const [openTableSession, setOpenTableSession] = useState<{
    tableName: string;
    orderId?: string;
    orderNumber?: number;
    customerName: string;
    customerPhone?: string;
    startedAt: string;
    isVerified?: boolean;
    tableSessionToken?: string;
  } | null>(null);
  const [isTableVerified, setIsTableVerified] = useState<boolean>(false);
  const [liveTableOrder, setLiveTableOrder] = useState<any | null>(null);
  const [isLlamandoMesero, setIsLlamandoMesero] = useState(false);
  const [llamadaMeseroEnviada, setLlamadaMeseroEnviada] = useState(false);
  const [isBillModalOpen, setIsBillModalOpen] = useState(false);
  const [isTableDetailModalOpen, setIsTableDetailModalOpen] = useState(false);
  const [isPassQuickModalOpen, setIsPassQuickModalOpen] = useState(false);
  const [billPaymentMethod, setBillPaymentMethod] = useState<"cash" | "qr" | "card">("cash");
  const [billTipPercent, setBillTipPercent] = useState<number>(0);
  const [isSubmittingBill, setIsSubmittingBill] = useState(false);
  const [orderFinalizedNotice, setOrderFinalizedNotice] = useState<TableFinalizedModalState | null>(null);
  const [extraRoundSuccessToast, setExtraRoundSuccessToast] = useState(false);
  const [addedItemToast, setAddedItemToast] = useState<string | null>(null);
  const toastTimeoutRef = useRef<NodeJS.Timeout | null>(null);

  // Check if ruleta is enabled by the restaurant admin
  useEffect(() => {
    async function checkRuletaConfig() {
      try {
        const res = await fetch(`/api/ruleta/config/${restaurant.slug}`, {
          cache: "no-store",
        });
        const data = await res.json();
        if (data && typeof data.activa === "boolean") {
          setIsRuletaActiva(data.activa);
        }
      } catch (err) {
        console.error("Error al consultar estado de ruleta:", err);
      }
    }
    checkRuletaConfig();
  }, [restaurant.slug]);

  // Suggested / Daily Special Dishes State
  const [suggestedDishIds, setSuggestedDishIds] = useState<string[]>([]);

  useEffect(() => {
    async function loadSuggestedDishes() {
      try {
        const res = await fetch(`/api/sugeridos/${restaurant.slug}`);
        const data = await res.json();
        if (data && data.success && Array.isArray(data.suggestedDishIds)) {
          setSuggestedDishIds(data.suggestedDishIds);
        }
      } catch (err) {
        console.error("Error al cargar platos sugeridos:", err);
      }
    }
    loadSuggestedDishes();
  }, [restaurant.slug]);

  // Coupon State
  const [inputCouponCode, setInputCouponCode] = useState("");
  const [appliedCoupon, setAppliedCoupon] = useState<{ code: string; discountType: string; discountValue: number; discountAmount: number; label?: string } | null>(null);
  const [validatingCoupon, setValidatingCoupon] = useState(false);
  const [couponError, setCouponError] = useState("");

  const kmRatesList: { id: string; label: string; price: number; minOrder?: number }[] = useMemo(() => {
    const rawRates = restaurant?.deliveryRates || null;
    if (rawRates) {
      try {
        const parsed = JSON.parse(rawRates);
        if (Array.isArray(parsed) && parsed.length > 0) {
          return parsed.map((item: any) => ({
            id: item.id || `km-${Math.random()}`,
            label: item.label || "",
            price: typeof item.price === "number" ? item.price : 0,
            minOrder: typeof item.minOrder === "number" ? item.minOrder : (typeof item.minPurchase === "number" ? item.minPurchase : 0),
          }));
        }
      } catch (e) {
        console.error("Error parsing deliveryRates:", e);
      }
    }
    const baseCost = restaurant?.deliveryCost ?? 1.50;
    return [
      { id: "km-1", label: "Hasta 2 KM", price: baseCost, minOrder: 0 },
      { id: "km-2", label: "De 2 a 5 KM", price: baseCost + 1.00, minOrder: 0 },
      { id: "km-3", label: "De 5 a 10 KM", price: baseCost + 2.50, minOrder: 0 },
      { id: "km-4", label: "Más de 10 KM", price: baseCost + 4.50, minOrder: 0 },
    ];
  }, [restaurant?.deliveryRates, restaurant?.deliveryCost]);

  const [selectedKmRate, setSelectedKmRate] = useState<{ id: string; label: string; price: number; minOrder?: number } | null>(
    kmRatesList[0] || null
  );

  // Sincronización en tiempo real de inventario y disponibilidad
  const isClientDishOrderable = (d: {
    isAvailable?: boolean;
    trackStock?: boolean;
    stock?: number | null;
  }) => {
    if (!d.isAvailable) return false;
    if (d.trackStock === true) {
      return typeof d.stock === "number" && d.stock !== null && d.stock > 0;
    }
    return true;
  };

  const [liveStockMap, setLiveStockMap] = useState<
    Record<
      string,
      {
        stock: number | null;
        isAvailable: boolean;
        trackStock: boolean;
        minStock: number;
      }
    >
  >(() => {
    const initialMap: Record<
      string,
      {
        stock: number | null;
        isAvailable: boolean;
        trackStock: boolean;
        minStock: number;
      }
    > = {};
    for (const cat of restaurant.categories || []) {
      for (const d of cat.dishes || []) {
        const trackStock = d.trackStock === true;
        const isConfigured = typeof d.stock === "number" && d.stock !== null;
        const curStock = isConfigured ? d.stock : null;
        const isAvail = isClientDishOrderable({
          isAvailable: d.isAvailable,
          trackStock,
          stock: curStock,
        });
        initialMap[d.id] = {
          stock: curStock,
          isAvailable: isAvail,
          trackStock,
          minStock: d.minStock ?? 0,
        };
      }
    }
    return initialMap;
  });

  // Categorías con inventario y disponibilidad en vivo
  const categories = useMemo(() => {
    return (restaurant.categories || []).map((cat) => ({
      ...cat,
      dishes: (cat.dishes || []).map((d) => {
        const live = liveStockMap[d.id];
        const trackStock = live ? live.trackStock === true : d.trackStock === true;
        const isConfigured = live
          ? typeof live.stock === "number" && live.stock !== null
          : typeof d.stock === "number" && d.stock !== null;
        const curStock = live ? live.stock : isConfigured ? d.stock : null;
        const rawAvail = live ? live.isAvailable : d.isAvailable;
        return {
          ...d,
          stock: curStock,
          isAvailable: isClientDishOrderable({
            isAvailable: rawAvail,
            trackStock,
            stock: curStock,
          }),
          trackStock,
          minStock: live?.minStock ?? d.minStock ?? 0,
        };
      }),
    }));
  }, [restaurant.categories, liveStockMap]);

  // Función para sincronizar existencias de productos desde el servidor
  const refreshLiveStock = async (showCartAlerts = false) => {
    try {
      const res = await fetch(`/api/stock-check?restaurantId=${restaurant.id}`, {
        cache: "no-store",
      });
      if (!res.ok) return;
      const data = await res.json();
      if (data?.success && data?.dishes) {
        setLiveStockMap(data.dishes);

        // Validar y ajustar el carrito si algún producto se agotó o disminuyó
        setCart((prevCart) => {
          let hasAdjustments = false;
          const adjustedCart: CartItem[] = [];
          const messages: string[] = [];

          for (const it of prevCart) {
            const fresh = data.dishes[it.dish.id];
            if (!fresh) {
              adjustedCart.push(it);
              continue;
            }
            const freshTrackStock = fresh.trackStock === true;
            if (!fresh.isAvailable) {
              hasAdjustments = true;
              messages.push(`"${it.dish.name}" se agotó recientemente y fue retirado de tu pedido.`);
              continue;
            }
            if (freshTrackStock) {
              const isConfigured = typeof fresh.stock === "number" && fresh.stock !== null;
              if (!isConfigured) {
                hasAdjustments = true;
                messages.push(`"${it.dish.name}" no tiene el stock configurado en el sistema y fue retirado de tu pedido.`);
                continue;
              }
              if ((fresh.stock ?? 0) <= 0) {
                hasAdjustments = true;
                messages.push(`"${it.dish.name}" se agotó recientemente y fue retirado de tu pedido.`);
                continue;
              }
              if (typeof fresh.stock === "number" && it.quantity > fresh.stock) {
                hasAdjustments = true;
                messages.push(
                  `Solo quedan ${fresh.stock} unidad(es) de "${it.dish.name}". Se ajustó la cantidad en tu orden.`
                );
                adjustedCart.push({
                  ...it,
                  quantity: fresh.stock,
                  dish: {
                    ...it.dish,
                    stock: fresh.stock,
                    isAvailable: fresh.isAvailable,
                    trackStock: true,
                  },
                });
                continue;
              }
            }
            adjustedCart.push({
              ...it,
              dish: {
                ...it.dish,
                stock: fresh.stock,
                isAvailable: fresh.isAvailable,
                trackStock: freshTrackStock,
              },
            });
          }

          if (showCartAlerts && hasAdjustments && messages.length > 0) {
            alert(messages.join("\n"));
          }
          return adjustedCart;
        });
      }
    } catch {}
  };

  // Sondeo en segundo plano (cada 25s o al volver a enfocar la pestaña)
  useEffect(() => {
    refreshLiveStock(false);

    const interval = setInterval(() => {
      if (typeof document !== "undefined" && document.visibilityState === "visible") {
        refreshLiveStock(false);
      }
    }, 25000);

    const handleFocus = () => {
      if (typeof document !== "undefined" && document.visibilityState === "visible") {
        refreshLiveStock(false);
      }
    };

    window.addEventListener("focus", handleFocus);
    document.addEventListener("visibilitychange", handleFocus);

    return () => {
      clearInterval(interval);
      window.removeEventListener("focus", handleFocus);
      document.removeEventListener("visibilitychange", handleFocus);
    };
  }, [restaurant.id]);

  // Al abrir el carrito, validar existencias frescas inmediatamente
  useEffect(() => {
    if (isCartOpen) {
      refreshLiveStock(true);
    }
  }, [isCartOpen]);

  // States for Logo and Cover upload
  const [uploadingLogo, setUploadingLogo] = useState(false);
  const [uploadingCover, setUploadingCover] = useState(false);
  const [logoModalOpen, setLogoModalOpen] = useState(false);
  const [coverModalOpen, setCoverModalOpen] = useState(false);

  // Find the first dish that has an imageUrl to use as a beautiful cover background!
  const firstDishWithImage = categories
    .flatMap((c) => c.dishes)
    .find((d) => d.imageUrl);

  const logoClean = restaurant.logoUrl && restaurant.logoUrl.trim() !== "" ? restaurant.logoUrl : null;
  const coverClean = restaurant.coverUrl && restaurant.coverUrl.trim() !== "" ? restaurant.coverUrl : null;

  const coverBg = coverClean || getPrimaryDishImage(firstDishWithImage?.imageUrl) || firstDishWithImage?.imageUrl || logoClean;

  const handleLogoUpload = async (file: File) => {
    setUploadingLogo(true);
    try {
      const compressed = await compressImageToWebP(file, 1200, 0.82);
      const formData = new FormData();
      formData.append("logoFile", compressed);
      const res = await updateLogoDirectAction(restaurant.id, formData);
      if (res.error) {
        alert(res.error);
      } else {
        window.location.reload();
      }
    } catch (e: unknown) {
      alert(e instanceof Error ? e.message : "Error al subir el logo.");
    } finally {
      setUploadingLogo(false);
    }
  };

  const handleCoverUpload = async (file: File) => {
    setUploadingCover(true);
    try {
      const compressed = await compressImageToWebP(file, 1200, 0.82);
      const formData = new FormData();
      formData.append("coverFile", compressed);
      const res = await updateCoverDirectAction(restaurant.id, formData);
      if (res.error) {
        alert(res.error);
      } else {
        window.location.reload();
      }
    } catch (e: unknown) {
      alert(e instanceof Error ? e.message : "Error al subir la portada.");
    } finally {
      setUploadingCover(false);
    }
  };

  const profileUrl =
    isMounted && typeof window !== "undefined" ? `${window.location.origin}/${restaurant.slug}` : `/${restaurant.slug}`;

  const handleShare = async () => {
    const shareData = {
      title: restaurant.name,
      text: `Mira el menú digital de ${restaurant.name}`,
      url: profileUrl,
    };

    if (typeof navigator !== "undefined" && navigator.share) {
      try {
        await navigator.share(shareData);
        return;
      } catch {
        // User cancelled or sharing unavailable — fall back to copy link
      }
    }

    try {
      await navigator.clipboard.writeText(profileUrl);
      setShareCopied(true);
      setTimeout(() => setShareCopied(false), 2500);
    } catch {
      alert("No se pudo copiar el enlace.");
    }
  };

  const dishPromoMap = useMemo(() => {
    const map = new Map<string, { promoPrice: number; promoLabel: string; campaignTitle: string }>();
    (restaurant.campaigns || []).forEach((c) => {
      if (!c.isActive) return;
      if (c.endDate && new Date(c.endDate) < new Date()) return;
      (c.dishes || []).forEach((cd) => {
        const promoPrice = calculateItemPromoPrice(
          cd.dish?.price ?? 0,
          c.discountType,
          c.discountValue || 0,
          cd.promoPrice
        );
        const label = cd.promoLabel || c.badgeText || (c.discountType === "DEAL_2X1" ? "2x1" : "PROMO");
        map.set(cd.dishId, {
          promoPrice,
          promoLabel: label,
          campaignTitle: c.title,
        });
      });
    });
    return map;
  }, [restaurant.campaigns]);

  useEffect(() => {
    if (typeof window !== "undefined") {
      const params = new URLSearchParams(window.location.search);
      const parsedTable = parseTableFromUrl(params, restaurant.id);
      if (parsedTable.tableName) {
        setSelectedTable(parsedTable.tableName);
        setIsTableVerified(parsedTable.isVerified);
      }

      // Restaurar sesión de mesa abierta de localStorage si existe
      try {
        const stored = localStorage.getItem(`menuqr_open_table_${restaurant.slug}`);
        if (stored) {
          const parsed = JSON.parse(stored);
          if (parsed?.tableName && parsed?.customerName) {
            setOpenTableSession(parsed);
            if (!parsedTable.tableName) {
              setSelectedTable(parsed.tableName);
            }
            if (typeof parsed.isVerified === "boolean") {
              setIsTableVerified(parsed.isVerified);
            }
            setCustomerName(parsed.customerName);
            if (parsed.customerPhone) {
              setCustomerPhone(parsed.customerPhone);
            }
          }
        }
      } catch (e) {
        console.warn("Error leyendo sesión de mesa abierta:", e);
      }

      // Si no vino en URL ni en sesión abierta, restaurar última mesa seleccionada en navegación (sessionStorage)
      if (!parsedTable.tableName) {
        try {
          const sessionTable = sessionStorage.getItem(`menuqr_active_table_${restaurant.slug}`);
          if (sessionTable) {
            setSelectedTable((prev) => prev || sessionTable);
          }
        } catch (e) {
          // ignore
        }
      }

      // Restaurar datos de contacto guardados (Nombre y WhatsApp para agilizar checkout y CRM)
      try {
        const savedCustomer = localStorage.getItem("menuqr_saved_customer");
        if (savedCustomer) {
          const parsed = JSON.parse(savedCustomer);
          if (parsed?.name) {
            setCustomerName((prev) => prev || parsed.name);
          }
          if (parsed?.phone) {
            setCustomerPhone((prev) => prev || parsed.phone);
          }
        }
      } catch (e) {
        console.warn("Error leyendo cliente guardado:", e);
      }

      // Restaurar preferencia comensal de formato de imagen (Sugerencias y Populares)
      try {
        const savedSuggested = localStorage.getItem(`menuqr_suggested_aspect_${restaurant.slug}`);
        if (savedSuggested === "1:1" || savedSuggested === "9:16") {
          setSuggestedAspect(savedSuggested);
        }
        const savedPopular = localStorage.getItem(`menuqr_popular_aspect_${restaurant.slug}`);
        if (savedPopular === "1:1" || savedPopular === "9:16") {
          setPopularAspect(savedPopular);
        }
      } catch (e) {
        console.warn("Error leyendo preferencia de formato:", e);
      }
    }
  }, [restaurant.slug]);

  // Persistir última selección de mesa en sessionStorage para que no se pierda al recargar
  useEffect(() => {
    if (typeof window !== "undefined" && selectedTable) {
      try {
        sessionStorage.setItem(`menuqr_active_table_${restaurant.slug}`, selectedTable);
      } catch (e) {
        // ignore
      }
    }
  }, [selectedTable, restaurant.slug]);

  // Sincronización en tiempo real y polling bidireccional (Comensal ↔ Mesero)
  useEffect(() => {
    const activeMesa =
      openTableSession?.tableName ||
      (selectedTable && selectedTable !== "Llevar" && selectedTable !== "Domicilio"
        ? selectedTable
        : null);

    if (!activeMesa) {
      setLiveTableOrder(null);
      return;
    }

    let isPollingMounted = true;
    const fetchLiveTable = async () => {
      if (typeof document !== "undefined" && document.hidden) return;
      try {
        const currentToken = openTableSession?.tableSessionToken;

        // Por seguridad, las credenciales solo viajan mediante encabezados y cookies httpOnly (nunca en la URL)
        const fetchHeaders: Record<string, string> = {};
        if (currentToken) {
          fetchHeaders["x-table-session"] = currentToken;
        }

        const res = await fetch(
          `/api/pedidos?negocio_id=${restaurant.id}&slug=${encodeURIComponent(restaurant.slug)}&mesa=${encodeURIComponent(activeMesa)}&activos=false`,
          {
            cache: "no-store",
            headers: Object.keys(fetchHeaders).length > 0 ? fetchHeaders : undefined,
          }
        );
        const data = await res.json();
        if (isPollingMounted && data.ok && Array.isArray(data.pedidos)) {
          const normMesa = (m: string) => String(m || "").replace(/^(mesa\s*#?|#)/i, "").trim().toLowerCase();
          const activeOrder = data.pedidos.find(
            (p: any) =>
              normMesa(p.mesa) === normMesa(activeMesa) &&
              p.estado !== "pagado" &&
              p.estado !== "cancelado"
          );

          if (activeOrder) {
            setLiveTableOrder(activeOrder);
            if (activeOrder.cliente_nombre && !customerName) {
              setCustomerName(activeOrder.cliente_nombre);
            }

            // Sincronizar todos los productos acumulados de la mesa hacia Ubícame Pass
            if (Array.isArray(activeOrder.items) && activeOrder.items.length > 0) {
              const flatCatalog: Dish[] = [];
              restaurant.categories.forEach((c) => c.dishes.forEach((d) => flatCatalog.push(d)));

              syncTableOrderToPass({
                restaurant: {
                  id: restaurant.id,
                  slug: restaurant.slug,
                  name: restaurant.name,
                  logoUrl: restaurant.logoUrl,
                  coverUrl: restaurant.coverUrl,
                  specialty: restaurant.specialty,
                  city: restaurant.city || "Ecuador",
                },
                items: activeOrder.items,
                allCatalogDishes: flatCatalog,
                total: activeOrder.total,
                orderStatus: getTableOrderStatusPresentation(activeOrder).passOrderStatus,
                customerName: activeOrder.cliente_nombre || customerName,
                customerPhone: activeOrder.cliente_telefono || customerPhone,
              });
            }
          } else {
            // No hay pedido activo en esta mesa: la mesa está libre, pagada o cancelada
            if (openTableSession) {
              const closedOrder = data.pedidos.find(
                (p: any) =>
                  normMesa(p.mesa) === normMesa(activeMesa) &&
                  (p.estado === "pagado" || p.estado === "cancelado")
              );

              if (closedOrder) {
                setOrderFinalizedNotice(
                  getTableFinalizedModalState(closedOrder.estado, activeMesa)
                );

                if (Array.isArray(closedOrder.items) && closedOrder.items.length > 0) {
                  const flatCatalog: Dish[] = [];
                  restaurant.categories.forEach((c) => c.dishes.forEach((d) => flatCatalog.push(d)));

                  syncTableOrderToPass({
                    restaurant: {
                      id: restaurant.id,
                      slug: restaurant.slug,
                      name: restaurant.name,
                      logoUrl: restaurant.logoUrl,
                      coverUrl: restaurant.coverUrl,
                      specialty: restaurant.specialty,
                      city: restaurant.city || "Ecuador",
                    },
                    items: closedOrder.items,
                    allCatalogDishes: flatCatalog,
                    total: closedOrder.total,
                    orderStatus: getTableOrderStatusPresentation(closedOrder).passOrderStatus,
                    customerName: closedOrder.cliente_nombre || customerName,
                    customerPhone: closedOrder.cliente_telefono || customerPhone,
                  });
                }
              }

              // Limpiar de forma definitiva la sesión de mesa abierta local en localStorage y React state
              try {
                localStorage.removeItem(`menuqr_open_table_${restaurant.slug}`);
              } catch {}
              setOpenTableSession(null);
              setLiveTableOrder(null);
              setLlamadaMeseroEnviada(false);
            } else {
              setLiveTableOrder(null);
            }
          }
        }
      } catch (err) {
        console.warn("Error sincronizando mesa abierta:", err);
      }
    };

    fetchLiveTable();
    const interval = setInterval(fetchLiveTable, 6000);
    const handleVisibility = () => {
      if (typeof document !== "undefined" && !document.hidden) {
        fetchLiveTable();
      }
    };
    if (typeof document !== "undefined") {
      document.addEventListener("visibilitychange", handleVisibility);
    }

    return () => {
      isPollingMounted = false;
      clearInterval(interval);
      if (typeof document !== "undefined") {
        document.removeEventListener("visibilitychange", handleVisibility);
      }
    };
  }, [openTableSession, selectedTable, restaurant.id, restaurant.slug, customerName]);

  useEffect(() => {
    if (categories.length > 0) {
      setActiveCategory(categories[0].id);
    }
  }, [categories]);

  // Handle active category tracking on scroll
  useEffect(() => {
    const handleScroll = () => {
      let currentActive = activeCategory;
      let minDistance = Infinity;

      Object.entries(categoryRefs.current).forEach(([id, ref]) => {
        if (!ref) return;
        const rect = ref.getBoundingClientRect();
        const distance = Math.abs(rect.top - 120); // offset of category bar
        if (distance < minDistance && rect.top < window.innerHeight / 2) {
          minDistance = distance;
          currentActive = id;
        }
      });

      if (currentActive && currentActive !== activeCategory) {
        setActiveCategory(currentActive);
      }
    };

    window.addEventListener("scroll", handleScroll);
    return () => window.removeEventListener("scroll", handleScroll);
  }, [activeCategory]);

  const scrollToCategory = (categoryId: string) => {
    setActiveCategory(categoryId);
    const element = categoryRefs.current[categoryId];
    if (element) {
      const offset = 120; // sticky header + category bar height
      const bodyRect = document.body.getBoundingClientRect().top;
      const elementRect = element.getBoundingClientRect().top;
      const elementPosition = elementRect - bodyRect;
      const offsetPosition = elementPosition - offset;

      window.scrollTo({
        top: offsetPosition,
        behavior: "smooth",
      });
    }
  };

  const addToCart = (
    dish: Dish,
    overrides?: {
      selectedModifiers?: SelectedModifier[];
      quantity?: number;
    }
  ) => {
    if (!pendingAttemptRef.current) {
      activeCheckoutKeysRef.current = null;
    }
    // Si el plato tiene grupos de modificadores y no vienen pre-seleccionados, abrir modal
    if (dish.modifierGroups && dish.modifierGroups.length > 0 && !overrides) {
      openModifierModal(dish);
      return;
    }

    const live = liveStockMap[dish.id];
    const trackStock = live ? live.trackStock === true : dish.trackStock === true;
    const isConfigured = live
      ? typeof live.stock === "number" && live.stock !== null
      : typeof dish.stock === "number" && dish.stock !== null;
    const curStock = live ? (live.stock ?? 0) : (dish.stock ?? 0);
    const isAvailable = live ? live.isAvailable : dish.isAvailable;

    if (!isAvailable) {
      alert(`¡Lo sentimos! "${dish.name}" se encuentra agotado.`);
      return;
    }

    if (trackStock) {
      if (!isConfigured) {
        alert(`⚠️ El producto "${dish.name}" no tiene el stock configurado en el sistema y no puede ser ordenado.`);
        return;
      }

      if (curStock <= 0) {
        alert(`¡Lo sentimos! "${dish.name}" se encuentra agotado.`);
        return;
      }
    }

    const addQuantity = overrides?.quantity || 1;
    const currentDishQtyInCart = cart
      .filter((item) => item.dish.id === dish.id)
      .reduce((sum, item) => sum + item.quantity, 0);
    if (trackStock && currentDishQtyInCart + addQuantity > curStock) {
      alert(`Solo quedan ${curStock} unidad(es) disponibles de "${dish.name}".`);
      return;
    }

    let reachedStockLimit = false;
    const promo = dishPromoMap.get(dish.id);
    const effectiveBasePrice = promo ? promo.promoPrice : Number(dish.price) || 0;

    const selectedMods = overrides?.selectedModifiers || [];
    const extrasSum = selectedMods.reduce((acc, m) => acc + (Number(m.extraPrice) || 0), 0);
    const unitPrice = effectiveBasePrice + extrasSum;
    const sortedOptionIds = selectedMods.map((m) => m.optionId).sort().join("_");
    const itemKey = sortedOptionIds ? `${dish.id}_${sortedOptionIds}` : dish.id;

    const modDetails: string[] = [];
    for (const m of selectedMods) {
      const extraTag = m.extraPrice > 0 ? ` (+$${m.extraPrice.toFixed(2)})` : "";
      modDetails.push(`${m.groupName}: ${m.optionName}${extraTag}`);
    }
    const modifiersNotes = modDetails.join(" · ");

    setCart((prevCart) => {
      const totalDishQtyInCart = prevCart
        .filter((item) => item.dish.id === dish.id)
        .reduce((sum, item) => sum + item.quantity, 0);
      if (trackStock && totalDishQtyInCart + addQuantity > curStock) {
        reachedStockLimit = true;
        return prevCart;
      }
      const existing = prevCart.find((item) => (item.itemKey || item.dish.id) === itemKey);
      if (existing) {
        return prevCart.map((item) =>
          (item.itemKey || item.dish.id) === itemKey
            ? {
                ...item,
                quantity: item.quantity + addQuantity,
                unitPrice,
                selectedModifiers: selectedMods,
                modifiersNotes,
                dish: { ...item.dish, price: effectiveBasePrice, stock: trackStock ? curStock : null, isAvailable, trackStock },
              }
            : item
        );
      }
      return [
        ...prevCart,
        {
          itemKey,
          dish: { ...dish, price: effectiveBasePrice, stock: trackStock ? curStock : null, isAvailable, trackStock },
          quantity: addQuantity,
          unitPrice,
          selectedModifiers: selectedMods,
          modifiersNotes,
        },
      ];
    });

    if (reachedStockLimit) {
      alert(`Solo quedan ${curStock} unidad(es) disponibles de "${dish.name}".`);
      return;
    }

    if (toastTimeoutRef.current) {
      clearTimeout(toastTimeoutRef.current);
    }
    setAddedItemToast(dish.name);
    toastTimeoutRef.current = setTimeout(() => {
      setAddedItemToast(null);
    }, 2200);
  };

  const customizingUnitPrice = useMemo(() => {
    if (!customizingDish) return 0;
    const promo = dishPromoMap.get(customizingDish.id);
    const base = promo ? promo.promoPrice : Number(customizingDish.price) || 0;
    let extras = 0;
    if (customizingDish.modifierGroups) {
      for (const grp of customizingDish.modifierGroups) {
        const chosenIds = selectedModifiersState[grp.id] || [];
        for (const opt of grp.options) {
          if (chosenIds.includes(opt.id)) {
            extras += Number(opt.extraPrice) || 0;
          }
        }
      }
    }
    return base + extras;
  }, [customizingDish, selectedModifiersState, dishPromoMap]);

  const handleConfirmCustomization = () => {
    if (!customizingDish || !isCustomizationValid) return;
    const compiledMods: SelectedModifier[] = [];
    for (const grp of customizingDish.modifierGroups || []) {
      const chosenIds = selectedModifiersState[grp.id] || [];
      for (const opt of grp.options) {
        if (chosenIds.includes(opt.id)) {
          compiledMods.push({
            groupId: grp.id,
            groupName: grp.name,
            optionId: opt.id,
            optionName: opt.name,
            extraPrice: Number(opt.extraPrice) || 0,
          });
        }
      }
    }

    addToCart(customizingDish, {
      selectedModifiers: compiledMods,
      quantity: customizingQty,
    });

    setCustomizingDish(null);
  };

  const removeFromCart = (itemKeyOrDishId: string) => {
    if (!pendingAttemptRef.current) {
      activeCheckoutKeysRef.current = null;
    }
    setCart((prevCart) => {
      const existing = prevCart.find((item) => (item.itemKey || item.dish.id) === itemKeyOrDishId);
      if (existing && existing.quantity > 1) {
        return prevCart.map((item) =>
          (item.itemKey || item.dish.id) === itemKeyOrDishId
            ? { ...item, quantity: item.quantity - 1 }
            : item
        );
      }
      return prevCart.filter((item) => (item.itemKey || item.dish.id) !== itemKeyOrDishId);
    });
  };

  const deleteFromCart = (itemKeyOrDishId: string) => {
    if (!pendingAttemptRef.current) {
      activeCheckoutKeysRef.current = null;
    }
    setCart((prevCart) => prevCart.filter((item) => (item.itemKey || item.dish.id) !== itemKeyOrDishId));
  };

  const cartCount = cart.reduce((sum, item) => sum + item.quantity, 0);
  const cartTotal = cart.reduce(
    (sum, item) => sum + (Number(item.unitPrice ?? item.dish.price) || 0) * item.quantity,
    0
  );

  const handleGetLocation = async () => {
    if (typeof window === "undefined" || !navigator.geolocation) {
      alert("La geolocalización no está disponible en tu dispositivo.");
      return;
    }

    setIsGettingLocation(true);

    navigator.geolocation.getCurrentPosition(
      async (position) => {
        const lat = position.coords.latitude;
        const lng = position.coords.longitude;
        const gpsLink = `https://maps.google.com/?q=${lat},${lng}`;

        let placeName = "";
        try {
          const res = await fetch(`https://nominatim.openstreetmap.org/reverse?lat=${lat}&lon=${lng}&format=json`);
          if (res.ok) {
            const data = await res.json();
            if (data && data.display_name) {
              placeName = data.display_name;
            }
          }
        } catch (e) {
          console.warn("Reverse geocode error:", e);
        }

        const locationText = placeName
          ? `${placeName}\nGPS: ${gpsLink}`
          : `Ubicación GPS: ${gpsLink}`;

        setDeliveryAddress((prev) => (prev && !prev.includes(gpsLink) ? `${placeName || "Ubicación detectada"}\nGPS: ${gpsLink}\n${prev}` : locationText));
        setIsGettingLocation(false);
      },
      (err) => {
        console.error("Error obteniendo GPS:", err);
        alert("No se pudo obtener tu ubicación GPS. Asegúrate de otorgar permisos de ubicación a la página.");
        setIsGettingLocation(false);
      },
      { enableHighAccuracy: true, timeout: 12000, maximumAge: 0 }
    );
  };

  const handleSendOrder = async (selectedMethod: "cash" | "deuna" | "payphone" | "qr" | null) => {
    if (isSubmittingOrderRef.current || isRestoringAttempt) return;
    if (checkoutBlockedMessage) {
      alert(checkoutBlockedMessage);
      return;
    }
    if (isPrepagoBlockedNoMethods) {
      const msg = "Este establecimiento exige pago anticipado para esta modalidad, pero no tiene métodos de prepago configurados.";
      setCheckoutRejectionMessage(msg);
      return;
    }
    if (!selectedMethod) {
      const msg = isPrepagoRequired
        ? "Selecciona un método de pago anticipado (Deuna o Payphone) antes de confirmar tu pedido."
        : "Selecciona un método de pago (Efectivo, Deuna o Payphone) antes de confirmar tu pedido.";
      setCheckoutRejectionMessage(msg);
      return;
    }
    if (isPrepagoRequired && selectedMethod === "cash") {
      const msg = "Este establecimiento exige pago anticipado para esta modalidad. Selecciona Deuna o Payphone.";
      setCheckoutRejectionMessage(msg);
      return;
    }
    if (cart.length === 0 && !pendingAttemptRef.current) return;

    setCheckoutRejectionMessage(null);
    setCheckoutRecoveryNotice(null);
    isSubmittingOrderRef.current = true;
    setIsSubmittingOrder(true);

    try {

    const isTableOrder = effectiveModality === "mesa";
    const isDeliveryOrder = effectiveModality === "domicilio";
    const ivaIncluded = restaurant.ivaOnTable ?? false;
    const serviceIncluded = restaurant.serviceOnTable ?? false;

    const roundMoney = (val: number) => Math.round((val + Number.EPSILON) * 100) / 100;
    const subtotalRaw = cartTotal;
    const couponDiscountRaw = appliedCoupon ? appliedCoupon.discountAmount : 0;
    const subtotalAfterCouponRaw = Math.max(0, subtotalRaw - couponDiscountRaw);

    const targetDate = reservationDate || new Date().toISOString().split("T")[0];
    const activeRate = (restaurant.seasonRates || []).find(
      (r) => r.isActive && targetDate >= r.startDate && targetDate <= r.endDate
    );

    const seasonBonusRaw = activeRate
      ? (subtotalAfterCouponRaw * (activeRate.percentageBonus / 100)) + activeRate.fixedBonus
      : 0;
    const tipRaw = roundMoney(subtotalAfterCouponRaw * (tipPercentage / 100));
    const deliveryRaw = isDeliveryOrder ? (selectedKmRate ? selectedKmRate.price : restaurant.deliveryCost) : 0;

    const v4Totals = calculateV4OrderTotals({
      itemsSubtotal: subtotalRaw,
      isTable: isTableOrder,
      snapshot: buildPricingSnapshot(
        {
          ivaPercent: restaurant.ivaPercent ?? 15,
          servicePercent: restaurant.servicePercent ?? 10,
          ivaOnTable: restaurant.ivaOnTable ?? false,
          serviceOnTable: restaurant.serviceOnTable ?? false,
        },
        isTableOrder
      ),
      hasActiveItems: cart.length > 0,
      discountAmount: couponDiscountRaw,
      seasonRateAmount: seasonBonusRaw,
      deliveryCost: deliveryRaw,
      tip: tipRaw,
    });

    const subtotal = v4Totals.subtotal;
    const couponDiscount = v4Totals.discountAmount;
    const seasonBonusAmount = v4Totals.seasonRateAmount;
    const iva = v4Totals.iva;
    const serviceCharge = v4Totals.serviceCharge;
    const tip = v4Totals.tip;
    const deliveryCost = v4Totals.deliveryCost;
    const total = v4Totals.total;

    // Check schedule & blocked dates
    const scheduleCheck = isRestaurantOpen(restaurant, isDeliveryOrder ? "delivery" : "local");
    if (!scheduleCheck.isOpen) {
      setCheckoutRejectionMessage(
        `No se puede procesar el pedido. ${scheduleCheck.reason || "El restaurante se encuentra fuera de horario de atención."}`
      );
      isSubmittingOrderRef.current = false;
      setIsSubmittingOrder(false);
      return;
    }

    // 1. Validar Nombre del cliente (obligatorio para comanda y CRM)
    const trimmedCustomerName = customerName.trim();
    if (!trimmedCustomerName) {
      alert(
        isTableOrder
          ? `⚠️ Por favor ingresa tu Nombre de Comensal para la Mesa #${selectedTable}.\n\nEsto asegura que la cocina y el camarero identifiquen claramente tus platos y tu cuenta individual.`
          : `⚠️ Por favor ingresa tu Nombre o Alias.\n\nEs necesario para identificar tu pedido y registrar tus consumos en el restaurante.`
      );
      setIsSubmittingOrder(false);
      return;
    }

    // 2. Validar WhatsApp / Teléfono del cliente (obligatorio para rastreo en vivo y registro en CRM)
    const trimmedCustomerPhone = customerPhone.trim();
    const cleanCustomerDigits = trimmedCustomerPhone.replace(/\D/g, "");
    if (!trimmedCustomerPhone || cleanCustomerDigits.length < 8) {
      alert(
        `📱 Por favor ingresa tu número de WhatsApp o teléfono (mínimo 8 dígitos, ej: 0991234567).\n\nEs requerido para enviarte el estado de tu pedido y registrar tus beneficios y puntos de fidelización en ${restaurant.name}.`
      );
      setIsSubmittingOrder(false);
      return;
    }

    // 3. Validar Dirección de Envío si es a Domicilio
    if (isDeliveryOrder && !deliveryAddress.trim()) {
      alert(`📍 Por favor ingresa tu Dirección de Envío para el pedido a domicilio.`);
      setIsSubmittingOrder(false);
      return;
    }

    // Check minimum order requirement for delivery distance
    if (isDeliveryOrder && selectedKmRate?.minOrder && subtotal < selectedKmRate.minOrder) {
      alert(`⛔ No se puede procesar el pedido.\n\nPara el rango "${selectedKmRate.label}", el mínimo de compra requerido es de $${selectedKmRate.minOrder.toFixed(2)}.\nTu subtotal actual es de $${subtotal.toFixed(2)} (te faltan $${(selectedKmRate.minOrder - subtotal).toFixed(2)} en consumo).`);
      setIsSubmittingOrder(false);
      return;
    }

    // Validar existencias de stock de forma estricta en el cliente antes de proceder (incluyendo variantes con modificadores del mismo plato)
    const qtyByDishId = new Map<string, number>();
    for (const item of cart) {
      qtyByDishId.set(item.dish.id, (qtyByDishId.get(item.dish.id) || 0) + item.quantity);
    }
    for (const item of cart) {
      const live = liveStockMap[item.dish.id];
      const trackStock = live ? live.trackStock === true : item.dish.trackStock === true;
      const isConfigured = live
        ? typeof live.stock === "number" && live.stock !== null
        : typeof item.dish.stock === "number" && item.dish.stock !== null;
      const curStock = live ? (live.stock ?? 0) : (item.dish.stock ?? 0);
      const isAvail = live ? live.isAvailable : item.dish.isAvailable;

      if (!isAvail) {
        alert(`⛔ No se puede procesar el pedido.\n\nEl producto "${item.dish.name}" se encuentra agotado.`);
        isSubmittingOrderRef.current = false;
        setIsSubmittingOrder(false);
        return;
      }
      if (trackStock) {
        if (!isConfigured) {
          alert(`⛔ No se puede procesar el pedido.\n\nEl producto "${item.dish.name}" no tiene el stock configurado en el sistema.`);
          isSubmittingOrderRef.current = false;
          setIsSubmittingOrder(false);
          return;
        }
        if (curStock <= 0) {
          alert(`⛔ No se puede procesar el pedido.\n\nEl producto "${item.dish.name}" se encuentra agotado.`);
          isSubmittingOrderRef.current = false;
          setIsSubmittingOrder(false);
          return;
        }
        const totalRequestedForDish = qtyByDishId.get(item.dish.id) || item.quantity;
        if (totalRequestedForDish > curStock) {
          alert(`⛔ No se puede procesar el pedido.\n\nSolo quedan ${curStock} unidad(es) de "${item.dish.name}". Por favor ajusta la cantidad en tu carrito.`);
          isSubmittingOrderRef.current = false;
          setIsSubmittingOrder(false);
          return;
        }
      }
    }

    // Pre-validar existencias de stock en el servidor en tiempo real (máximo 8s; fallo seguro)
    const stockPrecheck = await runPreCheckoutStockCheck(fetch, {
      restaurantId: restaurant.id,
      items: cart.map((i) => ({ dishId: i.dish.id, quantity: i.quantity })),
    });
    if (stockPrecheck.dishes) {
      setLiveStockMap(stockPrecheck.dishes);
    }
    if (stockPrecheck.shouldBlock && Array.isArray(stockPrecheck.adjustments)) {
      const msgs = stockPrecheck.adjustments.map((a: any) => a.message);
      alert("Aviso de disponibilidad de productos:\n\n" + msgs.join("\n"));
      await refreshLiveStock(false);
      isSubmittingOrderRef.current = false;
      setIsSubmittingOrder(false);
      return;
    }

    // Save order in database first
    const itemsData = cart.map((item) => ({
      dishId: item.dish.id,
      dishName: item.dish.name,
      price: item.unitPrice ?? item.dish.price,
      quantity: item.quantity,
      modifiers: item.selectedModifiers,
      notes: (!item.selectedModifiers || item.selectedModifiers.length === 0)
        ? (item.modifiersNotes || undefined)
        : undefined,
    }));

    const fullCustomerAddress = isDeliveryOrder
      ? (deliveryReference.trim()
          ? `${deliveryAddress.trim()}\nRef: ${deliveryReference.trim()}`
          : deliveryAddress.trim())
      : undefined;

    let paymentDetailsStr: string | undefined = undefined;
    let normalizedMethod = "efectivo";

    if (selectedMethod === "deuna" || selectedMethod === "qr") {
      normalizedMethod = "deuna";
      paymentDetailsStr = "Pago móvil Deuna (Banco Pichincha)";
    } else if (selectedMethod === "payphone") {
      normalizedMethod = "payphone";
      paymentDetailsStr = "Payphone (Tarjeta o Saldo)";
    } else {
      normalizedMethod = "efectivo";
      if (cashBillAmount === "exact") {
        paymentDetailsStr = "Monto exacto (sin cambio)";
      } else {
        const val = cashBillAmount === "custom" ? parseFloat(customCashAmount) : parseFloat(cashBillAmount);
        if (!isNaN(val) && val > total) {
          const change = val - total;
          paymentDetailsStr = `Paga con $${val.toFixed(2)} (Llevar cambio: $${change.toFixed(2)})`;
        } else {
          paymentDetailsStr = "Pago en efectivo";
        }
      }
    }

    const targetMesa = isDeliveryOrder
      ? "DELIVERY"
      : isTableOrder
      ? selectedTable
      : "LLEVAR";
    const targetTipoEntrega = isDeliveryOrder
      ? "DOMICILIO"
      : isTableOrder
      ? "SALON"
      : "RETIRO";
    const targetMetodoEntrega = isDeliveryOrder ? "domicilio" : isTableOrder ? "salon" : "retiro";

    let result: any;
    let clientOrderId: string;
    let clientSecret: string;
    let effectiveTargetMesa = targetMesa;
    let effectiveTargetTipoEntrega = targetTipoEntrega;
    let effectiveMetodoEntrega = targetMetodoEntrega;
    let effectiveKdsItems = itemsData;
    let effectiveCustomerName = customerName.trim();
    let effectiveCustomerPhone: string | null = customerPhone.trim() || null;
    let effectiveCustomerAddress: string | null = fullCustomerAddress || null;
    let effectiveDeliveryCost = deliveryCost || 0;
    let effectiveTotal = total;
    let effectiveIsTableOrder = isTableOrder;

    // COMPROBACIÓN DE COMPRA INCIERTA:
    // Si hay un intento previo no resuelto (respuesta perdida, error de red o corrección de método tras PREPAGO_REQUERIDO),
    // recuperamos PRIMERO ese intento con su mismo orderId, clientSecret y snapshot original, impidiendo crear una segunda compra.
    const pendingAttempt = pendingAttemptRef.current;
    if (pendingAttempt) {
      if (isPrepagoCorrectionMode) {
        if (normalizedMethod === "efectivo") {
          setIsSubmittingOrder(false);
          isSubmittingOrderRef.current = false;
          setCheckoutRejectionMessage("Selecciona Deuna o Payphone para reintentar el mismo pedido.");
          return;
        }
        const correctedAttempt: PendingCheckoutAttempt = {
          ...pendingAttempt,
          actionPayload: {
            ...pendingAttempt.actionPayload,
            paymentMethod: normalizedMethod,
            paymentDetails: paymentDetailsStr,
          },
        };
        pendingAttemptRef.current = correctedAttempt;
        if (typeof window !== "undefined" && window.sessionStorage) {
          savePendingAttemptToStorage(window.sessionStorage, businessStorageKey, correctedAttempt);
        }
        await runPendingAttemptRecovery(correctedAttempt);
        return;
      }
      await runPendingAttemptRecovery(pendingAttempt);
      return;
    }
      // Intento nuevo: generar llaves y registrar snapshot del intento en sessionStorage ANTES del envío
      const generateSecureUUID = (): string => {
        if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
          return crypto.randomUUID();
        }
        if (typeof crypto !== "undefined" && typeof crypto.getRandomValues === "function") {
          const bytes = new Uint8Array(16);
          crypto.getRandomValues(bytes);
          bytes[6] = (bytes[6] & 0x0f) | 0x40; // Version 4
          bytes[8] = (bytes[8] & 0x3f) | 0x80; // Variant 10
          const hex = Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
          return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20, 32)}`;
        }
        throw new Error("Entorno sin soporte para aleatoriedad criptográfica segura.");
      };

      const generateSecureSecret = (): string => {
        if (typeof crypto !== "undefined" && typeof crypto.getRandomValues === "function") {
          const bytes = new Uint8Array(32);
          crypto.getRandomValues(bytes);
          return Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
        }
        if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
          return `${crypto.randomUUID()}-${crypto.randomUUID()}`.replace(/-/g, "");
        }
        throw new Error("Entorno sin soporte para aleatoriedad criptográfica segura.");
      };

      if (!activeCheckoutKeysRef.current) {
        activeCheckoutKeysRef.current = {
          orderId: generateSecureUUID(),
          secret: generateSecureSecret(),
        };
      }
      clientOrderId = activeCheckoutKeysRef.current.orderId;
      clientSecret = activeCheckoutKeysRef.current.secret;

      const isExtraRound = Boolean(isTableOrder && openTableSession?.tableSessionToken);

      const actionPayload = {
        orderId: clientOrderId,
        clientSecret: clientSecret,
        restaurantId: restaurant.id,
        tableName: selectedTable || "Llevar",
        customerName: customerName.trim() || undefined,
        customerPhone: customerPhone.trim() || undefined,
        customerAddress: fullCustomerAddress,
        subtotal,
        iva,
        serviceCharge,
        tip,
        deliveryCost,
        deliveryKmRateId: selectedKmRate?.id,
        seasonRateName: activeRate ? activeRate.name : undefined,
        seasonRateAmount: seasonBonusAmount,
        couponCode: appliedCoupon ? appliedCoupon.code : undefined,
        discountAmount: couponDiscount,
        total,
        paymentMethod: normalizedMethod,
        paymentDetails: paymentDetailsStr,
        items: itemsData,
        isRound: isExtraRound,
        tableSessionToken: isExtraRound ? openTableSession?.tableSessionToken : undefined,
        parentOrderId: isExtraRound ? (openTableSession as any)?.orderId : undefined,
        roundAttemptId: clientOrderId,
      };

      const newAttempt: PendingCheckoutAttempt = {
        orderId: clientOrderId,
        clientSecret: clientSecret,
        actionPayload,
        itemsData,
        kdsTargetMesa: targetMesa,
        kdsTargetTipoEntrega: targetTipoEntrega,
        kdsMetodoEntrega: targetMetodoEntrega,
        fullCustomerAddress: fullCustomerAddress || null,
        customerName: customerName.trim(),
        customerPhone: customerPhone.trim() || "",
        deliveryCost: deliveryCost || 0,
        total: total,
        isTableOrder,
        isDeliveryOrder,
        savedAt: new Date().toISOString(),
      };

      // PERSISTIR EN MEMORIA Y EN SESSIONSTORAGE ANTES DE ENVIAR
      pendingAttemptRef.current = newAttempt;
      if (typeof window !== "undefined" && window.sessionStorage) {
        savePendingAttemptToStorage(window.sessionStorage, businessStorageKey, newAttempt);
      }

      try {
        const raced = await raceCreateOrderWithTimeout(createOrderAction(actionPayload));
        if (raced.timedOut || !raced.result) {
          setCheckoutRecoveryNotice(CREATE_ORDER_TIMEOUT_RECOVERY_MESSAGE);
          await runPendingAttemptRecovery(newAttempt);
          return;
        }
        result = raced.result;
      } catch (actionErr: any) {
        isSubmittingOrderRef.current = false;
        setIsSubmittingOrder(false);
        const resolution = processCheckoutAttemptResult(actionErr);
        alert(resolution.userMessage);
        return;
      }

      const resolution = processCheckoutAttemptResult(result);
      if (resolution.type === "BLOCKED_NEEDS_RESOLUTION") {
        isSubmittingOrderRef.current = false;
        setIsSubmittingOrder(false);
        setIsPrepagoCorrectionMode(false);
        setCheckoutBlockedMessage(resolution.userMessage);
        alert(resolution.userMessage);
        return;
      }
      if (resolution.type === "PREPAGO_CORRECTION_REQUIRED") {
        // Conserva pendingAttemptRef, activeCheckoutKeysRef y sessionStorage (mismo orderId + clientSecret).
        // Solo permite corregir el método de pago para reintentar ese mismo intento.
        isSubmittingOrderRef.current = false;
        setIsSubmittingOrder(false);
        setIsPrepagoCorrectionMode(true);
        setCheckoutRejectionMessage(resolution.userMessage);
        if (hasDeunaOrBankMethod) {
          setPaymentMethod("deuna");
        } else if (hasPayphoneMethod) {
          setPaymentMethod("payphone");
        }
        alert(resolution.userMessage);
        return;
      }
      if (resolution.type === "RETRY_SAME_ATTEMPT") {
        isSubmittingOrderRef.current = false;
        setIsSubmittingOrder(false);
        alert(resolution.userMessage);
        return;
      }
      if (resolution.type === "ORDER_WAS_CANCELLED") {
        try {
          if (typeof window !== "undefined" && window.sessionStorage) {
            clearPendingAttemptFromStorage(window.sessionStorage, businessStorageKey);
          }
        } catch {}
        pendingAttemptRef.current = null;
        activeCheckoutKeysRef.current = null;
        setIsPrepagoCorrectionMode(false);
        setCheckoutBlockedMessage(null);
        setCheckoutRejectionMessage(null);
        setCheckoutRecoveryNotice(resolution.userMessage);
        return;
      }
      if (resolution.type === "DEFINITIVE_REJECTION") {
        isSubmittingOrderRef.current = false;
        setIsSubmittingOrder(false);
        if (typeof window !== "undefined" && window.sessionStorage) {
          clearPendingAttemptFromStorage(window.sessionStorage, businessStorageKey);
        }
        pendingAttemptRef.current = null;
        activeCheckoutKeysRef.current = null;
        setCheckoutRejectionMessage(resolution.userMessage);
        alert(resolution.userMessage);
        await refreshLiveStock(true);
        return;
      }

    // Actualización optimista inmediata del stock para que este y otros clientes vean el producto agotado o reducido
    setLiveStockMap((prev) => {
      const next = { ...prev };
      for (const item of cart) {
        const cur = next[item.dish.id];
        if (cur && cur.trackStock && typeof cur.stock === "number") {
          const nextStock = Math.max(0, cur.stock - item.quantity);
          next[item.dish.id] = {
            ...cur,
            stock: nextStock,
            isAvailable: nextStock > 0 ? cur.isAvailable : false,
          };
        }
      }
      return next;
    });

    // Sincronizar en segundo plano
    refreshLiveStock(false);

    // Persistir datos del cliente en localStorage para futuros pedidos y sincronizar con Ubícame Pass
    try {
      localStorage.setItem(
        "menuqr_saved_customer",
        JSON.stringify({
          name: trimmedCustomerName,
          phone: trimmedCustomerPhone,
        })
      );

      // Sincronización automática de perfil, restaurante e items en Ubícame Pass
      if (typeof window !== "undefined") {
        const existingProfileRaw = localStorage.getItem("ubicame_pass_profile");
        const existingProfile = existingProfileRaw ? JSON.parse(existingProfileRaw) : {};
        localStorage.setItem(
          "ubicame_pass_profile",
          JSON.stringify({
            ...existingProfile,
            name: trimmedCustomerName,
            phone: trimmedCustomerPhone,
            updatedAt: new Date().toISOString(),
          })
        );

        // Guardar local en favoritos de Ubícame Pass si aún no está guardado
        const rawPlaces = localStorage.getItem("ubicame_pass_favorite_places");
        const places = rawPlaces ? JSON.parse(rawPlaces) : [];
        if (!places.some((p: any) => p.slug === restaurant.slug || p.id === restaurant.id)) {
          const newPlace = {
            id: restaurant.id,
            name: restaurant.name,
            slug: restaurant.slug,
            logoUrl: restaurant.logoUrl,
            coverUrl: restaurant.coverUrl,
            vertical: "menuqr",
            category: restaurant.specialty || "Restaurante",
            city: restaurant.city || "Ecuador",
          };
          localStorage.setItem("ubicame_pass_favorite_places", JSON.stringify([newPlace, ...places].slice(0, 50)));
        }

        // Guardar platos pedidos en favoritos / habituales de Ubícame Pass
        const rawItems = localStorage.getItem("ubicame_pass_favorite_items");
        const items = rawItems ? JSON.parse(rawItems) : [];
        cart.forEach((cItem) => {
          const existingItemIndex = items.findIndex((it: any) => it.id === cItem.dish.id);
          if (existingItemIndex >= 0) {
            items[existingItemIndex].orderCount = (items[existingItemIndex].orderCount || 1) + 1;
          } else {
            items.unshift({
              id: cItem.dish.id,
              name: cItem.dish.name,
              price: cItem.dish.price,
              imageUrl: cItem.dish.imageUrl,
              businessName: restaurant.name,
              businessSlug: restaurant.slug,
              vertical: "menuqr",
              orderCount: 1,
            });
          }
        });
        localStorage.setItem("ubicame_pass_favorite_items", JSON.stringify(items.slice(0, 50)));
      }
    } catch {}

    // Sincronizar el pedido con el KDS de cocina y Caja POS en PostgreSQL (Mesas, Domicilio o Para Llevar)
    const builtKdsItems = effectiveKdsItems.map((i: any, idx: number) => {
      const orderItemId = (result as any)?.items?.[idx]?.id || i.orderItemId || i.id;
      return {
        dishId: i.dishId || i.id,
        id: i.dishId || i.id,
        orderItemId,
        nombre: i.dishName || i.nombre || i.name,
        cantidad: i.quantity || i.cantidad || 1,
        precio: i.price ?? i.precio ?? 0,
        notas: i.notes || i.modifiersNotes || null,
      };
    });

    // Preservar estado de pedido creado + token KDS antes de despachar a cocina
    const updatedAfterOrder: PendingCheckoutAttempt = {
      ...newAttempt,
      orderCreated: true,
      orderNumber: result.orderNumber,
      dispatchToken: result.dispatchToken,
      isRound: Boolean(result.isRound || isExtraRound),
      roundAttemptId: clientOrderId,
      tableSessionToken: result.table_session_token || result.tableSessionToken || openTableSession?.tableSessionToken,
      kdsItems: builtKdsItems,
    };
    pendingAttemptRef.current = updatedAfterOrder;
    try {
      if (typeof window !== "undefined" && window.sessionStorage) {
        savePendingAttemptToStorage(window.sessionStorage, businessStorageKey, updatedAfterOrder);
      }
    } catch {}

    if (!result.dispatchToken) {
      // Token ausente en el envío inicial: aviso no bloqueante y reintento seguro sin duplicar
      console.warn("[Checkout Recovery]", { orderId: result.orderId || clientOrderId, stage: "missing_dispatch_token" });
      setCheckoutRecoveryNotice("Tu pedido está registrado, pero falta confirmar su envío a cocina. Reintenta la comprobación; no hagas otro pedido.");
      return;
    }

    const kdsPayload: KdsDispatchPayload = {
      order_id: result.orderId,
      dispatch_token: result.dispatchToken,
      negocio_id: restaurant.id,
      slug: restaurant.slug,
      mesa: effectiveTargetMesa,
      tipo_entrega: effectiveTargetTipoEntrega,
      metodo_entrega: effectiveMetodoEntrega,
      skip_stock_deduction: true, // createOrderAction ya dedujo atómicamente el stock
      is_round: Boolean(result.isRound || isExtraRound),
      round_attempt_id: clientOrderId,
      table_session_token: result.table_session_token || result.tableSessionToken || openTableSession?.tableSessionToken,
      items: builtKdsItems,
      cliente_nombre: effectiveCustomerName,
      cliente_telefono: effectiveCustomerPhone,
      cliente_direccion: effectiveCustomerAddress,
      costo_envio: effectiveDeliveryCost,
      total: result.total ?? effectiveTotal,
    };

    const kdsDispatchRes = await executeKdsDispatch(fetch, clientSecret, kdsPayload);

    if (!kdsDispatchRes.confirmed) {
      // ANTE ERROR HTTP, RESPUESTA INVÁLIDA, TIMEOUT O EXCEPCIÓN:
      // Conserva el intento original (pedido y despacho KDS) con aviso no bloqueante para reintentar sin duplicar.
      console.warn("[Checkout Recovery]", {
        orderId: result.orderId || clientOrderId,
        stage: kdsDispatchRes.timedOut ? "kds_dispatch_timeout" : "kds_dispatch_unconfirmed",
      });
      setCheckoutRecoveryNotice(
        kdsDispatchRes.timedOut
          ? "La conexión con cocina tardó demasiado y no confirmó a tiempo. Tu pedido puede haberse registrado; reintenta la comprobación sin hacer otro pedido."
          : "Tu pedido está registrado, pero falta confirmar su envío a cocina. Reintenta la comprobación; no hagas otro pedido."
      );
      return;
    }

    if (effectiveIsTableOrder && kdsDispatchRes.pedido) {
      setLiveTableOrder(kdsDispatchRes.pedido);
    }

    try {
      if (typeof window !== "undefined" && window.sessionStorage) {
        window.sessionStorage.setItem(
          `active_order_${restaurant.slug}`,
          JSON.stringify({
            orderId: result.orderId,
            orderNumber: result.orderNumber,
            clientSecret: clientSecret,
            savedAt: new Date().toISOString(),
          })
        );
      }
    } catch {}

    if (isTableOrder) {
      // Persistir sesión de mesa abierta (Opción 3)
      const sessionData = {
        tableName: selectedTable,
        orderId: result.orderId || openTableSession?.orderId,
        orderNumber: result.orderNumber || openTableSession?.orderNumber,
        customerName: customerName.trim(),
        customerPhone: customerPhone.trim() || undefined,
        startedAt: openTableSession?.startedAt || new Date().toISOString(),
        isVerified: isTableVerified || openTableSession?.isVerified || false,
        tableSessionToken: result.table_session_token || result.tableSessionToken || openTableSession?.tableSessionToken,
      };
      try {
        localStorage.setItem(`menuqr_open_table_${restaurant.slug}`, JSON.stringify(sessionData));
      } catch {}
      setOpenTableSession(sessionData);
    }

    // CONFIRMAR AL COMPRADOR Y LIBERAR UI ANTES DE EFECTOS SECUNDARIOS (WhatsApp / popups)
    try {
      if (typeof window !== "undefined" && window.sessionStorage) {
        clearPendingAttemptFromStorage(window.sessionStorage, businessStorageKey);
      }
    } catch {}
    setCart([]);
    activeCheckoutKeysRef.current = null;
    pendingAttemptRef.current = null;
    setCheckoutBlockedMessage(null);
    setCheckoutRejectionMessage(null);
    setCheckoutRecoveryNotice(null);
    setIsPrepagoCorrectionMode(false);
    setIsCheckoutOpen(false);

    if (isTableOrder || isExtraRound) {
      setExtraRoundSuccessToast(true);
      setTimeout(() => setExtraRoundSuccessToast(false), 5000);
    } else {
      setOrderSuccessInfo({ orderNumber: result.orderNumber || 1 });
    }

    let message = isTableOrder 
      ? isExtraRound
        ? `¡Hola! *RONDA EXTRA / AÑADIDO* para la *Mesa #${selectedTable}* (Comensal: *${customerName.trim()}*) en *${restaurant.name}*:\n\n`
        : `¡Hola! Me gustaría hacer un pedido para la *Mesa #${selectedTable}* (Comensal: *${customerName.trim()}*) en *${restaurant.name}*:\n\n`
      : `¡Hola! Me gustaría hacer un pedido en *${restaurant.name}*:\n\n`;

    message += `*Número de Pedido:* #${result.orderNumber || 1}\n`;
    message += isTableOrder
      ? isExtraRound
        ? `*Detalle de Ronda Extra (${customerName.trim()}):*\n`
        : `*Detalle de Comanda (${customerName.trim()}):*\n`
      : `*Detalle del Pedido:*\n`;
    message += `-----------------------------------\n`;
    
    cart.forEach((item) => {
      message += `• *${item.quantity}x* ${item.dish.name} ($${formatPrice(item.unitPrice ?? item.dish.price)} c/u)\n`;
      if (item.modifiersNotes) {
        message += `  └ Nota: _${item.modifiersNotes}_\n`;
      }
    });

    message += `-----------------------------------\n`;
    if (selectedTable === "Domicilio") {
      message += `*Modalidad:* Envío a Domicilio\n`;
      if (customerName.trim()) {
        message += `*Cliente / Alias:* ${customerName.trim()}\n`;
      }
      if (customerPhone.trim()) {
        message += `*WhatsApp / Teléfono:* ${customerPhone.trim()}\n`;
      }
      message += `*Dirección de Envío:* ${deliveryAddress}\n`;
      if (deliveryReference.trim()) {
        message += `*Referencia:* ${deliveryReference.trim()}\n`;
      }
    } else if (isTableOrder) {
      message += `*Mesa:* #${selectedTable}\n`;
      message += `*Comensal:* ${customerName.trim()}\n`;
      if (isExtraRound) {
        message += `*Tipo de Comanda:* Ronda Adicional en Mesa Abierta\n`;
      }
      if (customerPhone.trim()) {
        message += `*WhatsApp / Teléfono:* ${customerPhone.trim()}\n`;
      }
    } else {
      message += `*Modalidad:* Para llevar / Retiro\n`;
      if (customerName.trim()) {
        message += `*Cliente / Alias:* ${customerName.trim()}\n`;
      }
      if (customerPhone.trim()) {
        message += `*WhatsApp / Teléfono:* ${customerPhone.trim()}\n`;
      }
    }
    // Usar importes finales autoritativos devueltos y guardados por el servidor
    const savedSubtotal = typeof (result as any)?.subtotal === "number" ? (result as any).subtotal : (typeof kdsDispatchRes?.savedAmounts?.subtotal === "number" ? kdsDispatchRes.savedAmounts.subtotal : subtotal);
    const savedDiscount = typeof (result as any)?.discountAmount === "number" ? (result as any).discountAmount : couponDiscount;
    const savedSeasonBonus = typeof (result as any)?.seasonRateAmount === "number" ? (result as any).seasonRateAmount : seasonBonusAmount;
    const savedIva = typeof (result as any)?.iva === "number" ? (result as any).iva : (typeof kdsDispatchRes?.savedAmounts?.iva === "number" ? kdsDispatchRes.savedAmounts.iva : iva);
    const savedService = typeof (result as any)?.serviceCharge === "number" ? (result as any).serviceCharge : (typeof kdsDispatchRes?.savedAmounts?.serviceCharge === "number" ? kdsDispatchRes.savedAmounts.serviceCharge : serviceCharge);
    const savedDelivery = typeof (result as any)?.deliveryCost === "number" ? (result as any).deliveryCost : (typeof kdsDispatchRes?.savedAmounts?.deliveryCost === "number" ? kdsDispatchRes.savedAmounts.deliveryCost : deliveryCost);
    const savedTip = typeof (result as any)?.tip === "number" ? (result as any).tip : tip;
    const savedTotal = typeof (result as any)?.total === "number" ? (result as any).total : (typeof kdsDispatchRes?.savedAmounts?.total === "number" ? kdsDispatchRes.savedAmounts.total : total);

    if (appliedCoupon && savedDiscount > 0) {
      message += `*Cupón Aplicado:* ${appliedCoupon.code} (-$${savedDiscount.toFixed(2)})\n`;
    }
    message += `*Subtotal Base:* $${savedSubtotal.toFixed(2)}\n`;

    if (activeRate && savedSeasonBonus !== 0) {
      message += `*Ajuste ${activeRate.isHoliday ? "Festivo" : "Temporada"} (${activeRate.name}):* ${savedSeasonBonus > 0 ? "+" : ""}$${savedSeasonBonus.toFixed(2)}\n`;
    }

    if (restaurant.ivaPercent > 0) {
      if (ivaIncluded) {
        message += `*IVA (${restaurant.ivaPercent}%):* Incluido en el precio\n`;
      } else {
        message += `*IVA (${restaurant.ivaPercent}%):* $${savedIva.toFixed(2)}\n`;
      }
    }

    if (isTableOrder && restaurant.servicePercent > 0) {
      if (serviceIncluded) {
        message += `*Servicio (${restaurant.servicePercent}%):* Incluido en el precio\n`;
      } else {
        message += `*Servicio (${restaurant.servicePercent}%):* $${savedService.toFixed(2)}\n`;
      }
    }
    if (selectedTable === "Domicilio" && savedDelivery > 0) {
      message += `*Costo de Envío (${selectedKmRate?.label || "Domicilio"}):* $${savedDelivery.toFixed(2)}\n`;
    }
    if (savedTip > 0) {
      message += `*Propina:* $${savedTip.toFixed(2)}\n`;
    }
    message += `*Total a Pagar:* $${savedTotal.toFixed(2)}\n`;

    let paymentMethodText = "Efectivo / Contra entrega en local";
    if (selectedMethod === "deuna" || selectedMethod === "qr") {
      paymentMethodText = "Deuna (Banco Pichincha) - Adjunto comprobante";
    } else if (selectedMethod === "payphone") {
      paymentMethodText = "Payphone (Tarjeta / Saldo) - Adjunto comprobante";
    } else {
      if (cashBillAmount === "exact") {
        paymentMethodText = "Efectivo (Monto exacto, sin cambio)";
      } else {
        const val = cashBillAmount === "custom" ? parseFloat(customCashAmount) : parseFloat(cashBillAmount);
        if (!isNaN(val) && val > savedTotal) {
          const change = val - savedTotal;
          paymentMethodText = `Efectivo (Paga con: $${val.toFixed(2)} | Cambio a llevar: $${change.toFixed(2)})`;
        } else {
          paymentMethodText = "Efectivo contra entrega";
        }
      }
    }
    message += `*Método de Pago:* ${paymentMethodText}\n`;

    if ((selectedMethod === "deuna" || selectedMethod === "qr") && restaurant.paymentQrUrl) {
      const qrFullUrl = restaurant.paymentQrUrl.startsWith("http") 
        ? restaurant.paymentQrUrl 
        : `${window.location.origin}${restaurant.paymentQrUrl}`;
      message += `*QR Deuna:* ${qrFullUrl}\n`;
    }
    if (selectedMethod === "payphone" && (restaurant as any).payphoneUrl) {
      message += `*Link Payphone:* ${(restaurant as any).payphoneUrl}\n`;
    }

    const trackingUrl = `${window.location.origin}/${restaurant.slug}/rastreo?order=${result.orderNumber || result.orderId}`;
    message += `\n*Rastreo del Pedido en vivo:* ${trackingUrl}\n`;
    message += `_Pedido registrado en MenuQR Pro_`;

    const rawPhone = (restaurant.whatsappNumber || (restaurant as any).whatsapp || "").toString();
    let formattedPhone = rawPhone.replace(/\D/g, "");
    if (!formattedPhone) {
      return;
    }

    if (!formattedPhone.startsWith("593") && formattedPhone.startsWith("0")) {
      formattedPhone = "593" + formattedPhone.substring(1);
    } else if (!formattedPhone.startsWith("593") && formattedPhone.length === 9) {
      formattedPhone = "593" + formattedPhone;
    } else if (formattedPhone.length === 10 && formattedPhone.startsWith("09")) {
      formattedPhone = "593" + formattedPhone.substring(1);
    }

    try {
      const encodedMessage = encodeURIComponent(message);
      const whatsappUrl = `https://wa.me/${formattedPhone}?text=${encodedMessage}`;
      window.open(whatsappUrl, "_blank");
    } catch {
      console.warn("[Checkout Recovery]", { orderId: result.orderId || clientOrderId, stage: "whatsapp_open_failed" });
    }
    } catch (unexpectedErr) {
      console.warn("[Checkout Recovery]", {
        orderId: activeCheckoutKeysRef.current?.orderId || null,
        stage: "checkout_unexpected_error",
      });
      setCheckoutRecoveryNotice("Ocurrió una interrupción al confirmar tu pedido. Tus datos se conservan; reintenta sin duplicar compras.");
    } finally {
      isSubmittingOrderRef.current = false;
      setIsSubmittingOrder(false);
      setIsCheckingPreviousOrder(false);
    }
  };

  // Opción 3: Acción para "Llamar al Mesero"
  const handleLlamarMesero = async () => {
    const mesaTarget = openTableSession?.tableName || selectedTable;
    if (!mesaTarget) {
      setIsTableModalOpen(true);
      return;
    }

    setIsLlamandoMesero(true);
    try {
      const res = await fetch("/api/pedidos/llamar-mesero", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          negocio_id: restaurant.id,
          mesa: mesaTarget,
          comensal: customerName || openTableSession?.customerName || "Comensal",
        }),
      });
      const data = await res.json();
      if (data.ok) {
        setLlamadaMeseroEnviada(true);
        if (liveTableOrder) {
          setLiveTableOrder({ ...liveTableOrder, solicita_mesero: true });
        }
        setTimeout(() => setLlamadaMeseroEnviada(false), 8000);
      }
    } catch (e) {
      console.error("Error al llamar mesero:", e);
    } finally {
      setIsLlamandoMesero(false);
    }
  };

  // Opción 3: Acción para "Pedir la Cuenta"
  const handleSolicitarCuenta = async () => {
    const mesaTarget = openTableSession?.tableName || selectedTable;
    if (!mesaTarget) return;

    setIsSubmittingBill(true);
    try {
      const currentTotal = liveTableOrder ? Number(liveTableOrder.total) : cartTotal;
      const tipAmount = currentTotal * (billTipPercent / 100);
      const finalBillTotal = currentTotal + tipAmount;
      const comensalName = customerName || openTableSession?.customerName || "Comensal";

      const res = await fetch("/api/pedidos/pedir-cuenta", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          negocio_id: restaurant.id,
          mesa: mesaTarget,
          comensal: comensalName,
          metodo_pago:
            billPaymentMethod === "cash"
              ? "Efectivo"
              : billPaymentMethod === "qr"
              ? "QR / Transferencia"
              : "Tarjeta en mesa",
          propina: tipAmount,
          total: finalBillTotal,
        }),
      });
      const data = await res.json();

      // Enviar por WhatsApp la notificación de solicitud de cuenta
      let billMessage = `¡Hola! Por favor la cuenta para la *Mesa #${mesaTarget}* (Comensal: *${comensalName}*) en *${restaurant.name}*:\n\n`;
      billMessage += `• *Consumo Acumulado:* $${currentTotal.toFixed(2)}\n`;
      if (tipAmount > 0) {
        billMessage += `• *Propina (${billTipPercent}%):* $${tipAmount.toFixed(2)}\n`;
      }
      billMessage += `• *Total a Pagar:* $${finalBillTotal.toFixed(2)}\n`;
      billMessage += `• *Método de Pago:* ${
        billPaymentMethod === "cash"
          ? "Efectivo"
          : billPaymentMethod === "qr"
          ? "QR de Cobro / Transferencia"
          : "Tarjeta en mesa"
      }\n\n`;
      billMessage += `_Muchas gracias por la excelente atención._`;

      const rawPhone = (restaurant.whatsappNumber || (restaurant as any).whatsapp || "").toString();
      let formattedPhone = rawPhone.replace(/\D/g, "");
      if (formattedPhone) {
        if (!formattedPhone.startsWith("593") && formattedPhone.startsWith("0")) {
          formattedPhone = "593" + formattedPhone.substring(1);
        } else if (!formattedPhone.startsWith("593") && formattedPhone.length === 9) {
          formattedPhone = "593" + formattedPhone;
        } else if (formattedPhone.length === 10 && formattedPhone.startsWith("09")) {
          formattedPhone = "593" + formattedPhone.substring(1);
        }
        const waUrl = `https://wa.me/${formattedPhone}?text=${encodeURIComponent(billMessage)}`;
        window.open(waUrl, "_blank");
      }

      setIsBillModalOpen(false);
      if (liveTableOrder) {
        setLiveTableOrder({ ...liveTableOrder, estado: "por_pagar" });
      }
    } catch (e) {
      console.error("Error al solicitar cuenta:", e);
    } finally {
      setIsSubmittingBill(false);
    }
  };

  const handleCerrarMesaManualmente = () => {
    if (confirm("¿Deseas cerrar tu sesión en esta mesa? Se desvinculará tu mesa abierta en este navegador.")) {
      try {
        localStorage.removeItem(`menuqr_open_table_${restaurant.slug}`);
      } catch {}
      setOpenTableSession(null);
      setLiveTableOrder(null);
    }
  };

  return (
    <div className="min-h-screen bg-slate-950 text-slate-100 flex flex-col font-sans selection:bg-red-500/30">
      {/* Dynamic theme style overrides */}
      <style jsx global>{`
        :root {
          --theme-accent: ${restaurant.themeColor};
        }
        @keyframes shimmer {
          0% { transform: translateX(-150%) skewX(-25deg); }
          100% { transform: translateX(250%) skewX(-25deg); }
        }
        .animate-shimmer {
          animation: shimmer 2.5s infinite;
        }
      `}</style>

      {/* Decorative background gradients */}
      <div className="fixed top-0 left-0 w-full h-full pointer-events-none overflow-hidden z-0">
        <div 
          className="absolute top-[-10%] left-[-20%] w-[80%] h-[60%] rounded-full blur-[150px] opacity-20 transition-all duration-1000"
          style={{ backgroundColor: restaurant.themeColor }}
        ></div>
        <div className="absolute bottom-[-10%] right-[-20%] w-[80%] h-[60%] rounded-full blur-[150px] opacity-10 bg-slate-800"></div>
      </div>

      {/* Sticky Header */}
      <header className="sticky top-0 z-30 bg-slate-950/70 backdrop-blur-xl border-b border-slate-900/80 transition-all duration-300">
        <div className="max-w-6xl xl:max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 py-4 flex items-center justify-between">
          <div className="flex items-center gap-3">
            <SmartLogo
              src={logoClean}
              alt={restaurant.name}
              name={restaurant.name}
              themeColor={restaurant.themeColor}
              className="h-12 w-12 rounded-2xl object-cover border border-slate-800"
            />
            <div>
              <div className="flex items-center gap-2">
                <h1 className="font-extrabold text-white text-base sm:text-lg tracking-tight">{restaurant.name}</h1>
                {(() => {
                  const check = isRestaurantOpen(restaurant, "local");
                  return (
                    <span className={`px-2.5 py-0.5 rounded-full text-[9px] font-black uppercase border ${
                      check.isOpen 
                        ? "bg-emerald-500/20 text-emerald-300 border-emerald-500/30" 
                        : "bg-red-500/20 text-red-300 border-red-500/30"
                    }`} title={check.reason || check.scheduleText}>
                      {check.isOpen ? "🟢 Abierto" : "🔴 Cerrado"}
                    </span>
                  );
                })()}
              </div>
              <p className="text-xs text-slate-400">{bLabels.subTitle}</p>
            </div>
          </div>

          <div className="flex items-center gap-2">
            <SmartExitButton fallbackUrl="/menuqr" slug={restaurant.slug} title="Salir / Volver a MenuQR" />

            <button 
              onClick={() => setIsCartOpen(true)}
              className="relative p-2.5 rounded-2xl bg-slate-900 border border-slate-800 text-slate-200 hover:text-white transition-all duration-200 cursor-pointer"
            >
              <ShoppingCart className="h-5 w-5" />
              {cartCount > 0 && (
                <span 
                  className="absolute -top-1.5 -right-1.5 h-5 w-5 rounded-full text-[10px] font-bold flex items-center justify-center text-white animate-pulse"
                  style={{ backgroundColor: restaurant.themeColor }}
                >
                  {cartCount}
                </span>
              )}
            </button>
          </div>
        </div>

        {/* Navigation Tabs */}
        <div className="max-w-6xl xl:max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 pb-4 pt-1 hidden sm:flex justify-center" style={{ fontFamily: 'var(--font-outfit)' }}>
          <div className="flex p-1.5 bg-slate-900/70 backdrop-blur-md border border-white/10 rounded-2xl w-full sm:w-[420px] gap-1.5 relative z-10 shadow-xl">
            <button
              onClick={() => setCurrentTab("profile")}
              className={`flex-1 flex items-center justify-center gap-2 py-3 rounded-xl text-xs font-black tracking-wide uppercase transition-all duration-300 cursor-pointer ${
                currentTab === "profile" 
                  ? "text-white shadow-lg" 
                  : "text-slate-400 hover:text-slate-200"
              }`}
              style={{ 
                backgroundColor: currentTab === "profile" ? restaurant.themeColor : "transparent",
                boxShadow: currentTab === "profile" ? `0 4px 15px -3px ${restaurant.themeColor}55` : undefined
              }}
            >
              <Store className="h-4 w-4" />
              <span>Perfil Comercial</span>
            </button>
            <button
              onClick={() => setCurrentTab("menu")}
              className={`flex-1 flex items-center justify-center gap-2 py-3 rounded-xl text-xs font-black tracking-wide uppercase transition-all duration-300 cursor-pointer ${
                currentTab === "menu" 
                  ? "text-white shadow-lg" 
                  : "text-slate-400 hover:text-slate-200"
              }`}
              style={{ 
                backgroundColor: currentTab === "menu" ? restaurant.themeColor : "transparent",
                boxShadow: currentTab === "menu" ? `0 4px 15px -3px ${restaurant.themeColor}55` : undefined
              }}
            >
              <BookOpen className="h-4 w-4" />
              <span>{bLabels.catalogTabTitle}</span>
            </button>
          </div>
        </div>

        {/* Scrollable Categories Navigation */}
        {currentTab === "menu" && (
          <div className="bg-slate-950/40 border-t border-slate-900/60 scrollbar-none overflow-x-auto">
            <div className="max-w-6xl xl:max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 flex gap-2.5 py-3">
            {categories.map((cat) => (
              <button
                key={cat.id}
                onClick={() => scrollToCategory(cat.id)}
                className={`px-4 py-2 rounded-full text-xs font-semibold whitespace-nowrap tracking-wide border transition-all duration-200 cursor-pointer ${
                  activeCategory === cat.id
                    ? "text-white border-transparent"
                    : "text-slate-400 bg-slate-900/40 border-slate-900 hover:text-slate-200"
                }`}
                style={{
                  backgroundColor: activeCategory === cat.id ? restaurant.themeColor : undefined,
                }}
              >
                {cat.name}
              </button>
            ))}
          </div>
        </div>
        )}
      </header>

      {/* Main Menu Feed */}
      <main className="flex-1 max-w-6xl xl:max-w-7xl w-full mx-auto px-4 sm:px-6 lg:px-8 pt-6 pb-32 relative z-10 space-y-12">
        {currentTab === "profile" ? (
          <div className="space-y-10 animate-fade-in" style={{ fontFamily: 'var(--font-outfit)' }}>
            {/* COOLINARY STAGE HERO SECTION */}
            <div className="relative rounded-[2.5rem] bg-gradient-to-b from-slate-900/90 via-slate-950 to-slate-950 border border-white/10 p-6 sm:p-10 shadow-2xl overflow-hidden group/hero">
              {/* Subtle Ambient Theme Background Glow */}
              <div 
                className="absolute top-0 right-0 w-[450px] h-[450px] rounded-full blur-[140px] opacity-25 pointer-events-none transition-all duration-700"
                style={{ backgroundColor: restaurant.themeColor }}
              ></div>
              <div className="absolute inset-0 bg-[radial-gradient(#ffffff_1px,transparent_1px)] [background-size:24px_24px] opacity-[0.03] pointer-events-none"></div>

              {/* Owner Controls for Cover */}
              {restaurant.isOwner && (
                <button 
                  onClick={() => setCoverModalOpen(true)}
                  className="absolute top-5 right-5 z-30 flex items-center gap-1.5 px-3.5 py-2 bg-black/70 hover:bg-black border border-white/15 rounded-xl text-xs font-bold text-white transition-all backdrop-blur-md cursor-pointer shadow-xl active:scale-95"
                >
                  {uploadingCover ? (
                    <Loader2 className="h-4 w-4 animate-spin" />
                  ) : (
                    <Camera className="h-4 w-4 text-amber-400" />
                  )}
                  <span>Cambiar Portada</span>
                </button>
              )}

              {/* Main Coolinary Grid */}
              <div className="grid grid-cols-1 lg:grid-cols-12 gap-8 lg:gap-12 items-center relative z-10">
                {/* Left Column: Social Bar + Headline + Description + CTAs */}
                <div className="lg:col-span-7 flex flex-col justify-center space-y-6">
                  {/* Category / Badge */}
                  <div className="flex items-center gap-2 flex-wrap">
                    <span className="inline-flex items-center gap-1.5 px-3.5 py-1 rounded-full text-[11px] font-black uppercase tracking-widest text-amber-400 bg-amber-400/10 border border-amber-400/20">
                      <Sparkles className="h-3.5 w-3.5 text-amber-400" />
                      {restaurant.specialty || "EXPERIENCIA CULINARIA ÚNICA"}
                    </span>
                    {(() => {
                      const check = isRestaurantOpen(restaurant, "local");
                      return (
                        <span className={`px-3 py-1 rounded-full text-[10px] font-black uppercase tracking-wider border ${
                          check.isOpen 
                            ? "bg-emerald-500/20 text-emerald-300 border-emerald-500/30" 
                            : "bg-red-500/20 text-red-300 border-red-500/30"
                        }`}>
                          {check.isOpen ? "🟢 Abierto Ahora" : "🔴 Cerrado Por Ahora"}
                        </span>
                      );
                    })()}
                  </div>

                  {/* Main Display Headline (Big Bold Typography) */}
                  <div className="space-y-2">
                    <h1 className="text-4xl sm:text-5xl lg:text-6xl font-black text-white leading-[1.08] tracking-tight uppercase">
                      {restaurant.name}
                    </h1>
                    <p className="text-sm sm:text-base text-amber-400/90 font-bold uppercase tracking-wider">
                      ¡LA MEJOR CALIDAD, ESO ES TODO!
                    </p>
                  </div>

                  {/* Slogan / Tagline */}
                  <p className="text-slate-300 text-sm sm:text-base leading-relaxed max-w-2xl font-normal">
                    {restaurant.slogan || "Sabores incomparables preparados al instante con los mejores ingredientes y la máxima calidad."}
                  </p>

                  {/* Social Media Column / Row + Action Buttons */}
                  <div className="flex flex-col sm:flex-row items-start sm:items-center gap-4 pt-2">
                    {/* Social Media Pills */}
                    {(restaurant.instagram || restaurant.facebook || restaurant.tiktok || restaurant.whatsappNumber || restaurant.ubicameUrl) && (
                      <div className="flex items-center gap-2 bg-slate-950/80 p-2 rounded-2xl border border-white/10 shrink-0">
                        {restaurant.instagram && (
                          <a
                            href={restaurant.instagram.startsWith("http") ? restaurant.instagram : `https://instagram.com/${restaurant.instagram.replace("@", "")}`}
                            target="_blank"
                            rel="noreferrer"
                            className="h-9 w-9 rounded-xl bg-slate-900 border border-white/5 flex items-center justify-center text-slate-400 hover:text-white hover:border-pink-500/50 hover:bg-pink-500/10 transition duration-200"
                            title="Instagram"
                          >
                            <svg className="h-4 w-4" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><rect width="20" height="20" x="2" y="2" rx="5" ry="5"/><path d="M16 11.37A4 4 0 1 1 12.63 8 4 4 0 0 1 16 11.37z"/><line x1="17.5" x2="17.51" y1="6.5" y2="6.5"/></svg>
                          </a>
                        )}
                        {restaurant.facebook && (
                          <a
                            href={restaurant.facebook.startsWith("http") ? restaurant.facebook : `https://facebook.com/${restaurant.facebook}`}
                            target="_blank"
                            rel="noreferrer"
                            className="h-9 w-9 rounded-xl bg-slate-900 border border-white/5 flex items-center justify-center text-slate-400 hover:text-white hover:border-blue-500/50 hover:bg-blue-500/10 transition duration-200"
                            title="Facebook"
                          >
                            <svg className="h-4 w-4" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><path d="M18 2h-3a5 5 0 0 0-5 5v3H7v4h3v8h4v-8h3l1-4h-4V7a1 1 0 0 1 1-1h3z"/></svg>
                          </a>
                        )}
                        {restaurant.tiktok && (
                          <a
                            href={restaurant.tiktok.startsWith("http") ? restaurant.tiktok : `https://tiktok.com/${restaurant.tiktok}`}
                            target="_blank"
                            rel="noreferrer"
                            className="h-9 w-9 rounded-xl bg-slate-900 border border-white/5 flex items-center justify-center text-slate-400 hover:text-white hover:border-slate-100/50 hover:bg-white/10 transition duration-200"
                            title="TikTok"
                          >
                            <svg className="h-4 w-4" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><path d="M9 12a4 4 0 1 0 4 4V4a5 5 0 0 0 5 5"/></svg>
                          </a>
                        )}
                        {restaurant.whatsappNumber && (
                          <a
                            href={`https://wa.me/${restaurant.whatsappNumber.replace(/\D/g, "")}`}
                            target="_blank"
                            rel="noreferrer"
                            className="h-9 w-9 rounded-xl bg-slate-900 border border-white/5 flex items-center justify-center text-slate-400 hover:text-emerald-400 hover:border-emerald-500/50 hover:bg-emerald-500/10 transition duration-200"
                            title="WhatsApp"
                          >
                            <MessageSquare className="h-4 w-4" />
                          </a>
                        )}
                        {restaurant.ubicameUrl && (
                          <a
                            href={restaurant.ubicameUrl.startsWith("http") ? restaurant.ubicameUrl : `https://${restaurant.ubicameUrl}`}
                            target="_blank"
                            rel="noreferrer"
                            className="h-9 w-9 rounded-xl bg-slate-900 border border-white/5 flex items-center justify-center text-slate-400 hover:text-amber-400 hover:border-amber-500/50 hover:bg-amber-500/10 transition duration-200"
                            title="Ubicame.info"
                          >
                            <Globe className="h-4 w-4" />
                          </a>
                        )}
                      </div>
                    )}
                  </div>

                  {/* Primary CTA Buttons */}
                  <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-4 gap-3 pt-2 w-full">
                    <button
                      onClick={() => setCurrentTab("menu")}
                      className="w-full h-12 px-4 rounded-2xl text-xs sm:text-sm font-black text-white uppercase tracking-wider transition-all transform hover:scale-[1.02] active:scale-95 duration-200 shadow-xl relative overflow-hidden group flex items-center justify-center gap-2 cursor-pointer shrink-0"
                      style={{ 
                        backgroundColor: restaurant.themeColor,
                        boxShadow: `0 12px 30px -5px ${restaurant.themeColor}55`
                      }}
                    >
                      <div className="absolute inset-0 w-1/2 h-full bg-white/15 skew-x-[-25deg] -translate-x-full group-hover:animate-shimmer"></div>
                      <Utensils className="h-4.5 w-4.5 shrink-0 transition-transform group-hover:rotate-12 duration-300" />
                      <span>Ver Menú</span>
                    </button>

                    {(() => {
                      const resUrl = restaurant.reservationUrl?.trim() || "https://reservaciones.ubicame.cc";
                      const finalResUrl = resUrl.startsWith("http") ? resUrl : `https://${resUrl}`;
                      return (
                        <a
                          href={finalResUrl}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="w-full h-12 px-4 rounded-2xl text-xs sm:text-sm font-black text-amber-300 hover:text-amber-100 uppercase tracking-wider transition-all transform hover:scale-[1.02] active:scale-95 duration-200 border border-amber-500/40 bg-gradient-to-r from-amber-500/20 via-amber-500/10 to-amber-600/20 backdrop-blur-md shadow-lg shadow-amber-500/10 flex items-center justify-center gap-2 group hover:border-amber-400 hover:shadow-amber-500/20 shrink-0"
                          title="Reservar Ahora"
                        >
                          <CalendarCheck className="h-4.5 w-4.5 shrink-0 text-amber-400 group-hover:scale-110 transition-transform duration-200" />
                          <span>Reservar</span>
                        </a>
                      );
                    })()}

                    {(() => {
                      const ubiUrl = restaurant.ubicameUrl?.trim() || "https://ubicame.info";
                      const finalUbiUrl = ubiUrl.startsWith("http") ? ubiUrl : `https://${ubiUrl}`;
                      return (
                        <a
                          href={finalUbiUrl}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="w-full h-12 px-4 rounded-2xl text-xs sm:text-sm font-black text-sky-300 hover:text-sky-100 uppercase tracking-wider transition-all transform hover:scale-[1.02] active:scale-95 duration-200 border border-sky-500/40 bg-gradient-to-r from-sky-500/20 via-sky-500/10 to-blue-600/20 backdrop-blur-md shadow-lg shadow-sky-500/10 flex items-center justify-center gap-2 group hover:border-sky-400 hover:shadow-sky-500/20 shrink-0"
                          title="Ubicame.info"
                        >
                          <Globe className="h-4.5 w-4.5 shrink-0 text-sky-400 group-hover:scale-110 transition-transform duration-200" />
                          <span>Ubicame.info</span>
                        </a>
                      );
                    })()}

                    <button
                      onClick={handleShare}
                      className="w-full h-12 px-4 rounded-2xl text-xs sm:text-sm font-black text-slate-200 hover:text-white uppercase tracking-wider transition-all transform hover:scale-[1.02] active:scale-95 duration-200 border border-white/15 bg-slate-900/60 backdrop-blur-md shadow-lg flex items-center justify-center gap-2 group hover:border-white/30 cursor-pointer shrink-0"
                    >
                      {shareCopied ? (
                        <>
                          <Check className="h-4.5 w-4.5 shrink-0 text-green-400" />
                          <span className="text-green-400">¡Copiado!</span>
                        </>
                      ) : (
                        <>
                          <Share2 className="h-4.5 w-4.5 shrink-0 text-amber-400" />
                          <span>Compartir</span>
                        </>
                      )}
                    </button>
                  </div>
                </div>

                {/* Right Column: Floating Dish Plate Container */}
                <div className="lg:col-span-5 flex justify-center items-center">
                  <div className="relative w-full max-w-sm sm:max-w-md lg:max-w-md aspect-square rounded-[3rem] p-3 bg-gradient-to-tr from-slate-900/80 via-slate-800/40 to-white/10 border border-white/15 shadow-[0_20px_50px_rgba(0,0,0,0.8)] group/plate overflow-hidden">
                    {/* Inner Circular Dish Showcase */}
                    <div className="w-full h-full rounded-[2.5rem] overflow-hidden relative bg-slate-950 flex items-center justify-center">
                      <SmartCover
                        src={coverBg}
                        alt={restaurant.name}
                        name={restaurant.name}
                        themeColor={restaurant.themeColor}
                        className="w-full h-full object-cover transition-transform duration-700 group-hover/plate:scale-110 filter brightness-95"
                      />
                      <div className="absolute inset-0 bg-gradient-to-t from-slate-950 via-slate-950/20 to-transparent pointer-events-none"></div>

                      {/* Logo Avatar Overlay (Bottom Left) */}
                      <div className="absolute bottom-4 left-4 z-20 flex items-center gap-3 bg-slate-950/80 backdrop-blur-md p-2 pr-4 rounded-2xl border border-white/15 shadow-xl">
                        <div className="relative shrink-0">
                          <SmartLogo
                            src={logoClean}
                            alt={restaurant.name}
                            name={restaurant.name}
                            themeColor={restaurant.themeColor}
                            className="h-12 w-12 rounded-xl object-cover border border-white/20"
                          />

                          {restaurant.isOwner && (
                            <button 
                              onClick={() => setLogoModalOpen(true)}
                              className="absolute -bottom-1 -right-1 h-5.5 w-5.5 flex items-center justify-center bg-black border border-white/20 rounded-full z-30 text-white shadow-md transition-transform active:scale-90"
                              title="Cambiar Logo"
                            >
                              {uploadingLogo ? (
                                <Loader2 className="h-3 w-3 animate-spin" />
                              ) : (
                                <Camera className="h-3 w-3 text-amber-400" />
                              )}
                            </button>
                          )}
                        </div>
                        <div>
                          <span className="text-xs font-black text-white block truncate max-w-[120px]">{restaurant.name}</span>
                          <span className="text-[10px] text-amber-400 font-bold block">Menú Digital QR</span>
                        </div>
                      </div>
                    </div>
                  </div>
                </div>
              </div>
            </div>

            {/* Campañas, Eventos & Promociones Semanales */}
            {restaurant.campaigns && restaurant.campaigns.length > 0 && (
              <BusinessCampaignSection
                campaigns={restaurant.campaigns}
                themeColor={restaurant.themeColor}
                businessName={restaurant.name}
                businessWhatsapp={restaurant.whatsappNumber}
                onSelectDish={(dishId) => {
                  setCurrentTab("menu");
                  const cat = categories.find((c) => c.dishes.some((d) => d.id === dishId));
                  if (cat) {
                    setTimeout(() => scrollToCategory(cat.id), 150);
                  }
                }}
              />
            )}

            {/* Description & Story Section */}
            {restaurant.description && (
              <div className="bg-slate-900/50 border border-white/10 rounded-[2.5rem] p-8 backdrop-blur-xl space-y-4 relative overflow-hidden">
                <div className="absolute top-0 right-0 h-32 w-32 bg-gradient-to-bl from-amber-500/10 to-transparent rounded-bl-full pointer-events-none"></div>
                <div className="flex items-center gap-2">
                  <span className="h-2 w-2 rounded-full bg-amber-400"></span>
                  <h3 className="text-xs font-extrabold uppercase tracking-[0.25em] text-amber-400">Sobre Nosotros & Nuestra Historia</h3>
                </div>
                <p className="text-slate-200 text-lg sm:text-xl leading-relaxed font-serif italic" style={{ fontFamily: 'var(--font-playfair)' }}>
                  "{restaurant.description}"
                </p>
              </div>
            )}

            {/* Galería de Fotos del Restaurante (Salones, Terraza, Barra, Comedor) */}
            {galleryImages.length > 0 && (
              <GalleryCarousel
                images={galleryImages}
                title="Galería del Restaurante & Salones"
                badge="🍽️ Espacios & Salón"
                themeColor={restaurant.themeColor || "#ef4444"}
              />
            )}

            {/* Quick Specs Grid (Especialidad y Horario Desplegable) */}
            {(restaurant.specialty || restaurant.schedule || restaurant.localSchedule || restaurant.structuredSchedule) && (
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-6">
                {restaurant.specialty && (
                  <div className="bg-slate-900/50 border border-white/10 p-6 rounded-[2.5rem] backdrop-blur-xl flex items-start gap-4 transition-all duration-300 hover:border-amber-500/30">
                    <div className="h-12 w-12 rounded-2xl flex items-center justify-center shrink-0 bg-amber-500/10 text-amber-400 border border-amber-500/20">
                      <Sparkles className="h-6 w-6" />
                    </div>
                    <div>
                      <span className="text-[10px] text-slate-400 font-extrabold uppercase tracking-[0.2em] block">Especialidad de la Casa</span>
                      <p className="text-base text-white font-black mt-1 leading-snug">{restaurant.specialty}</p>
                    </div>
                  </div>
                )}

                {/* Acordeón Desplegable de Horarios */}
                {(restaurant.schedule || restaurant.localSchedule || restaurant.structuredSchedule) && (() => {
                  const scheduleStatus = isRestaurantOpen(restaurant);
                  const isExpanded = isScheduleOpen;

                  // Parse Schedule
                  let daysList: { name: string; time: string; active: boolean; isToday: boolean }[] = [];
                  const rawScheduleStr = restaurant.localSchedule || restaurant.structuredSchedule;

                  if (rawScheduleStr) {
                    try {
                      const weeklySchedule = parseWeeklySchedule(rawScheduleStr);
                      const dayKeysOrder: { key: keyof WeeklySchedule; label: string; index: number }[] = [
                        { key: "monday", label: "Lunes", index: 1 },
                        { key: "tuesday", label: "Martes", index: 2 },
                        { key: "wednesday", label: "Miércoles", index: 3 },
                        { key: "thursday", label: "Jueves", index: 4 },
                        { key: "friday", label: "Viernes", index: 5 },
                        { key: "saturday", label: "Sábado", index: 6 },
                        { key: "sunday", label: "Domingo", index: 0 },
                      ];
                      const todayIndex = new Date().getDay();

                      daysList = dayKeysOrder.map(({ key, label, index }) => {
                        const dayData = weeklySchedule[key];
                        const isClosed = !dayData || !dayData.active;
                        const openTime = dayData?.open || "08:00";
                        const closeTime = dayData?.close || "22:00";

                        return {
                          name: label,
                          time: isClosed ? "Cerrado" : `${openTime} - ${closeTime}`,
                          active: !isClosed,
                          isToday: index === todayIndex
                        };
                      });
                    } catch (e) {
                      daysList = [];
                    }
                  }

                  return (
                    <div className={`bg-slate-900/50 border rounded-[2.5rem] backdrop-blur-xl transition-all duration-300 overflow-hidden ${
                      isExpanded ? "border-amber-500/40 ring-1 ring-amber-500/20" : "border-white/10 hover:border-amber-500/30"
                    }`}>
                      {/* Cabecera Clicable del Desplegable */}
                      <button
                        type="button"
                        onClick={() => setIsScheduleOpen(!isScheduleOpen)}
                        className="w-full p-6 flex items-start justify-between gap-3 text-left focus:outline-none"
                      >
                        <div className="flex items-start gap-4">
                          <div className="h-12 w-12 rounded-2xl flex items-center justify-center shrink-0 bg-amber-500/10 text-amber-400 border border-amber-500/20">
                            <Clock className="h-6 w-6" />
                          </div>
                          <div>
                            <div className="flex items-center gap-2">
                              <span className="text-[10px] text-slate-400 font-extrabold uppercase tracking-[0.2em] block">Horario de Atención</span>
                              <span className={`px-2 py-0.5 rounded-full text-[9px] font-black uppercase border ${
                                scheduleStatus.isOpen ? "bg-emerald-500/20 text-emerald-300 border-emerald-500/30" : "bg-red-500/20 text-red-300 border-red-500/30"
                              }`}>
                                {scheduleStatus.isOpen ? "🟢 Abierto hoy" : "🔴 Cerrado"}
                              </span>
                            </div>
                            <p className="text-sm text-white font-black mt-1 leading-snug line-clamp-2">
                              {restaurant.schedule || (daysList.length > 0 ? "Ver horario completo de la semana" : "Horario habitual")}
                            </p>
                          </div>
                        </div>

                        <div className="p-2 rounded-xl bg-slate-950 border border-slate-800 text-amber-400 shrink-0 mt-1 transition-transform duration-200">
                          <svg
                            xmlns="http://www.w3.org/2000/svg"
                            width="18"
                            height="18"
                            viewBox="0 0 24 24"
                            fill="none"
                            stroke="currentColor"
                            strokeWidth="2.5"
                            strokeLinecap="round"
                            strokeLinejoin="round"
                            className={`transform transition-transform duration-300 ${isExpanded ? "rotate-180" : "rotate-0"}`}
                          >
                            <polyline points="6 9 12 15 18 9"></polyline>
                          </svg>
                        </div>
                      </button>

                      {/* Cuerpo Expandible con Horario Día por Día */}
                      {isExpanded && (
                        <div className="px-6 pb-6 pt-2 border-t border-slate-850/80 space-y-2 animate-slide-in">
                          <span className="text-[10px] font-extrabold text-amber-400 uppercase tracking-widest block mb-3">
                            📅 Desglose Semanal de Atención
                          </span>

                          {daysList.length > 0 ? (
                            <div className="space-y-1.5">
                              {daysList.map((d) => (
                                <div
                                  key={d.name}
                                  className={`flex items-center justify-between py-2 px-3 rounded-xl text-xs transition duration-200 ${
                                    d.isToday
                                      ? "bg-amber-500/15 border border-amber-500/40 text-amber-200 font-extrabold"
                                      : "bg-slate-950/60 border border-slate-900 text-slate-300"
                                  }`}
                                >
                                  <div className="flex items-center gap-2">
                                    <span className={`h-2 w-2 rounded-full ${d.active ? "bg-emerald-400" : "bg-slate-600"}`}></span>
                                    <span>{d.name}</span>
                                    {d.isToday && <span className="text-[9px] bg-amber-400 text-slate-950 px-1.5 py-0.5 rounded font-black uppercase">Hoy</span>}
                                  </div>
                                  <span className={`font-mono font-bold ${d.active ? (d.isToday ? "text-amber-300" : "text-white") : "text-slate-500"}`}>
                                    {d.time}
                                  </span>
                                </div>
                              ))}
                            </div>
                          ) : (
                            <div className="p-3 bg-slate-950 rounded-xl text-xs text-slate-300 leading-relaxed font-medium">
                              {restaurant.schedule || "Consulte nuestros horarios por WhatsApp."}
                            </div>
                          )}
                        </div>
                      )}
                    </div>
                  );
                })()}
              </div>
            )}

            {/* Contact & Actions Information Cards */}
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4 lg:gap-6">
              {/* Online Reservations Card */}
              {(() => {
                const resUrl = restaurant.reservationUrl?.trim() || "https://reservaciones.ubicame.cc";
                const finalResUrl = resUrl.startsWith("http") ? resUrl : `https://${resUrl}`;
                let displayDomain = "reservaciones.ubicame.cc";
                try {
                  const urlObj = new URL(finalResUrl);
                  displayDomain = urlObj.hostname + (urlObj.pathname !== "/" ? urlObj.pathname : "");
                } catch {
                  displayDomain = resUrl.replace(/^https?:\/\//, "");
                }

                return (
                  <a
                    href={finalResUrl}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="bg-slate-900/50 border border-amber-500/30 p-5 sm:p-6 rounded-[2.5rem] flex items-center gap-4 sm:gap-5 hover:bg-slate-900/90 hover:border-amber-400 hover:shadow-lg hover:shadow-amber-500/10 transition-all duration-300 group"
                  >
                    <div className="h-12 w-12 sm:h-14 sm:w-14 bg-amber-500/10 text-amber-400 rounded-2xl flex items-center justify-center shrink-0 border border-amber-500/20 group-hover:scale-110 group-hover:bg-amber-500/20 transition duration-300">
                      <CalendarCheck className="h-6 w-6" />
                    </div>
                    <div className="flex-1 min-w-0">
                      <span className="text-[10px] text-amber-400 font-extrabold uppercase tracking-[0.2em] block">Mesa y Experiencia</span>
                      <p className="text-sm text-white font-black mt-0.5 flex items-center gap-1.5">
                        <span>Reservar Ahora</span>
                        <span className="text-xs text-amber-400 font-normal">↗</span>
                      </p>
                      <span className="text-xs text-slate-400 mt-0.5 block truncate max-w-[200px] lg:max-w-none">{displayDomain}</span>
                    </div>
                  </a>
                );
              })()}

              {/* Ubicame.info Business Profile Card */}
              {(() => {
                const ubiUrl = restaurant.ubicameUrl?.trim() || "https://ubicame.info";
                const finalUbiUrl = ubiUrl.startsWith("http") ? ubiUrl : `https://${ubiUrl}`;
                let displayDomain = "ubicame.info";
                try {
                  const urlObj = new URL(finalUbiUrl);
                  displayDomain = urlObj.hostname + (urlObj.pathname !== "/" ? urlObj.pathname : "");
                } catch {
                  displayDomain = ubiUrl.replace(/^https?:\/\//, "");
                }

                return (
                  <a
                    href={finalUbiUrl}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="bg-slate-900/50 border border-sky-500/30 p-5 sm:p-6 rounded-[2.5rem] flex items-center gap-4 sm:gap-5 hover:bg-slate-900/90 hover:border-sky-400 hover:shadow-lg hover:shadow-sky-500/10 transition-all duration-300 group"
                  >
                    <div className="h-12 w-12 sm:h-14 sm:w-14 bg-sky-500/10 text-sky-400 rounded-2xl flex items-center justify-center shrink-0 border border-sky-500/20 group-hover:scale-110 group-hover:bg-sky-500/20 transition duration-300">
                      <Globe className="h-6 w-6" />
                    </div>
                    <div className="flex-1 min-w-0">
                      <span className="text-[10px] text-sky-400 font-extrabold uppercase tracking-[0.2em] block">Perfil Comercial</span>
                      <p className="text-sm text-white font-black mt-0.5 flex items-center gap-1.5">
                        <span>Ubicame.info</span>
                        <span className="text-xs text-sky-400 font-normal">↗</span>
                      </p>
                      <span className="text-xs text-slate-400 mt-0.5 block truncate max-w-[200px] lg:max-w-none">{displayDomain}</span>
                    </div>
                  </a>
                );
              })()}

              {restaurant.whatsappNumber && (
                <a
                  href={`https://wa.me/${restaurant.whatsappNumber.replace(/\D/g, "")}`}
                  target="_blank"
                  rel="noreferrer"
                  className="bg-slate-900/50 border border-white/10 p-5 sm:p-6 rounded-[2.5rem] flex items-center gap-4 sm:gap-5 hover:bg-slate-900/80 hover:border-emerald-500/40 transition-all duration-300 group"
                >
                  <div className="h-12 w-12 sm:h-14 sm:w-14 bg-emerald-500/10 text-emerald-400 rounded-2xl flex items-center justify-center shrink-0 border border-emerald-500/20 group-hover:scale-110 transition duration-300">
                    <MessageSquare className="h-6 w-6" />
                  </div>
                  <div className="flex-1 min-w-0">
                    <span className="text-[10px] text-slate-400 font-extrabold uppercase tracking-[0.2em] block">Atención por WhatsApp</span>
                    <p className="text-sm text-white font-black mt-0.5 truncate">Enviar mensaje directo</p>
                    <span className="text-xs text-slate-400 mt-0.5 block truncate">Hacer consultas y pedidos</span>
                  </div>
                </a>
              )}

              {restaurant.address && (
                <div className={`bg-slate-900/50 border border-white/10 p-5 sm:p-6 rounded-[2.5rem] flex items-center gap-4 sm:gap-5 transition-all duration-300 ${!restaurant.whatsappNumber ? 'sm:col-span-2' : ''}`}>
                  <div className="h-12 w-12 sm:h-14 sm:w-14 bg-red-500/10 text-red-400 rounded-2xl flex items-center justify-center shrink-0 border border-red-500/20">
                    <MapPin className="h-6 w-6" />
                  </div>
                  <div className="flex-1 min-w-0">
                    <span className="text-[10px] text-slate-400 font-extrabold uppercase tracking-[0.2em] block">Dirección Principal</span>
                    <p className="text-sm text-white font-black mt-0.5 leading-snug line-clamp-2">{restaurant.address}</p>
                    {restaurant.locality && <span className="block text-xs text-slate-400 mt-0.5 truncate">{restaurant.locality}</span>}
                  </div>
                </div>
              )}
            </div>

            {/* Services & Contact Numbers Grid on PC */}
            {(restaurant.services || restaurant.contactNumbers) && (
              <div className={`grid grid-cols-1 ${restaurant.services && restaurant.contactNumbers ? 'lg:grid-cols-2' : ''} gap-6`}>
                {/* Services & Facilities */}
                {restaurant.services && (
                  <div className="bg-slate-900/50 border border-white/10 rounded-[2.5rem] p-6 sm:p-8 backdrop-blur-xl space-y-4">
                    <span className="text-xs font-extrabold text-amber-400 uppercase tracking-[0.2em] block">Servicios y Facilidades del Local</span>
                    <div className="flex flex-wrap gap-2.5">
                      {restaurant.services.split(",").map((service, idx) => (
                        <span 
                          key={idx} 
                          className="px-4 py-2.5 rounded-2xl text-xs font-bold bg-slate-950 border border-white/10 text-slate-200 flex items-center gap-2 shadow-inner"
                        >
                          <span className="text-emerald-400 font-black">✓</span> {service.trim()}
                        </span>
                      ))}
                    </div>
                  </div>
                )}

                {/* Contact Numbers */}
                {restaurant.contactNumbers && (
                  <div className="bg-slate-900/50 border border-white/10 rounded-[2.5rem] p-6 sm:p-8 backdrop-blur-xl space-y-4">
                    <span className="text-xs font-extrabold text-amber-400 uppercase tracking-[0.2em] block">Otros Números de Contacto</span>
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
                      {restaurant.contactNumbers.split(",").map((phone, idx) => (
                        <a
                          key={idx}
                          href={`tel:${phone.replace(/\s+/g, "")}`}
                          className="flex items-center gap-3.5 px-5 py-4 rounded-2xl bg-slate-950 border border-white/10 hover:border-amber-400/40 hover:bg-slate-900 text-sm font-bold text-slate-200 hover:text-white transition-all duration-300"
                        >
                          <Phone className="h-5 w-5 text-amber-400 shrink-0" />
                          <span className="truncate">{phone.trim()}</span>
                        </a>
                      ))}
                    </div>
                  </div>
                )}
              </div>
            )}

            {/* Ubicación y Cómo Llegar (Mapa Embed) */}
            {(() => {
              const mapIframeSrc = getMapIframeSrc(
                restaurant.mapEmbedUrl, 
                restaurant.address, 
                restaurant.ubicameUrl,
                restaurant.googleBusinessUrl,
                restaurant.name,
                restaurant.city,
                restaurant.province
              );
              const hasLocation = restaurant.address || restaurant.ubicameUrl || mapIframeSrc;

              if (!hasLocation) return null;

              // La ficha de Google Business es la fuente más precisa para abrir
              // navegación: una dirección textual puede resolverse en un punto cercano.
              const gpsUrl = restaurant.googleBusinessUrl
                ? (restaurant.googleBusinessUrl.startsWith("http") ? restaurant.googleBusinessUrl : `https://${restaurant.googleBusinessUrl}`)
                : restaurant.ubicameUrl
                ? (restaurant.ubicameUrl.startsWith("http") ? restaurant.ubicameUrl : `https://${restaurant.ubicameUrl}`)
                : restaurant.address
                  ? `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(restaurant.address)}`
                  : null;

              return (
                <div className="bg-slate-900/80 border border-white/15 rounded-[2.5rem] p-6 sm:p-8 backdrop-blur-xl shadow-2xl space-y-6 text-white" style={{ fontFamily: 'var(--font-outfit)' }}>
                  {/* Header */}
                  <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 border-b border-white/10 pb-4">
                    <div>
                      <span className="text-[10px] sm:text-xs font-black text-amber-400 uppercase tracking-[0.25em] block mb-1">
                        MAPA E INSTALACIONES
                      </span>
                      <h3 className="text-xl sm:text-2xl font-black text-white flex items-center gap-2 tracking-tight">
                        <span className="text-red-500">📍</span> Ubicación y Cómo Llegar
                      </h3>
                    </div>

                    <div className="flex items-center gap-3 flex-wrap">
                      {restaurant.priceRange && (
                        <div className="px-3.5 py-1.5 rounded-2xl bg-amber-500/10 border border-amber-500/30 text-xs font-black text-amber-400 flex items-center gap-1 shadow-inner">
                          <span>Precios:</span>
                          <span className="tracking-widest">{restaurant.priceRange}</span>
                        </div>
                      )}
                      {restaurant.address && (
                        <div className="px-4 py-2 rounded-2xl bg-slate-950 border border-white/10 text-xs font-bold text-slate-300 flex items-center gap-2 shadow-inner max-w-xs truncate">
                          <span className="text-amber-400">🌐</span>
                          <span className="truncate">{restaurant.address}</span>
                        </div>
                      )}
                      {restaurant.googleBusinessUrl && (
                        <a
                          href={restaurant.googleBusinessUrl}
                          target="_blank"
                          rel="noreferrer"
                          className="px-4 py-2 rounded-2xl bg-blue-600/20 border border-blue-500/40 hover:bg-blue-600/30 text-blue-300 text-xs font-bold flex items-center gap-2 shadow-md transition-all hover:scale-105 active:scale-95 shrink-0"
                        >
                          <span className="text-blue-400">🔍</span> Google Business ↗
                        </a>
                      )}
                      {gpsUrl && (
                        <a
                          href={gpsUrl}
                          target="_blank"
                          rel="noreferrer"
                          className="px-5 py-2.5 rounded-2xl bg-amber-500 hover:bg-amber-400 text-slate-950 text-xs font-black flex items-center gap-2 shadow-lg shadow-amber-500/20 transition-all hover:scale-105 active:scale-95 shrink-0"
                        >
                          <span>📍</span> Abrir GPS ↗
                        </a>
                      )}
                    </div>
                  </div>

                  {/* Map iframe container */}
                  {mapIframeSrc && (
                    <div className="w-full h-80 sm:h-96 lg:h-[460px] rounded-3xl overflow-hidden border border-white/10 shadow-2xl bg-slate-950 relative group">
                      <iframe
                        src={mapIframeSrc}
                        width="100%"
                        height="100%"
                        style={{ border: 0 }}
                        allowFullScreen
                        loading="lazy"
                        referrerPolicy="no-referrer-when-downgrade"
                        className="w-full h-full rounded-3xl filter brightness-95 contrast-105"
                      ></iframe>
                    </div>
                  )}
                </div>
              );
            })()}
          </div>
        ) : categories.length === 0 ? (
          <div className="py-20 text-center text-slate-500">
            <Utensils className="h-12 w-12 mx-auto text-slate-700 mb-3" />
            <p className="text-sm">Este restaurante aún no tiene categorías ni platos disponibles.</p>
          </div>
        ) : (
          <div className="space-y-10">
            {/* Ribbon Promocional en Menú Digital */}
            {restaurant.campaigns && restaurant.campaigns.some((c) => c.isActive) && (
              <div 
                onClick={() => setCurrentTab("profile")}
                className="cursor-pointer rounded-2xl bg-gradient-to-r from-rose-500/20 via-amber-500/15 to-rose-500/20 border border-rose-500/30 p-3.5 flex items-center justify-between gap-3 backdrop-blur-md shadow-lg shadow-rose-500/10 hover:border-rose-400 transition group"
              >
                <div className="flex items-center gap-2.5 min-w-0">
                  <span className="p-1.5 rounded-xl bg-rose-500/20 text-rose-400 border border-rose-500/30 shrink-0">
                    <Flame className="w-4 h-4 animate-pulse" />
                  </span>
                  <div className="min-w-0">
                    <span className="text-[10px] font-black uppercase tracking-wider text-rose-300 block">
                      Promociones y Eventos de la Semana
                    </span>
                    <p className="text-xs font-bold text-white truncate">
                      {restaurant.campaigns.find((c) => c.isActive)?.title}
                    </p>
                  </div>
                </div>
                <span className="text-xs font-extrabold text-amber-300 shrink-0 flex items-center gap-1 group-hover:translate-x-1 transition-transform">
                  Ver detalles →
                </span>
              </div>
            )}

            {/* Table / Delivery Selector Banner */}
            <div className="bg-slate-900/40 border border-white/5 rounded-[2rem] p-6 backdrop-blur-md flex items-center justify-between gap-4" style={{ fontFamily: 'var(--font-outfit)' }}>
              <div className="flex items-center gap-3">
                <div className="h-10 w-10 rounded-xl bg-red-500/10 text-red-400 flex items-center justify-center shrink-0" style={{ backgroundColor: `${restaurant.themeColor}15`, color: restaurant.themeColor }}>
                  {isTableOrderingEnabled ? (
                    selectedTable === "Domicilio" ? (
                      <Truck className="h-5 w-5" />
                    ) : selectedTable === "Llevar" ? (
                      <ShoppingBag className="h-5 w-5" />
                    ) : (
                      <Utensils className="h-5 w-5" />
                    )
                  ) : (
                    selectedTable === "Domicilio" ? (
                      <Truck className="h-5 w-5" />
                    ) : (
                      <ShoppingBag className="h-5 w-5" />
                    )
                  )}
                </div>
                <div>
                  <span className="text-[10px] text-slate-500 font-extrabold uppercase tracking-[0.2em]">
                    {isTableOrderingEnabled ? "Tu Ubicación / Mesa" : "Modalidad de Entrega"}
                  </span>
                  <p className="text-sm text-slate-200 font-bold mt-0.5">
                    {selectedTable === "Domicilio" 
                      ? "Envío a Domicilio 🛵" 
                      : isTableOrderingEnabled && selectedTable && selectedTable !== "Llevar"
                        ? `Mesa #${selectedTable}` 
                        : "Para llevar / Retiro en local 🛍️"}
                  </p>
                </div>
              </div>
              <div className="flex items-center gap-2">
                {selectedTable && selectedTable !== "Domicilio" && selectedTable !== "Llevar" && isTableOrderingEnabled && (
                  <button
                    onClick={() => setIsSplitModalOpen(true)}
                    className="px-3.5 py-2 rounded-xl text-xs font-black text-amber-300 bg-amber-500/10 border border-amber-500/30 hover:bg-amber-500/20 transition active:scale-95 duration-200 flex items-center gap-1.5"
                  >
                    <span>💳</span>
                    <span>Dividir Cuenta</span>
                  </button>
                )}
                <button 
                  onClick={() => setIsTableModalOpen(true)}
                  className="px-4 py-2 rounded-xl text-xs font-black text-white hover:brightness-110 transition active:scale-95 duration-200"
                  style={{ backgroundColor: restaurant.themeColor }}
                >
                  Cambiar
                </button>
              </div>
            </div>

            {/* Platos Sugeridos / Especiales del Día */}
            {(() => {
              const allDishes = categories.flatMap(cat => cat.dishes);
              const suggestedDishes = allDishes.filter(dish => suggestedDishIds.includes(dish.id) && dish.isAvailable);

              if (suggestedDishes.length === 0) return null;

              return (
                <div id="seccion-sugeridos" className="space-y-4 pt-1" style={{ fontFamily: 'var(--font-outfit)' }}>
                  <div className="flex items-center justify-between flex-wrap gap-2">
                    <div className="flex items-center gap-2.5">
                      <div className="h-8 w-8 rounded-xl bg-amber-500/20 text-amber-400 border border-amber-500/40 flex items-center justify-center shadow-lg shadow-amber-500/10">
                        <Star className="h-4 w-4 fill-amber-400 text-amber-400 animate-pulse" />
                      </div>
                      <div>
                        <h2 className="text-base font-extrabold text-white tracking-wide flex items-center gap-1.5">
                          <span>{bLabels.suggestedSectionTitle}</span>
                          <span className="text-amber-400 font-bold text-xs bg-amber-500/15 px-2 py-0.5 rounded-full border border-amber-500/30">{bLabels.suggestedSectionBadge}</span>
                        </h2>
                        <p className="text-[11px] text-slate-400">{bLabels.suggestedSectionSubtitle}</p>
                      </div>
                    </div>
                    <div className="flex items-center gap-2">
                      <span className="text-[10px] text-amber-400 font-extrabold uppercase tracking-[0.15em] bg-amber-500/10 px-2.5 py-1 rounded-full border border-amber-500/30 hidden sm:inline-block">
                        {suggestedDishes.length} {suggestedDishes.length === 1 ? bLabels.itemSingle : bLabels.items}
                      </span>
                      <div className="flex items-center bg-slate-900/90 rounded-xl p-0.5 border border-amber-500/30 gap-0.5 shadow-sm">
                        <button
                          type="button"
                          onClick={() => handleSetSuggestedAspect("1:1")}
                          title="Formato Cuadrado (1:1)"
                          className={`px-2 py-0.5 rounded-lg text-[10px] font-black transition-all cursor-pointer ${
                            suggestedAspect === "1:1"
                              ? "bg-amber-500 text-slate-950 shadow-sm"
                              : "text-slate-400 hover:text-white"
                          }`}
                        >
                          ◻️ 1:1
                        </button>
                        <button
                          type="button"
                          onClick={() => handleSetSuggestedAspect("9:16")}
                          title="Formato Vertical (9:16)"
                          className={`px-2 py-0.5 rounded-lg text-[10px] font-black transition-all cursor-pointer ${
                            suggestedAspect === "9:16"
                              ? "bg-amber-500 text-slate-950 shadow-sm"
                              : "text-slate-400 hover:text-white"
                          }`}
                        >
                          📱 9:16
                        </button>
                      </div>
                    </div>
                  </div>

                  <div className={
                    suggestedAspect === "9:16"
                      ? "grid grid-cols-2 sm:grid-cols-2 md:grid-cols-3 lg:grid-cols-4 gap-3.5 sm:gap-4 pb-2"
                      : "grid grid-cols-1 sm:grid-cols-2 md:grid-cols-3 lg:grid-cols-4 gap-4 pb-2"
                  }>
                    {suggestedDishes.map((dish) => (
                      <div 
                        key={dish.id}
                        className="bg-gradient-to-b from-slate-900/90 to-slate-950/90 border-2 border-amber-500/40 hover:border-amber-400/80 rounded-3xl p-3 sm:p-3.5 flex flex-col gap-2.5 relative group overflow-hidden transition-all duration-300 shadow-xl shadow-amber-500/5 hover:shadow-amber-500/15"
                      >
                        <div className={`${suggestedAspect === "9:16" ? "aspect-[9/16]" : "h-36 sm:h-40"} w-full rounded-2xl bg-slate-950 overflow-hidden shrink-0 border border-amber-500/30 relative`}>
                          {(() => {
                            const imgs = parseDishImages(dish.imageUrl);
                            const primary = imgs[0] || null;
                            const secondary = imgs[1] || null;
                            if (!primary) {
                              return (
                                <div className="h-full w-full flex items-center justify-center bg-slate-900 text-amber-400/60">
                                  <Utensils className="h-10 w-10" />
                                </div>
                              );
                            }
                            return (
                              <>
                                <img 
                                  src={primary} 
                                  alt={dish.name} 
                                  className={`h-full w-full object-cover transition-opacity duration-300 ${
                                    secondary ? "group-hover:opacity-0" : "group-hover:scale-105 transition-transform"
                                  }`}
                                />
                                {secondary && (
                                  <img
                                    src={secondary}
                                    alt={`${dish.name} - reverso`}
                                    className="h-full w-full object-cover absolute inset-0 opacity-0 group-hover:opacity-100 transition-opacity duration-300"
                                  />
                                )}
                                {imgs.length > 1 && (
                                  <div className="absolute top-2 right-2 px-2 py-0.5 rounded-full text-[9px] font-bold bg-slate-950/90 text-amber-300 border border-amber-400/50 flex items-center gap-0.5 backdrop-blur-sm z-10">
                                    📷 {imgs.length}
                                  </div>
                                )}
                              </>
                            );
                          })()}
                          <div className="absolute top-2 left-2 px-2.5 py-1 rounded-full text-[10px] font-black uppercase bg-slate-950/90 text-amber-300 border border-amber-400/60 flex items-center gap-1 backdrop-blur-md shadow-lg">
                            <Star className="h-3 w-3 fill-amber-400 text-amber-400" /> {bLabels.suggestedCardBadge}
                          </div>
                        </div>

                        <div className="flex-1 flex flex-col justify-between min-w-0">
                          <div>
                            <h3 className="font-extrabold text-white text-sm group-hover:text-amber-300 transition-colors line-clamp-1">
                              <Link href={`/${restaurant.slug}/${dish.slug || normalizeSlug(dish.name)}`} className="hover:underline">
                                {dish.name}
                              </Link>
                            </h3>
                            <p className="text-slate-400 text-[11px] mt-1 line-clamp-2 leading-relaxed">
                              {dish.description || bLabels.suggestedDefaultDesc}
                            </p>
                          </div>

                          <div className="flex items-center justify-between pt-2.5 border-t border-white/5 mt-1">
                            <div className="flex flex-col">
                              {dishPromoMap.get(dish.id) ? (
                                <div>
                                  <div className="flex items-center gap-1.5">
                                    <span className="text-base font-black text-emerald-400">
                                      ${formatPrice(dishPromoMap.get(dish.id)!.promoPrice)}
                                    </span>
                                    <span className="text-[11px] text-slate-500 line-through">
                                      ${formatPrice(dish.price)}
                                    </span>
                                  </div>
                                  <span className="text-[9px] font-black uppercase text-rose-400 block">
                                    🔥 {dishPromoMap.get(dish.id)!.promoLabel}
                                  </span>
                                </div>
                              ) : (
                                <span className="text-base font-black text-amber-400">
                                  ${formatPrice(dish.price)}
                                </span>
                              )}
                              {dish.trackStock && (dish.stock ?? 0) <= (dish.minStock ?? 0) && (dish.stock ?? 0) > 0 && (
                                <span className="text-[10px] text-amber-400 font-bold flex items-center gap-0.5 animate-pulse">
                                  🔥 ¡Últimas {dish.stock}!
                                </span>
                              )}
                            </div>
                            {isClientDishOrderable(dish) ? (
                              <button
                                onClick={() => addToCart(dish)}
                                className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-xl text-xs font-black text-slate-950 bg-gradient-to-r from-amber-400 to-amber-500 hover:from-amber-300 hover:to-amber-400 shadow-md shadow-amber-500/20 active:scale-95 transition-all duration-200"
                              >
                                <Plus className="h-3.5 w-3.5" />
                                <span>{bLabels.isGastro ? "Pedir" : "Agregar"}</span>
                              </button>
                            ) : (
                              <span className="text-[10px] font-bold text-slate-500 bg-slate-950 border border-slate-900 px-2.5 py-1 rounded-full">
                                {dish.trackStock && (dish.stock === null || dish.stock === undefined) ? "Sin stock" : "Agotado"}
                              </span>
                            )}
                          </div>
                        </div>
                      </div>
                    ))}
                  </div>
                </div>
              );
            })()}

            {/* Popular Dishes Slider */}
            {(() => {
              const allDishes = categories.flatMap(cat => cat.dishes);
              const popularDishes = allDishes.filter(dish => 
                ["Pizza Margherita", "Pizza Pepperoni", "Lasagna de Carne", "Fettuccine Alfredo"].includes(dish.name)
              ).slice(0, 4);
              const fallbackPopularDishes = popularDishes.length > 0 ? popularDishes : allDishes.slice(0, 4);
              
              if (fallbackPopularDishes.length === 0) return null;
              
              return (
                <div className="space-y-4" style={{ fontFamily: 'var(--font-outfit)' }}>
                  <div className="flex items-center justify-between flex-wrap gap-2">
                    <h2 className="text-base font-extrabold text-white tracking-wide flex items-center gap-1.5">
                      <span>Más Populares</span>
                      <span className="text-amber-500 animate-pulse">🔥</span>
                    </h2>
                    <div className="flex items-center gap-2">
                      <span className="text-[10px] text-slate-500 font-extrabold uppercase tracking-[0.15em] hidden sm:inline-block">Los favoritos</span>
                      <div className="flex items-center bg-slate-900/90 rounded-xl p-0.5 border border-slate-800 gap-0.5 shadow-sm">
                        <button
                          type="button"
                          onClick={() => handleSetPopularAspect("1:1")}
                          title="Formato Cuadrado (1:1)"
                          className={`px-2 py-0.5 rounded-lg text-[10px] font-black transition-all cursor-pointer ${
                            popularAspect === "1:1"
                              ? "bg-amber-500 text-slate-950 shadow-sm"
                              : "text-slate-400 hover:text-white"
                          }`}
                        >
                          ◻️ 1:1
                        </button>
                        <button
                          type="button"
                          onClick={() => handleSetPopularAspect("9:16")}
                          title="Formato Vertical (9:16)"
                          className={`px-2 py-0.5 rounded-lg text-[10px] font-black transition-all cursor-pointer ${
                            popularAspect === "9:16"
                              ? "bg-amber-500 text-slate-950 shadow-sm"
                              : "text-slate-400 hover:text-white"
                          }`}
                        >
                          📱 9:16
                        </button>
                      </div>
                    </div>
                  </div>
                  
                  <div className={
                    popularAspect === "9:16"
                      ? "grid grid-cols-2 sm:grid-cols-2 md:grid-cols-4 gap-3.5 sm:gap-4 pb-2"
                      : "grid grid-cols-2 sm:grid-cols-2 md:grid-cols-4 gap-4 pb-2"
                  }>
                    {fallbackPopularDishes.map((dish) => (
                      <div 
                        key={dish.id}
                        className="bg-slate-900/40 border border-white/5 rounded-3xl p-3 flex flex-col gap-2 relative group overflow-hidden transition duration-300 hover:border-white/10"
                      >
                        <div className={`${popularAspect === "9:16" ? "aspect-[9/16]" : "h-32 sm:h-36"} w-full rounded-2xl bg-slate-950 overflow-hidden shrink-0 border border-slate-900 relative`}>
                          {(() => {
                            const imgs = parseDishImages(dish.imageUrl);
                            const primary = imgs[0] || null;
                            const secondary = imgs[1] || null;
                            if (!primary) {
                              return (
                                <div className="h-full w-full flex items-center justify-center bg-slate-900 text-slate-650">
                                  <Utensils className="h-8 w-8" />
                                </div>
                              );
                            }
                            return (
                              <>
                                <img 
                                  src={primary} 
                                  alt={dish.name} 
                                  className={`h-full w-full object-cover transition-opacity duration-300 ${
                                    secondary ? "group-hover:opacity-0" : "group-hover:scale-105 transition-transform"
                                  }`}
                                />
                                {secondary && (
                                  <img
                                    src={secondary}
                                    alt={`${dish.name} - reverso`}
                                    className="h-full w-full object-cover absolute inset-0 opacity-0 group-hover:opacity-100 transition-opacity duration-300"
                                  />
                                )}
                                {imgs.length > 1 && (
                                  <div className="absolute top-2 right-2 px-2 py-0.5 rounded-full text-[9px] font-bold bg-slate-950/90 text-amber-300 border border-amber-400/50 flex items-center gap-0.5 backdrop-blur-sm z-10">
                                    📷 {imgs.length}
                                  </div>
                                )}
                              </>
                            );
                          })()}
                          <div className="absolute top-2 left-2 px-2 py-0.5 rounded-full text-[9px] font-black uppercase bg-slate-950/80 text-amber-400 border border-amber-500/30 flex items-center gap-0.5 backdrop-blur-sm">
                            <Sparkles className="h-2.5 w-2.5" /> Popular
                          </div>
                        </div>
                        <div className="flex-1 flex flex-col justify-between min-w-0">
                          <div>
                            <h3 className="font-extrabold text-white text-xs truncate group-hover:text-red-400 transition-colors">
                              <Link href={`/${restaurant.slug}/${dish.slug || normalizeSlug(dish.name)}`} className="hover:underline">
                                {dish.name}
                              </Link>
                            </h3>
                            <ExpandableDescription
                              description={dish.description}
                              defaultText="Receta clásica."
                              className="text-[10px] text-slate-450 mt-1 leading-normal"
                              themeColor={restaurant.themeColor}
                              threshold={45}
                            />
                          </div>
                          <div className="flex items-center justify-between pt-2">
                            <div className="flex flex-col">
                              <span className="text-xs font-black text-white" style={{ color: restaurant.themeColor }}>
                                ${formatPrice(dish.price)}
                              </span>
                              {dish.trackStock && (dish.stock ?? 0) <= (dish.minStock ?? 0) && (dish.stock ?? 0) > 0 && (
                                <span className="text-[9px] text-amber-400 font-bold flex items-center gap-0.5 animate-pulse">
                                  🔥 ¡Últimas {dish.stock}!
                                </span>
                              )}
                            </div>
                            {isClientDishOrderable(dish) ? (
                              <button
                                onClick={() => addToCart(dish)}
                                className="p-1.5 rounded-xl text-white shadow-lg transition transform active:scale-90 duration-200"
                                style={{ backgroundColor: restaurant.themeColor }}
                              >
                                <Plus className="h-3.5 w-3.5" />
                              </button>
                            ) : (
                              <span className="text-[9px] font-bold text-slate-500 bg-slate-950 border border-slate-900 px-2 py-1 rounded-full">
                                {dish.trackStock && (dish.stock === null || dish.stock === undefined) ? "Sin stock" : "Agotado"}
                              </span>
                            )}
                          </div>
                        </div>
                      </div>
                    ))}
                  </div>
                </div>
              );
            })()}

            {/* Categorías y Platos */}
            {categories.map((cat) => {
              const isComboCategory = cat.name.toLowerCase().includes("combo");
              const isCategory916 = (cat.imageAspectRatio && cat.imageAspectRatio !== "DEFAULT")
                ? cat.imageAspectRatio === "9:16"
                : bLabels.imageAspectRatio === "9:16";
              
              return (
                <div 
                  key={cat.id}
                  ref={(el) => { categoryRefs.current[cat.id] = el; }}
                  className="scroll-mt-32 space-y-4"
                >
                  <h2 className="text-lg font-bold text-white tracking-wide border-l-4 pl-3 flex items-center justify-between"
                      style={{ borderColor: restaurant.themeColor }}>
                    {cat.name}
                    <span className="text-[10px] text-slate-500 font-normal uppercase tracking-widest">{cat.dishes.length} Opciones</span>
                  </h2>

                  <div className={
                    isCategory916
                      ? "grid grid-cols-2 sm:grid-cols-2 md:grid-cols-3 lg:grid-cols-4 gap-3.5 sm:gap-4.5"
                      : "grid grid-cols-1 md:grid-cols-2 gap-4 lg:gap-6"
                  }>
                    {cat.dishes.map((dish) => {
                      if (isComboCategory) {
                        return (
                          <div 
                            key={dish.id}
                            className={`relative group overflow-hidden bg-gradient-to-br from-slate-900/80 to-slate-950/85 backdrop-blur-md rounded-[2rem] p-5 flex gap-5 transition-all duration-300 border ${
                              isClientDishOrderable(dish)
                                ? "border-amber-500/20 hover:border-amber-500/40 hover:shadow-[0_0_20px_rgba(245,158,11,0.08)]" 
                                : "opacity-50 border-slate-900"
                            }`}
                          >
                            <div className="absolute top-0 right-0 h-16 w-16 bg-gradient-to-bl from-amber-500/10 to-transparent rounded-bl-full pointer-events-none"></div>
                            
                            <div className={`${isCategory916 ? "h-36 w-24 aspect-[9/16]" : "h-28 w-28"} rounded-2xl bg-slate-950 overflow-hidden shrink-0 border border-slate-900 relative`}>
                              {(() => {
                                const imgs = parseDishImages(dish.imageUrl);
                                const primary = imgs[0] || null;
                                const secondary = imgs[1] || null;
                                if (!primary) {
                                  return (
                                    <div className="h-full w-full flex items-center justify-center bg-slate-900 text-slate-650">
                                      <Utensils className="h-10 w-10" />
                                    </div>
                                  );
                                }
                                return (
                                  <>
                                    <img 
                                      src={primary} 
                                      alt={dish.name} 
                                      className={`h-full w-full object-cover transition-opacity duration-300 ${
                                        secondary ? "group-hover:opacity-0" : "group-hover:scale-105 transition-transform"
                                      }`}
                                    />
                                    {secondary && (
                                      <img
                                        src={secondary}
                                        alt={`${dish.name} - reverso`}
                                        className="h-full w-full object-cover absolute inset-0 opacity-0 group-hover:opacity-100 transition-opacity duration-300"
                                      />
                                    )}
                                    {imgs.length > 1 && (
                                      <div className="absolute bottom-1 right-1 px-1.5 py-0.5 rounded-md text-[8px] font-bold bg-slate-950/90 text-amber-300 border border-amber-400/50 flex items-center gap-0.5 backdrop-blur-sm z-10">
                                        📷 {imgs.length}
                                      </div>
                                    )}
                                  </>
                                );
                              })()}
                              <div className="absolute top-2 left-2 px-2 py-0.5 rounded-full text-[9px] font-black uppercase bg-amber-500 text-slate-950 flex items-center gap-0.5">
                                ★ Combo Ahorro
                              </div>
                            </div>

                            <div className="flex-1 flex flex-col justify-between py-0.5 min-w-0">
                              <div>
                                <h3 className="font-extrabold text-white text-base group-hover:text-amber-400 transition-colors truncate">
                                  <Link href={`/${restaurant.slug}/${dish.slug || normalizeSlug(dish.name)}`} className="hover:underline">
                                    {dish.name}
                                  </Link>
                                </h3>
                                <ExpandableDescription
                                  description={dish.description}
                                  defaultText="Pack especial seleccionado."
                                  className="text-slate-400 text-xs mt-1.5 leading-relaxed"
                                  themeColor="#f59e0b"
                                  threshold={65}
                                />
                              </div>
                              <div className="flex items-center justify-between pt-2">
                                <div className="flex flex-col">
                                  <span className="text-base font-black text-amber-400">${formatPrice(dish.price)}</span>
                                  {dish.trackStock && (dish.stock ?? 0) <= (dish.minStock ?? 0) && (dish.stock ?? 0) > 0 && (
                                    <span className="text-[10px] text-amber-400 font-bold flex items-center gap-0.5 animate-pulse">
                                      🔥 ¡Últimas {dish.stock}!
                                    </span>
                                  )}
                                </div>
                                <div>
                                  {isClientDishOrderable(dish) ? (
                                    <button
                                      onClick={() => addToCart(dish)}
                                      className="inline-flex items-center gap-1 text-[11px] font-black px-4 py-2 rounded-xl text-white shadow-lg transition transform active:scale-95 duration-200"
                                      style={{ backgroundColor: restaurant.themeColor }}
                                    >
                                      <Plus className="h-3.5 w-3.5" /> Agregar Combo
                                    </button>
                                  ) : (
                                    <span className="text-[10px] font-bold text-slate-500 bg-slate-950 border border-slate-900 px-3 py-1.5 rounded-full">
                                      {dish.trackStock && (dish.stock === null || dish.stock === undefined) ? "Sin stock" : "Agotado"}
                                    </span>
                                  )}
                                </div>
                              </div>
                            </div>
                          </div>
                        );
                      }

                      {/* 9:16 Vertical Card Mode */}
                      if (isCategory916) {
                        return (
                          <div 
                            key={dish.id}
                            className={`bg-slate-900/40 backdrop-blur-md border border-slate-900 hover:border-slate-800 rounded-3xl p-3 flex flex-col justify-between transition-all duration-300 relative group overflow-hidden ${
                              isClientDishOrderable(dish) ? "" : "opacity-50"
                            }`}
                          >
                            <div className="w-full aspect-[9/16] rounded-2xl bg-slate-950 overflow-hidden shrink-0 border border-slate-900 relative">
                              {(() => {
                                const imgs = parseDishImages(dish.imageUrl);
                                const primary = imgs[0] || null;
                                const secondary = imgs[1] || null;
                                if (!primary) {
                                  return (
                                    <div className="h-full w-full flex items-center justify-center bg-slate-900 text-slate-650">
                                      <Utensils className="h-8 w-8" />
                                    </div>
                                  );
                                }
                                return (
                                  <>
                                    <img 
                                      src={primary} 
                                      alt={dish.name} 
                                      loading="lazy"
                                      decoding="async"
                                      className={`h-full w-full object-cover transition-opacity duration-300 ${
                                        secondary ? "group-hover:opacity-0" : "group-hover:scale-105 transition-transform"
                                      }`}
                                    />
                                    {secondary && (
                                      <img
                                        src={secondary}
                                        alt={`${dish.name} - reverso`}
                                        className="h-full w-full object-cover absolute inset-0 opacity-0 group-hover:opacity-100 transition-opacity duration-300"
                                      />
                                    )}
                                    {imgs.length > 1 && (
                                      <div className="absolute top-2 right-2 px-2 py-0.5 rounded-full text-[9px] font-bold bg-slate-950/90 text-amber-300 border border-amber-400/50 flex items-center gap-0.5 backdrop-blur-sm z-10">
                                        📷 {imgs.length}
                                      </div>
                                    )}
                                  </>
                                );
                              })()}
                              {suggestedDishIds.includes(dish.id) && (
                                <div className="absolute top-2 left-2 px-2 py-0.5 rounded-full text-[9px] font-black uppercase bg-slate-950/90 text-amber-300 border border-amber-400/60 flex items-center gap-0.5 backdrop-blur-sm shadow-md">
                                  <Star className="h-2.5 w-2.5 fill-amber-400 text-amber-400" /> {bLabels.isGastro ? "Sugerido" : bLabels.suggestedCardBadge}
                                </div>
                              )}
                            </div>

                            <div className="flex-1 flex flex-col justify-between pt-2.5 min-w-0">
                              <div>
                                <h3 className="font-extrabold text-white text-xs sm:text-sm group-hover:text-red-400 transition-colors line-clamp-2 leading-snug">
                                  <Link href={`/${restaurant.slug}/${dish.slug || normalizeSlug(dish.name)}`} className="hover:underline">
                                    {dish.name}
                                  </Link>
                                </h3>
                                {dish.description && (
                                  <ExpandableDescription
                                    description={dish.description}
                                    defaultText=""
                                    className="text-slate-400 text-[10px] mt-1 leading-normal"
                                    themeColor={restaurant.themeColor}
                                    threshold={40}
                                  />
                                )}
                              </div>
                              <div className="flex items-center justify-between pt-2 mt-2 border-t border-white/5">
                                <div className="flex flex-col">
                                  <span className="text-xs sm:text-sm font-black text-white" style={{ color: restaurant.themeColor }}>
                                    ${formatPrice(dish.price)}
                                  </span>
                                  {dish.trackStock && (dish.stock ?? 0) <= (dish.minStock ?? 0) && (dish.stock ?? 0) > 0 && (
                                    <span className="text-[9px] text-amber-400 font-bold flex items-center gap-0.5 animate-pulse">
                                      🔥 ¡Últimas {dish.stock}!
                                    </span>
                                  )}
                                </div>
                                <div>
                                  {isClientDishOrderable(dish) ? (
                                    <button
                                      onClick={() => addToCart(dish)}
                                      className="p-1.5 sm:p-2 rounded-xl text-white shadow-lg transition transform active:scale-90 duration-200"
                                      style={{ backgroundColor: restaurant.themeColor }}
                                      title={`Agregar ${dish.name}`}
                                    >
                                      <Plus className="h-3.5 w-3.5 sm:h-4 sm:w-4" />
                                    </button>
                                  ) : (
                                    <span className="text-[9px] font-semibold text-slate-500 bg-slate-950 border border-slate-900 px-2 py-0.5 rounded-full">
                                      {dish.trackStock && (dish.stock === null || dish.stock === undefined) ? "Sin stock" : "Agotado"}
                                    </span>
                                  )}
                                </div>
                              </div>
                            </div>
                          </div>
                        );
                      }

                      {/* Standard 1:1 Horizontal Row Mode */}
                      return (
                        <div 
                          key={dish.id}
                          className={`bg-slate-900/40 backdrop-blur-md border border-slate-900 rounded-3xl p-4 flex gap-4 transition-all duration-300 relative group overflow-hidden ${
                            isClientDishOrderable(dish) ? "hover:border-slate-800" : "opacity-50"
                          }`}
                        >
                          <div className="h-24 w-24 rounded-2xl bg-slate-950 overflow-hidden shrink-0 border border-slate-900 relative">
                            {(() => {
                              const imgs = parseDishImages(dish.imageUrl);
                              const primary = imgs[0] || null;
                              const secondary = imgs[1] || null;
                              if (!primary) {
                                return (
                                  <div className="h-full w-full flex items-center justify-center bg-slate-900 text-slate-650">
                                    <Utensils className="h-8 w-8" />
                                  </div>
                                );
                              }
                              return (
                                <>
                                  <img 
                                    src={primary} 
                                    alt={dish.name} 
                                    loading="lazy"
                                    decoding="async"
                                    className={`h-full w-full object-cover transition-opacity duration-300 ${
                                      secondary ? "group-hover:opacity-0" : "group-hover:scale-105 transition-transform"
                                    }`}
                                  />
                                  {secondary && (
                                    <img
                                      src={secondary}
                                      alt={`${dish.name} - reverso`}
                                      className="h-full w-full object-cover absolute inset-0 opacity-0 group-hover:opacity-100 transition-opacity duration-300"
                                    />
                                  )}
                                  {imgs.length > 1 && (
                                    <div className="absolute top-1.5 right-1.5 px-1.5 py-0.5 rounded-full text-[8px] font-bold bg-slate-950/90 text-amber-300 border border-amber-400/50 flex items-center gap-0.5 backdrop-blur-sm z-10">
                                      📷 {imgs.length}
                                    </div>
                                  )}
                                </>
                              );
                            })()}
                            {suggestedDishIds.includes(dish.id) && (
                              <div className="absolute top-1.5 left-1.5 px-2 py-0.5 rounded-full text-[9px] font-black uppercase bg-slate-950/90 text-amber-300 border border-amber-400/60 flex items-center gap-0.5 backdrop-blur-sm shadow-md">
                                <Star className="h-2.5 w-2.5 fill-amber-400 text-amber-400" /> {bLabels.isGastro ? "Sugerido" : bLabels.suggestedCardBadge}
                              </div>
                            )}
                          </div>

                          <div className="flex-1 flex flex-col justify-between py-1 min-w-0">
                            <div>
                              <h3 className="font-extrabold text-white text-sm group-hover:text-red-400 transition-colors truncate">
                                <Link href={`/${restaurant.slug}/${dish.slug || normalizeSlug(dish.name)}`} className="hover:underline">
                                  {dish.name}
                                </Link>
                              </h3>
                              <ExpandableDescription
                                description={dish.description}
                                defaultText="Nuestra receta clásica seleccionada."
                                className="text-slate-400 text-xs mt-1.5 leading-relaxed"
                                themeColor={restaurant.themeColor}
                                threshold={65}
                              />
                            </div>
                            <div className="flex items-center justify-between pt-1">
                              <div className="flex flex-col">
                                <span className="text-sm font-black text-white" style={{ color: restaurant.themeColor }}>${formatPrice(dish.price)}</span>
                                {dish.trackStock && (dish.stock ?? 0) <= (dish.minStock ?? 0) && (dish.stock ?? 0) > 0 && (
                                  <span className="text-[10px] text-amber-400 font-bold flex items-center gap-0.5 animate-pulse">
                                    🔥 ¡Últimas {dish.stock}!
                                  </span>
                                )}
                              </div>
                              <div className="flex justify-end pt-2">
                                {isClientDishOrderable(dish) ? (
                                  <button
                                    onClick={() => addToCart(dish)}
                                    className="inline-flex items-center gap-1 text-[11px] font-bold px-3 py-1.5 rounded-full text-white shadow-lg transition-transform active:scale-95 duration-200"
                                    style={{ backgroundColor: restaurant.themeColor }}
                                  >
                                    <Plus className="h-3 w-3" /> Agregar
                                  </button>
                                ) : (
                                  <span className="text-[10px] font-semibold text-slate-500 bg-slate-950 border border-slate-900 px-3 py-1.5 rounded-full">
                                    {dish.trackStock && (dish.stock === null || dish.stock === undefined) ? "Sin stock" : "Agotado"}
                                  </span>
                                )}
                              </div>
                            </div>
                          </div>
                        </div>
                      );
                    })}
                  </div>
                </div>
              );
            })}
          </div>
        )}

        {/* Footer Branding & Call to Action: Registra tu Negocio */}
        <footer className="pt-8 pb-28 md:pb-14 mt-12 border-t border-slate-800/80" style={{ fontFamily: 'var(--font-outfit)' }}>
          <div className="relative overflow-hidden rounded-[2.5rem] bg-gradient-to-br from-slate-900/95 via-slate-900/80 to-slate-950/95 border border-amber-500/20 shadow-2xl p-6 sm:p-10 text-center">
            {/* Subtle ambient lighting */}
            <div className="absolute top-0 right-1/4 w-72 h-72 bg-gradient-to-br from-red-600/15 via-amber-500/10 to-transparent rounded-full blur-3xl pointer-events-none"></div>
            <div className="absolute bottom-0 left-1/4 w-72 h-72 bg-gradient-to-tr from-amber-600/15 via-orange-500/10 to-transparent rounded-full blur-3xl pointer-events-none"></div>

            <div className="relative z-10 max-w-2xl mx-auto space-y-6">
              {/* Pill Header Badge */}
              <div className="inline-flex items-center gap-2 px-3.5 py-1.5 rounded-full bg-gradient-to-r from-amber-500/15 via-red-500/15 to-amber-500/15 border border-amber-500/30 text-amber-300 text-[11px] sm:text-xs font-black uppercase tracking-wider shadow-sm">
                <Sparkles className="w-3.5 h-3.5 text-amber-400 animate-pulse" />
                <span>¿Tienes un Bar, Cafetería o Restaurante?</span>
              </div>

              {/* Headline */}
              <div className="space-y-2.5">
                <h3 className="text-xl sm:text-3xl font-black text-white tracking-tight leading-tight">
                  Digitaliza tu menú y recibe pedidos directos a WhatsApp
                </h3>
                <p className="text-xs sm:text-sm text-slate-300 leading-relaxed max-w-xl mx-auto">
                  Crea tu propio menú digital interactivo con código QR como el de <strong className="text-white">{restaurant.name}</strong>. Aumenta tus ventas con ruletas de premios, cartas con fotos y gestión de pedidos sin comisiones.
                </p>
              </div>

              {/* Value Highlights */}
              <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5 sm:gap-3 text-left">
                <div className="p-3 rounded-2xl bg-slate-950/70 border border-slate-800/80 flex items-center gap-2.5">
                  <div className="w-7 h-7 rounded-xl bg-amber-500/10 text-amber-400 flex items-center justify-center shrink-0">
                    <QrCode className="w-4 h-4" />
                  </div>
                  <div className="min-w-0">
                    <span className="text-[10px] sm:text-[11px] font-black text-white block truncate">Menú con QR</span>
                    <span className="text-[9px] text-slate-400 block truncate">100% Interactivo</span>
                  </div>
                </div>

                <div className="p-3 rounded-2xl bg-slate-950/70 border border-slate-800/80 flex items-center gap-2.5">
                  <div className="w-7 h-7 rounded-xl bg-emerald-500/10 text-emerald-400 flex items-center justify-center shrink-0">
                    <MessageSquare className="w-4 h-4" />
                  </div>
                  <div className="min-w-0">
                    <span className="text-[10px] sm:text-[11px] font-black text-white block truncate">A WhatsApp</span>
                    <span className="text-[9px] text-slate-400 block truncate">Pedidos directos</span>
                  </div>
                </div>

                <div className="p-3 rounded-2xl bg-slate-950/70 border border-slate-800/80 flex items-center gap-2.5">
                  <div className="w-7 h-7 rounded-xl bg-purple-500/10 text-purple-400 flex items-center justify-center shrink-0">
                    <Gift className="w-4 h-4" />
                  </div>
                  <div className="min-w-0">
                    <span className="text-[10px] sm:text-[11px] font-black text-white block truncate">Ruleta & Premios</span>
                    <span className="text-[9px] text-slate-400 block truncate">Fideliza clientes</span>
                  </div>
                </div>

                <div className="p-3 rounded-2xl bg-slate-950/70 border border-slate-800/80 flex items-center gap-2.5">
                  <div className="w-7 h-7 rounded-xl bg-rose-500/10 text-rose-400 flex items-center justify-center shrink-0">
                    <Zap className="w-4 h-4" />
                  </div>
                  <div className="min-w-0">
                    <span className="text-[10px] sm:text-[11px] font-black text-white block truncate">Sin Comisiones</span>
                    <span className="text-[9px] text-slate-400 block truncate">Ventas directas</span>
                  </div>
                </div>
              </div>

              {/* CTA Buttons */}
              <div className="pt-2 flex flex-col sm:flex-row items-center justify-center gap-3 sm:gap-4">
                <Link
                  href={`/registro?ref=${encodeURIComponent(restaurant.slug || "")}`}
                  className="w-full sm:w-auto inline-flex items-center justify-center gap-2.5 px-7 py-3.5 rounded-2xl bg-gradient-to-r from-red-600 via-amber-600 to-amber-500 hover:from-red-500 hover:to-amber-400 text-white font-black text-sm uppercase tracking-wider shadow-xl shadow-red-600/20 hover:shadow-amber-500/30 transition-all duration-300 hover:scale-[1.03] active:scale-95 cursor-pointer"
                >
                  <span>🚀 Registra tu Negocio Gratis</span>
                  <ArrowRight className="w-4 h-4" />
                </Link>
                
                <Link
                  href="/"
                  target="_blank"
                  rel="noreferrer"
                  className="w-full sm:w-auto inline-flex items-center justify-center gap-2 px-5 py-3.5 rounded-2xl bg-slate-800/80 hover:bg-slate-800 text-slate-300 hover:text-white font-bold text-xs transition-all border border-white/5 active:scale-95 cursor-pointer"
                >
                  <span>Conoce más de MenuQR Pro</span>
                  <span className="text-amber-400 font-bold">↗</span>
                </Link>
              </div>

              {/* Insignia Ubícame.info, 5 Apps y Red Ubícame */}
              <div className="pt-4 border-t border-white/5">
                <BusinessCompactFooter
                  businessName={restaurant.name}
                  slug={restaurant.slug}
                  ubicameUrl={restaurant.ubicameUrl}
                  vertical="menuqr"
                  showAffiliateCta={false}
                />
              </div>
            </div>
          </div>
        </footer>
      </main>

      {/* Floating Cart Button (Visible if cart has items) */}
      {cartCount > 0 && (
        <div className="fixed bottom-24 sm:bottom-6 left-0 right-0 z-40 px-4 max-w-md mx-auto animate-bounce-subtle">
          <button 
            onClick={() => setIsCartOpen(true)}
            className="w-full flex items-center justify-between p-4 rounded-2xl shadow-2xl text-white font-bold transition-all transform hover:scale-[1.02] active:scale-[0.98] duration-200"
            style={{ backgroundColor: restaurant.themeColor }}
          >
            <div className="flex items-center gap-2 text-sm">
              <ShoppingCart className="h-5 w-5" />
              <span>
                {openTableSession
                  ? `➕ Ronda Extra (${cartCount})`
                  : `Ver Pedido (${cartCount})`}
              </span>
            </div>
            <span className="text-sm bg-white/20 px-3 py-1 rounded-lg">${cartTotal.toFixed(2)}</span>
          </button>
        </div>
      )}

      {/* MODAL PERSONALIZA TU PLATO (TÉRMINOS, SALSAS Y EXTRAS) */}
      {customizingDish && (
        <div className="fixed inset-0 z-[130] flex items-end sm:items-center justify-center bg-black/85 backdrop-blur-md p-0 sm:p-4 animate-fadeIn">
          <div className="relative w-full max-w-lg bg-slate-900 border border-slate-800 rounded-t-3xl sm:rounded-3xl max-h-[90vh] flex flex-col shadow-2xl overflow-hidden animate-slide-in">
            {/* Header con imagen o título */}
            <div className="relative p-5 pb-4 border-b border-slate-800 bg-slate-900/90 flex items-start justify-between gap-4">
              <div className="space-y-1">
                <span className="text-[10px] font-black uppercase tracking-wider text-emerald-400 bg-emerald-500/10 px-2 py-0.5 rounded-full border border-emerald-500/20">
                  Personaliza tu Plato
                </span>
                <h3 className="font-black text-white text-lg leading-tight">
                  {customizingDish.name}
                </h3>
                {customizingDish.description && (
                  <p className="text-xs text-slate-400 line-clamp-2 leading-relaxed">
                    {customizingDish.description}
                  </p>
                )}
                <p className="text-xs font-mono font-bold text-amber-400 pt-0.5">
                  Base: ${formatPrice(dishPromoMap.get(customizingDish.id)?.promoPrice ?? customizingDish.price)}
                </p>
              </div>

              <button
                type="button"
                onClick={() => setCustomizingDish(null)}
                className="p-1.5 rounded-xl bg-slate-800 text-slate-400 hover:text-white transition shrink-0 cursor-pointer"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            {/* Listado de Grupos de Modificadores */}
            <div className="flex-1 overflow-y-auto p-5 space-y-6">
              {(customizingDish.modifierGroups || []).map((grp) => {
                const chosen = selectedModifiersState[grp.id] || [];
                const isRadio = grp.maxSelect === 1;
                const isSatisfied = grp.minSelect === 0 || chosen.length >= grp.minSelect;

                return (
                  <div key={grp.id} className="space-y-2.5 bg-slate-950/60 border border-slate-800/80 p-4 rounded-2xl">
                    <div className="flex items-center justify-between gap-2 pb-1.5 border-b border-slate-800/80">
                      <div>
                        <h4 className="font-black text-sm text-white">{grp.name}</h4>
                        <p className="text-[10px] text-slate-400">
                          {isRadio
                            ? "Selecciona 1 opción"
                            : `Selecciona entre ${grp.minSelect} y ${grp.maxSelect} opciones`}
                        </p>
                      </div>

                      {grp.minSelect > 0 ? (
                        <span
                          className={`text-[10px] font-black uppercase px-2 py-0.5 rounded-full border ${
                            isSatisfied
                              ? "bg-emerald-500/20 text-emerald-300 border-emerald-500/30"
                              : "bg-rose-500/20 text-rose-300 border-rose-500/30"
                          }`}
                        >
                          {isSatisfied ? "✓ Listo" : `Requerido (mín: ${grp.minSelect})`}
                        </span>
                      ) : (
                        <span className="text-[10px] font-bold text-slate-500 bg-slate-800 px-2 py-0.5 rounded-full">
                          Opcional
                        </span>
                      )}
                    </div>

                    <div className="grid grid-cols-1 gap-2 pt-0.5">
                      {grp.options.map((opt) => {
                        const isSelected = chosen.includes(opt.id);
                        const extraAmt = Number(opt.extraPrice) || 0;

                        return (
                          <button
                            key={opt.id}
                            type="button"
                            onClick={() => handleToggleModifierOption(grp, opt)}
                            className={`w-full p-3 rounded-xl border text-left flex items-center justify-between transition cursor-pointer ${
                              isSelected
                                ? "bg-slate-800 border-emerald-500 text-white shadow-md shadow-emerald-500/10"
                                : "bg-slate-900/80 border-slate-800 text-slate-300 hover:border-slate-700 hover:bg-slate-850"
                            }`}
                          >
                            <div className="flex items-center gap-3">
                              <div
                                className={`w-5 h-5 rounded-${isRadio ? "full" : "md"} border flex items-center justify-center transition ${
                                  isSelected
                                    ? "bg-emerald-500 border-emerald-400 text-slate-950"
                                    : "border-slate-700 bg-slate-950"
                                }`}
                              >
                                {isSelected && (
                                  isRadio ? (
                                    <div className="w-2 h-2 rounded-full bg-slate-950" />
                                  ) : (
                                    <Check className="w-3.5 h-3.5 stroke-[3]" />
                                  )
                                )}
                              </div>
                              <span className="text-xs font-bold">{opt.name}</span>
                            </div>

                            <span
                              className={`text-xs font-mono font-bold ${
                                extraAmt > 0 ? "text-amber-400" : "text-slate-500"
                              }`}
                            >
                              {extraAmt > 0 ? `+$${extraAmt.toFixed(2)}` : "Sin costo"}
                            </span>
                          </button>
                        );
                      })}
                    </div>
                  </div>
                );
              })}
            </div>

            {/* Sticky Action Footer */}
            <div className="p-4 bg-slate-950 border-t border-slate-800 flex items-center gap-3">
              <div className="flex items-center gap-2 bg-slate-900 border border-slate-800 rounded-2xl p-1 shrink-0">
                <button
                  type="button"
                  disabled={customizingQty <= 1}
                  onClick={() => setCustomizingQty((q) => Math.max(1, q - 1))}
                  className="w-8 h-8 rounded-xl bg-slate-800 hover:bg-slate-700 disabled:opacity-40 text-white font-black flex items-center justify-center transition cursor-pointer"
                >
                  <Minus className="w-4 h-4" />
                </button>
                <span className="font-mono font-bold text-sm text-white w-6 text-center">
                  {customizingQty}
                </span>
                <button
                  type="button"
                  onClick={() => setCustomizingQty((q) => q + 1)}
                  className="w-8 h-8 rounded-xl bg-slate-800 hover:bg-slate-700 text-white font-black flex items-center justify-center transition cursor-pointer"
                >
                  <Plus className="w-4 h-4" />
                </button>
              </div>

              <button
                type="button"
                disabled={!isCustomizationValid}
                onClick={handleConfirmCustomization}
                className="flex-1 py-3.5 px-4 rounded-2xl font-black text-xs uppercase tracking-wider text-white shadow-xl transition active:scale-[0.98] disabled:opacity-40 disabled:cursor-not-allowed flex items-center justify-center gap-2 cursor-pointer"
                style={{ backgroundColor: restaurant.themeColor || "#059669" }}
              >
                <span>
                  {isCustomizationValid
                    ? `Agregar al Pedido • $${(customizingUnitPrice * customizingQty).toFixed(2)}`
                    : "Selecciona las opciones obligatorias"}
                </span>
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Side Cart Drawer */}
      {isCartOpen && (
        <div className="fixed inset-0 z-[120] flex justify-end">
          {/* Overlay */}
          <div 
            onClick={() => setIsCartOpen(false)}
            className="absolute inset-0 bg-slate-950/80 backdrop-blur-sm"
          ></div>

          {/* Drawer container */}
          <div className="relative w-full max-w-md bg-slate-900 border-l border-slate-800 h-full flex flex-col justify-between shadow-2xl z-10 animate-slide-in">
            {/* Header */}
            <div className="p-6 border-b border-slate-800 flex items-center justify-between">
              <h2 className="font-extrabold text-white text-lg flex items-center gap-2">
                <ShoppingCart className="h-5 w-5 text-slate-400" />
                Tu Pedido
              </h2>
              <button 
                onClick={() => setIsCartOpen(false)}
                className="text-slate-400 hover:text-white px-3 py-1.5 bg-slate-850 hover:bg-slate-800 rounded-xl text-xs transition"
              >
                Cerrar
              </button>
            </div>

            {/* Cart Items List */}
            <div className="flex-1 overflow-y-auto p-5 sm:p-6 pb-28 sm:pb-8 space-y-4">
              {cart.length === 0 ? (
                <div className="h-full flex flex-col items-center justify-center text-slate-500">
                  <Utensils className="h-10 w-10 text-slate-700 mb-2" />
                  <p className="text-sm">Tu carrito está vacío.</p>
                </div>
              ) : (
                cart.map((item) => (
                  <div key={item.itemKey || item.dish.id} className="flex gap-4 items-center bg-slate-950/40 border border-slate-850 p-3 rounded-2xl">
                    <div className="h-14 w-14 rounded-xl overflow-hidden bg-slate-950 shrink-0 border border-slate-900">
                      {(() => {
                        const cartThumb = getPrimaryDishImage(item.dish.imageUrl) || item.dish.imageUrl;
                        return cartThumb ? (
                          <img src={cartThumb} alt={item.dish.name} className="h-full w-full object-cover" />
                        ) : null;
                      })()}
                    </div>
                    <div className="flex-1 min-w-0">
                      <h4 className="font-bold text-white text-sm truncate">{item.dish.name}</h4>
                      {item.modifiersNotes && (
                        <p className="text-[11px] text-amber-400 font-medium line-clamp-2 mt-0.5 bg-amber-500/10 border border-amber-500/20 px-2 py-0.5 rounded-md inline-block">
                          {item.modifiersNotes}
                        </p>
                      )}
                      <p className="text-xs text-slate-400 mt-0.5">${formatPrice(item.unitPrice ?? item.dish.price)} c/u</p>
                    </div>
                    
                    {/* Controls */}
                    <div className="flex items-center gap-2">
                      <button
                        onClick={() => removeFromCart(item.itemKey || item.dish.id)}
                        className="p-1 rounded-lg bg-slate-850 hover:bg-slate-800 text-slate-300 hover:text-white transition"
                        title="Disminuir"
                      >
                        <Minus className="h-3.5 w-3.5" />
                      </button>
                      <span className="text-sm font-bold text-white w-4 text-center">{item.quantity}</span>
                      <button
                        onClick={() => addToCart(item.dish, { selectedModifiers: item.selectedModifiers, quantity: 1 })}
                        className="p-1 rounded-lg bg-slate-850 hover:bg-slate-800 text-slate-300 hover:text-white transition"
                        title="Aumentar"
                      >
                        <Plus className="h-3.5 w-3.5" />
                      </button>
                      <button
                        onClick={() => deleteFromCart(item.itemKey || item.dish.id)}
                        className="p-1 ml-2 text-red-500 hover:bg-red-950/30 rounded-lg transition"
                        title="Eliminar"
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                      </button>
                    </div>
                  </div>
                ))
              )}
            </div>

            {/* Footer Summary & Submit */}
            <div className="p-6 pb-24 sm:pb-6 border-t border-slate-800 space-y-4 bg-slate-900">
              <div className="flex justify-between items-center text-slate-350">
                <span className="text-sm font-medium">Subtotal</span>
                <span className="text-base font-extrabold text-white">${cartTotal.toFixed(2)}</span>
              </div>

              <button
                disabled={cart.length === 0}
                onClick={() => {
                  setIsCartOpen(false);
                  setIsCheckoutOpen(true);
                }}
                className="w-full flex items-center justify-center gap-2 py-4 rounded-2xl font-bold text-sm text-white shadow-lg hover:shadow-red-950/20 active:scale-[0.98] transition-all disabled:opacity-50 disabled:cursor-not-allowed duration-200"
                style={{ backgroundColor: restaurant.themeColor }}
              >
                <Send className="h-4.5 w-4.5" />
                {openTableSession
                  ? `➕ Pedir Ronda Extra ($${cartTotal.toFixed(2)})`
                  : `Continuar Pedido ($${cartTotal.toFixed(2)})`}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Checkout Modal */}
      {isCheckoutOpen && (
        <div className="fixed inset-0 z-[130] flex items-center justify-center p-4">
          {/* Overlay */}
          <div 
            onClick={() => setIsCheckoutOpen(false)}
            className="absolute inset-0 bg-slate-950/80 backdrop-blur-sm"
          ></div>

          {/* Checkout dialog container */}
          <div className="relative w-full max-w-md bg-slate-900 border border-slate-800 p-6 rounded-3xl shadow-2xl z-10 space-y-6 overflow-y-auto max-h-[90vh] animate-slide-in">
            <div className="flex justify-between items-start">
              <div>
                <h2 className="text-xl font-bold text-white">Método de Pago</h2>
                <p className="text-xs text-slate-400 mt-1">Selecciona cómo deseas pagar tu orden.</p>
              </div>
              <button 
                onClick={() => setIsCheckoutOpen(false)}
                className="text-slate-400 hover:text-white px-2 py-1 bg-slate-800 hover:bg-slate-750 rounded-lg text-xs"
              >
                Cerrar
              </button>
            </div>

            {/* Payment Method Options (Efectivo, Deuna, Payphone) */}
            {(() => {
              const roundMoney = (val: number) => Math.round((val + Number.EPSILON) * 100) / 100;
              const checkoutSubtotalRaw = cartTotal;
              const checkoutCouponRaw = appliedCoupon ? appliedCoupon.discountAmount : 0;
              const checkoutSubtotalAfterCouponRaw = Math.max(0, checkoutSubtotalRaw - checkoutCouponRaw);
              const checkoutIsTable = effectiveModality === "mesa";
              const targetDate = reservationDate || new Date().toISOString().split("T")[0];
              const activeRate = (restaurant.seasonRates || []).find(
                (r) => r.isActive && targetDate >= r.startDate && targetDate <= r.endDate
              );
              const checkoutSeasonBonus = activeRate
                ? (checkoutSubtotalAfterCouponRaw * (activeRate.percentageBonus / 100)) + activeRate.fixedBonus
                : 0;
              const checkoutTip = roundMoney(checkoutSubtotalAfterCouponRaw * (tipPercentage / 100));
              const checkoutDelivery = effectiveModality === "domicilio"
                ? (selectedKmRate ? selectedKmRate.price : restaurant.deliveryCost)
                : 0;
              const v4PaymentTotals = calculateV4OrderTotals({
                itemsSubtotal: checkoutSubtotalRaw,
                isTable: checkoutIsTable,
                snapshot: buildPricingSnapshot(
                  {
                    ivaPercent: restaurant.ivaPercent ?? 15,
                    servicePercent: restaurant.servicePercent ?? 10,
                    ivaOnTable: restaurant.ivaOnTable ?? false,
                    serviceOnTable: restaurant.serviceOnTable ?? false,
                  },
                  checkoutIsTable
                ),
                hasActiveItems: cart.length > 0,
                discountAmount: checkoutCouponRaw,
                seasonRateAmount: checkoutSeasonBonus,
                deliveryCost: checkoutDelivery,
                tip: checkoutTip,
              });
              const currentTotal = v4PaymentTotals.total;

              return (
                <div className="space-y-4">
                  {isPrepagoRequired && (
                    <div className="p-3 bg-amber-500/10 border border-amber-500/30 rounded-2xl flex items-start gap-2.5 text-xs text-amber-200">
                      <span className="text-base leading-none">⏳</span>
                      <div>
                        <p className="font-extrabold text-amber-300">Pago Anticipado Requerido</p>
                        <p className="text-[11px] text-slate-300 mt-0.5 leading-snug">
                          Este establecimiento requiere prepago para confirmar tu orden antes de iniciar su preparación. Selecciona un método de pago digital y realiza la transferencia o cobro directo.
                        </p>
                      </div>
                    </div>
                  )}

                  {isPrepagoBlockedNoMethods && (
                    <div className="p-3 bg-red-500/10 border border-red-500/30 rounded-2xl flex items-start gap-2.5 text-xs text-red-200">
                      <span className="text-base leading-none">⛔</span>
                      <div>
                        <p className="font-extrabold text-red-300">Sin métodos de prepago disponibles</p>
                        <p className="text-[11px] text-red-200/80 mt-0.5 leading-snug">
                          Esta modalidad exige pago anticipado, pero el establecimiento no tiene configurado Deuna, Payphone ni cuenta bancaria. No es posible enviar el pedido ni pagar en efectivo como alternativa.
                        </p>
                      </div>
                    </div>
                  )}

                  <div className="grid grid-cols-3 gap-2">
                    {!isPrepagoRequired ? (
                      <button
                        type="button"
                        onClick={() => { setPaymentMethod("cash"); setCheckoutRejectionMessage(null); }}
                        className={`p-3 rounded-2xl border text-left flex flex-col justify-between h-24 transition-all duration-200 cursor-pointer ${
                          paymentMethod === "cash"
                            ? "border-emerald-400 bg-emerald-500/20 text-white shadow-lg shadow-emerald-500/10 ring-1 ring-emerald-400"
                            : "border-slate-800 bg-slate-950/60 text-slate-400 hover:text-slate-200 hover:border-slate-700"
                        }`}
                      >
                        <div className="w-8 h-8 rounded-xl bg-emerald-500/20 border border-emerald-500/30 flex items-center justify-center text-emerald-400">
                          <DollarSign className="h-4 w-4" />
                        </div>
                        <div>
                          <span className="text-xs font-bold block text-white">Efectivo</span>
                          <span className="text-[10px] text-slate-400 block line-clamp-1">Local / Entrega</span>
                        </div>
                      </button>
                    ) : (
                      <div className="p-3 rounded-2xl border border-slate-850 bg-slate-950/30 text-slate-600 flex flex-col justify-between h-24 opacity-40 cursor-not-allowed select-none">
                        <div className="w-8 h-8 rounded-xl bg-slate-850 border border-slate-800 flex items-center justify-center text-slate-600">
                          <DollarSign className="h-4 w-4" />
                        </div>
                        <div>
                          <span className="text-xs font-bold block text-slate-500 line-through">Efectivo</span>
                          <span className="text-[9px] text-slate-500 block leading-tight">Exige Prepago</span>
                        </div>
                      </div>
                    )}

                    <button
                      type="button"
                      onClick={() => { setPaymentMethod("deuna"); setCheckoutRejectionMessage(null); }}
                      className={`p-3 rounded-2xl border text-left flex flex-col justify-between h-24 transition-all duration-200 cursor-pointer ${
                        paymentMethod === "deuna" || paymentMethod === "qr"
                          ? "border-teal-400 bg-teal-500/20 text-white shadow-lg shadow-teal-500/10 ring-1 ring-teal-400"
                          : "border-slate-800 bg-slate-950/60 text-slate-400 hover:text-slate-200 hover:border-slate-700"
                      }`}
                    >
                      <div className="w-8 h-8 rounded-xl bg-teal-500/20 border border-teal-500/30 flex items-center justify-center text-teal-300">
                        <Zap className="h-4 w-4" />
                      </div>
                      <div>
                        <span className="text-xs font-bold block text-white">Deuna</span>
                        <span className="text-[10px] text-teal-300/80 block line-clamp-1">Pichincha QR</span>
                      </div>
                    </button>

                    <button
                      type="button"
                      onClick={() => { setPaymentMethod("payphone"); setCheckoutRejectionMessage(null); }}
                      className={`p-3 rounded-2xl border text-left flex flex-col justify-between h-24 transition-all duration-200 cursor-pointer ${
                        paymentMethod === "payphone"
                          ? "border-orange-400 bg-orange-500/20 text-white shadow-lg shadow-orange-500/10 ring-1 ring-orange-400"
                          : "border-slate-800 bg-slate-950/60 text-slate-400 hover:text-slate-200 hover:border-slate-700"
                      }`}
                    >
                      <div className="w-8 h-8 rounded-xl bg-orange-500/20 border border-orange-500/30 flex items-center justify-center text-orange-400">
                        <CreditCard className="h-4 w-4" />
                      </div>
                      <div>
                        <span className="text-xs font-bold block text-white">Payphone</span>
                        <span className="text-[10px] text-orange-300/80 block line-clamp-1">Tarjetas / App</span>
                      </div>
                    </button>
                  </div>

                  {/* Detalle Efectivo con selector de cambio */}
                  {paymentMethod === "cash" && !isPrepagoRequired && (
                    <div className="bg-slate-950/80 border border-slate-800 p-4 rounded-2xl space-y-3 text-xs">
                      <div className="flex items-center justify-between">
                        <span className="text-[10px] uppercase font-extrabold tracking-wider text-emerald-400 bg-emerald-500/10 px-2.5 py-1 rounded-full border border-emerald-500/20">
                          💵 Pago en Efectivo
                        </span>
                        <span className="text-[11px] text-slate-400 font-medium">Contra entrega o retiro</span>
                      </div>

                      <div className="space-y-2 pt-1">
                        <label className="block text-[11px] font-semibold text-slate-300">
                          ¿Con cuánto vas a pagar? <span className="text-slate-400 font-normal">(Llevaremos tu cambio exacto)</span>
                        </label>
                        <div className="grid grid-cols-3 gap-1.5">
                          <button
                            type="button"
                            onClick={() => setCashBillAmount("exact")}
                            className={`py-1.5 px-2 rounded-xl text-xs font-bold border transition text-center cursor-pointer ${
                              cashBillAmount === "exact"
                                ? "bg-emerald-500/20 border-emerald-400 text-emerald-300 shadow-sm"
                                : "bg-slate-900 border-slate-800 text-slate-400 hover:text-slate-200"
                            }`}
                          >
                            Exacto
                          </button>
                          {[5, 10, 20, 50].filter(b => b >= currentTotal).slice(0, 4).map((b) => (
                            <button
                              key={b}
                              type="button"
                              onClick={() => setCashBillAmount(String(b))}
                              className={`py-1.5 px-2 rounded-xl text-xs font-bold border transition text-center cursor-pointer ${
                                cashBillAmount === String(b)
                                  ? "bg-emerald-500/20 border-emerald-400 text-emerald-300 shadow-sm"
                                  : "bg-slate-900 border-slate-800 text-slate-400 hover:text-slate-200"
                              }`}
                            >
                              ${b}.00
                            </button>
                          ))}
                          <button
                            type="button"
                            onClick={() => setCashBillAmount("custom")}
                            className={`py-1.5 px-2 rounded-xl text-xs font-bold border transition text-center cursor-pointer ${
                              cashBillAmount === "custom"
                                ? "bg-emerald-500/20 border-emerald-400 text-emerald-300 shadow-sm"
                                : "bg-slate-900 border-slate-800 text-slate-400 hover:text-slate-200"
                            }`}
                          >
                            Otro valor
                          </button>
                        </div>

                        {cashBillAmount === "custom" && (
                          <div className="pt-1">
                            <input
                              type="number"
                              step="0.01"
                              min={currentTotal}
                              placeholder={`Ingresa monto ej: $${(Math.ceil(currentTotal / 10) * 10 || 20).toFixed(2)}`}
                              value={customCashAmount}
                              onChange={(e) => setCustomCashAmount(e.target.value)}
                              className="w-full bg-slate-900 border border-slate-800 focus:border-emerald-500 px-3 py-2 rounded-xl text-white text-xs focus:outline-none"
                            />
                          </div>
                        )}

                        {(() => {
                          const payVal = cashBillAmount === "custom" ? parseFloat(customCashAmount) : parseFloat(cashBillAmount);
                          if (!isNaN(payVal) && payVal > currentTotal) {
                            const change = payVal - currentTotal;
                            return (
                              <div className="p-2.5 bg-emerald-950/40 border border-emerald-500/30 rounded-xl text-emerald-300 text-xs flex items-center justify-between">
                                <span>Tu cambio a recibir:</span>
                                <span className="font-extrabold text-sm">${change.toFixed(2)}</span>
                              </div>
                            );
                          }
                          return null;
                        })()}
                      </div>
                    </div>
                  )}

                  {/* Detalle Deuna */}
                  {(paymentMethod === "deuna" || paymentMethod === "qr") && (
                    <div className="bg-slate-950/80 border border-slate-850 p-4 rounded-2xl text-center space-y-3">
                      <span className="text-[10px] uppercase tracking-wider font-extrabold text-teal-400 bg-teal-500/10 border border-teal-500/20 px-2.5 py-1 rounded-full">
                        Pago Móvil Deuna (Banco Pichincha)
                      </span>

                      {/* Teléfono Deuna con botón Copiar */}
                      {((restaurant as any).deunaPhone || restaurant.whatsappNumber) && (
                        <div className="bg-slate-900/90 border border-slate-800 p-3 rounded-2xl flex items-center justify-between text-left">
                          <div>
                            <span className="text-[10px] uppercase font-bold text-slate-400 block">Número Celular Deuna</span>
                            <span className="text-sm font-extrabold text-teal-300 tracking-wider">
                              {(restaurant as any).deunaPhone || restaurant.whatsappNumber}
                            </span>
                          </div>
                          <button
                            type="button"
                            onClick={() => {
                              const num = (restaurant as any).deunaPhone || restaurant.whatsappNumber;
                              navigator.clipboard.writeText(num);
                              setCopiedPhoneField("deuna");
                              setTimeout(() => setCopiedPhoneField(null), 2500);
                            }}
                            className="px-3 py-1.5 rounded-xl bg-teal-500/20 hover:bg-teal-500/30 border border-teal-500/30 text-teal-300 text-xs font-bold flex items-center gap-1.5 transition active:scale-95 cursor-pointer"
                          >
                            {copiedPhoneField === "deuna" ? <Check className="w-3.5 h-3.5" /> : <Copy className="w-3.5 h-3.5" />}
                            <span>{copiedPhoneField === "deuna" ? "¡Copiado!" : "Copiar"}</span>
                          </button>
                        </div>
                      )}
                      
                      {/* Código QR Deuna */}
                      {restaurant.paymentQrUrl && (
                        <div className="space-y-2 pt-1">
                          <p className="text-xs text-slate-400 leading-relaxed">
                            Escanea este código con tu app de <strong>Deuna</strong> o banca móvil:
                          </p>
                          <div className="bg-white p-3 rounded-2xl max-w-[190px] mx-auto border border-slate-800 shadow-xl">
                            <img 
                              src={restaurant.paymentQrUrl} 
                              alt="Deuna QR de Cobro" 
                              className="w-full h-auto aspect-square object-contain"
                            />
                          </div>
                        </div>
                      )}

                      {/* Datos bancarios si están configurados */}
                      {(restaurant.bankName || restaurant.bankAccountNumber) && (
                        <div className="border-t border-slate-850/80 pt-3 mt-3 text-left space-y-2 text-xs">
                          <p className="font-extrabold text-slate-300 border-b border-slate-900 pb-1 mb-2 text-center uppercase tracking-wider text-[10px]">
                            Datos para Transferencia Bancaria
                          </p>
                          <div className="grid grid-cols-2 gap-x-2 gap-y-1.5 text-[11px] text-slate-350">
                            {restaurant.bankName && (
                              <>
                                <span className="font-bold text-slate-400">Banco:</span>
                                <span className="text-right font-medium text-white">{restaurant.bankName}</span>
                              </>
                            )}
                            {restaurant.bankAccountType && (
                              <>
                                <span className="font-bold text-slate-400">Tipo:</span>
                                <span className="text-right font-medium text-white">{restaurant.bankAccountType}</span>
                              </>
                            )}
                            {restaurant.bankAccountNumber && (
                              <>
                                <span className="font-bold text-slate-400">Nro. Cuenta:</span>
                                <span className="text-right font-bold text-teal-400 select-all">{restaurant.bankAccountNumber}</span>
                              </>
                            )}
                            {restaurant.bankAccountName && (
                              <>
                                <span className="font-bold text-slate-400">Beneficiario:</span>
                                <span className="text-right font-medium text-white line-clamp-1">{restaurant.bankAccountName}</span>
                              </>
                            )}
                            {restaurant.bankAccountDocument && (
                              <>
                                <span className="font-bold text-slate-400">CI / RUC:</span>
                                <span className="text-right font-medium text-white select-all">{restaurant.bankAccountDocument}</span>
                              </>
                            )}
                            {restaurant.bankAccountEmail && (
                              <>
                                <span className="font-bold text-slate-400">Correo:</span>
                                <span className="text-right font-medium text-white select-all line-clamp-1">{restaurant.bankAccountEmail}</span>
                              </>
                            )}
                          </div>
                        </div>
                      )}

                      {!restaurant.paymentQrUrl && !(restaurant as any).deunaPhone && !restaurant.bankAccountNumber && (
                        <div className="py-4 text-slate-400 text-xs italic leading-relaxed">
                          Puedes coordinar los detalles de pago por Deuna o transferencia al enviar tu orden por WhatsApp.
                        </div>
                      )}

                      <p className="text-[10px] text-slate-500 italic mt-2 leading-relaxed">
                        Transfiere el valor exacto de <strong className="text-teal-400">${currentTotal.toFixed(2)}</strong> y adjunta el comprobante en WhatsApp.
                      </p>
                    </div>
                  )}

                  {/* Detalle Payphone */}
                  {paymentMethod === "payphone" && (
                    <div className="bg-slate-950/80 border border-slate-850 p-4 rounded-2xl text-center space-y-3">
                      <span className="text-[10px] uppercase tracking-wider font-extrabold text-orange-400 bg-orange-500/10 border border-orange-500/20 px-2.5 py-1 rounded-full">
                        Pago con Payphone (Tarjetas y App)
                      </span>

                      {/* Botón directo para Link de Cobro Payphone */}
                      {(restaurant as any).payphoneUrl && (
                        <div className="pt-1">
                          <a
                            href={(restaurant as any).payphoneUrl}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="w-full py-3 px-4 rounded-2xl bg-gradient-to-r from-orange-500 to-amber-500 hover:from-orange-600 hover:to-amber-600 text-white font-extrabold text-xs shadow-lg shadow-orange-500/25 flex items-center justify-center gap-2 transition active:scale-95"
                          >
                            <CreditCard className="w-4 h-4" />
                            <span>Abrir Link Payphone (${currentTotal.toFixed(2)})</span>
                            <ExternalLink className="w-3.5 h-3.5" />
                          </a>
                          <p className="text-[10px] text-slate-400 mt-1.5">
                            Se abrirá el enlace de cobro de Payphone en una pestaña nueva para pagar con tarjeta o saldo.
                          </p>
                        </div>
                      )}

                      {/* Teléfono Payphone con botón Copiar */}
                      {(restaurant as any).payphonePhone && (
                        <div className="bg-slate-900/90 border border-slate-800 p-3 rounded-2xl flex items-center justify-between text-left">
                          <div>
                            <span className="text-[10px] uppercase font-bold text-slate-400 block">Número Celular Payphone</span>
                            <span className="text-sm font-extrabold text-orange-300 tracking-wider">
                              {(restaurant as any).payphonePhone}
                            </span>
                          </div>
                          <button
                            type="button"
                            onClick={() => {
                              const num = (restaurant as any).payphonePhone;
                              navigator.clipboard.writeText(num);
                              setCopiedPhoneField("payphone");
                              setTimeout(() => setCopiedPhoneField(null), 2500);
                            }}
                            className="px-3 py-1.5 rounded-xl bg-orange-500/20 hover:bg-orange-500/30 border border-orange-500/30 text-orange-300 text-xs font-bold flex items-center gap-1.5 transition active:scale-95 cursor-pointer"
                          >
                            {copiedPhoneField === "payphone" ? <Check className="w-3.5 h-3.5" /> : <Copy className="w-3.5 h-3.5" />}
                            <span>{copiedPhoneField === "payphone" ? "¡Copiado!" : "Copiar"}</span>
                          </button>
                        </div>
                      )}

                      {/* QR de Payphone si existe */}
                      {(restaurant as any).payphoneQrUrl && (
                        <div className="space-y-2 pt-1">
                          <p className="text-xs text-slate-400 leading-relaxed">
                            O escanea el código QR de cobro de <strong>Payphone</strong>:
                          </p>
                          <div className="bg-white p-3 rounded-2xl max-w-[190px] mx-auto border border-slate-800 shadow-xl">
                            <img 
                              src={(restaurant as any).payphoneQrUrl} 
                              alt="Payphone QR de Cobro" 
                              className="w-full h-auto aspect-square object-contain"
                            />
                          </div>
                        </div>
                      )}

                      {!(restaurant as any).payphoneUrl && !(restaurant as any).payphonePhone && !(restaurant as any).payphoneQrUrl && (
                        <div className="py-4 text-slate-400 text-xs italic leading-relaxed">
                          Puedes coordinar el pago por Payphone o tarjeta directamente con el restaurante al enviar tu orden por WhatsApp.
                        </div>
                      )}

                      <p className="text-[10px] text-slate-500 italic mt-2 leading-relaxed">
                        Acepta tarjetas de crédito o débito (Visa/Mastercard) y saldo Payphone. Adjunta el comprobante al enviar tu orden.
                      </p>
                    </div>
                  )}
                </div>
              );
            })()}

            {/* Delivery / Table Modality Selector inside Checkout */}
            {(() => {
              const tablesList = restaurant.tablesConfig 
                ? restaurant.tablesConfig.split(",").map(t => t.trim()).filter(Boolean)
                : ["1", "2", "3", "4", "5", "6", "7", "8", "9", "10"];
              const isTableSelected = isTableOrderingEnabled && selectedTable !== "" && selectedTable !== "Domicilio" && selectedTable !== "Llevar";

              const hasPickup = (restaurant as any).enablePickup !== false;
              const hasDelivery = (restaurant as any).enableDelivery !== false && (restaurant as any).deliveryEnabled !== false;
              const hasTable = isTableOrderingEnabled;

              const activeModalitiesCount = [hasPickup, hasDelivery, hasTable].filter(Boolean).length;
              const gridColsClass = activeModalitiesCount === 1 
                ? "grid-cols-1" 
                : activeModalitiesCount === 2 
                  ? "grid-cols-2" 
                  : "grid-cols-3";

              return (
                <div className="space-y-3" style={{ fontFamily: 'var(--font-outfit)' }}>
                  <label className="text-xs font-extrabold text-slate-400 uppercase tracking-wider block">MODALIDAD DEL PEDIDO</label>
                  <div className={`grid ${gridColsClass} gap-2`}>
                    {hasPickup && (
                      <button
                        type="button"
                        onClick={() => setSelectedTable("Llevar")}
                        className={`py-2.5 px-2 rounded-xl text-[11px] font-black border flex flex-col sm:flex-row items-center justify-center gap-1 text-center transition duration-200 ${
                          selectedTable === "Llevar" || selectedTable === ""
                            ? "text-white border-transparent shadow-lg"
                            : "text-slate-400 bg-slate-950/60 border-slate-800 hover:text-white"
                        }`}
                        style={{ backgroundColor: (selectedTable === "Llevar" || selectedTable === "") ? restaurant.themeColor : undefined }}
                      >
                        <span>🛍️</span>
                        <span className="truncate">{isTableOrderingEnabled ? "Para Llevar" : "Retiro / Llevar"}</span>
                      </button>
                    )}

                    {hasDelivery && (
                      <button
                        type="button"
                        onClick={() => setSelectedTable("Domicilio")}
                        className={`py-2.5 px-2 rounded-xl text-[11px] font-black border flex flex-col sm:flex-row items-center justify-center gap-1 text-center transition duration-200 ${
                          selectedTable === "Domicilio"
                            ? "text-white border-transparent shadow-lg"
                            : "text-slate-400 bg-slate-950/60 border-slate-800 hover:text-white"
                        }`}
                        style={{ backgroundColor: selectedTable === "Domicilio" ? restaurant.themeColor : undefined }}
                      >
                        <span>🛵</span>
                        <span className="truncate">Domicilio</span>
                      </button>
                    )}

                    {hasTable && (
                      <button
                        type="button"
                        onClick={() => {
                          if (!isTableSelected) {
                            setSelectedTable(tablesList[0] || "1");
                          }
                        }}
                        className={`py-2.5 px-2 rounded-xl text-[11px] font-black border flex flex-col sm:flex-row items-center justify-center gap-1 text-center transition duration-200 ${
                          isTableSelected
                            ? "text-white border-transparent shadow-lg"
                            : "text-slate-400 bg-slate-950/60 border-slate-800 hover:text-white"
                        }`}
                        style={{ backgroundColor: isTableSelected ? restaurant.themeColor : undefined }}
                      >
                        <span>🍽️</span>
                        <span className="truncate">{isTableSelected ? `Mesa #${selectedTable}` : "En Mesa"}</span>
                      </button>
                    )}
                  </div>

                  {/* If Table option is selected, show table numbers grid */}
                  {isTableSelected && (
                    <div className="space-y-1.5 pt-1">
                      <span className="text-[11px] font-extrabold text-amber-400 uppercase tracking-wider block">
                        Selecciona tu Número de Mesa:
                      </span>
                      <div className="grid grid-cols-5 gap-2 max-h-36 overflow-y-auto pr-1">
                        {tablesList.map((num) => (
                          <button
                            key={num}
                            type="button"
                            onClick={() => setSelectedTable(num)}
                            className={`py-2 rounded-xl text-xs font-black border transition duration-200 ${
                              selectedTable === num
                                ? "text-white border-transparent shadow-lg scale-105"
                                : "text-slate-300 bg-slate-950/60 border-slate-800 hover:text-white"
                            }`}
                            style={{ backgroundColor: selectedTable === num ? restaurant.themeColor : undefined }}
                          >
                            #{num}
                          </button>
                        ))}
                      </div>
                    </div>
                  )}

                  {/* Multi-diner notice for tables */}
                  {isTableSelected && (
                    <div className="bg-amber-500/10 border border-amber-500/30 rounded-2xl p-3 flex items-start gap-2.5 text-xs text-amber-200">
                      <span className="text-base shrink-0">👥</span>
                      <div className="space-y-0.5">
                        <strong className="text-white block font-bold">¿Varios comensales en la Mesa #{selectedTable}?</strong>
                        <p className="text-[11px] text-amber-300/90 leading-tight">
                          Cada comensal puede escanear el QR y pedir por su cuenta. Ingresa tu nombre para identificar tus platos y tu cuenta individual.
                        </p>
                      </div>
                    </div>
                  )}

                  {/* Customer Name and Phone inputs for Table and Takeout */}
                  {selectedTable !== "Domicilio" && (
                    <div className="space-y-3 pt-1">
                      <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                        <div className="space-y-1.5">
                          <span className="text-xs font-extrabold text-slate-300 uppercase tracking-wider flex items-center justify-between">
                            <span>{isTableSelected ? "Tu Nombre de Comensal *" : "Nombre o Alias (Para Retirar) *"}</span>
                            <span className="text-[10px] text-amber-400 font-bold lowercase tracking-normal bg-amber-500/10 px-1.5 py-0.5 rounded border border-amber-500/20">
                              Requerido
                            </span>
                          </span>
                          <input
                            type="text"
                            required
                            placeholder={isTableSelected ? "Ej. Carlos / María / Juan" : "Ej. Juan Pérez"}
                            value={customerName}
                            onChange={(e) => {
                              const val = e.target.value;
                              setCustomerName(val);
                              try {
                                const prev = JSON.parse(localStorage.getItem("menuqr_saved_customer") || "{}");
                                localStorage.setItem("menuqr_saved_customer", JSON.stringify({ ...prev, name: val }));
                              } catch {}
                            }}
                            className="w-full bg-slate-950/60 border border-slate-850 focus:border-amber-500 block px-4 py-2.5 rounded-xl text-white focus:outline-none focus:ring-1 focus:ring-amber-500 text-xs"
                          />
                        </div>
                        <div className="space-y-1.5">
                          <span className="text-xs font-extrabold text-slate-300 uppercase tracking-wider flex items-center justify-between">
                            <span>Tu WhatsApp o Teléfono *</span>
                            <span className="text-[10px] text-emerald-400 font-bold lowercase tracking-normal bg-emerald-500/10 px-1.5 py-0.5 rounded border border-emerald-500/20">
                              Requerido
                            </span>
                          </span>
                          <input
                            type="tel"
                            required
                            placeholder="Ej. 0991234567"
                            value={customerPhone}
                            onChange={(e) => {
                              const val = e.target.value;
                              setCustomerPhone(val);
                              try {
                                const prev = JSON.parse(localStorage.getItem("menuqr_saved_customer") || "{}");
                                localStorage.setItem("menuqr_saved_customer", JSON.stringify({ ...prev, phone: val }));
                              } catch {}
                            }}
                            className="w-full bg-slate-950/60 border border-slate-850 focus:border-emerald-500 block px-4 py-2.5 rounded-xl text-white focus:outline-none focus:ring-1 focus:ring-emerald-500 text-xs"
                          />
                        </div>
                      </div>

                      {/* Loyalty & Tracking incentive banner */}
                      <div className="bg-emerald-500/10 border border-emerald-500/20 rounded-xl p-2.5 flex items-center gap-2.5 text-xs text-emerald-300">
                        <span className="text-sm shrink-0">🎁</span>
                        <p className="text-[11px] text-emerald-200/90 leading-tight">
                          Tu WhatsApp permite enviarte el <strong>rastreo en vivo</strong> de cocina y registrar tus <strong>puntos de cliente</strong> en el restaurante.
                        </p>
                      </div>
                    </div>
                  )}
                </div>
              );
            })()}

            {selectedTable === "Domicilio" && (
              <div className="space-y-3" style={{ fontFamily: 'var(--font-outfit)' }}>
                {/* KM Distance Selector */}
                <div className="space-y-1.5 bg-slate-950/60 p-3 rounded-2xl border border-slate-800">
                  <span className="text-xs font-extrabold text-amber-400 uppercase tracking-wider flex items-center gap-1.5">
                    <Truck className="h-4 w-4 text-amber-400" />
                    Selecciona la Distancia de Envío (por KM):
                  </span>
                  <div className="grid grid-cols-2 gap-2 pt-1">
                    {kmRatesList.map((rate) => {
                      const isSelected = selectedKmRate?.id === rate.id;
                      const minRequired = rate.minOrder || 0;

                      return (
                        <button
                          key={rate.id}
                          type="button"
                          onClick={() => setSelectedKmRate(rate)}
                          className={`py-2 px-2 rounded-xl text-xs font-black border flex flex-col items-center justify-center gap-0.5 text-center transition duration-200 ${
                            isSelected
                              ? "text-white border-transparent shadow-lg"
                              : "text-slate-300 bg-slate-900 border-slate-800 hover:text-white"
                          }`}
                          style={{ backgroundColor: isSelected ? restaurant.themeColor : undefined }}
                        >
                          <span>{rate.label}</span>
                          <span className="text-[11px] font-bold text-amber-300">${rate.price.toFixed(2)}</span>
                          {minRequired > 0 && (
                            <span className={`text-[9.5px] font-medium ${isSelected ? "text-white/90" : "text-amber-400/90"}`}>
                              Mín: ${minRequired.toFixed(2)}
                            </span>
                          )}
                        </button>
                      );
                    })}
                  </div>
                  {selectedKmRate?.minOrder && cartTotal < selectedKmRate.minOrder ? (
                    <div className="mt-2 bg-red-500/10 border border-red-500/30 p-2.5 rounded-xl text-xs text-red-300 font-medium flex items-center gap-2">
                      <span className="shrink-0 text-base">⚠️</span>
                      <span>
                        Consumo mínimo requerido para <strong>{selectedKmRate.label}</strong>: <strong>${selectedKmRate.minOrder.toFixed(2)}</strong>. Te faltan <strong>${(selectedKmRate.minOrder - cartTotal).toFixed(2)}</strong> en consumo.
                      </span>
                    </div>
                  ) : null}
                </div>

                <div className="space-y-3">
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                    <div className="space-y-1.5">
                      <span className="text-xs font-extrabold text-slate-300 uppercase tracking-wider flex items-center justify-between">
                        <span>Tu Nombre o Alias *</span>
                        <span className="text-[10px] text-amber-400 font-bold lowercase tracking-normal bg-amber-500/10 px-1.5 py-0.5 rounded border border-amber-500/20">
                          Requerido
                        </span>
                      </span>
                      <input
                        type="text"
                        required
                        placeholder="Ej. Juan Pérez"
                        value={customerName}
                        onChange={(e) => {
                          const val = e.target.value;
                          setCustomerName(val);
                          try {
                            const prev = JSON.parse(localStorage.getItem("menuqr_saved_customer") || "{}");
                            localStorage.setItem("menuqr_saved_customer", JSON.stringify({ ...prev, name: val }));
                          } catch {}
                        }}
                        className="w-full bg-slate-950/60 border border-slate-850 focus:border-red-500 block px-4 py-2.5 rounded-xl text-white focus:outline-none focus:ring-1 focus:ring-red-500 text-xs"
                      />
                    </div>
                    <div className="space-y-1.5">
                      <span className="text-xs font-extrabold text-slate-300 uppercase tracking-wider flex items-center justify-between">
                        <span>Tu Teléfono o WhatsApp *</span>
                        <span className="text-[10px] text-emerald-400 font-bold lowercase tracking-normal bg-emerald-500/10 px-1.5 py-0.5 rounded border border-emerald-500/20">
                          Requerido
                        </span>
                      </span>
                      <input
                        type="tel"
                        required
                        placeholder="Ej. 0991234567"
                        value={customerPhone}
                        onChange={(e) => {
                          const val = e.target.value;
                          setCustomerPhone(val);
                          try {
                            const prev = JSON.parse(localStorage.getItem("menuqr_saved_customer") || "{}");
                            localStorage.setItem("menuqr_saved_customer", JSON.stringify({ ...prev, phone: val }));
                          } catch {}
                        }}
                        className="w-full bg-slate-950/60 border border-slate-850 focus:border-red-500 block px-4 py-2.5 rounded-xl text-white focus:outline-none focus:ring-1 focus:ring-red-500 text-xs"
                      />
                    </div>
                  </div>

                  {/* Loyalty & Delivery value banner */}
                  <div className="bg-emerald-500/10 border border-emerald-500/20 rounded-xl p-2.5 flex items-center gap-2.5 text-xs text-emerald-300">
                    <span className="text-sm shrink-0">🛵</span>
                    <p className="text-[11px] text-emerald-200/90 leading-tight">
                      El repartidor te contactará a este WhatsApp y acumularás <strong>puntos de cliente</strong> en cada pedido.
                    </p>
                  </div>
                </div>
                <div className="space-y-1.5">
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-xs font-extrabold text-slate-500 uppercase tracking-wider block">Dirección de Envío</span>
                    <button
                      type="button"
                      onClick={handleGetLocation}
                      disabled={isGettingLocation}
                      className="inline-flex items-center gap-1.5 text-[11px] font-extrabold text-amber-400 hover:text-amber-300 bg-amber-500/10 hover:bg-amber-500/20 px-3 py-1 rounded-xl border border-amber-500/30 transition-all active:scale-95 disabled:opacity-50"
                    >
                      {isGettingLocation ? (
                        <>
                          <Loader2 className="h-3.5 w-3.5 animate-spin text-amber-400" />
                          <span>Obteniendo GPS...</span>
                        </>
                      ) : (
                        <>
                          <MapPin className="h-3.5 w-3.5 text-amber-400" />
                          <span>📍 Enviar mi ubicación actual (GPS)</span>
                        </>
                      )}
                    </button>
                  </div>
                  <textarea
                    required
                    placeholder="Escribe tu dirección exacta o presiona 'Enviar mi ubicación actual'..."
                    value={deliveryAddress}
                    onChange={(e) => setDeliveryAddress(e.target.value)}
                    className="w-full bg-slate-950/60 border border-slate-850 focus:border-red-500 block px-4 py-3 rounded-xl text-white focus:outline-none focus:ring-1 focus:ring-red-500 text-xs"
                    rows={3}
                  />
                </div>
                <div className="space-y-1.5">
                  <span className="text-xs font-extrabold text-slate-500 uppercase tracking-wider block">Referencia / Lugar (Opcional)</span>
                  <input
                    type="text"
                    placeholder="Ej. Hostal, tienda, casa color verde, lugar cercano..."
                    value={deliveryReference}
                    onChange={(e) => setDeliveryReference(e.target.value)}
                    className="w-full bg-slate-950/60 border border-slate-850 focus:border-red-500 block px-4 py-2.5 rounded-xl text-white focus:outline-none focus:ring-1 focus:ring-red-500 text-xs"
                  />
                </div>
              </div>
            )}

            {/* Sección Cupón de Descuento */}
            <div className="space-y-1.5" style={{ fontFamily: 'var(--font-outfit)' }}>
              <span className="text-xs font-extrabold text-slate-500 uppercase tracking-wider block">¿Tienes un Cupón de Descuento?</span>
              {appliedCoupon ? (
                <div className="flex items-center justify-between bg-emerald-500/10 border border-emerald-500/30 p-3 rounded-xl text-xs text-emerald-300">
                  <div className="flex items-center gap-2 font-bold">
                    <Tag className="h-4 w-4 text-emerald-400" />
                    <span>
                      {appliedCoupon.discountAmount > 0 ? (
                        <>Cupón <strong>{appliedCoupon.code}</strong> aplicado (-${appliedCoupon.discountAmount.toFixed(2)})</>
                      ) : (
                        <>🎁 Premio <strong>{appliedCoupon.label || "Ruleta"}</strong> aplicado (Cupón {appliedCoupon.code})</>
                      )}
                    </span>
                  </div>
                  <button
                    type="button"
                    onClick={() => {
                      setAppliedCoupon(null);
                      setInputCouponCode("");
                      setCouponError("");
                    }}
                    className="text-red-400 hover:text-red-300 font-bold px-2.5 py-1 rounded-lg bg-slate-950/80 border border-red-500/20 active:scale-95 transition"
                  >
                    Quitar
                  </button>
                </div>
              ) : (
                <div className="space-y-2.5">
                  <div className="flex gap-2">
                    <input
                      type="text"
                      placeholder="Ej. BIENVENIDA10 o Cupón Ruleta"
                      value={inputCouponCode}
                      onChange={(e) => {
                        setInputCouponCode(e.target.value.toUpperCase());
                        setCouponError("");
                      }}
                      className="flex-1 bg-slate-950/60 border border-slate-850 focus:border-red-500 block px-4 py-2.5 rounded-xl text-white font-mono font-bold uppercase focus:outline-none text-xs"
                    />
                    <button
                      type="button"
                      disabled={validatingCoupon || !inputCouponCode.trim()}
                      onClick={async () => {
                        if (!inputCouponCode.trim()) return;
                        setValidatingCoupon(true);
                        setCouponError("");
                        const res = await validateCouponAction(restaurant.id, inputCouponCode, cartTotal);
                        setValidatingCoupon(false);
                        if (res.error) {
                          setCouponError(res.error);
                        } else if (res.coupon) {
                          setAppliedCoupon(res.coupon);
                        }
                      }}
                      className="px-4 py-2.5 bg-slate-800 hover:bg-slate-750 text-amber-400 font-extrabold text-xs rounded-xl border border-white/5 transition active:scale-95 disabled:opacity-50 cursor-pointer"
                    >
                      {validatingCoupon ? "Validando..." : "Aplicar"}
                    </button>
                  </div>

                  {/* Banner Ruleta en Carrito */}
                  {isRuletaActiva && (
                    <div className="p-3 rounded-2xl bg-gradient-to-r from-amber-500/10 via-red-500/10 to-purple-500/10 border border-amber-500/30 flex items-center justify-between gap-3 shadow-inner">
                      <div className="flex items-center gap-2.5">
                        <div className="w-8 h-8 rounded-xl bg-amber-500/20 text-amber-400 grid place-items-center text-base shrink-0">
                          🎁
                        </div>
                        <div>
                          <p className="text-xs font-black text-white leading-tight">¿No tienes cupón? ¡Gira la Ruleta!</p>
                          <p className="text-[10px] text-amber-300 font-medium leading-tight mt-0.5">Gana descuentos o postre para este pedido</p>
                        </div>
                      </div>
                      <button
                        type="button"
                        onClick={() => {
                          setRuletaContext({ isPostCheckout: false });
                          setIsRuletaOpen(true);
                        }}
                        className="px-3.5 py-1.5 rounded-xl bg-gradient-to-r from-red-600 to-amber-600 hover:from-red-500 hover:to-amber-500 text-white font-black text-[11px] uppercase tracking-wider shadow-md hover:scale-105 active:scale-95 transition cursor-pointer shrink-0"
                      >
                        Girar
                      </button>
                    </div>
                  )}
                </div>
              )}
              {couponError && (
                <p className="text-[11px] text-red-400 font-semibold mt-1">⚠️ {couponError}</p>
              )}
            </div>

            {/* Propina Selector */}
            <div className="space-y-2" style={{ fontFamily: 'var(--font-outfit)' }}>
              <span className="text-xs font-extrabold text-slate-500 uppercase tracking-wider block">Añadir Propina para el Personal</span>
              <div className="grid grid-cols-4 gap-2">
                {[0, 5, 10, 15].map((pct) => (
                  <button
                    key={pct}
                    type="button"
                    onClick={() => setTipPercentage(pct)}
                    className={`py-2 rounded-xl text-xs font-black border transition duration-200 ${
                      tipPercentage === pct
                        ? "text-white border-transparent"
                        : "text-slate-400 bg-slate-950/40 border-slate-800 hover:text-white"
                    }`}
                    style={{ backgroundColor: tipPercentage === pct ? restaurant.themeColor : undefined }}
                  >
                    {pct === 0 ? "Ninguna" : `${pct}%`}
                  </button>
                ))}
              </div>
            </div>

            {/* Invoice Breakdown */}
            {(() => {
              const isTableOrder = isTableOrderingEnabled && effectiveModality === "mesa";
              const isDelivery = effectiveModality === "domicilio";
              
              const ivaPercent = restaurant.ivaPercent ?? 15;
              const servicePercent = restaurant.servicePercent ?? 10;
              const ivaIncluded = restaurant.ivaOnTable ?? false;
              const serviceIncluded = restaurant.serviceOnTable ?? false;

              const roundMoney = (val: number) => Math.round((val + Number.EPSILON) * 100) / 100;

              const subtotalRaw = cartTotal;
              const couponDiscountRaw = appliedCoupon ? appliedCoupon.discountAmount : 0;
              const subtotalAfterCouponRaw = Math.max(0, subtotalRaw - couponDiscountRaw);

              const targetDate = reservationDate || new Date().toISOString().split("T")[0];
              const activeRate = (restaurant.seasonRates || []).find(
                (r) => r.isActive && targetDate >= r.startDate && targetDate <= r.endDate
              );

              const seasonBonusRaw = activeRate 
                ? (subtotalAfterCouponRaw * (activeRate.percentageBonus / 100)) + activeRate.fixedBonus 
                : 0;
              const tipRaw = roundMoney(subtotalAfterCouponRaw * (tipPercentage / 100));
              const deliveryRaw = isDelivery ? (selectedKmRate ? selectedKmRate.price : restaurant.deliveryCost) : 0;

              const v4Summary = calculateV4OrderTotals({
                itemsSubtotal: subtotalRaw,
                isTable: isTableOrder,
                snapshot: buildPricingSnapshot(
                  {
                    ivaPercent,
                    servicePercent,
                    ivaOnTable: ivaIncluded,
                    serviceOnTable: serviceIncluded,
                  },
                  isTableOrder
                ),
                hasActiveItems: cart.length > 0,
                discountAmount: couponDiscountRaw,
                seasonRateAmount: seasonBonusRaw,
                deliveryCost: deliveryRaw,
                tip: tipRaw,
              });

              const subtotal = v4Summary.subtotal;
              const couponDiscount = v4Summary.discountAmount;
              const seasonBonusAmount = v4Summary.seasonRateAmount;
              const iva = v4Summary.iva;
              const serviceCharge = v4Summary.serviceCharge;
              const tip = v4Summary.tip;
              const deliveryCost = v4Summary.deliveryCost;
              const total = v4Summary.total;

              return (
                <div className="bg-slate-950/60 border border-slate-850 p-4 rounded-2xl space-y-2.5 text-xs" style={{ fontFamily: 'var(--font-outfit)' }}>
                  <div className="flex justify-between text-slate-400">
                    <span>Subtotal Base:</span>
                    <span className="font-bold text-slate-350">${subtotal.toFixed(2)}</span>
                  </div>

                  {appliedCoupon && (
                    <div className="bg-emerald-500/10 border border-emerald-500/30 p-2.5 rounded-xl flex items-center justify-between text-emerald-400 font-bold text-[11px]">
                      <span>
                        {appliedCoupon.discountAmount > 0
                          ? `🎟️ Descuento Cupón (${appliedCoupon.code}):`
                          : `🎁 Beneficio Ruleta (${appliedCoupon.code}):`}
                      </span>
                      <span>
                        {appliedCoupon.discountAmount > 0
                          ? `-$${couponDiscount.toFixed(2)}`
                          : (appliedCoupon.label || "Incluido Gratis")}
                      </span>
                    </div>
                  )}

                  {activeRate && (
                    <div className="bg-amber-500/10 border border-amber-500/30 p-2.5 rounded-xl flex items-center justify-between text-amber-400 font-bold text-[11px]">
                      <span>⚡ {activeRate.isHoliday ? "Festivo Especial" : "Temporada Alta"}: {activeRate.name}</span>
                      <span>{seasonBonusAmount > 0 ? `+$${seasonBonusAmount.toFixed(2)}` : `-$${Math.abs(seasonBonusAmount).toFixed(2)}`}</span>
                    </div>
                  )}

                  {ivaPercent > 0 && (
                    <div className="flex justify-between text-slate-400">
                      <span>IVA ({ivaPercent}%):</span>
                      <span className="font-bold text-slate-350">
                        {ivaIncluded ? "Incluido en el precio" : `$${iva.toFixed(2)}`}
                      </span>
                    </div>
                  )}

                  {isTableOrder && servicePercent > 0 && (
                    <div className="flex justify-between text-slate-400">
                      <span>Servicio ({servicePercent}%):</span>
                      <span className="font-bold text-slate-350">
                        {serviceIncluded ? "Incluido en el precio" : `$${serviceCharge.toFixed(2)}`}
                      </span>
                    </div>
                  )}

                  {isDelivery && deliveryCost > 0 && (
                    <div className="flex justify-between text-slate-400">
                      <span>Costo de Envío ({selectedKmRate?.label || "Domicilio"}):</span>
                      <span className="font-bold text-slate-350">${deliveryCost.toFixed(2)}</span>
                    </div>
                  )}
                  <div className="flex justify-between text-slate-400">
                    <span>Propina ({tipPercentage}%):</span>
                    <span className="font-bold text-slate-350">${tip.toFixed(2)}</span>
                  </div>
                  <div className="border-t border-slate-800 pt-2.5 flex justify-between text-sm font-black text-white">
                    <span>Total a Pagar:</span>
                    <span style={{ color: restaurant.themeColor }}>
                      ${total.toFixed(2)}
                    </span>
                  </div>
                </div>
              );
            })()}

            {pendingAttemptRef.current && !checkoutBlockedMessage && (
              <div className="p-3 bg-amber-500/10 border border-amber-500/30 rounded-xl text-amber-500 text-xs mb-3 flex items-center gap-2">
                <span>
                  {isPrepagoCorrectionMode
                    ? "💳 Se conserva tu mismo pedido e identificador original. Corrige únicamente el método de pago (Deuna o Payphone) y reintenta sin duplicar compras."
                    : "⏳ Hay una compra previa en verificación. Al confirmar, se comprobará el pedido anterior con sus datos originales para evitar cobros duplicados."}
                </span>
              </div>
            )}
            {checkoutBlockedMessage && (
              <div className="p-3 bg-red-500/10 border border-red-500/30 rounded-xl text-red-500 text-xs mb-3 flex items-center gap-2">
                <span>{checkoutBlockedMessage}</span>
              </div>
            )}
            {checkoutRejectionMessage && !checkoutBlockedMessage && (
              <div
                ref={checkoutRejectionRef}
                data-testid="checkout-rejection-notice"
                role="alert"
                className="p-3 bg-rose-500/10 border border-rose-500/30 rounded-xl text-rose-300 text-xs mb-3 flex items-center gap-2"
              >
                <span>⛔ {checkoutRejectionMessage}</span>
              </div>
            )}
            {checkoutRecoveryNotice && !checkoutBlockedMessage && !checkoutRejectionMessage && (
              <div data-testid="checkout-recovery-notice" className="p-3 bg-amber-500/15 border border-amber-500/40 rounded-xl text-amber-200 text-xs mb-3 flex items-center gap-2">
                <span>⚠️ {checkoutRecoveryNotice}</span>
              </div>
            )}

            {/* Confirm button */}
            <button
              onClick={() => handleSendOrder(paymentMethod)}
              disabled={isSubmittingOrder || isCheckingPreviousOrder || isRestoringAttempt || Boolean(checkoutBlockedMessage) || isPrepagoBlockedNoMethods}
              className={`w-full flex items-center justify-center gap-2 py-4 rounded-xl text-xs font-black uppercase text-white shadow-lg transition-transform active:scale-95 duration-200 ${
                isSubmittingOrder || isCheckingPreviousOrder || isRestoringAttempt || Boolean(checkoutBlockedMessage) || isPrepagoBlockedNoMethods
                  ? "opacity-75 cursor-not-allowed"
                  : ""
              }`}
              style={{ backgroundColor: restaurant.themeColor }}
            >
              <Send className="h-4 w-4" />
              {isRestoringAttempt
                ? "⏳ Restaurando sesión..."
                : checkoutBlockedMessage
                ? "⚠️ Verificación requerida"
                : isCheckingPreviousOrder
                ? "⏳ Comprobando pedido anterior..."
                : isSubmittingOrder
                ? "Enviando pedido..."
                : isPrepagoCorrectionMode && pendingAttemptRef.current
                ? "💳 Reintentar Mismo Pedido con Método Corregido"
                : pendingAttemptRef.current
                ? "🔄 Reintentar Comprobación de Pedido Anterior"
                : openTableSession && Boolean(selectedTable && selectedTable !== "" && selectedTable !== "Llevar" && selectedTable !== "Domicilio")
                ? "➕ Enviar Ronda Extra a Cocina"
                : "Confirmar y Enviar Pedido"}
            </button>
          </div>
        </div>
      )}

      {/* Table / Delivery Selection Modal */}
      {isTableModalOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-950/80 backdrop-blur-sm animate-fade-in" style={{ fontFamily: 'var(--font-outfit)' }}>
          <div className="bg-slate-900 border border-white/5 rounded-[2rem] p-6 max-w-sm w-full space-y-6 shadow-2xl relative">
            <div className="flex items-center justify-between">
              <h3 className="text-lg font-black text-white">
                {isTableOrderingEnabled ? "Selecciona tu Mesa" : "Modalidad de Entrega"}
              </h3>
              <button 
                onClick={() => setIsTableModalOpen(false)}
                className="text-slate-400 hover:text-white transition"
              >
                ✕
              </button>
            </div>
            <p className="text-xs text-slate-400 leading-relaxed">
              {isTableOrderingEnabled
                ? "Elige tu número de mesa para llevar tu pedido directamente a tu lugar. Si vas a pedir para llevar, selecciona \"Llevar\"."
                : "Elige cómo deseas recibir tu pedido: para retirar en el local o con entrega a domicilio."}
            </p>
            
            {isTableOrderingEnabled ? (
              <div className="grid grid-cols-4 gap-2.5 max-h-56 overflow-y-auto pr-1">
                {(() => {
                  const tablesList = restaurant.tablesConfig 
                    ? restaurant.tablesConfig.split(",").map(t => t.trim()).filter(Boolean)
                    : ["1", "2", "3", "4", "5", "6", "7", "8", "9", "10"];
                  
                  return tablesList.map((num) => (
                    <button
                      key={num}
                      onClick={() => {
                        setSelectedTable(num);
                        setIsTableModalOpen(false);
                      }}
                      className={`py-3 rounded-xl text-sm font-black border transition duration-200 ${
                        selectedTable === num 
                          ? "text-white border-transparent" 
                          : "text-slate-350 bg-slate-950/60 border-white/5 hover:text-white"
                      }`}
                      style={{ backgroundColor: selectedTable === num ? restaurant.themeColor : undefined }}
                    >
                      {num}
                    </button>
                  ));
                })()}
                <button
                  onClick={() => {
                    setSelectedTable("Llevar");
                    setIsTableModalOpen(false);
                  }}
                  className={`col-span-4 py-3 rounded-xl text-xs font-black tracking-wide uppercase border transition duration-200 ${
                    selectedTable === "Llevar" 
                      ? "text-white border-transparent" 
                      : "text-slate-400 bg-slate-950/60 border-white/5 hover:text-white"
                  }`}
                  style={{ backgroundColor: selectedTable === "Llevar" ? restaurant.themeColor : undefined }}
                >
                  🛍️ Para Llevar
                </button>
                {restaurant.deliveryEnabled && (
                  <button
                    onClick={() => {
                      setSelectedTable("Domicilio");
                      setIsTableModalOpen(false);
                    }}
                    className={`col-span-4 py-3 rounded-xl text-xs font-black tracking-wide uppercase border transition duration-200 ${
                      selectedTable === "Domicilio" 
                        ? "text-white border-transparent" 
                        : "text-slate-400 bg-slate-950/60 border-white/5 hover:text-white"
                    }`}
                    style={{ backgroundColor: selectedTable === "Domicilio" ? restaurant.themeColor : undefined }}
                  >
                    🛵 Envío a Domicilio{restaurant.deliveryCost > 0 ? ` ($${restaurant.deliveryCost.toFixed(2)})` : ""}
                  </button>
                )}
              </div>
            ) : (
              /* Non-restaurant / Products / Catalog: Clear cards for Pickup and Delivery */
              <div className="space-y-3">
                <button
                  type="button"
                  onClick={() => {
                    setSelectedTable("Llevar");
                    setIsTableModalOpen(false);
                  }}
                  className={`w-full p-4 rounded-2xl text-left border transition-all duration-200 flex items-center justify-between group cursor-pointer ${
                    selectedTable === "Llevar" || selectedTable === ""
                      ? "text-white border-transparent shadow-lg"
                      : "text-slate-300 bg-slate-950/60 border-white/10 hover:border-white/20"
                  }`}
                  style={{ backgroundColor: (selectedTable === "Llevar" || selectedTable === "") ? restaurant.themeColor : undefined }}
                >
                  <div className="flex items-center gap-3.5">
                    <div className="h-11 w-11 rounded-xl bg-white/10 flex items-center justify-center shrink-0">
                      <ShoppingBag className="h-5 w-5 text-white" />
                    </div>
                    <div>
                      <p className="font-extrabold text-sm text-white">Retiro en Tienda / Llevar</p>
                      <p className="text-xs text-white/70">Pasa a recoger tu pedido por el local</p>
                    </div>
                  </div>
                  <span className="text-xs font-bold px-2.5 py-1 rounded-full bg-emerald-500/20 text-emerald-300 shrink-0">
                    Gratis
                  </span>
                </button>

                {restaurant.deliveryEnabled !== false && (
                  <button
                    type="button"
                    onClick={() => {
                      setSelectedTable("Domicilio");
                      setIsTableModalOpen(false);
                    }}
                    className={`w-full p-4 rounded-2xl text-left border transition-all duration-200 flex items-center justify-between group cursor-pointer ${
                      selectedTable === "Domicilio"
                        ? "text-white border-transparent shadow-lg"
                        : "text-slate-300 bg-slate-950/60 border-white/10 hover:border-white/20"
                    }`}
                    style={{ backgroundColor: selectedTable === "Domicilio" ? restaurant.themeColor : undefined }}
                  >
                    <div className="flex items-center gap-3.5">
                      <div className="h-11 w-11 rounded-xl bg-white/10 flex items-center justify-center shrink-0">
                        <Truck className="h-5 w-5 text-white" />
                      </div>
                      <div>
                        <p className="font-extrabold text-sm text-white">Envío a Domicilio</p>
                        <p className="text-xs text-white/70">Entrega directa en tu dirección</p>
                      </div>
                    </div>
                    {restaurant.deliveryCost > 0 && (
                      <span className="text-xs font-bold px-2.5 py-1 rounded-full bg-amber-500/20 text-amber-300 shrink-0">
                        ${restaurant.deliveryCost.toFixed(2)}
                      </span>
                    )}
                  </button>
                )}
              </div>
            )}
          </div>
        </div>
      )}

      {/* Direct Logo Upload Modal */}
      {logoModalOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/85 backdrop-blur-sm p-4 animate-fade-in">
          <div className="bg-slate-900 border border-slate-800 rounded-[2rem] p-6 max-w-sm w-full space-y-5 shadow-2xl">
            <div className="text-center space-y-1.5">
              <h3 className="text-lg font-bold text-white">Actualizar Logo</h3>
              <p className="text-xs text-slate-400">Selecciona cómo deseas subir el logo de tu restaurante.</p>
            </div>
            
            <div className="flex flex-col gap-3">
              {/* Gallery Button */}
              <label className="flex items-center justify-center gap-2.5 w-full py-3.5 bg-slate-800 hover:bg-slate-750 text-white rounded-2xl cursor-pointer font-bold text-sm transition-all border border-white/5 active:scale-95">
                <Upload className="h-4.5 w-4.5 text-amber-500" />
                Elegir de Galería
                <input 
                  type="file" 
                  accept="image/*" 
                  className="hidden" 
                  onChange={(e) => {
                    if (e.target.files?.[0]) {
                      handleLogoUpload(e.target.files[0]);
                      setLogoModalOpen(false);
                    }
                  }}
                />
              </label>
              
              {/* Camera Button */}
              <label className="flex items-center justify-center gap-2.5 w-full py-3.5 bg-gradient-to-r from-red-600 to-amber-600 hover:from-red-500 hover:to-amber-500 text-white rounded-2xl cursor-pointer font-bold text-sm transition-all shadow-lg active:scale-95">
                <Camera className="h-4.5 w-4.5" />
                Tomar Foto con Celular
                <input 
                  type="file" 
                  accept="image/*" 
                  capture="environment" 
                  className="hidden" 
                  onChange={(e) => {
                    if (e.target.files?.[0]) {
                      handleLogoUpload(e.target.files[0]);
                      setLogoModalOpen(false);
                    }
                  }}
                />
              </label>
            </div>
            
            <button 
              onClick={() => setLogoModalOpen(false)}
              className="w-full text-center text-xs text-slate-500 hover:text-slate-400 font-bold py-2"
            >
              Cancelar
            </button>
          </div>
        </div>
      )}

      {/* Direct Cover Upload Modal */}
      {coverModalOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/85 backdrop-blur-sm p-4 animate-fade-in">
          <div className="bg-slate-900 border border-slate-800 rounded-[2rem] p-6 max-w-sm w-full space-y-5 shadow-2xl">
            <div className="text-center space-y-1.5">
              <h3 className="text-lg font-bold text-white">Actualizar Fondo de Portada</h3>
              <p className="text-xs text-slate-400">Selecciona cómo deseas subir el fondo de portada.</p>
            </div>
            
            <div className="flex flex-col gap-3">
              {/* Gallery Button */}
              <label className="flex items-center justify-center gap-2.5 w-full py-3.5 bg-slate-800 hover:bg-slate-750 text-white rounded-2xl cursor-pointer font-bold text-sm transition-all border border-white/5 active:scale-95">
                <Upload className="h-4.5 w-4.5 text-amber-500" />
                Elegir de Galería
                <input 
                  type="file" 
                  accept="image/*" 
                  className="hidden" 
                  onChange={(e) => {
                    if (e.target.files?.[0]) {
                      handleCoverUpload(e.target.files[0]);
                      setCoverModalOpen(false);
                    }
                  }}
                />
              </label>
              
              {/* Camera Button */}
              <label className="flex items-center justify-center gap-2.5 w-full py-3.5 bg-gradient-to-r from-red-600 to-amber-600 hover:from-red-500 hover:to-amber-500 text-white rounded-2xl cursor-pointer font-bold text-sm transition-all shadow-lg active:scale-95">
                <Camera className="h-4.5 w-4.5" />
                Tomar Foto con Celular
                <input 
                  type="file" 
                  accept="image/*" 
                  capture="environment" 
                  className="hidden" 
                  onChange={(e) => {
                    if (e.target.files?.[0]) {
                      handleCoverUpload(e.target.files[0]);
                      setCoverModalOpen(false);
                    }
                  }}
                />
              </label>
            </div>
            
            <button 
              onClick={() => setCoverModalOpen(false)}
              className="w-full text-center text-xs text-slate-500 hover:text-slate-400 font-bold py-2"
            >
              Cancelar
            </button>
          </div>
        </div>
      )}

      {/* Opción 3: Floating Open Table Hub Dock (Mesa Abierta Sincronizada) */}
      {openTableSession && (
        <div className="fixed bottom-20 md:bottom-6 left-3 right-3 sm:left-6 sm:right-auto sm:max-w-md z-40 bg-slate-900/95 backdrop-blur-2xl border-2 border-emerald-500/50 rounded-3xl p-3.5 sm:p-4 shadow-2xl shadow-emerald-950/60 animate-in slide-in-from-bottom-5 duration-300">
          {/* Header Row: Mesa, Comensal y Estado */}
          <div className="flex items-center justify-between pb-2 mb-2.5 border-b border-slate-800/80">
            <div className="flex items-center gap-2 min-w-0">
              <span className="w-2.5 h-2.5 rounded-full bg-emerald-400 animate-ping inline-block shrink-0" />
              <div className="flex items-center gap-1.5 flex-wrap truncate">
                <span className="font-black text-sm text-white tracking-tight flex items-center gap-1">
                  🪑 Mesa #{openTableSession.tableName}
                </span>
                {(openTableSession.isVerified ?? isTableVerified) ? (
                  <span 
                    className="px-1.5 py-0.5 rounded-full text-[9px] font-black uppercase bg-emerald-500/20 text-emerald-300 border border-emerald-500/40 flex items-center gap-0.5 shrink-0" 
                    title="Mesa verificada por código QR físico"
                  >
                    <ShieldCheck className="w-2.5 h-2.5 text-emerald-400" />
                    QR Seguro
                  </span>
                ) : (
                  <span 
                    className="px-1.5 py-0.5 rounded-full text-[9px] font-semibold text-slate-400 bg-slate-800/80 border border-slate-700/60 shrink-0"
                    title="Mesa ingresada manualmente (sin escaneo de QR físico)"
                  >
                    Mesa Manual
                  </span>
                )}
                <button
                  type="button"
                  onClick={() => setIsPassQuickModalOpen(true)}
                  className="inline-flex items-center gap-1.5 px-2 py-0.5 rounded-full bg-emerald-500/15 hover:bg-emerald-500/25 border border-emerald-500/30 text-emerald-400 text-xs font-bold transition active:scale-95 group ml-1 shrink-0"
                  title="Ver mi Ubícame Pass"
                >
                  <span className="truncate max-w-[110px] sm:max-w-[170px]">
                    👤 {openTableSession.customerName}
                  </span>
                  <span className="text-[9px] font-black uppercase tracking-wider bg-emerald-500 text-slate-950 px-1.5 py-0.2 rounded-full group-hover:bg-emerald-400 shadow-sm">
                    Pass
                  </span>
                </button>
              </div>
            </div>

            {/* Status Pill */}
            {(() => {
              const statusUI = getTableOrderStatusPresentation(liveTableOrder);
              if (statusUI.kind === "mesero") {
                return (
                  <span data-testid="table-status-pill" className="px-2.5 py-0.5 rounded-full text-[10px] font-black uppercase bg-red-500 text-white animate-pulse flex items-center gap-1 shrink-0 shadow-md">
                    <Bell className="w-3 h-3 text-white animate-spin" />
                    {statusUI.pillLabel}
                  </span>
                );
              }
              if (statusUI.kind === "por_pagar") {
                return (
                  <span data-testid="table-status-pill" className="px-2.5 py-0.5 rounded-full text-[10px] font-black uppercase bg-amber-500/20 text-amber-300 border border-amber-500/40 shrink-0">
                    {statusUI.pillLabel}
                  </span>
                );
              }
              if (statusUI.kind === "listo") {
                return (
                  <span data-testid="table-status-pill" className="px-2.5 py-0.5 rounded-full text-[10px] font-black uppercase bg-emerald-500/20 text-emerald-300 border border-emerald-500/40 shrink-0 flex items-center gap-1">
                    {statusUI.pillLabel}
                  </span>
                );
              }
              if (statusUI.kind === "en_cocina") {
                return (
                  <span data-testid="table-status-pill" className="px-2.5 py-0.5 rounded-full text-[10px] font-black uppercase bg-teal-500/20 text-teal-300 border border-teal-500/40 shrink-0">
                    {statusUI.pillLabel}
                  </span>
                );
              }
              if (statusUI.kind === "pendiente_cocina") {
                return (
                  <span data-testid="table-status-pill" className="px-2.5 py-0.5 rounded-full text-[10px] font-black uppercase bg-sky-500/20 text-sky-300 border border-sky-500/40 shrink-0">
                    {statusUI.pillLabel}
                  </span>
                );
              }
              return (
                <span data-testid="table-status-pill" className="px-2.5 py-0.5 rounded-full text-[10px] font-black uppercase bg-slate-800 text-slate-300 border border-slate-700 shrink-0">
                  {statusUI.pillLabel}
                </span>
              );
            })()}
          </div>

          {/* Consumo Acumulado y Botones de Acción */}
          <div className="flex items-center justify-between gap-2">
            <div>
              <span className="text-[10px] text-slate-400 uppercase tracking-wider block font-bold leading-none">
                Consumo:
              </span>
              <span className="text-xl font-black font-mono text-emerald-400">
                ${liveTableOrder ? Number(liveTableOrder.total).toFixed(2) : "0.00"}
              </span>
            </div>

            <div className="flex items-center gap-1.5">
              {/* Botón Ver Comanda */}
              <button
                type="button"
                onClick={() => setIsTableDetailModalOpen(true)}
                className="px-2.5 py-2 rounded-xl bg-slate-800 hover:bg-slate-750 text-slate-200 text-xs font-bold border border-slate-700 transition active:scale-95 flex items-center gap-1 shadow-sm"
                title="Ver lista de platos consumidos"
              >
                <Utensils className="w-3.5 h-3.5 text-amber-400" />
                <span className="hidden sm:inline">Comanda</span>
              </button>

              {/* Botón Llamar al Mesero */}
              <button
                type="button"
                onClick={handleLlamarMesero}
                disabled={isLlamandoMesero}
                className={`px-3 py-2 rounded-xl text-xs font-black transition active:scale-95 flex items-center gap-1 shadow-md ${
                  llamadaMeseroEnviada
                    ? "bg-emerald-600 text-white"
                    : "bg-red-600 hover:bg-red-500 text-white"
                }`}
                title="Llamar al camarero a la mesa"
              >
                {isLlamandoMesero ? (
                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                ) : llamadaMeseroEnviada ? (
                  <Check className="w-3.5 h-3.5" />
                ) : (
                  <Bell className="w-3.5 h-3.5 animate-bounce" />
                )}
                <span>{llamadaMeseroEnviada ? "¡Llamado!" : "Mesero"}</span>
              </button>

              {/* Botón Pedir la Cuenta */}
              <button
                type="button"
                onClick={() => setIsBillModalOpen(true)}
                className="px-3 py-2 rounded-xl bg-gradient-to-r from-amber-500 to-yellow-500 hover:from-amber-400 hover:to-yellow-400 text-slate-950 font-black text-xs transition active:scale-95 shadow-md flex items-center gap-1"
                title="Pedir la cuenta al mesero"
              >
                <DollarSign className="w-3.5 h-3.5" />
                <span>Pedir Cuenta</span>
              </button>
            </div>
          </div>

          {/* Feedback Toasts */}
          {extraRoundSuccessToast && (
            <div className="mt-2 py-1.5 px-3 rounded-xl bg-emerald-500/20 border border-emerald-500/40 text-emerald-300 text-[11px] font-bold text-center animate-fade-in flex items-center justify-center gap-1.5">
              <Sparkles className="w-3.5 h-3.5 text-emerald-400" />
              <span>¡Ronda extra enviada a Cocina! Tu mesa sigue abierta.</span>
            </div>
          )}

          {llamadaMeseroEnviada && (
            <div className="mt-2 py-1.5 px-3 rounded-xl bg-red-500/20 border border-red-500/40 text-red-200 text-[11px] font-bold text-center animate-fade-in flex items-center justify-center gap-1.5">
              <Bell className="w-3.5 h-3.5 text-red-400 animate-spin" />
              <span>¡Mesero avisado! Enseguida se acerca a tu mesa.</span>
            </div>
          )}
        </div>
      )}

      {/* Modal: Detalle de Comanda de Mesa Abierta */}
      {isTableDetailModalOpen && openTableSession && (
        <div className="fixed inset-0 z-[140] flex items-center justify-center p-4 bg-slate-950/85 backdrop-blur-sm animate-fade-in">
          <div className="bg-slate-900 border border-slate-800 rounded-3xl max-w-md w-full max-h-[85vh] flex flex-col shadow-2xl overflow-hidden">
            <div className="p-5 bg-slate-950 border-b border-slate-800 flex items-center justify-between">
              <div>
                <h3 className="text-lg font-black text-white flex items-center gap-2">
                  🪑 Mesa #{openTableSession.tableName} • Consumo
                </h3>
                <p className="text-xs text-slate-400 mt-0.5">
                  Comensal: <span className="text-emerald-400 font-semibold">{openTableSession.customerName}</span>
                  {liveTableOrder?.camarero_nombre && (
                    <span> • Atendido por: {liveTableOrder.camarero_nombre}</span>
                  )}
                </p>
              </div>
              <button
                onClick={() => setIsTableDetailModalOpen(false)}
                className="p-2 rounded-xl bg-slate-800 text-slate-400 hover:text-white"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="flex-1 overflow-y-auto p-5 space-y-3">
              {liveTableOrder?.items && liveTableOrder.items.length > 0 ? (
                liveTableOrder.items.map((it: any) => (
                  <div
                    key={it.id || `${it.nombre}-${Math.random()}`}
                    className={`p-3 rounded-2xl border flex items-center justify-between text-xs transition ${
                      it.es_añadido
                        ? "bg-amber-950/30 border-amber-600/40 text-amber-200"
                        : "bg-slate-950/60 border-slate-800 text-slate-200"
                    }`}
                  >
                    <div className="space-y-0.5">
                      <div className="flex items-center gap-2">
                        <span className="font-mono font-bold px-1.5 py-0.5 rounded bg-slate-800 text-amber-400">
                          {it.cantidad}x
                        </span>
                        <span className="font-bold text-white">{it.nombre}</span>
                        {it.es_añadido && (
                          <span className="bg-amber-500 text-slate-950 font-black text-[9px] px-1.5 py-0.5 rounded uppercase">
                            AÑADIDO
                          </span>
                        )}
                      </div>
                      {it.notas && (
                        <p className="text-[10px] text-amber-300 italic">💬 {it.notas}</p>
                      )}
                    </div>
                    <span className="font-mono font-black text-sm text-slate-100">
                      ${(it.cantidad * it.precio).toFixed(2)}
                    </span>
                  </div>
                ))
              ) : (
                <div className="py-8 text-center text-slate-400 space-y-2">
                  <Utensils className="w-8 h-8 mx-auto text-slate-600" />
                  <p className="text-xs">Aún no hay comandas registradas en esta mesa.</p>
                </div>
              )}

              {liveTableOrder?.pending_items && liveTableOrder.pending_items.length > 0 && (
                <div className="pt-2 space-y-2 border-t border-dashed border-slate-800">
                  <p className="text-[10px] font-bold uppercase tracking-wider text-amber-400/90">
                    Pendiente de confirmación en cocina
                  </p>
                  {liveTableOrder.pending_items.map((it: any) => (
                    <div
                      key={it.id || `${it.nombre}-pending`}
                      className="p-3 rounded-2xl border border-dashed border-amber-500/40 bg-slate-900/60 flex items-center justify-between text-xs text-slate-300"
                    >
                      <div className="space-y-0.5">
                        <div className="flex items-center gap-2">
                          <span className="font-mono font-bold px-1.5 py-0.5 rounded bg-slate-800 text-amber-300">
                            {it.cantidad}x
                          </span>
                          <span className="font-bold text-slate-100">{it.nombre}</span>
                          <span className="bg-amber-500/20 text-amber-300 border border-amber-500/30 font-bold text-[9px] px-1.5 py-0.5 rounded uppercase">
                            PENDIENTE COCINA
                          </span>
                        </div>
                        {it.notas && (
                          <p className="text-[10px] text-amber-300 italic">💬 {it.notas}</p>
                        )}
                      </div>
                      <span className="font-mono font-black text-sm text-slate-200">
                        ${(it.cantidad * it.precio).toFixed(2)}
                      </span>
                    </div>
                  ))}
                </div>
              )}
            </div>

            <div className="p-5 border-t border-slate-800 bg-slate-950 space-y-3">
              <div className="flex items-center justify-between text-base font-black text-white">
                <span>Total Acumulado:</span>
                <span className="font-mono text-2xl text-emerald-400">
                  ${liveTableOrder ? Number(liveTableOrder.total).toFixed(2) : "0.00"}
                </span>
              </div>

              <div className="flex gap-2">
                <button
                  onClick={() => setIsTableDetailModalOpen(false)}
                  className="flex-1 py-3 rounded-xl bg-slate-800 hover:bg-slate-750 text-slate-200 text-xs font-bold transition"
                >
                  ➕ Pedir Más Platos (Ronda Extra)
                </button>
                <button
                  onClick={() => {
                    setIsTableDetailModalOpen(false);
                    setIsBillModalOpen(true);
                  }}
                  className="flex-1 py-3 rounded-xl bg-gradient-to-r from-amber-500 to-yellow-500 text-slate-950 text-xs font-black transition active:scale-95 shadow-md flex items-center justify-center gap-1.5"
                >
                  <DollarSign className="w-4 h-4" />
                  Pedir la Cuenta
                </button>
              </div>

              <button
                onClick={handleCerrarMesaManualmente}
                className="w-full text-center text-[11px] text-slate-500 hover:text-slate-400 underline font-medium"
              >
                Cerrar o cambiar de mesa en este dispositivo
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Modal: Pedir la Cuenta de Mesa Abierta */}
      {isBillModalOpen && openTableSession && (
        <div className="fixed inset-0 z-[140] flex items-center justify-center p-4 bg-slate-950/85 backdrop-blur-sm animate-fade-in">
          <div className="bg-slate-900 border border-slate-800 rounded-3xl max-w-md w-full p-6 shadow-2xl space-y-5 animate-slide-in">
            <div className="flex items-center justify-between pb-3 border-b border-slate-800">
              <div>
                <h3 className="text-xl font-black text-white flex items-center gap-2">
                  🧾 Solicitar la Cuenta
                </h3>
                <p className="text-xs text-slate-400 mt-0.5">
                  Mesa #{openTableSession.tableName} • Comensal: <strong className="text-white">{openTableSession.customerName}</strong>
                </p>
              </div>
              <button
                onClick={() => setIsBillModalOpen(false)}
                className="p-2 rounded-xl bg-slate-800 text-slate-400 hover:text-white"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            {/* Consumo Subtotal */}
            <div className="bg-slate-950/70 border border-slate-850 p-4 rounded-2xl space-y-2">
              <div className="flex justify-between text-xs text-slate-400 font-bold uppercase tracking-wider">
                <span>Consumo Total en Mesa:</span>
                <span className="font-mono text-base font-black text-white">
                  ${liveTableOrder ? Number(liveTableOrder.total).toFixed(2) : "0.00"}
                </span>
              </div>
            </div>

            {/* Método de Pago */}
            <div className="space-y-2">
              <label className="text-xs font-black text-slate-300 uppercase tracking-wider block">
                ¿Cómo deseas pagar?
              </label>
              <div className="grid grid-cols-3 gap-2">
                <button
                  type="button"
                  onClick={() => setBillPaymentMethod("cash")}
                  className={`py-3 px-2 rounded-xl text-xs font-black border flex flex-col items-center justify-center gap-1 text-center transition ${
                    billPaymentMethod === "cash"
                      ? "bg-emerald-600 text-white border-transparent shadow-lg"
                      : "bg-slate-950/60 border-slate-800 text-slate-400 hover:text-white"
                  }`}
                >
                  <DollarSign className="w-4 h-4" />
                  <span>Efectivo</span>
                </button>
                <button
                  type="button"
                  onClick={() => setBillPaymentMethod("qr")}
                  className={`py-3 px-2 rounded-xl text-xs font-black border flex flex-col items-center justify-center gap-1 text-center transition ${
                    billPaymentMethod === "qr"
                      ? "bg-teal-600 text-white border-transparent shadow-lg"
                      : "bg-slate-950/60 border-slate-800 text-slate-400 hover:text-white"
                  }`}
                >
                  <Zap className="w-4 h-4" />
                  <span>Deuna / QR</span>
                </button>
                <button
                  type="button"
                  onClick={() => setBillPaymentMethod("card")}
                  className={`py-3 px-2 rounded-xl text-xs font-black border flex flex-col items-center justify-center gap-1 text-center transition ${
                    billPaymentMethod === "card"
                      ? "bg-orange-600 text-white border-transparent shadow-lg"
                      : "bg-slate-950/60 border-slate-800 text-slate-400 hover:text-white"
                  }`}
                >
                  <CreditCard className="w-4 h-4" />
                  <span>Payphone / Tarjeta</span>
                </button>
              </div>
            </div>

            {/* Propina Voluntaria */}
            <div className="space-y-2">
              <label className="text-xs font-black text-slate-300 uppercase tracking-wider block">
                Propina al Servicio (Voluntaria):
              </label>
              <div className="grid grid-cols-4 gap-2">
                {[0, 5, 10, 15].map((pct) => (
                  <button
                    key={pct}
                    type="button"
                    onClick={() => setBillTipPercent(pct)}
                    className={`py-2 rounded-xl text-xs font-black border transition ${
                      billTipPercent === pct
                        ? "bg-amber-500 text-slate-950 border-transparent shadow-md"
                        : "bg-slate-950/60 border-slate-800 text-slate-400 hover:text-white"
                    }`}
                  >
                    {pct === 0 ? "0%" : `${pct}%`}
                  </button>
                ))}
              </div>
            </div>

            {/* Total Final Calculado */}
            {(() => {
              const base = liveTableOrder ? Number(liveTableOrder.total) : 0;
              const tip = base * (billTipPercent / 100);
              const totalFin = base + tip;

              return (
                <div className="pt-3 border-t border-slate-800 space-y-1">
                  {tip > 0 && (
                    <div className="flex justify-between text-xs text-slate-400">
                      <span>Propina ({billTipPercent}%):</span>
                      <span className="font-mono text-slate-300">${tip.toFixed(2)}</span>
                    </div>
                  )}
                  <div className="flex justify-between items-center text-lg font-black text-white">
                    <span>Total a Pagar:</span>
                    <span className="font-mono text-2xl text-emerald-400">${totalFin.toFixed(2)}</span>
                  </div>
                </div>
              );
            })()}

            {/* Botón de Confirmación */}
            <button
              onClick={handleSolicitarCuenta}
              disabled={isSubmittingBill}
              className="w-full py-4 rounded-2xl bg-gradient-to-r from-amber-500 to-yellow-500 hover:from-amber-400 hover:to-yellow-400 text-slate-950 font-black text-sm uppercase tracking-wider transition active:scale-95 shadow-xl flex items-center justify-center gap-2 disabled:opacity-50"
            >
              {isSubmittingBill ? (
                <>
                  <Loader2 className="w-4 h-4 animate-spin" />
                  <span>Enviando Solicitud...</span>
                </>
              ) : (
                <>
                  <Send className="w-4 h-4" />
                  <span>Pedir Cuenta al Mesero</span>
                </>
              )}
            </button>
          </div>
        </div>
      )}

      {/* Modal: Cierre de Mesa (Pagada o Cancelada) */}
      {orderFinalizedNotice && (
        <div data-testid="order-finalized-modal" className="fixed inset-0 z-[150] flex items-center justify-center p-4 bg-slate-950/90 backdrop-blur-md animate-fade-in">
          <div className={`bg-slate-900 border border-slate-800 rounded-3xl max-w-sm w-full p-6 text-center space-y-4 shadow-2xl ${orderFinalizedNotice.celebrate ? "animate-bounce-subtle" : ""}`}>
            <div className={`w-16 h-16 rounded-3xl grid place-items-center text-3xl mx-auto shadow-lg ${
              orderFinalizedNotice.celebrate
                ? "bg-emerald-500/20 text-emerald-400"
                : "bg-slate-800 text-slate-300 border border-slate-700"
            }`}>
              {orderFinalizedNotice.icon}
            </div>
            <h3 className="text-xl font-black text-white">{orderFinalizedNotice.title}</h3>
            <p className="text-xs text-slate-300 leading-relaxed">
              {orderFinalizedNotice.message}
            </p>
            {orderFinalizedNotice.showPassCard && (
              <div className="p-3.5 rounded-2xl bg-emerald-500/10 border border-emerald-500/30 text-left space-y-1.5">
                <div className="flex items-center gap-1.5 text-xs font-black text-emerald-400">
                  <span>🎫</span>
                  <span>Visita Guardada en Ubícame Pass</span>
                </div>
                <p className="text-[11px] text-slate-300 leading-snug">
                  Guardamos <strong>{restaurant.name}</strong> y tus platos en tu pase digital para que puedas repetir pedidos en 1 clic.
                </p>
                <Link
                  href="/pass"
                  target="_blank"
                  className="inline-block text-[11px] font-black text-emerald-400 hover:text-emerald-300 underline pt-0.5"
                >
                  Abrir Mi Ubícame Pass ↗
                </Link>
              </div>
            )}
            <button
              onClick={() => {
                setOrderFinalizedNotice(null);
                setSelectedTable("");
                setCustomerName("");
              }}
              className={`w-full py-3.5 rounded-2xl text-white font-black text-xs uppercase tracking-wider transition active:scale-95 shadow-lg ${
                orderFinalizedNotice.celebrate
                  ? "bg-emerald-600 hover:bg-emerald-500"
                  : "bg-slate-700 hover:bg-slate-600"
              }`}
            >
              {orderFinalizedNotice.buttonLabel}
            </button>
          </div>
        </div>
      )}

      
      {/* Modal Rápido: Ubícame Pass del Comensal */}
      {isPassQuickModalOpen && (
        <div className="fixed inset-0 z-[160] flex items-center justify-center p-4 bg-slate-950/85 backdrop-blur-md animate-fade-in">
          <div className="bg-slate-900 border border-slate-800 rounded-3xl max-w-sm w-full p-5 space-y-4 shadow-2xl relative animate-scaleUp">
            {/* Header Modal */}
            <div className="flex items-center justify-between pb-3 border-b border-slate-800">
              <div className="flex items-center gap-2">
                <div className="w-8 h-8 rounded-xl bg-gradient-to-tr from-emerald-500 to-teal-400 flex items-center justify-center text-slate-950 shadow-md">
                  <MapPin className="w-4 h-4 fill-slate-950 stroke-slate-950" />
                </div>
                <div>
                  <div className="flex items-center gap-1.5">
                    <h3 className="text-sm font-black text-white">Ubícame Pass</h3>
                    <span className="text-[9px] bg-emerald-500/20 text-emerald-400 border border-emerald-500/30 font-bold px-1.5 py-0.2 rounded-full uppercase">
                      VIP
                    </span>
                  </div>
                  <p className="text-[10px] text-slate-400">Tu pase digital de fidelidad multi-comercio</p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setIsPassQuickModalOpen(false)}
                className="text-slate-400 hover:text-white p-1 rounded-lg hover:bg-slate-800 transition"
                title="Cerrar"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            {/* Tarjeta de Identidad del Cliente */}
            <div className="p-3.5 rounded-2xl bg-slate-950/80 border border-slate-800 flex items-center gap-3">
              <div className="w-12 h-12 rounded-xl bg-gradient-to-tr from-emerald-500 to-teal-400 p-0.5 shrink-0 shadow-md">
                <div className="w-full h-full bg-slate-900 rounded-[10px] flex items-center justify-center">
                  <span className="text-lg font-black text-emerald-400">
                    {(openTableSession?.customerName || customerName || "U")[0]?.toUpperCase()}
                  </span>
                </div>
              </div>
              <div className="min-w-0 flex-1">
                <span className="text-[10px] text-emerald-400 font-bold uppercase tracking-wider block">
                  Cliente Registrado
                </span>
                <h4 className="text-sm font-black text-white truncate">
                  {openTableSession?.customerName || customerName || "Comensal"}
                </h4>
                <p className="text-xs text-slate-400 font-mono truncate">
                  {openTableSession?.customerPhone || customerPhone || "Sin teléfono registrado"}
                </p>
              </div>
            </div>

            {/* Estado del local actual */}
            <div className="p-3.5 rounded-2xl bg-slate-950/50 border border-slate-800/80 space-y-2">
              <div className="flex items-center justify-between text-xs">
                <span className="text-slate-400">Comercio actual:</span>
                <span className="font-bold text-white truncate max-w-[170px]">{restaurant.name}</span>
              </div>
              {openTableSession?.tableName && (
                <div className="flex items-center justify-between text-xs">
                  <span className="text-slate-400">Mesa activa:</span>
                  <span className="font-bold text-emerald-400 font-mono">Mesa #{openTableSession.tableName}</span>
                </div>
              )}
              <div className="flex items-center justify-between text-xs">
                <span className="text-slate-400">Fidelidad:</span>
                <span className="text-rose-400 font-bold flex items-center gap-1 text-[11px]">
                  <Heart className="w-3 h-3 fill-rose-500" /> Guardado en Favoritos
                </span>
              </div>
            </div>

            {/* Acciones */}
            <div className="space-y-2 pt-1">
              <Link
                href="/pass"
                target="_blank"
                className="w-full py-3 rounded-xl bg-gradient-to-r from-emerald-500 to-teal-500 hover:from-emerald-400 hover:to-teal-400 text-slate-950 font-black text-xs uppercase tracking-wider text-center block transition shadow-lg shadow-emerald-500/20 active:scale-95"
              >
                Abrir Mi Ubícame Pass Completo ↗
              </Link>
              <button
                type="button"
                onClick={() => setIsPassQuickModalOpen(false)}
                className="w-full py-2.5 rounded-xl bg-slate-800 text-slate-300 text-xs font-bold hover:bg-slate-700 transition"
              >
                Continuar en mi Mesa
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Toast de confirmación al añadir producto */}
      {addedItemToast && (
        <div className="fixed top-20 left-1/2 -translate-x-1/2 z-[160] bg-slate-900/95 border-2 border-emerald-500/60 text-white px-4 py-2.5 rounded-2xl shadow-2xl backdrop-blur-md flex items-center gap-2.5 animate-in fade-in slide-in-from-top-4 duration-200">
          <div className="w-6 h-6 rounded-lg bg-emerald-500/20 text-emerald-400 flex items-center justify-center shrink-0">
            <Check className="w-3.5 h-3.5" />
          </div>
          <span className="text-xs font-black truncate max-w-[200px]">¡{addedItemToast} añadido!</span>
          <button
            type="button"
            onClick={() => setIsCartOpen(true)}
            className="ml-1 text-[11px] font-black text-amber-400 hover:text-amber-300 uppercase tracking-wider shrink-0 cursor-pointer"
          >
            Ver Pedido →
          </button>
        </div>
      )}

      {/* Floating Bottom Navigation Bar for Mobile */}
      <div className={`fixed bottom-0 left-0 right-0 z-[100] md:hidden px-4 pb-4 pt-2 bg-gradient-to-t from-slate-950 via-slate-950/95 to-transparent pointer-events-none transition-all duration-300 ${isCartOpen ? "opacity-0 translate-y-full pointer-events-none" : "opacity-100"}`}>
        <div className="max-w-md mx-auto bg-slate-900/95 backdrop-blur-xl border border-white/10 rounded-2xl p-2 flex items-center justify-around shadow-[0_10px_30px_rgba(0,0,0,0.8)] pointer-events-auto">
          {/* Profile Tab */}
          <button
            onClick={() => {
              setCurrentTab("profile");
              if (typeof window !== "undefined") window.scrollTo({ top: 0, behavior: "smooth" });
            }}
            className="flex flex-col items-center gap-1 py-1.5 px-3 rounded-xl transition duration-200 active:scale-95"
            style={{ color: currentTab === "profile" ? restaurant.themeColor : "#94a3b8" }}
          >
            <Store className="h-5 w-5" />
            <span className="text-[10px] font-extrabold uppercase tracking-wider">Inicio</span>
          </button>

          {/* Menu / Catalog Tab */}
          <button
            onClick={() => {
              setCurrentTab("menu");
              if (typeof window !== "undefined") window.scrollTo({ top: 0, behavior: "smooth" });
            }}
            className="flex flex-col items-center gap-1 py-1.5 px-3 rounded-xl transition duration-200 active:scale-95"
            style={{ color: currentTab === "menu" ? restaurant.themeColor : "#94a3b8" }}
          >
            <BookOpen className="h-5 w-5" />
            <span className="text-[10px] font-extrabold uppercase tracking-wider truncate max-w-[65px]">
              {bLabels.catalogTabTitle === "Menú Digital" ? "Menú" : bLabels.catalogTabTitle}
            </span>
          </button>

          {/* Table / Delivery Selector (Opción 1: Entrega adaptativa) */}
          <button
            onClick={() => setIsTableModalOpen(true)}
            className="flex flex-col items-center gap-1 py-1.5 px-3 rounded-xl transition duration-200 active:scale-95"
            style={{ 
              color: isTableOrderingEnabled 
                ? (selectedTable ? "#fbbf24" : "#94a3b8")
                : (selectedTable === "Domicilio" || selectedTable === "Llevar" ? "#fbbf24" : "#94a3b8")
            }}
          >
            {isTableOrderingEnabled ? (
              selectedTable === "Domicilio" ? (
                <Truck className="h-5 w-5" />
              ) : selectedTable === "Llevar" ? (
                <ShoppingBag className="h-5 w-5" />
              ) : (
                <Utensils className="h-5 w-5" />
              )
            ) : (
              selectedTable === "Domicilio" ? (
                <Truck className="h-5 w-5" />
              ) : (
                <ShoppingBag className="h-5 w-5" />
              )
            )}
            <span className="text-[10px] font-extrabold uppercase tracking-wider truncate max-w-[65px]">
              {isTableOrderingEnabled ? (
                selectedTable === "Domicilio" 
                  ? "Domicilio" 
                  : selectedTable === "Llevar"
                    ? "Llevar"
                    : selectedTable 
                      ? `#${selectedTable}` 
                      : "Mesa"
              ) : (
                selectedTable === "Domicilio" 
                  ? "Domicilio" 
                  : selectedTable === "Llevar"
                    ? "Llevar"
                    : "Entrega"
              )}
            </span>
          </button>

          {/* Cart / Order Trigger */}
          <button
            onClick={() => setIsCartOpen(true)}
            className="flex flex-col items-center gap-1 py-1.5 px-3 rounded-xl text-slate-400 hover:text-slate-200 relative transition duration-200 active:scale-95"
          >
            <div className="relative">
              <ShoppingCart className="h-5 w-5" />
              {cartCount > 0 && (
                <span 
                  className="absolute -top-1.5 -right-1.5 h-4.5 w-4.5 rounded-full text-[9px] font-bold flex items-center justify-center text-white"
                  style={{ backgroundColor: restaurant.themeColor }}
                >
                  {cartCount}
                </span>
              )}
            </div>
            <span className="text-[10px] font-extrabold uppercase tracking-wider">Pedido</span>
          </button>
        </div>
      </div>

      {/* Floating WhatsApp Action Button */}
      <FloatingWhatsAppButton
        phone={restaurant.whatsappNumber || (restaurant as any).whatsapp}
        businessName={restaurant.name}
        customMessage={`¡Hola! Me gustaría información o hacer un pedido en *${restaurant.name}*.`}
        className={isCartOpen ? "hidden" : ""}
      />

      {/* Order Success & Optional Post-Checkout Ruleta Reward Modal */}
      {orderSuccessInfo && (
        <div data-testid="order-success-modal" className="fixed inset-0 z-50 overflow-y-auto bg-slate-950/90 backdrop-blur-md flex items-center justify-center p-4 animate-in fade-in duration-200">
          <div className="relative w-full max-w-md rounded-3xl bg-slate-900 border border-slate-800 p-6 sm:p-7 text-center shadow-2xl space-y-4">
            <div className="w-16 h-16 rounded-3xl bg-gradient-to-tr from-emerald-500 to-amber-500 mx-auto grid place-items-center shadow-lg text-3xl animate-bounce">
              {isRuletaActiva ? "🎉" : "✅"}
            </div>
            <div>
              <span className="inline-block px-3 py-1 rounded-full bg-emerald-500/10 border border-emerald-500/20 text-emerald-400 text-xs font-black uppercase tracking-wider mb-2">
                ¡Pedido #{orderSuccessInfo.orderNumber} Recibido!
              </span>
              <h3 className="text-2xl font-black text-white">¡Gracias por tu compra!</h3>
              {isRuletaActiva ? (
                <p className="text-xs text-slate-300 mt-1">
                  Por realizar tu pedido, has desbloqueado <strong>1 Giro de la Suerte</strong> en nuestra Ruleta de Premios.
                </p>
              ) : (
                <p className="text-xs text-slate-300 mt-1">
                  Tu pedido fue registrado y enviado a cocina correctamente.
                </p>
              )}
            </div>
            
            <div className="p-4 rounded-2xl bg-slate-950/80 border border-slate-800 space-y-2 text-left text-xs">
              <div className="flex items-center gap-2 text-slate-300 font-medium">
                <Check className="w-4 h-4 text-emerald-400 shrink-0" />
                <span>El restaurante aún debe aceptar tu pedido.</span>
              </div>
              {isRuletaActiva && (
                <div className="flex items-center gap-2 text-amber-300 font-semibold">
                  <Sparkles className="w-4 h-4 text-amber-400 shrink-0" />
                  <span>Gira ahora para ganar postres, descuentos o regalos.</span>
                </div>
              )}
            </div>

            <div className="flex flex-col gap-2 pt-2">
              {isRuletaActiva && (
                <button
                  type="button"
                  onClick={() => {
                    setRuletaContext({ isPostCheckout: true, orderNumber: orderSuccessInfo.orderNumber });
                    setOrderSuccessInfo(null);
                    setIsRuletaOpen(true);
                  }}
                  className="w-full py-3.5 rounded-2xl bg-gradient-to-r from-red-600 via-amber-600 to-rose-600 hover:from-red-500 hover:to-amber-500 text-white font-black text-sm uppercase tracking-wider shadow-lg flex items-center justify-center gap-2 transition duration-200 active:scale-95 cursor-pointer"
                >
                  <Gift className="w-5 h-5" />
                  <span>¡Girar Mi Ruleta de Regalo!</span>
                </button>
              )}
              <button
                type="button"
                onClick={() => setOrderSuccessInfo(null)}
                className="w-full py-3 rounded-2xl bg-slate-800 hover:bg-slate-700 text-xs text-white font-bold transition cursor-pointer"
              >
                Continuar viendo el menú
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Floating Lucky Wheel (Ruleta) Button */}
      {isRuletaActiva && (
        <button
          onClick={() => {
            setRuletaContext({ isPostCheckout: false });
            setIsRuletaOpen(true);
          }}
          className="fixed bottom-20 left-4 sm:bottom-8 sm:left-8 z-40 flex items-center gap-2 bg-gradient-to-r from-amber-500 via-red-500 to-rose-600 text-white p-3.5 sm:px-5 sm:py-3.5 rounded-full shadow-[0_10px_30px_rgba(239,68,68,0.5)] hover:shadow-[0_15px_35px_rgba(239,68,68,0.7)] transition-all duration-300 hover:scale-105 active:scale-95 group/ruleta cursor-pointer border-2 border-amber-300/40"
          title="¡Gira la Ruleta y Gana!"
        >
          <div className="relative flex items-center justify-center">
            <Gift className="h-6 w-6 text-amber-200 shrink-0 group-hover/ruleta:rotate-12 transition-transform duration-300 animate-bounce" />
            <span className="absolute -top-1 -right-1 h-3 w-3 rounded-full bg-amber-300 animate-ping opacity-75"></span>
          </div>
          <div className="text-left leading-tight hidden sm:block">
            <span className="text-[10px] font-extrabold uppercase tracking-widest text-amber-200 block">Ruleta</span>
            <span className="text-xs font-black uppercase tracking-wider block">¡Gira y Gana!</span>
          </div>
        </button>
      )}

      {/* Ruleta Modal Overlay */}
      {isRuletaOpen && (
        <div className="fixed inset-0 z-50 overflow-y-auto bg-slate-950/90 backdrop-blur-md flex items-center justify-center p-3 sm:p-6 animate-in fade-in duration-200">
          <div className="relative w-full max-w-xl max-h-[92vh] overflow-y-auto rounded-3xl bg-slate-900 border border-slate-800 shadow-2xl">
            <RuletaNegocio
              slug={restaurant.slug}
              restaurantInfo={{
                name: restaurant.name,
                logoUrl: restaurant.logoUrl,
                whatsapp: restaurant.whatsappNumber || (restaurant as any).whatsapp,
              }}
              initialCustomerName={customerName}
              initialCustomerPhone={customerPhone}
              orderContext={ruletaContext || undefined}
              onPrizeWon={async (prize) => {
                if (prize.nombreCliente && !customerName) {
                  setCustomerName(prize.nombreCliente);
                }
                if (prize.telefonoCliente && !customerPhone) {
                  setCustomerPhone(prize.telefonoCliente);
                }
                if (prize.codigoCupon) {
                  setInputCouponCode(prize.codigoCupon);
                  setValidatingCoupon(true);
                  setCouponError("");
                  const res = await validateCouponAction(restaurant.id, prize.codigoCupon, cartTotal);
                  setValidatingCoupon(false);
                  if (res.coupon) {
                    setAppliedCoupon(res.coupon);
                  }
                }
              }}
              onClose={() => setIsRuletaOpen(false)}
              isEmbedded={true}
            />
          </div>
        </div>
      )}

      {/* Split Bill Modal */}
      {selectedTable && selectedTable !== "Domicilio" && selectedTable !== "Llevar" && isTableOrderingEnabled && (
        <SplitBillModal
          restaurant={restaurant}
          tableName={selectedTable}
          isOpen={isSplitModalOpen}
          onClose={() => setIsSplitModalOpen(false)}
        />
      )}
    </div>
  );
}
