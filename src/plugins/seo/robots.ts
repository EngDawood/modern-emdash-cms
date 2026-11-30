import type { PublicPageContext } from "emdash";

const SNIPPET_DIRECTIVES = "max-snippet:-1, max-image-preview:large, max-video-preview:-1";

// Matches /search plus the locale-prefixed forms (/en/search, /ar/search).
const NOINDEX_PATH = /^(?:\/(?:ar|en))?\/search\/?$/;

export const isNoindexPath = (path: string): boolean => NOINDEX_PATH.test(path);

/**
 * Generate meta robots value.
 * 
 * - Normal pages: index, follow + snippet directives
 * - Noindex pages: noindex, follow + snippet directives
 * - 404/error: omit entirely (return null)
 */
export function generateRobots(page: PublicPageContext): string | null {
  const path = page.path || "/";

  // 404: omit robots entirely
  if (path === "/404") return null;

  // Check for noindex: explicit setting or known noindex paths
  const explicitRobots = page.seo?.robots || "";
  const isNoindex =
    explicitRobots.includes("noindex") || isNoindexPath(path);

  if (isNoindex) {
    return `noindex, follow, ${SNIPPET_DIRECTIVES}`;
  }

  return `index, follow, ${SNIPPET_DIRECTIVES}`;
}
