import { SITE_ORIGIN } from "../site";
import type { APIRoute } from "astro";
import { getSiteSettings } from "emdash";
import { collectFeedEntries } from "../utils/feed";
import { listRoutableCollections } from "../utils/routable-collection";

export const GET: APIRoute = async ({ site, url }) => {
	const siteUrl = SITE_ORIGIN;
	const settings = await getSiteSettings();
	const siteTitle = settings?.title || "Studio";
	const siteDescription = settings?.tagline || "Design & Development";

	// Collections added in the admin, served by the catch-all routes.
	const dynamic = await listRoutableCollections().catch(() => []);

	const [projects, posts, ...others] = await Promise.all([
		collectFeedEntries("projects", "/projects", siteUrl, 20),
		collectFeedEntries("posts", "/blog", siteUrl, 20),
		...dynamic.map((c) => collectFeedEntries(c.slug, `/${c.slug}`, siteUrl, 20)),
	]);

	const items = [...projects, ...posts, ...others.flat()]
		.sort((a, b) => b.pubDate.getTime() - a.pubDate.getTime())
		.map(
			(entry) => `    <item>
      <title>${escapeXml(entry.title)}</title>
      <link>${entry.url}</link>
      <guid isPermaLink="true">${entry.url}</guid>
      <pubDate>${entry.pubDate.toUTCString()}</pubDate>
      <description xml:lang="${entry.locale}">${escapeXml(entry.description)}</description>
    </item>`,
		)
		.join("\n");

	const rss = `<?xml version="1.0" encoding="UTF-8"?>
<rss version="2.0" xmlns:atom="http://www.w3.org/2005/Atom">
  <channel>
    <title>${escapeXml(siteTitle)}</title>
    <description>${escapeXml(siteDescription)}</description>
    <link>${siteUrl}</link>
    <atom:link href="${siteUrl}/rss.xml" rel="self" type="application/rss+xml"/>
    <!-- Bilingual feed: each item carries its own xml:lang. -->
    <language>ar</language>
    <lastBuildDate>${new Date().toUTCString()}</lastBuildDate>
${items}
  </channel>
</rss>`;

	return new Response(rss, {
		headers: {
			"Content-Type": "application/rss+xml; charset=utf-8",
			"Cache-Control": "public, max-age=3600",
		},
	});
};

const XML_ESCAPE_PATTERNS = [
	[/&/g, "&amp;"],
	[/</g, "&lt;"],
	[/>/g, "&gt;"],
	[/"/g, "&quot;"],
	[/'/g, "&apos;"],
] as const;

function escapeXml(str: string): string {
	let result = str;
	for (const [pattern, replacement] of XML_ESCAPE_PATTERNS) {
		result = result.replace(pattern, replacement);
	}
	return result;
}
