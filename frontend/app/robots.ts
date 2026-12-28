import type { MetadataRoute } from "next";

const SITE_URL = (
  process.env.NEXT_PUBLIC_SITE_URL || "https://samvadai.app"
).replace(/\/+$/, "");

export default function robots(): MetadataRoute.Robots {
  return {
    rules: [
      {
        userAgent: "*",
        allow: ["/", "/documents", "/architecture", "/analytics", "/faq", "/contact", "/privacy", "/terms"],
        disallow: ["/auth/", "/settings", "/share/", "/api/", "/verify-email", "/reset-password"],
      },
    ],
    sitemap: `${SITE_URL}/sitemap.xml`,
  };
}
