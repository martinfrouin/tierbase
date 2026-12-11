import type { MetadataRoute } from "next";
import { SITE_URL } from "@/lib/site";

// AI training crawlers fetch every page and send no visitors back. Assistant and AI search bots (ChatGPT-User,
// OAI-SearchBot, PerplexityBot, Claude-User…) stay allowed: they fetch a page when someone asks, and link to it.
const AI_BOTS = [
  "GPTBot",
  "ClaudeBot",
  "anthropic-ai",
  "CCBot",
  "Bytespider",
  "Google-Extended",
  "Applebot-Extended",
  "meta-externalagent",
  "Amazonbot",
  "cohere-ai",
  "Diffbot",
  "omgili",
  "Timpibot",
  "ImagesiftBot",
];

const PRIVATE_PATHS = ["/reading/tierlist$", "/games/tierlist$", "/restore", "/*/ranking?*q="];

export default function robots(): MetadataRoute.Robots {
  return {
    rules: [
      {
        userAgent: "*",
        allow: "/",
        // Personal pages depend on the visitor's cookie. Shared tier lists (/tierlist/<id>) stay crawlable so X and
        // others can fetch their preview card; they are noindex instead. Ranking searches are endless variations of
        // pages crawlers already have.
        disallow: PRIVATE_PATHS,
      },
      // A bot with its own group ignores the "*" one, so the private paths are repeated
      { userAgent: "meta-webindexer", allow: "/", disallow: [...PRIVATE_PATHS, "/*/opengraph-image"] },
      { userAgent: "AhrefsBot", disallow: "/" },
      { userAgent: AI_BOTS, disallow: "/" },
    ],
    sitemap: `${SITE_URL}/sitemap.xml`,
  };
}
