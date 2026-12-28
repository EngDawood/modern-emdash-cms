import handler from "@astrojs/cloudflare/entrypoints/server";
import { EmDashMCP, handleMcp, handleProtectedResourceMetadata, RESOURCE_METADATA_PATH } from "./mcp";
import { SITE_ORIGIN } from "./site";

interface WorkerEnv extends Cloudflare.Env {
	MCP_OBJECT: DurableObjectNamespace<EmDashMCP>;
	CF_VERSION_METADATA: WorkerVersionMetadata;
}

export { PluginBridge } from "@emdash-cms/cloudflare/sandbox";
export { EmDashMCP };

const CMS_HOST = "cms.engdawood.com";
const WWW_HOST = `www.${new URL(SITE_ORIGIN).hostname}`;
// engdawood.com keeps serving the site until it is forwarded to the new domain.
const SITE_HOSTS = new Set(["dwdlab.dev", "engdawood.com", "www.engdawood.com"]);
const MAGIC_LINK_VERIFY_PATH = "/_emdash/api/auth/magic-link/verify";

// `caches.default` is a Cloudflare Workers runtime API not present on the DOM `CacheStorage` type.
const edgeCache = (caches as unknown as { default: Cache }).default;

// Serve a cached page as "fresh" for this long; after it, refresh in the background (SWR).
const FRESH_TTL_MS = 60_000;
// Keep the (possibly stale) copy available in the edge cache for this long so SWR can serve it.
const EDGE_MAX_AGE_S = 86_400;

// Render via Astro and store the result in the edge cache. Returns the rendered response.
async function renderAndStore(
	request: Request,
	env: WorkerEnv,
	ctx: ExecutionContext,
	cacheKey: Request,
): Promise<Response> {
	const response = await handler.fetch(request, env, ctx);
	if (response.status !== 200) return response;

	const toCache = new Response(response.body, response);
	toCache.headers.set("Cache-Control", `public, s-maxage=${EDGE_MAX_AGE_S}`);
	toCache.headers.set("X-Rendered-At", Date.now().toString());
	// Store without blocking the response to the client.
	ctx.waitUntil(edgeCache.put(cacheKey, toCache.clone()));
	return toCache;
}

// Pages name hashed CSS and JS files that exist only in their own deploy, so each
// deploy gets its own cache entries. Resized images do not depend on the deploy.
function getCacheKey(url: URL, env: WorkerEnv): Request {
	const key = new URL(url);
	if (url.pathname !== "/_image") {
		key.searchParams.set("__version", env.CF_VERSION_METADATA.id);
	}
	return new Request(key, { method: "GET" });
}

// The edge copy is refreshed and versioned, but a copy in the visitor's browser is
// neither: without this, Cloudflare tells browsers to keep pages for 4 hours.
function forBrowser(response: Response): Response {
	if (!response.headers.get("Content-Type")?.startsWith("text/html")) return response;
	const page = new Response(response.body, response);
	page.headers.set("Cache-Control", "public, max-age=0, must-revalidate");
	return page;
}

export default {
	async fetch(request: Request, env: WorkerEnv, ctx: ExecutionContext) {
		const url = new URL(request.url);

		if (url.hostname === WWW_HOST) {
			return Response.redirect(`${SITE_ORIGIN}${url.pathname}${url.search}`, 301);
		}

		// The admin lives on the CMS subdomain; the public site stays on the apex.
		// Only the admin UI redirects: /_emdash/api/* is still called from public pages.
		if (url.hostname === CMS_HOST) {
			const isCmsPath =
				url.pathname.startsWith("/_emdash/") ||
				url.pathname === "/mcp" ||
				url.pathname.startsWith("/.well-known/");
			if (!isCmsPath) {
				return url.pathname === "/"
					? Response.redirect(`${url.origin}/_emdash/admin`, 302)
					: Response.redirect(`${SITE_ORIGIN}${url.pathname}${url.search}`, 301);
			}
		} else if (
			SITE_HOSTS.has(url.hostname) &&
			(url.pathname.startsWith("/_emdash/admin") || url.pathname === MAGIC_LINK_VERIFY_PATH)
		) {
			// Emails link to siteUrl (engdawood.com). Verifying there would set the session
			// cookie on the wrong host, so hand the link to the CMS host unused.
			return Response.redirect(`https://${CMS_HOST}${url.pathname}${url.search}`, 302);
		}

		if (url.pathname === "/mcp") {
			return handleMcp(request, env, ctx);
		}

		if (url.pathname === RESOURCE_METADATA_PATH) {
			return handleProtectedResourceMetadata(request);
		}

		// Only cache GET requests from unauthenticated users
		const isGet = request.method === "GET";
		const hasSession = request.headers.get("Cookie")?.includes("astro-session");
		const isApiOrAdmin = url.pathname.startsWith("/_emdash/");

		if (isGet && !hasSession && !isApiOrAdmin) {
			const cacheKey = getCacheKey(url, env);
			const cached = await edgeCache.match(cacheKey);

			if (cached) {
				// Stale-while-revalidate: always serve the cached copy instantly. If it's
				// older than FRESH_TTL_MS, kick off a background re-render so the next
				// visitor gets fresh content — the slow SSR never blocks a real request.
				const renderedAt = Number(cached.headers.get("X-Rendered-At") ?? "0");
				if (Date.now() - renderedAt > FRESH_TTL_MS) {
					ctx.waitUntil(renderAndStore(request, env, ctx, cacheKey));
				}
				return forBrowser(cached);
			}

			// Cold cache (first request / after eviction): render and store.
			return forBrowser(await renderAndStore(request, env, ctx, cacheKey));
		}

		return handler.fetch(request, env, ctx);
	},

	async email(
		message: {
			readonly from: string;
			readonly to: string;
			readonly raw: ReadableStream<Uint8Array>;
			readonly rawSize: number;
			setReject(reason: string): void;
		},
		env: WorkerEnv,
		ctx: ExecutionContext,
	): Promise<void> {
		const inboundSecret = await env.SESSION.get("settings:inboundSecret");
		if (!inboundSecret) {
			console.error("[worker:email] settings:inboundSecret not set in KV");
			message.setReject("Receiver not configured");
			return;
		}

		const rawMime = await new Response(message.raw).text();

		const response = await env.SELF.fetch("http://localhost/_emdash/api/plugins/emdash-inbox/inbound", {
			method: "POST",
			headers: {
				"Content-Type": "application/json",
				"X-Inbound-Secret": inboundSecret,
				"X-EmDash-Request": "1",
			},
			body: JSON.stringify({ rawMime }),
		});

		if (!response.ok) {
			const body = await response.text().catch(() => "<no body>");
			console.error(`[worker:email] inbound forward failed: ${response.status} ${body}`);
			message.setReject(`Ingest failed: ${response.status}`);
		}
	},
};
