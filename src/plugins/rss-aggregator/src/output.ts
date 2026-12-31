/**
 * Output publisher for the RSS Aggregator plugin.
 * Builds content-entry payloads from Output Profiles and publishes them via ctx.content.
 * No Node APIs — safe for Cloudflare Workers runtime.
 */

import type { PluginContext } from "emdash";
import type { Source, FeedItem, OutputProfile, PluginSettings, Agent, FieldToken } from "./types.js";
import { RESERVED_PAYLOAD_KEYS } from "./types.js";
import { agents } from "./utils.js";
import { slugify, resolveTemplate } from "./template.js";
import { htmlToPortableText } from "./html-parser.js";

export interface PublishResult {
	action: "internal" | "created" | "updated" | "skipped";
	contentId?: string;
	error?: string;
}

/**
 * Used when a profile declares no fieldMap. Matches the shape EmDash seeds for
 * `posts`, which is the only collection layout we can assume exists.
 */
export const DEFAULT_FIELD_MAP: Record<string, FieldToken> = {
	content: "body",
	excerpt: "excerpt",
};

/**
 * Pure: build the content-entry payload from a profile + item + source.
 * `outputsByAgentName` maps each custom agent's NAME to its produced text,
 * making it available as `{output.<agentName>}` in the footer template.
 *
 * The returned object contains ONLY keys that are safe to write: the payload
 * keys EmDash consumes itself (`slug`, `status`, `publishedAt`, `seo`), the
 * always-present `title`, and whatever the profile's fieldMap names. Every
 * other key would become a literal SQL column — see the note on
 * `OutputProfile.fieldMap`.
 */
export function buildPublishPayload(opts: {
	source: Source;
	item: FeedItem;
	profile: OutputProfile;
	outputsByAgentName?: Record<string, string>;
}): Record<string, unknown> {
	const { source, item, profile, outputsByAgentName = {} } = opts;

	// ── Slug ──────────────────────────────────────────────────────────────
	const sourceSlug = source.slug || slugify(source.name);
	const itemSlug = slugify(item.title);
	const slug = resolveTemplate(profile.slugPattern || "{itemSlug}", { itemSlug, sourceSlug });

	// ── Body ──────────────────────────────────────────────────────────────
	let body: string;
	switch (profile.bodySource) {
		case "rewrite":
			body = item.rewrittenContent ?? item.content ?? "";
			break;
		case "summary":
			body = item.summary ?? item.content ?? "";
			break;
		case "original":
		default:
			body = item.content ?? "";
			break;
	}

	// ── Footer ────────────────────────────────────────────────────────────
	const agentTokens: Record<string, string> = {};
	for (const [name, text] of Object.entries(outputsByAgentName)) {
		agentTokens[`output.${name}`] = text;
	}

	const footerTokens: Record<string, string> = {
		sourceName: source.name,
		sourceUrl: source.url,
		originalUrl: item.url,
		originalTitle: item.title,
		author: item.author?.name ?? "",
		publishedAt: item.publishedAt,
		summary: item.summary ?? "",
		sourceSlug,
		itemSlug,
		...agentTokens,
	};

	const footer = profile.footerTemplate
		? resolveTemplate(profile.footerTemplate, footerTokens)
		: "";

	const finalBody = body + (footer ? "\n" + footer : "");

	// ── Excerpt ───────────────────────────────────────────────────────────
	let excerpt: string | undefined;
	switch (profile.excerptSource) {
		case "summary":
			excerpt = item.summary;
			break;
		case "original":
			excerpt = item.excerpt;
			break;
		case "none":
		default:
			excerpt = undefined;
			break;
	}

	// ── SEO ───────────────────────────────────────────────────────────────
	// EmDash splits `seo` out of the payload before touching columns, so it is
	// always safe to send regardless of the target collection's fields.
	const seo = {
		title: item.title,
		description: excerpt ?? item.summary ?? item.excerpt ?? "",
		image: item.imageUrl ?? null,
		canonical: item.url ?? null,
		noIndex: false,
	};

	// ── Payload ───────────────────────────────────────────────────────────
	const payload: Record<string, unknown> = {
		title: item.title,
		slug,
		status: profile.status,
		publishedAt: item.publishedAt,
		seo,
	};

	const fieldMap =
		profile.fieldMap && Object.keys(profile.fieldMap).length > 0
			? profile.fieldMap
			: DEFAULT_FIELD_MAP;

	for (const [field, token] of Object.entries(fieldMap)) {
		if (RESERVED_PAYLOAD_KEYS.has(field)) continue;
		const value = resolveFieldToken(token, field, { source, item, finalBody, excerpt });
		if (value !== undefined) payload[field] = value;
	}

	return payload;
}

/** Pure: produce the value a single mapped field should receive. */
function resolveFieldToken(
	token: FieldToken,
	field: string,
	v: { source: Source; item: FeedItem; finalBody: string; excerpt: string | undefined },
): unknown {
	switch (token) {
		case "body":
			return htmlToPortableText(v.finalBody);
		case "summary":
			return v.item.summary === undefined ? undefined : htmlToPortableText(v.item.summary);
		case "excerpt":
			return v.excerpt;
		case "url":
			return v.item.url;
		case "image":
			return v.item.imageUrl;
		case "publishedAt":
			return v.item.publishedAt;
		case "author":
			return v.item.author?.name;
		case "sourceName":
			return v.source.name;
		case "customField":
			return v.item.customFields?.[field];
		default:
			return undefined;
	}
}

/**
 * Pure: the categories a publish wants to assign — the profile's defaults
 * plus, unless mapping is switched off, the item's feed categories.
 * Trimmed, blanks dropped, duplicates removed case-insensitively (slugs are
 * case-insensitive), first spelling kept.
 * (Name kept from when these could not be assigned at all.)
 */
export function unassignableCategories(profile: OutputProfile, item: FeedItem): string[] {
	const wanted = [...(profile.defaultCategories ?? [])];
	if (profile.mapFeedCategories !== false) wanted.push(...(item.categories ?? []));

	const seen = new Set<string>();
	const categories: string[] = [];
	for (const raw of wanted) {
		const category = raw.trim();
		if (!category) continue;
		const key = category.toLowerCase();
		if (seen.has(key)) continue;
		seen.add(key);
		categories.push(category);
	}
	return categories;
}

/** Taxonomy the profile's categories resolve against (seed: "category"). */
export const CATEGORY_TAXONOMY = "category";

export interface AssignCategoriesResult {
	/** Wanted categories that resolved to a term and were assigned. */
	assigned: string[];
	/** Wanted categories that could not be assigned (warned, never silent). */
	unresolved: string[];
}

/**
 * Assign the profile's categories to a published entry as real taxonomy
 * terms, via `ctx.taxonomies.addEntryTerms` (capability `taxonomies:write`,
 * present in emdash 1.4.0; assignment is an idempotent set delta, so
 * re-publishing an entry preserves terms assigned by hand).
 *
 * Resolution is lookup-only: a wanted category matches an existing term by
 * id, slug (or slugified spelling), or label, case-insensitively. Missing
 * terms are NOT created — feed categories are untrusted input and there is
 * no profile opt-in for term creation yet — they are warned about by name.
 * Never throws: a taxonomy failure must not lose the published entry.
 */
export async function assignCategories(
	ctx: PluginContext,
	profile: OutputProfile,
	item: FeedItem,
	contentId: string,
): Promise<AssignCategoriesResult> {
	const wanted = unassignableCategories(profile, item);
	if (wanted.length === 0) return { assigned: [], unresolved: [] };

	const taxonomies = ctx.taxonomies;
	if (!taxonomies?.getTerms || !taxonomies.addEntryTerms) {
		ctx.log.warn(
			"Categories are configured but cannot be assigned: no taxonomy write access (taxonomies:write not granted). Published entry will have no terms.",
			{ profile: profile.name, collection: profile.collection, categories: wanted },
		);
		return { assigned: [], unresolved: wanted };
	}

	try {
		const defs = await taxonomies.getAll();
		const def = defs.find((d) => d.name === CATEGORY_TAXONOMY);
		if (!def || !def.collections.includes(profile.collection)) {
			ctx.log.warn(
				`Categories are configured but the "${CATEGORY_TAXONOMY}" taxonomy is not attached to this collection. Published entry will have no terms.`,
				{ profile: profile.name, collection: profile.collection, categories: wanted },
			);
			return { assigned: [], unresolved: wanted };
		}

		const terms = await taxonomies.getTerms(CATEGORY_TAXONOMY);
		const byKey = new Map<string, string>();
		for (const term of terms) {
			byKey.set(term.id, term.id);
			byKey.set(term.slug.toLowerCase(), term.id);
			byKey.set(term.label.toLowerCase(), term.id);
		}

		const assigned: string[] = [];
		const unresolved: string[] = [];
		const termIds: string[] = [];
		for (const category of wanted) {
			const termId =
				byKey.get(category) ??
				byKey.get(category.toLowerCase()) ??
				byKey.get(slugify(category));
			if (termId) {
				assigned.push(category);
				if (!termIds.includes(termId)) termIds.push(termId);
			} else {
				unresolved.push(category);
			}
		}

		if (unresolved.length > 0) {
			ctx.log.warn(
				"Some configured categories match no existing taxonomy term and were not assigned (terms are not auto-created).",
				{ profile: profile.name, collection: profile.collection, categories: unresolved },
			);
		}
		if (termIds.length === 0) return { assigned: [], unresolved };

		await taxonomies.addEntryTerms(profile.collection, contentId, CATEGORY_TAXONOMY, termIds);
		return { assigned, unresolved };
	} catch (err) {
		ctx.log.warn("Failed to assign categories; entry stays published without terms", {
			profile: profile.name,
			collection: profile.collection,
			contentId,
			categories: wanted,
			error: String(err),
		});
		return { assigned: [], unresolved: wanted };
	}
}

/**
 * Create or update a content entry, stripping unknown columns as a last
 * resort so one bad field cannot lose the whole entry.
 *
 * This is a safety net, not the mechanism: a correct `fieldMap` should never
 * reach it. Anything it strips is logged, because a silent strip is how the
 * jobs profile lost every write for six weeks.
 */
export async function writeContentEntry(
	ctx: PluginContext,
	collection: string,
	payload: Record<string, unknown>,
	existingId?: string,
): Promise<{ contentId?: string; created: boolean }> {
	// Without these the entry is meaningless, so a failure on them is fatal.
	const required = new Set(["title", "slug"]);
	let cur = { ...payload };
	const stripped = new Set<string>();

	while (true) {
		try {
			if (existingId) {
				await ctx.content!.update!(collection, existingId, cur);
				return { contentId: existingId, created: false };
			}
			const entry = await ctx.content!.create!(collection, cur);
			return { contentId: entry?.id, created: true };
		} catch (err) {
			const errMsg = String(err);
			const match =
				errMsg.match(/has no column named ([a-zA-Z0-9_]+)/i) ||
				errMsg.match(/no such column:?\s*(?:[a-zA-Z0-9_]+\.)?([a-zA-Z0-9_]+)/i);
			const field = match?.[1];

			if (!field || required.has(field) || stripped.has(field) || !(field in cur)) {
				throw err;
			}

			stripped.add(field);
			delete cur[field];
			ctx.log.warn("Dropped a field the target collection has no column for", {
				collection,
				field,
				hint: "Remove it from the output profile's field map, or add the field to the collection.",
			});
		}
	}
}

/**
 * Resolve custom-agent outputs for the source, build the payload, then
 * create or update the content entry via ctx.content.
 *
 * Never throws — returns `{ action: "skipped", error }` on any failure.
 */
export async function publishItem(
	ctx: PluginContext,
	settings: PluginSettings,
	opts: {
		source: Source;
		item: FeedItem;
		profile: OutputProfile | null;
		existingContentId?: string;
	},
): Promise<PublishResult> {
	const { source, item, profile, existingContentId } = opts;

	// Internal mode or no profile → nothing to publish.
	if (!profile || profile.mode === "internal") {
		return { action: "internal" };
	}

	try {
		// ── Resolve custom-agent outputs ──────────────────────────────────
		const outputsByAgentName: Record<string, string> = {};
		for (const agentId of source.aiAgentIds ?? []) {
			const agent = (await agents(ctx).get(agentId)) as Agent | null;
			if (!agent) continue;
			const produced = item.aiOutputs?.[agentId];
			if (produced !== undefined) {
				outputsByAgentName[agent.name] = produced;
			}
		}

		const payload = buildPublishPayload({ source, item, profile, outputsByAgentName });

		// ── Guard: content API must be available ──────────────────────────
		if (!ctx.content?.create || !ctx.content?.update) {
			return { action: "skipped", error: "no content write access" };
		}

		// ── Create or update ──────────────────────────────────────────────
		const written = await writeContentEntry(ctx, profile.collection, payload, existingContentId);
		const contentId = written.contentId;
		const action: "created" | "updated" = written.created ? "created" : "updated";

		// ── Categories → real taxonomy terms (never loses the entry) ─────
		if (contentId) await assignCategories(ctx, profile, item, contentId);

		if (contentId && profile.status === "published" && (ctx.content as any).publish) {
			try {
				await (ctx.content as any).publish(profile.collection, contentId, { publishedAt: item.publishedAt });
			} catch (pubErr) {
				ctx.log.warn("Failed to set live published revision", { contentId, error: String(pubErr) });
			}
		}

		return { action, contentId };

	} catch (err) {
		ctx.log.warn("publishItem failed", { sourceId: item.sourceId, guid: item.guid, error: String(err) });
		return { action: "skipped", error: String(err) };
	}
}
