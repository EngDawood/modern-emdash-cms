import { describe, it, expect } from "vitest";
import {
	assignCategories,
	buildPublishPayload,
	DEFAULT_FIELD_MAP,
	unassignableCategories,
} from "./output.js";
import type { Source, FeedItem, OutputProfile } from "./types.js";

/**
 * EmDash turns every payload key into a literal SQL column
 * (ContentRepository.create → INSERT INTO ec_<collection> (...keys)), so a
 * payload key that is not a column fails the whole insert. These are the real
 * writable columns, read from D1; `title`/`slug`/`status`/`published_at` are
 * handled by EmDash itself and `seo` is split off before columns are built.
 */
const POSTS_COLUMNS = new Set(["title", "featured_image", "content", "excerpt"]);
const JOBS_COLUMNS = new Set([
	"img",
	"job_posting",
	"deadline",
	"locations",
	"summary",
	"job_descriptions",
	"title",
	"original_url",
]);

/** Keys EmDash consumes before it maps anything onto columns. */
const NON_COLUMN_KEYS = new Set(["slug", "status", "publishedAt", "seo"]);

const source: Source = {
	name: "Yemen-jobs",
	url: "https://jobs.engdawood.com/rss.xml",
	slug: "jobs",
} as Source;

const item: FeedItem = {
	sourceId: "src_1",
	guid: "g1",
	title: "Field Coordinator",
	url: "https://example.com/job/1",
	content: "<p>Run the field office.</p>",
	summary: "Runs the field office.",
	excerpt: "Runs the field office.",
	imageUrl: "https://example.com/a.png",
	publishedAt: "2026-08-01T00:00:00.000Z",
	author: { name: "HR Yemen" },
	mediaType: "article",
	importedAt: "2026-08-01T00:00:00.000Z",
	status: "approved",
} as FeedItem;

function profile(overrides: Partial<OutputProfile>): OutputProfile {
	return {
		name: "p",
		mode: "publish",
		collection: "posts",
		status: "published",
		requireApproval: false,
		slugPattern: "{itemSlug}",
		bodySource: "original",
		excerptSource: "summary",
		createdAt: "",
		updatedAt: "",
		...overrides,
	};
}

/** Keys that would be written as columns on the target collection. */
function columnKeys(payload: Record<string, unknown>): string[] {
	return Object.keys(payload).filter((k) => !NON_COLUMN_KEYS.has(k));
}

describe("buildPublishPayload", () => {
	it("emits only real columns for posts using the default field map", () => {
		const payload = buildPublishPayload({ source, item, profile: profile({ collection: "posts" }) });

		for (const key of columnKeys(payload)) {
			expect(POSTS_COLUMNS, `"${key}" is not a column on ec_posts`).toContain(key);
		}
		expect(payload.content).toBeDefined();
		expect(payload.excerpt).toBe("Runs the field office.");
	});

	it("emits only real columns for jobs using an explicit field map", () => {
		const payload = buildPublishPayload({
			source,
			item,
			profile: profile({
				collection: "jobs",
				fieldMap: {
					job_descriptions: "body",
					summary: "summary",
					original_url: "url",
					img: "image",
					deadline: "publishedAt",
					job_posting: "publishedAt",
					locations: "customField",
				},
			}),
		});

		for (const key of columnKeys(payload)) {
			expect(JOBS_COLUMNS, `"${key}" is not a column on ec_jobs`).toContain(key);
		}
		// jobs requires these three; a missing one is a NOT NULL failure.
		expect(payload.job_descriptions).toBeDefined();
		expect(payload.original_url).toBe("https://example.com/job/1");
		expect(payload.deadline).toBe("2026-08-01T00:00:00.000Z");
		// One token may feed two columns.
		expect(payload.job_posting).toBe(payload.deadline);
	});

	// The regression: hardcoded jobs aliases were injected into every payload,
	// which broke posts outright and — once `data` joined them — jobs too.
	it("never injects jobs fields into a collection that has no field map", () => {
		const payload = buildPublishPayload({ source, item, profile: profile({ collection: "posts" }) });

		for (const leaked of ["job_descriptions", "original_url", "deadline", "job_posting", "data", "meta", "categories", "author"]) {
			expect(payload).not.toHaveProperty(leaked);
		}
	});

	it("ignores mapped fields the publisher already owns", () => {
		const payload = buildPublishPayload({
			source,
			item,
			profile: profile({ fieldMap: { slug: "url", status: "author", content: "body" } }),
		});

		expect(payload.slug).toBe("field-coordinator");
		expect(payload.status).toBe("published");
		expect(payload.content).toBeDefined();
	});

	it("omits a mapped field whose value is absent rather than writing undefined", () => {
		const bare = { ...item, imageUrl: undefined, author: undefined } as FeedItem;
		const payload = buildPublishPayload({
			source,
			item: bare,
			profile: profile({ collection: "jobs", fieldMap: { img: "image", locations: "customField" } }),
		});

		expect(payload).not.toHaveProperty("img");
		expect(payload).not.toHaveProperty("locations");
	});

	it("falls back to the default field map when fieldMap is empty", () => {
		const payload = buildPublishPayload({ source, item, profile: profile({ fieldMap: {} }) });

		expect(Object.keys(DEFAULT_FIELD_MAP).every((k) => k in payload)).toBe(true);
	});
});

describe("unassignableCategories", () => {
	it("combines profile defaults with feed categories, trimmed and deduped", () => {
		const withCats = { ...item, categories: [" Yemen ", "jobs", "YEMEN", ""] } as FeedItem;
		expect(
			unassignableCategories(profile({ defaultCategories: ["news", "Jobs"] }), withCats),
		).toEqual(["news", "Jobs", "Yemen"]);
	});

	it("excludes feed categories when mapping is switched off", () => {
		const withCats = { ...item, categories: ["yemen"] } as FeedItem;
		expect(
			unassignableCategories(
				profile({ defaultCategories: ["news"], mapFeedCategories: false }),
				withCats,
			),
		).toEqual(["news"]);
	});

	it("is empty when nothing is configured and the item has no categories", () => {
		expect(unassignableCategories(profile({}), item)).toEqual([]);
		expect(unassignableCategories(profile({ defaultCategories: [" ", ""] }), item)).toEqual([]);
	});
});

describe("assignCategories", () => {
	const terms = [
		{ id: "term_news", slug: "news", label: "News" },
		{ id: "term_web", slug: "web-design", label: "Web Design" },
	];

	function ctxWith(overrides: Record<string, unknown> = {}) {
		const calls: unknown[][] = [];
		const warnings: unknown[][] = [];
		const ctx = {
			log: {
				warn: (...args: unknown[]) => warnings.push(args),
				info: () => {},
				error: () => {},
				debug: () => {},
			},
			taxonomies: {
				getAll: async () => [{ name: "category", collections: ["posts", "projects"] }],
				getTerms: async () => terms,
				addEntryTerms: async (...args: unknown[]) => {
					calls.push(args);
					return terms;
				},
				...overrides,
			},
		};
		return { ctx: ctx as never, calls, warnings };
	}

	it("resolves defaults + feed categories by slug/label and assigns term ids", async () => {
		const { ctx, calls } = ctxWith();
		const withCats = { ...item, categories: ["Web Design"] } as FeedItem;
		const result = await assignCategories(
			ctx,
			profile({ defaultCategories: ["NEWS"] }),
			withCats,
			"entry_1",
		);
		expect(result).toEqual({ assigned: ["NEWS", "Web Design"], unresolved: [] });
		expect(calls).toEqual([["posts", "entry_1", "category", ["term_news", "term_web"]]]);
	});

	it("assigns nothing when mapping is off and no defaults are set", async () => {
		const { ctx, calls } = ctxWith();
		const withCats = { ...item, categories: ["news"] } as FeedItem;
		const result = await assignCategories(
			ctx,
			profile({ mapFeedCategories: false }),
			withCats,
			"entry_1",
		);
		expect(result).toEqual({ assigned: [], unresolved: [] });
		expect(calls).toEqual([]);
	});

	it("warns naming unresolvable categories but still assigns the rest", async () => {
		const { ctx, calls, warnings } = ctxWith();
		const result = await assignCategories(
			ctx,
			profile({ defaultCategories: ["news", "no-such-term"] }),
			item,
			"entry_1",
		);
		expect(result).toEqual({ assigned: ["news"], unresolved: ["no-such-term"] });
		expect(calls).toEqual([["posts", "entry_1", "category", ["term_news"]]]);
		expect(JSON.stringify(warnings)).toContain("no-such-term");
	});

	it("falls back to a warning when taxonomy write access is unavailable", async () => {
		const warnings: unknown[][] = [];
		const ctx = {
			log: { warn: (...args: unknown[]) => warnings.push(args) },
		} as never;
		const result = await assignCategories(
			ctx,
			profile({ defaultCategories: ["news"] }),
			item,
			"entry_1",
		);
		expect(result).toEqual({ assigned: [], unresolved: ["news"] });
		expect(JSON.stringify(warnings)).toContain("news");
	});

	it("warns and assigns nothing when category is not attached to the collection", async () => {
		const { ctx, calls, warnings } = ctxWith();
		const result = await assignCategories(
			ctx,
			profile({ collection: "jobs", defaultCategories: ["news"] }),
			item,
			"entry_1",
		);
		expect(result).toEqual({ assigned: [], unresolved: ["news"] });
		expect(calls).toEqual([]);
		expect(JSON.stringify(warnings)).toContain("jobs");
	});

	it("never throws when assignment itself fails", async () => {
		const { ctx, warnings } = ctxWith({
			addEntryTerms: async () => {
				throw new Error("boom");
			},
		});
		const result = await assignCategories(
			ctx,
			profile({ defaultCategories: ["news"] }),
			item,
			"entry_1",
		);
		expect(result).toEqual({ assigned: [], unresolved: ["news"] });
		expect(JSON.stringify(warnings)).toContain("boom");
	});
});
