import type { MetadataRoute } from "next";

/** Only pages anyone can open without signing in. */
export const PUBLIC_PAGES = ["/", "/signup", "/login", "/privacy", "/terms", "/data-deletion"] as const;

export default function sitemap(): MetadataRoute.Sitemap {
  return PUBLIC_PAGES.map((page) => ({ url: `https://voom.today${page === "/" ? "" : page}` }));
}
