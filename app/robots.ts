import type { MetadataRoute } from "next";

/** Search engines may read the public pages. The signed-in app and the API hold nothing for them. */
export default function robots(): MetadataRoute.Robots {
  return { rules: { userAgent: "*", allow: "/", disallow: ["/app/", "/api/", "/auth/"] }, sitemap: "https://voom.today/sitemap.xml" };
}
