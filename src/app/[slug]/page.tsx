import { prisma } from "@/lib/db";
import { MenuClient } from "./components/MenuClient";
import { UtensilsCrossed } from "lucide-react";
import Link from "next/link";
import { redirect, RedirectType, notFound } from "next/navigation";
import { getUserSession, getSuperAdminSession } from "@/lib/auth";
import { findRestaurantBySlugOrHistory } from "@/lib/slugs";
import { trackAnalyticsEvent } from "@/lib/analytics";
import type { Metadata } from "next";
import { generateRestaurantJsonLd, getBaseUrl } from "@/lib/seo";
import { resolveBusinessVertical } from "@/lib/business-labels";
import { getMockDemoRestaurant } from "@/lib/demo-data";

export const dynamic = "force-dynamic";

interface PageProps {
  params: Promise<{
    slug: string;
  }>;
}

const IGNORED_STATIC_SLUGS = [
  "favicon.ico",
  "robots.txt",
  "sitemap.xml",
  "icon.png",
  "apple-touch-icon.png",
  "manifest.json",
];

export async function generateMetadata({ params: paramsPromise }: PageProps): Promise<Metadata> {
  const params = await paramsPromise;
  const slug = params.slug.toLowerCase().trim();

  if (IGNORED_STATIC_SLUGS.includes(slug)) {
    return {};
  }

  try {
    const restaurant = await prisma.restaurant.findUnique({
      where: { slug },
      select: {
        name: true,
        specialty: true,
        locality: true,
        city: true,
        description: true,
        logoUrl: true,
        coverUrl: true,
        seoTitle: true,
        seoDescription: true,
        seoKeywords: true,
        seoImage: true,
        isSuspended: true,
        plan: true,
        trialEndsAt: true,
      },
    });

    if (!restaurant) {
      return {
        title: "Menú no encontrado | MenuQR Pro",
        robots: {
          index: false,
          follow: false,
        },
      };
    }

    const isTrialValid = !restaurant.trialEndsAt || new Date(restaurant.trialEndsAt) >= new Date();
    const isSubscriptionActive = (restaurant.plan === "PRO" || restaurant.plan === "ELITE")
      ? Boolean(restaurant.trialEndsAt) && isTrialValid
      : isTrialValid;

    if (restaurant.isSuspended || !isSubscriptionActive) {
      return {
        title: `${restaurant.name} | No disponible`,
        robots: {
          index: false,
          follow: false,
        },
      };
    }

    const baseUrl = getBaseUrl();
    const cityOrLocality = restaurant.city || restaurant.locality || "Ecuador";
    const title = restaurant.seoTitle || `Menú Digital de ${restaurant.name} (${cityOrLocality})`;
    const description =
      restaurant.seoDescription ||
      restaurant.description ||
      `Escanea el código QR y consulta la carta digital completa de ${restaurant.name}. Especialidad: ${restaurant.specialty || "Gastronomía"}. Haz tu pedido directo a WhatsApp.`;

    const rawImageUrl = restaurant.seoImage || restaurant.logoUrl || restaurant.coverUrl || "/icon.png";
    const imageUrl = rawImageUrl.startsWith("http") ? rawImageUrl : `${baseUrl}${rawImageUrl.startsWith("/") ? "" : "/"}${rawImageUrl}`;

    const defaultKeywords = [
      `Menú digital ${restaurant.name}`,
      `Carta ${restaurant.name}`,
      `Pedir por WhatsApp ${restaurant.name}`,
      `Restaurante en ${cityOrLocality}`,
      restaurant.specialty || "Gastronomía",
      "MenuQR Pro",
    ];

    const keywords = restaurant.seoKeywords
      ? restaurant.seoKeywords.split(",").map((k) => k.trim()).concat(defaultKeywords)
      : defaultKeywords;

    const canonicalUrl = `${baseUrl}/${slug}`;

    return {
      metadataBase: new URL(baseUrl),
      title,
      description,
      alternates: {
        canonical: canonicalUrl,
      },
      keywords,
      openGraph: {
        title,
        description,
        url: canonicalUrl,
        images: [
          {
            url: imageUrl,
            alt: `Imagen de ${restaurant.name}`,
          },
        ],
      },
      twitter: {
        card: "summary_large_image",
        title,
        description,
        images: [imageUrl],
      },
      other: {
        "geo.region": "EC",
        "geo.placename": cityOrLocality,
      },
    };
  } catch {
    return {
      title: "Menú Digital QR | MenuQR Pro",
    };
  }
}

function toIso(val: any): string {
  if (!val) return new Date().toISOString();
  if (typeof val === "string") return val;
  if (val instanceof Date) return val.toISOString();
  try {
    return new Date(val).toISOString();
  } catch {
    return new Date().toISOString();
  }
}

export default async function RestaurantMenuPage({ params: paramsPromise }: PageProps) {
  const params = await paramsPromise;
  const pageStartTime = performance.now();
  let decodedSlug = params.slug;
  try {
    decodedSlug = decodeURIComponent(params.slug);
  } catch {}
  const slug = decodedSlug.toLowerCase().trim();

  if (IGNORED_STATIC_SLUGS.includes(slug)) {
    return null;
  }

  // Soporte directo para menú interactivo de muestra
  if (slug === "demo") {
    const demoData = getMockDemoRestaurant();
    return <MenuClient restaurant={demoData as any} />;
  }

  const prismaStartTime = performance.now();
  try {
    const slugCheck = await findRestaurantBySlugOrHistory(slug);
    if (slugCheck.isRedirect && slugCheck.targetSlug) {
      redirect(`/${slugCheck.targetSlug}`, RedirectType.replace);
    }
    const realSlug = slugCheck.restaurant?.slug || slug;

    const restaurant = await prisma.restaurant.findFirst({
      where: {
        OR: [
          { slug: realSlug },
          { slug },
        ],
      },
      include: {
        categories: {
          orderBy: { order: "asc" },
          include: {
            dishes: {
              where: { isVisible: true },
              orderBy: { createdAt: "desc" },
              include: {
                modifierGroups: {
                  include: {
                    options: {
                      orderBy: { extraPrice: "asc" },
                    },
                  },
                  orderBy: { createdAt: "asc" },
                },
              },
            },
          },
        },
        seasonRates: {
          where: { isActive: true },
          orderBy: { startDate: "asc" },
        },
        ruletaConfig: {
          select: { activa: true },
        },
        campaigns: {
          where: {
            isActive: true,
            OR: [
              { endDate: null },
              { endDate: { gte: new Date() } },
            ],
          },
          include: {
            dishes: {
              include: {
                dish: {
                  select: {
                    id: true,
                    name: true,
                    price: true,
                    imageUrl: true,
                    isAvailable: true,
                    isVisible: true,
                    category: {
                      select: { name: true },
                    },
                  },
                },
              },
            },
          },
          orderBy: [{ order: "asc" }, { createdAt: "desc" }],
        },
      },
    });

    const prismaDuration = Math.round(performance.now() - prismaStartTime);

    if (!restaurant) {
      notFound();
    }

    // Enrutar automáticamente según la vertical del negocio a su experiencia y motor de acción
    const vertical = resolveBusinessVertical(restaurant);
    if (vertical === "reservas") {
      redirect(`/reservas/${slug}`);
    } else if (vertical === "servicios") {
      redirect(`/servicios/${slug}`);
    } else if (vertical === "citas") {
      redirect(`/citas/${slug}`);
    } else if (vertical === "retail") {
      redirect(`/ctalo/${slug}`);
    }

    // Track analytics event asynchronously
    trackAnalyticsEvent("RESTAURANT_VIEW", restaurant.id, { slug, locality: restaurant.locality, city: restaurant.city });

    const totalDuration = Math.round(performance.now() - pageStartTime);
    const isTrialValid = !restaurant.trialEndsAt || new Date(restaurant.trialEndsAt) >= new Date();
    // PRO access is time-bound by the manually approved subscription period.
    // FREE accounts remain available when no trial end date is configured.
    const isSubscriptionActive = (restaurant.plan === "PRO" || restaurant.plan === "ELITE")
      ? Boolean(restaurant.trialEndsAt) && isTrialValid
      : isTrialValid;

    console.log(
      `[MenuPage Subscription Log] Slug: '${slug}' | Plan: '${restaurant.plan}' | TrialEndsAt: '${restaurant.trialEndsAt}' | IsActive: ${isSubscriptionActive} | (Prisma: ${prismaDuration}ms | Total Servidor: ${totalDuration}ms)`
    );

    if (restaurant.isSuspended) {
      return (
        <div className="min-h-screen bg-slate-950 text-slate-100 flex flex-col justify-center items-center p-6 text-center relative overflow-hidden">
          <div className="absolute top-1/2 left-1/2 -translate-x-1/2 -translate-y-1/2 w-[340px] h-[340px] bg-amber-500/10 rounded-full blur-[120px] pointer-events-none"></div>
          <div className="relative z-10 max-w-md space-y-5 px-4">
            <div className="h-16 w-16 bg-slate-900 border border-amber-500/30 rounded-2xl flex items-center justify-center mx-auto text-amber-400 shadow-xl">
              <UtensilsCrossed className="h-8 w-8" />
            </div>
            <div className="space-y-2">
              <span className="text-[11px] font-bold uppercase tracking-wider text-amber-400 bg-amber-500/10 px-3 py-1 rounded-full border border-amber-500/20">
                Servicio temporalmente no disponible
              </span>
              <h1 className="text-2xl font-extrabold tracking-tight text-white">{restaurant.name}</h1>
              <p className="text-slate-400 text-sm leading-relaxed">
                Este servicio se encuentra temporalmente no disponible. Por favor intenta más tarde.
              </p>
            </div>
            <div className="p-4 rounded-xl bg-slate-900/60 border border-slate-800 text-xs text-slate-400">
              Si eres el propietario de este negocio, ingresa a tu panel de administración o contacta con soporte para reactivarlo de inmediato.
            </div>
            <div className="pt-2 flex flex-col sm:flex-row items-center justify-center gap-3">
              <Link href="/admin" className="w-full sm:w-auto px-5 py-2.5 rounded-xl bg-gradient-to-r from-amber-500 to-amber-600 hover:from-amber-400 hover:to-amber-500 text-slate-950 font-bold text-xs shadow-lg transition-all">
                Ingresar al Panel Admin
              </Link>
            </div>
          </div>
        </div>
      );
    }

    if (!isSubscriptionActive) {
      return (
        <div className="min-h-screen bg-slate-950 text-slate-100 flex flex-col justify-center items-center p-6 text-center relative overflow-hidden">
          <div className="absolute top-1/2 left-1/2 -translate-x-1/2 -translate-y-1/2 w-[300px] h-[300px] bg-amber-600/10 rounded-full blur-[100px] pointer-events-none"></div>
          <div className="relative z-10 max-w-md space-y-6">
            <h1 className="text-2xl font-bold text-amber-400">Suscripción Expirada</h1>
            <p className="text-slate-300 text-sm">El menú de {restaurant.name} se encuentra temporalmente inactivo por vencimiento de plan.</p>
          </div>
        </div>
      );
    }

    const [session, isSuperAdmin] = await Promise.all([
      getUserSession(),
      getSuperAdminSession(),
    ]);

    let rawCategoryAspectRatios: Array<{ id: string; imageAspectRatio: string | null }> = [];
    try {
      if (restaurant?.id) {
        rawCategoryAspectRatios = await prisma.$queryRaw<Array<{ id: string; imageAspectRatio: string | null }>>`
          SELECT "id", "imageAspectRatio" FROM "Category" WHERE "restaurantId" = ${restaurant.id}
        `;
      }
    } catch (err) {
      console.error("Error fetching raw category aspect ratios in RestaurantMenuPage:", err);
    }
    const aspectMap = new Map(rawCategoryAspectRatios.map((r) => [r.id, r.imageAspectRatio]));

    let customMeta: any = {};
    if (restaurant.customLabels) {
      try {
        customMeta = typeof restaurant.customLabels === "string" ? JSON.parse(restaurant.customLabels) : restaurant.customLabels;
      } catch {}
    }

    const defaultRestaurantGallery = [
      "https://images.unsplash.com/photo-1517248135467-4c7edcad34c4?w=1000&auto=format&fit=crop&q=80",
      "https://images.unsplash.com/photo-1555396273-367ea4eb4db5?w=1000&auto=format&fit=crop&q=80",
      "https://images.unsplash.com/photo-1550966871-3ed3cdb5ed0c?w=1000&auto=format&fit=crop&q=80",
      "https://images.unsplash.com/photo-1544025162-d76694265947?w=1000&auto=format&fit=crop&q=80",
    ];

    const restaurantGalleryImages = Array.isArray(customMeta.galleryImages) && customMeta.galleryImages.length > 0
      ? customMeta.galleryImages.filter((u: any) => typeof u === "string" && u.trim().length > 0).slice(0, 4)
      : ("galleryImages" in customMeta ? [] : defaultRestaurantGallery);

    const serializedRestaurant = {
      ...restaurant,
      galleryImages: restaurantGalleryImages,
      whatsappNumber: restaurant.whatsapp || "",
      paymentQrUrl: restaurant.qrCobroUrl || null,
      deunaPhone: (restaurant as any).deunaPhone || null,
      payphoneUrl: (restaurant as any).payphoneUrl || null,
      payphonePhone: (restaurant as any).payphonePhone || null,
      payphoneQrUrl: (restaurant as any).payphoneQrUrl || null,
      trialEndsAt: toIso(restaurant.trialEndsAt),
      createdAt: toIso(restaurant.createdAt),
      updatedAt: toIso(restaurant.updatedAt),
      isOwner: !!session || isSuperAdmin,
      isRuletaActiva:
        (!Array.isArray(customMeta?.disabledModules) || !customMeta.disabledModules.includes("ruleta")) &&
        ((restaurant as any).ruletaConfig ? Boolean((restaurant as any).ruletaConfig.activa) : false),
      categories: (restaurant.categories || []).map((cat: any) => ({
        ...cat,
        imageAspectRatio: aspectMap.get(cat.id) || cat.imageAspectRatio || "DEFAULT",
        createdAt: toIso(cat.createdAt),
        updatedAt: toIso(cat.updatedAt),
        dishes: (cat.dishes || []).map((dish: any) => ({
          ...dish,
          price: Number(dish.price) || 0,
          createdAt: toIso(dish.createdAt),
          updatedAt: toIso(dish.updatedAt),
          modifierGroups: (dish.modifierGroups || []).map((grp: any) => ({
            id: grp.id,
            name: grp.name,
            minSelect: grp.minSelect,
            maxSelect: grp.maxSelect,
            isRequired: grp.minSelect > 0,
            options: (grp.options || []).map((opt: any) => ({
              id: opt.id,
              name: opt.name,
              extraPrice: Number(opt.extraPrice) || 0,
            })),
          })),
        })),
      })),
      seasonRates: (restaurant.seasonRates || []).map((rate: any) => ({
        ...rate,
        startDate: toIso(rate.startDate),
        endDate: toIso(rate.endDate),
        createdAt: toIso(rate.createdAt),
        updatedAt: toIso(rate.updatedAt),
      })),
      campaigns: ((restaurant as any).campaigns || []).map((camp: any) => ({
        ...camp,
        startDate: toIso(camp.startDate),
        endDate: toIso(camp.endDate),
        eventDate: toIso(camp.eventDate),
        createdAt: toIso(camp.createdAt),
        updatedAt: toIso(camp.updatedAt),
        dishes: (camp.dishes || [])
          .filter((cd: any) => cd.dish && cd.dish.isVisible !== false)
          .map((cd: any) => ({
            ...cd,
            createdAt: toIso(cd.createdAt),
            dish: cd.dish,
          })),
      })),
    };

    const restaurantSchema = generateRestaurantJsonLd(restaurant);

    return (
      <>
        <script
          type="application/ld+json"
          dangerouslySetInnerHTML={{ __html: JSON.stringify(restaurantSchema).replace(/</g, "\\u003c") }}
        />
        <MenuClient restaurant={serializedRestaurant as any} />
      </>
    );
  } catch (err: any) {
    if (
      err?.digest?.startsWith("NEXT_REDIRECT") ||
      err?.message?.includes("NEXT_REDIRECT") ||
      err?.digest?.startsWith("NEXT_HTTP_ERROR_FALLBACK") ||
      err?.message?.includes("NEXT_HTTP_ERROR_FALLBACK") ||
      err?.digest?.startsWith("NEXT_NOT_FOUND") ||
      err?.message?.includes("NEXT_NOT_FOUND")
    ) {
      throw err;
    }
    console.error("[MenuPage Error] Fallo critico en Server Component:", err);
    return (
      <div className="min-h-screen bg-slate-950 text-slate-100 flex flex-col justify-center items-center p-6 text-center">
        <h1 className="text-xl font-bold text-red-500">Error al cargar el restaurante</h1>
        <p className="text-slate-400 text-xs mt-2">{err?.message || "Ocurrió un error inesperado."}</p>
      </div>
    );
  }
}
