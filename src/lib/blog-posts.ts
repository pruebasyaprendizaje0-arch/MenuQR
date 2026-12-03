export interface BlogPost {
  slug: string;
  title: string;
  titleEn: string;
  excerpt: string;
  excerptEn: string;
  publishedAt: string;
  updatedAt: string;
  author: string;
  category: string;
  location: string;
  tags: string[];
  coverImage?: string;
  content: string[];
  contentEn: string[];
}

export const BLOG_POSTS: BlogPost[] = [
  {
    slug: "donde-comer-en-olon-y-montanita-guia-gastronomica",
    title: "Dónde comer en Olón y Montañita: guía rápida de sabores costeros",
    titleEn: "Where to Eat in Olón & Montañita: Quick Coastal Food Guide",
    excerpt:
      "Recorrido semanal por la gastronomía de Olón y Montañita: mariscos frescos, cocina artesanal, cafeterías y pedidos directos sin intermediarios.",
    excerptEn:
      "Weekly guide to Olón and Montañita dining: fresh seafood, artisanal kitchens, cafes, and direct ordering without middlemen.",
    publishedAt: "2026-12-02T12:00:00-05:00",
    updatedAt: "2026-12-02T12:00:00-05:00",
    author: "Equipo Editorial Ubícame",
    category: "Gastronomía",
    location: "Olón y Montañita, Santa Elena",
    tags: ["Olón", "Montañita", "Gastronomía", "Menú Digital", "Santa Elena"],
    content: [
      "La Ruta del Spondylus reúne en pocos kilómetros dos de los destinos gastronómicos más dinámicos de la costa ecuatoriana: Olón y Montañita. Desde desayunos frente al mar hasta cenas artesanales, los locales de la zona combinan pesca del día, parrilla y cocina de autor.",
      "Para quienes visitan la zona en fin de semana o feriado, consultar el menú digital actualizado con precios reales y horarios de atención evita filas y sorpresas. En Ubícame puedes revisar qué locales están abiertos en ese momento, ver sus platos destacados y pedir para mesa, retiro o domicilio directo por WhatsApp.",
      "Cada semana iremos sumando rutas temáticas, recomendaciones por horario y fichas verificadas de restaurantes, cafeterías y tiendas locales en Santa Elena y todo Ecuador.",
    ],
    contentEn: [
      "Along Ecuador's Ruta del Spondylus, Olón and Montañita stand out as two of the liveliest coastal food hubs. From beachfront breakfasts to artisanal evening kitchens, local spots blend fresh daily catch, wood-fired grills, and coastal fusion.",
      "For travelers and weekend visitors, checking an up-to-date digital menu with real prices and live opening hours saves time. On Ubícame, you can see which places are open right now, browse dishes, and order directly for dine-in, pickup, or delivery via WhatsApp.",
      "Each week we will publish curated food routes, neighborhood highlights, and verified local guides across Santa Elena and Ecuador.",
    ],
  },
  {
    slug: "menu-digital-sin-comisiones-para-restaurantes-de-playa",
    title: "Cómo pedir comida directa en Montañita y Olón sin apps con comisiones",
    titleEn: "How to Order Food Directly in Montañita & Olón Without Delivery App Fees",
    excerpt:
      "Ventajas de usar menús digitales verificados con envío directo a cocina y WhatsApp para clientes y restaurantes locales.",
    excerptEn:
      "Why verified digital menus with direct kitchen dispatch and WhatsApp ordering benefit both diners and local restaurants.",
    publishedAt: "2026-12-02T12:30:00-05:00",
    updatedAt: "2026-12-02T12:30:00-05:00",
    author: "Equipo Editorial Ubícame",
    category: "Guía Local",
    location: "Montañita y Olón, Ecuador",
    tags: ["Delivery", "Montañita", "Olón", "Restaurantes", "WhatsApp"],
    content: [
      "En zonas turísticas de playa como Olón y Montañita, los comensales buscan rapidez desde el celular sin descargar aplicaciones pesadas ni pagar recargos ocultos.",
      "Con un menú QR conectado directamente al restaurante, el cliente elige sus platos y extras, confirma su método de pago (efectivo, transferencia o Deuna) y recibe un enlace de rastreo en vivo hasta la entrega.",
      "Para los dueños de restaurantes, mantener su catálogo, horarios y preguntas frecuentes actualizados mejora también su visibilidad en buscadores y asistentes de IA.",
    ],
    contentEn: [
      "In beach destinations like Olón and Montañita, diners want fast mobile ordering without heavy app downloads or hidden marketplace surcharges.",
      "With a direct digital menu connected straight to the restaurant kitchen, guests choose dishes and extras, pick their payment method, and follow live order tracking until delivery.",
      "For local restaurant owners, keeping menus, opening hours, and FAQs up to date also strengthens discovery on Google Maps and AI search engines.",
    ],
  },
];

export function getAllBlogPosts(): BlogPost[] {
  return [...BLOG_POSTS].sort(
    (a, b) => new Date(b.publishedAt).getTime() - new Date(a.publishedAt).getTime()
  );
}

export function getBlogPostBySlug(slug: string): BlogPost | undefined {
  return BLOG_POSTS.find((post) => post.slug === slug);
}

export function generateBlogArticleJsonLd(post: BlogPost, baseUrl: string) {
  const url = `${baseUrl}/blog/${post.slug}`;
  return {
    "@context": "https://schema.org",
    "@type": "Article",
    headline: post.title,
    alternativeHeadline: post.titleEn,
    description: post.excerpt,
    datePublished: post.publishedAt,
    dateModified: post.updatedAt,
    inLanguage: ["es", "en"],
    author: {
      "@type": "Organization",
      name: post.author,
    },
    publisher: {
      "@type": "Organization",
      name: "Ubícame",
      url: baseUrl,
    },
    mainEntityOfPage: {
      "@type": "WebPage",
      "@id": url,
    },
    keywords: post.tags.join(", "),
  };
}
