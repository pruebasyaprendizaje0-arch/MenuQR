import { MetadataRoute } from "next";
import { prismaTenant } from "@/lib/db";
import { getBaseUrl, normalizeSlug, resolvePublicImageUrl } from "@/lib/seo";
import { ecuadorData } from "@/lib/ecuador";
import { resolveBusinessVertical } from "@/lib/business-labels";
import { getAllBlogPosts } from "@/lib/blog-posts";

export const dynamic = 'force-dynamic';

function sanitizeUrl(rawUrl: string): string {
  if (!rawUrl) return "";
  return rawUrl.trim().replace(/&(?!(amp|lt|gt|quot|apos);)/g, "&amp;");
}

export default async function sitemap(): Promise<any> {
  const baseUrl = getBaseUrl();

  const staticRoutes: MetadataRoute.Sitemap = [
    {
      url: baseUrl,
      lastModified: new Date(),
      changeFrequency: "daily",
      priority: 1.0,
    },
    {
      url: `${baseUrl}/restaurantes`,
      lastModified: new Date(),
      changeFrequency: "daily",
      priority: 0.95,
    },
    {
      url: `${baseUrl}/marketplace`,
      lastModified: new Date(),
      changeFrequency: "daily",
      priority: 0.9,
    },
    {
      url: `${baseUrl}/catalogos`,
      lastModified: new Date(),
      changeFrequency: "weekly",
      priority: 0.85,
    },
    {
      url: `${baseUrl}/ctalo`,
      lastModified: new Date(),
      changeFrequency: "daily",
      priority: 0.9,
    },
    {
      url: `${baseUrl}/blog`,
      lastModified: new Date(),
      changeFrequency: "weekly",
      priority: 0.85,
    },
    ...getAllBlogPosts().map((post) => ({
      url: `${baseUrl}/blog/${post.slug}`,
      lastModified: new Date(post.updatedAt),
      changeFrequency: "weekly" as const,
      priority: 0.8,
    })),
    {
      url: `${baseUrl}/faq`,
      lastModified: new Date(),
      changeFrequency: "weekly",
      priority: 0.8,
    },
    {
      url: `${baseUrl}/registro`,
      lastModified: new Date(),
      changeFrequency: "monthly",
      priority: 0.7,
    },
    {
      url: `${baseUrl}/login`,
      lastModified: new Date(),
      changeFrequency: "monthly",
      priority: 0.5,
    },
    {
      url: `${baseUrl}/terminos`,
      lastModified: new Date(),
      changeFrequency: "yearly",
      priority: 0.3,
    },
    {
      url: `${baseUrl}/privacidad`,
      lastModified: new Date(),
      changeFrequency: "yearly",
      priority: 0.3,
    },
  ];

  // Dynamic restaurant menu routes & active GEO routes
  try {
    const restaurants = await prismaTenant.restaurant.findMany({
      where: {
        isSuspended: false,
      },
      select: {
        slug: true,
        name: true,
        customLabels: true,
        businessType: true,
        province: true,
        city: true,
        locality: true,
        logoUrl: true,
        coverUrl: true,
        updatedAt: true,
        dishes: {
          where: { isVisible: true },
          select: {
            id: true,
            name: true,
            imageUrl: true,
            updatedAt: true,
          },
        },
      },
    });

    // Identify active provinces & cities with published restaurants
    const activeProvinceSlugs = new Set<string>();
    const activeCitySlugs = new Set<string>();

    restaurants.forEach((r) => {
      let provName = r.province;
      let cityName = r.city;

      // Fallback: parse locality string if province/city fields are empty
      if (!provName || !cityName) {
        if (r.locality) {
          const parts = r.locality.split(" | ");
          if (parts.length >= 2) {
            provName = provName || parts[0];
            cityName = cityName || parts[1];
          } else {
            const commaParts = r.locality.split(", ");
            if (commaParts.length >= 2) {
              cityName = cityName || commaParts[0];
              provName = provName || commaParts[1];
            }
          }
        }
      }

      if (provName) {
        const provSlug = normalizeSlug(provName);
        activeProvinceSlugs.add(provSlug);

        if (cityName) {
          const citySlug = normalizeSlug(cityName);
          activeCitySlugs.add(`${provSlug}/${citySlug}`);
        }
      }
    });

    // Geographic directory routes: ONLY indexable if published restaurants exist!
    const geoRoutes: MetadataRoute.Sitemap = [];
    Object.entries(ecuadorData).forEach(([prov, cities]) => {
      const provSlug = normalizeSlug(prov);
      if (activeProvinceSlugs.has(provSlug)) {
        geoRoutes.push({
          url: `${baseUrl}/restaurantes/${provSlug}`,
          lastModified: new Date(),
          changeFrequency: "weekly",
          priority: 0.85,
        });
      }

      cities.forEach((city) => {
        const citySlug = normalizeSlug(city);
        if (activeCitySlugs.has(`${provSlug}/${citySlug}`)) {
          geoRoutes.push({
            url: `${baseUrl}/restaurantes/${provSlug}/${citySlug}`,
            lastModified: new Date(),
            changeFrequency: "weekly",
            priority: 0.8,
          });
        }
      });
    });

    const restaurantRoutes: any[] = [];

    restaurants.forEach((r) => {
      const images: string[] = [];
      const logo = resolvePublicImageUrl(r.logoUrl);
      const cover = resolvePublicImageUrl(r.coverUrl);
      if (logo) images.push(logo);
      if (cover) images.push(cover);

      const vertical = resolveBusinessVertical(r);
      if (vertical === "retail") {
        restaurantRoutes.push({
          url: `${baseUrl}/ctalo/${r.slug}`,
          lastModified: r.updatedAt,
          changeFrequency: "daily",
          priority: 0.9,
          images: images.length > 0 ? images : undefined,
        });
        return;
      }

      restaurantRoutes.push({
        url: `${baseUrl}/${r.slug}`,
        lastModified: r.updatedAt,
        changeFrequency: "daily",
        priority: 0.9,
        images: images.length > 0 ? images : undefined,
      });

      // Include dishes that have valid public images
      (r.dishes || []).forEach((dish: any) => {
        const dishImage = resolvePublicImageUrl(dish.imageUrl);
        if (dishImage) {
          const dishSlug = normalizeSlug(dish.name);
          restaurantRoutes.push({
            url: `${baseUrl}/${r.slug}/${dishSlug}`,
            lastModified: dish.updatedAt,
            changeFrequency: "weekly",
            priority: 0.7,
            images: [dishImage],
          });
        }
      });
    });

    const allRoutes = [...staticRoutes, ...geoRoutes, ...restaurantRoutes];
    return allRoutes.map((route: any) => ({
      ...route,
      url: sanitizeUrl(route.url),
      ...(Array.isArray(route.images)
        ? { images: route.images.map((img: string) => sanitizeUrl(img)) }
        : {}),
    })) as any;
  } catch (error) {
    console.warn("[Sitemap Warning] Error loading restaurants for sitemap:", error);
    return staticRoutes.map((route) => ({
      ...route,
      url: sanitizeUrl(route.url),
    }));
  }
}
