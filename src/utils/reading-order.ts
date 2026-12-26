import { formatMinutes, type Locale } from "../i18n/utils";
import { getReadingTime } from "./reading-time";

type Entry = { data: unknown };

/**
 * Position in a collection that reads in its own order (MCP lessons, skills).
 * Null for dated collections like the blog.
 */
export function readingOrder(entry: Entry): number | null {
	const data = entry.data as Record<string, unknown>;
	const order = data.lesson_number ?? data.order_number;
	return typeof order === "number" ? order : null;
}

/** Sort by reading order; entries without a number go last, in their given order. */
export function inReadingOrder<T extends Entry>(entries: T[]): T[] {
	return entries.toSorted(
		(a, b) => (readingOrder(a) ?? Number.MAX_SAFE_INTEGER) - (readingOrder(b) ?? Number.MAX_SAFE_INTEGER),
	);
}

/** A lesson or skill as a `DottedIndex` row. */
export function indexRow(entry: Entry, href: string, locale: Locale) {
	const data = entry.data as {
		title: string;
		reading_minutes?: number;
		content?: Parameters<typeof getReadingTime>[0];
	};
	return {
		// Skill titles end with their package name, "(arabic-rtl-docs)"; the row has no room for it
		title: data.title.replace(/\s*\([a-z0-9-]+\)\s*$/, ""),
		href,
		meta: formatMinutes(data.reading_minutes ?? getReadingTime(data.content), locale),
	};
}
