import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { ArrowLeft, Calendar, MapPin, Globe } from "lucide-react";
import {
  generateBlogArticleJsonLd,
  getAllBlogPosts,
  getBlogPostBySlug,
} from "@/lib/blog-posts";
import { getBaseUrl } from "@/lib/seo";

const baseUrl = getBaseUrl();

export function generateStaticParams() {
  return getAllBlogPosts().map((post) => ({ slug: post.slug }));
}

export async function generateMetadata({
  params,
}: {
  params: Promise<{ slug: string }>;
}): Promise<Metadata> {
  const { slug } = await params;
  const post = getBlogPostBySlug(slug);
  if (!post) {
    return { title: "Artículo no encontrado | Ubícame" };
  }

  const canonical = `${baseUrl}/blog/${post.slug}`;
  return {
    title: `${post.title} | Blog Ubícame`,
    description: post.excerpt,
    keywords: post.tags,
    alternates: { canonical },
    openGraph: {
      title: post.title,
      description: post.excerpt,
      url: canonical,
      type: "article",
      publishedTime: post.publishedAt,
      modifiedTime: post.updatedAt,
    },
  };
}

export default async function BlogArticlePage({
  params,
}: {
  params: Promise<{ slug: string }>;
}) {
  const { slug } = await params;
  const post = getBlogPostBySlug(slug);
  if (!post) notFound();

  const articleJsonLd = generateBlogArticleJsonLd(post, baseUrl);

  return (
    <div className="min-h-screen bg-slate-950 text-slate-100">
      <script
        type="application/ld+json"
        dangerouslySetInnerHTML={{ __html: JSON.stringify(articleJsonLd).replace(/</g, "\\u003c") }}
      />

      <header className="border-b border-slate-900 bg-slate-950/90 backdrop-blur sticky top-0 z-20">
        <div className="max-w-3xl mx-auto px-4 py-4 flex items-center justify-between">
          <Link
            href="/blog"
            className="inline-flex items-center gap-2 text-xs font-bold text-slate-400 hover:text-white transition"
          >
            <ArrowLeft className="w-4 h-4" />
            Todos los artículos
          </Link>
          <Link
            href="/restaurantes"
            className="text-xs font-bold text-amber-400 hover:text-amber-300"
          >
            Explorar Restaurantes →
          </Link>
        </div>
      </header>

      <main className="max-w-3xl mx-auto px-4 py-10 space-y-8">
        <article className="space-y-6">
          <div className="space-y-3 border-b border-slate-800 pb-6">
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
                  month: "long",
                  day: "numeric",
                })}
              </span>
            </div>

            <h1 className="text-3xl sm:text-4xl font-black text-white leading-tight">
              {post.title}
            </h1>
            <p className="text-sm font-semibold text-amber-300">{post.titleEn}</p>
            <p className="text-xs text-slate-400">Por {post.author}</p>
          </div>

          <section className="space-y-4">
            <h2 className="text-xs uppercase tracking-wider font-black text-emerald-400">
              Español
            </h2>
            {post.content.map((paragraph, index) => (
              <p key={index} className="text-base text-slate-200 leading-relaxed">
                {paragraph}
              </p>
            ))}
          </section>

          <section className="space-y-4 border-t border-slate-800 pt-6">
            <h2 className="text-xs uppercase tracking-wider font-black text-amber-400 flex items-center gap-1.5">
              <Globe className="w-3.5 h-3.5" />
              English Version
            </h2>
            <p className="text-sm text-slate-400 italic">{post.excerptEn}</p>
            {post.contentEn.map((paragraph, index) => (
              <p key={index} className="text-base text-slate-300 leading-relaxed">
                {paragraph}
              </p>
            ))}
          </section>
        </article>
      </main>
    </div>
  );
}
