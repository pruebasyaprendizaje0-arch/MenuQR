import type { Metadata } from "next";
import Link from "next/link";
import { ArrowLeft, BookOpen, Calendar, MapPin, ArrowRight } from "lucide-react";
import { getAllBlogPosts } from "@/lib/blog-posts";
import { getBaseUrl } from "@/lib/seo";

const baseUrl = getBaseUrl();

export const metadata: Metadata = {
  title: "Blog Gastronómico y Guías Locales | Ubícame Ecuador",
  description:
    "Guías semanales de gastronomía, menús digitales y comercios locales en Olón, Montañita y todo Ecuador (ES / EN).",
  alternates: {
    canonical: `${baseUrl}/blog`,
  },
  openGraph: {
    title: "Blog Gastronómico y Guías Locales | Ubícame",
    description:
      "Descubre dónde comer y cómo pedir directo en Olón, Montañita y Ecuador.",
    url: `${baseUrl}/blog`,
    type: "website",
  },
};

export default function BlogIndexPage() {
  const posts = getAllBlogPosts();

  return (
    <div className="min-h-screen bg-slate-950 text-slate-100">
      <header className="border-b border-slate-900 bg-slate-950/90 backdrop-blur sticky top-0 z-20">
        <div className="max-w-4xl mx-auto px-4 py-4 flex items-center justify-between gap-4">
          <Link
            href="/"
            className="inline-flex items-center gap-2 text-xs font-bold text-slate-400 hover:text-white transition"
          >
            <ArrowLeft className="w-4 h-4" />
            Volver a Ubícame
          </Link>
          <div className="flex items-center gap-3 text-xs">
            <Link href="/restaurantes" className="text-slate-300 hover:text-amber-400 font-semibold">
              Restaurantes
            </Link>
            <Link href="/ctalo" className="text-slate-300 hover:text-amber-400 font-semibold">
              Catálogos
            </Link>
          </div>
        </div>
      </header>

      <main className="max-w-4xl mx-auto px-4 py-10 space-y-8">
        <div className="space-y-3">
          <span className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full bg-amber-500/10 text-amber-400 border border-amber-500/20 text-xs font-bold">
            <BookOpen className="w-3.5 h-3.5" />
            Blog Semanal · ES / EN
          </span>
          <h1 className="text-3xl sm:text-4xl font-black text-white tracking-tight">
            Guías de Gastronomía y Comercio Local en Ecuador
          </h1>
          <p className="text-sm sm:text-base text-slate-400 max-w-2xl">
            Publicaciones semanales bilingües sobre dónde comer, comprar y pedir directo en Olón, Montañita y otras localidades.
          </p>
        </div>

        <div className="grid gap-5">
          {posts.map((post) => (
            <article
              key={post.slug}
              className="bg-slate-900/70 border border-slate-800 rounded-2xl p-6 hover:border-amber-500/40 transition space-y-3"
            >
              <div className="flex flex-wrap items-center gap-3 text-xs text-slate-400">
                <span className="px-2.5 py-0.5 rounded-full bg-emerald-500/10 text-emerald-300 border border-emerald-500/20 font-bold">
                  {post.category}
                </span>
                <span className="inline-flex items-center gap-1">
                  <MapPin className="w-3.5 h-3.5 text-amber-400" />
                  {post.location}
                </span>
                <span className="inline-flex items-center gap-1">
                  <Calendar className="w-3.5 h-3.5" />
                  {new Date(post.publishedAt).toLocaleDateString("es-EC", {
                    year: "numeric",
                    month: "short",
                    day: "numeric",
                  })}
                </span>
              </div>

              <h2 className="text-xl font-extrabold text-white">
                <Link href={`/blog/${post.slug}`} className="hover:text-amber-400 transition">
                  {post.title}
                </Link>
              </h2>
              <p className="text-xs font-semibold text-amber-300/80">{post.titleEn}</p>
              <p className="text-sm text-slate-300 leading-relaxed">{post.excerpt}</p>

              <div className="pt-1 flex items-center justify-between gap-2 flex-wrap">
                <div className="flex flex-wrap gap-1.5">
                  {post.tags.map((tag) => (
                    <span
                      key={tag}
                      className="text-[11px] px-2 py-0.5 rounded bg-slate-950 border border-slate-800 text-slate-400"
                    >
                      #{tag}
                    </span>
                  ))}
                </div>
                <Link
                  href={`/blog/${post.slug}`}
                  className="inline-flex items-center gap-1.5 text-xs font-bold text-amber-400 hover:text-amber-300"
                >
                  Leer artículo (ES / EN)
                  <ArrowRight className="w-3.5 h-3.5" />
                </Link>
              </div>
            </article>
          ))}
        </div>
      </main>
    </div>
  );
}
