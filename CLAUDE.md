# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## Commands

```bash
pnpm dev          # Start local dev server at http://localhost:4321
pnpm build        # Build for production (Astro + Cloudflare adapter)
pnpm run deploy   # Build then deploy to Cloudflare Workers via Wrangler (pnpm deploy is reserved)
pnpm typecheck    # Run astro check (TypeScript type validation)
pnpm bootstrap    # Initialize EmDash DB schema and seed content (first-time setup)
```

## Architecture Overview

This is an **Astro SSR site** deployed as a **Cloudflare Worker**, with **EmDash** as the CMS. All pages are server-rendered — there is no static output.

### Request Flow

```
Cloudflare Worker (src/worker.ts)
  ├── /mcp  → EmDashMCP Durable Object (src/mcp/index.ts)
  └── /*    → Astro SSR handler (@astrojs/cloudflare)
```

`src/worker.ts` is the Worker entry point. It routes `/mcp` requests to `handleMcp(request, env)` (stateless proxy in `src/mcp/index.ts`). All other requests fall through to Astro's server handler.

**Page cache:** `src/worker.ts` keeps rendered pages in `caches.default` for 24h and re-renders them in the background after 60s. The cache key includes the deploy version (`CF_VERSION_METADATA` binding), because old HTML points to hashed CSS files that a new deploy deletes. Browsers get `max-age=0` for HTML for the same reason.

**Placement:** `wrangler.prod.jsonc` runs the Worker next to D1 (London) with `placement.region`, since each render makes many D1 and R2 round trips. Do not enable D1 read replicas together with it. `coalesce: true` in `astro.config.mjs` batches reads issued together.

### Domains

One Worker serves these hosts:

- **`dwdlab.dev`** — public site. Canonical links, sitemap, feeds and SEO data always use it (`SITE_ORIGIN` in `src/site.ts`). `www.dwdlab.dev` redirects to it.
- **`engdawood.com`** (+ `www`) — the old address, still serving the same site.
- **`cms.engdawood.com`** — admin at `https://cms.engdawood.com/_emdash/admin`.

`src/worker.ts` redirects `/_emdash/admin*` on the public hosts to the CMS host, and on the CMS host sends `/` to the admin and every non-CMS path back to the apex. `/_emdash/*` (incl. `/_emdash/api/*`, which public pages call), `/mcp` and `/.well-known/*` work on both hosts. `localhost` and `workers.dev` are not redirected.

`astro.config.mjs` pins `siteUrl: "https://engdawood.com"` and `allowedOrigins: ["https://cms.engdawood.com"]`, so the passkey rpId stays `engdawood.com` and passkeys work on both hosts. Do not change `siteUrl` to the CMS host: it also drives emails. Do not change it to `dwdlab.dev` either while the admin is on `cms.engdawood.com`. Session cookies are per host, so admin sessions live on the CMS host only. Both wrangler configs list all the custom domains.

### i18n Routing

Two locales: **`ar`** (default, RTL) and **`en`** (LTR). Default locale routes are served without a prefix (`/`), non-default locale routes are prefixed (`/en/...`).

- `src/i18n/utils.ts` — locale helpers: `t()`, `getDir()`, `localizedPath()`, `getLocaleFromPath()`
- `src/i18n/ar.json` / `en.json` — translation strings
- `src/pages/[locale]/` — locale-prefixed pages
- `src/pages/` root files — default locale (Arabic) pages

When adding translated UI strings, add keys to both JSON files.

**Catch-all collection routes:** `src/pages/[locale]/[collection]/` serves any collection created in the admin with a URL pattern at `/{locale}/{collection-slug}` (listing) and `/{locale}/{collection-slug}/{slug}` (article), using the blog templates (`src/components/ArchivePage.astro`, `ArticlePage.astro`). New collections need no route file, but should carry the blog's fields (title, featured_image, content, excerpt). They are also picked up automatically by `/sitemap.xml`, `/llms.txt`, `/rss.xml`, `/rss/{collection}.xml` and site search, via `listRoutableCollections()` in `src/utils/routable-collection.ts` (uses `getDb()` from `emdash/runtime`; `Astro.locals.emdash.db` is undefined on public routes). Hand-written routes (blog, projects, pages…) win because Astro matches static segments first. The collection's URL segment is its slug, so a collection named `mcp` would sit at `/ar/mcp/...`, and plain `/mcp` is still the MCP endpoint (`src/worker.ts`).

Key i18n namespaces: `nav`, `hero` (includes `headline`, `intro`, `location`), `writing`, `projects`, `about`, `skills`, `skillLibrary`, `mcpCourse`, `contact`, `footer`.

### EmDash CMS Integration

Content lives in a Cloudflare D1 database, managed by EmDash. Collections are declared in `src/live.config.ts` via a single `_emdash` live collection. Pages use `getEmDashCollection()` and `getEmDashEntry()` from `emdash` to fetch content at request time.

Key EmDash bindings (declared in `wrangler.jsonc`):
- `DB` → D1 database (content storage)
- `MEDIA` → R2 bucket (media uploads)
- `SESSION` → KV namespace (auth sessions)
- `MCP_OBJECT` → Durable Object namespace (`EmDashMCP` class)
- `AI` → Cloudflare Workers AI (used by `plugin-ai-moderation`)

### MCP Server

A single public endpoint at `/mcp` acts as a **stateless proxy** that merges both tool sets:

- **EmDash content tools (36)** — forwarded internally to `/_emdash/api/mcp` via `env.SELF` Service Binding. Covers content, schema, media, search, taxonomies, menus, revisions.

Auth: `?token=<ec_pat_*>` query param OR `Authorization: Bearer <token>` header. The token is forwarded upstream as a Bearer to authenticate against the built-in.

`src/mcp/index.ts` exports `handleMcp(request, env)` (the proxy) and a stub `EmDashMCP` class kept only for the wrangler DO binding (`MCP_OBJECT`). `McpAgent` is no longer used.

`wrangler.jsonc` / `wrangler.prod.jsonc` both declare a `SELF` service binding (`dawood-emdash`) to allow same-worker subrequests without 522 errors.

### Plugins

All plugins are configured in `astro.config.mjs`. A plugin's type is set by its descriptor's `format` field:

- **`format: "native"`** — imported into the main Worker, runs in-process, unrestricted. Declared in `plugins: []`.
- **`format: "standard"`** — sandboxed. Its `entrypoint` is loaded as a separate isolate via the Cloudflare **Worker Loader** binding (`LOADER`, declared in both wrangler configs), with `capabilities` + `allowedHosts` mediating access. Declared in `sandboxed: []`, dispatched by `sandbox()` from `@emdash-cms/cloudflare` (`sandboxRunner`).

**Native plugins** (`plugins: []`):

| Plugin | Source | Notes |
|--------|--------|-------|
| `marketing-blocks` inline descriptor | `src/plugins/marketing-blocks/` (local) | Hero, features, testimonials, pricing, FAQ blocks |
| `formsPlugin()` | `@emdash-cms/plugin-forms` | Contact form submissions |
| `colorPlugin()` | `@emdash-cms/plugin-color` | Color picker field widget |
| `embedsPlugin()` | `@emdash-cms/plugin-embeds` | YouTube, Vimeo, Bluesky, Mastodon, Twitter, Gist blocks |
| `calloutPlugin()` | `@plugdash/callout` | Info/warning/tip callout blocks |
| `custom-blocks` inline descriptor | `@emdash.directory/plugin-custom-blocks` | Reusable HTML snippets. Package ships a `standard` descriptor too, but we wire the `/sandbox` entrypoint as `native` for full features |
| SEO inline descriptor | `src/plugins/seo/` (copied from `@jdevalk/emdash-plugin-seo`) | Meta, OG, JSON-LD, IndexNow, llms.txt |
| `rssAggregatorPlugin()` | `src/plugins/rss-aggregator/` (local) | RSS/Atom feed aggregator; uses EmDash plugin storage (no extra D1 needed) |
| `aiModerationPlugin()` | `@emdash-cms/plugin-ai-moderation` | AI comment moderation (requires `AI` binding) |
| `emdash-inbox` inline descriptor | `src/plugins/emdash-inbox/` (local) | Email inbox + transport (`email:provide`, `email:intercept`, email-transport/email-events hooks) |

**Sandboxed plugins** (`sandboxed: []`):

| Plugin | Package | Notes |
|--------|---------|-------|
| `webhookNotifier` | `@emdash-cms/plugin-webhook-notifier` | Dev-only — excluded from production via `process.env.NODE_ENV !== "production"`. The **only** sandboxed plugin; in prod the array is empty |

**Installed but not registered:** `@emdash-cms/plugin-audit-log` and `@emdash-cms/plugin-atproto` are still in `package.json` but are **not** wired into `astro.config.mjs`. Both are `format: "standard"` with a `content:read` capability, which meant every page render dispatched into a Worker-Loader isolate — the cause of the ~18s SSR stall and hung admin. Do not re-add them to `sandboxed: []` without re-testing render latency.

**Orphaned:** `src/plugins/email-cf-worker.ts` is no longer referenced; email transport now comes from `emdash-inbox`.

**Local plugins with type stubs:** `src/plugins/rss-aggregator/src/types/` contains `declare module "..."` stubs for peer deps. These shadow the real package types when the root `tsconfig.json` includes `**/*`. Always exclude such stub directories in the root `tsconfig.json`: `"exclude": ["dist", "src/plugins/rss-aggregator/src/types"]`.

**Important:** The SEO plugin (`@jdevalk/emdash-plugin-seo`) ships TypeScript source without a compiled dist. Its source is copied to `src/plugins/seo/` and wired with an inline descriptor using `fileURLToPath().replaceAll("\\", "/")` — same pattern as other local native plugins. Do **not** use `seoPlugin()` from the npm package directly (its entrypoint uses `URL.pathname` which breaks on Windows).

### Design System

The site is black and cream with a coral accent (`--ink #141413`, background `#faf9f5`, `--coral #cc785c`; accent text is the darker `#a8452a` on cream). Tokens and `@font-face` rules are in `src/styles/global.css`. Layout rules for this site are in `DESIGN.md/engdawood.com.md`.

- **`.on-ink`** makes any element a black band and switches everything inside it to the dark tokens, in both themes (header pill, hero, writing section, lead project, contact form, footer). Do not hand-pick light text colors inside it.
- **Fonts:** use `--font-display` for headings and `--font-ui` for interface text; both switch per script. Latin display is **Playfair Display**, Arabic display is **Thmanyah Serif Display**, UI is **Thmanyah Sans**, Arabic article body is **Thmanyah Serif Text**, code is **JetBrains Mono**, with **Al Jazeera** / **Cairo** as fallbacks. The Thmanyah fonts are self-hosted on `cdn.engdawood.com`, load cross-origin and depend on a CORS policy on the `cdn-assets` R2 bucket, see @.claude/CLAUDE.CLOUDFLARE.md.
- **CMS titles** may be in the other language: set `dir={getTextDir(title)}` (`src/i18n/utils.ts`), not `dir="auto"`, which misorders Arabic titles that start with a Latin name.

**Shared page pieces** (in `src/components/`), reuse these instead of per-page styles:
- `PageHeader` (black band behind the nav, with the `h1`) for every inner page except entries and the blog archive.
- `Newspaper` (black front page: homepage writing section and blog archive), `DottedIndex` (dotted rows, optional `01…` numbers), `StoryList` (rows with excerpt and thumbnail: tag, category, search), `ProjectCard` (`lead` = wide black card), `FaqList`.
- `EntryHeader` + `EntryBody` for articles, projects and CMS pages. `EntryBody` holds all body text styles, the contents list and the side column.
- `ContactSection` reads its own links and handles its own form POST, so `/contact` and the homepage share it.
- `ArchivePage` picks its layout: collections whose entries have `lesson_number` or `order_number` become a numbered index in that order (`src/utils/reading-order.ts`), all others the newspaper plus rows grouped by month.
- Global classes in `global.css`: `.section-inner`, `.section-title`, `.more-link`, `.btn*`, `.pills`, `.project-grid`, `.form-field`, `.form-error`.

Homepage order (`src/components/HomePage.astro`): hero (black, runs behind the header), work (one wide card + two), writing (black newspaper front page: lead story between two columns), library (MCP lessons and skills as a printed table of contents), about, FAQ, contact (coral), footer (black). The hero portrait is `public/portrait-{640,800,1024}.avif`, with `portrait-{640,1024}.webp` as fallback. Pass `priority` to `Image` for the first image of a page.

### Code Blocks and Mermaid

Portable Text `code` blocks in articles and projects go through `src/components/CodeBlock.astro`. A block with `language: "mermaid"` is rendered server-side to inline SVG by [Pele](https://github.com/obsidianmd/pele) (synchronous, no DOM, no client JS), themed with the site's `--color-*` variables; invalid Mermaid falls back to the normal code block. All other code blocks use EmDash's `Code` component, wrapped in `dir="ltr"` so the Arabic page direction does not scramble them.

### Base Layout

`src/layouts/Base.astro` is the root layout. It fetches site settings, primary menu, and pages from EmDash on every request. It uses EmDash UI primitives (`EmDashHead`, `EmDashBodyStart`, `EmDashBodyEnd`, `WidgetArea`) alongside custom components.

The header is a floating black pill (`position: sticky`) with the name, menu, search, theme and language controls; below 1080px the links, search and login move into a `<details>` menu, so the page holds two `LiveSearch` instances. Pages that want their first section behind the header use a negative top margin of `--nav-height`, as the hero does.

## Environment Variables

Local dev uses `.dev.vars` (not committed). Required vars:
- `EMDASH_TOKEN` — Bearer token for MCP endpoint auth
- `EMDASH_URL` — (optional) override base URL for EmDashClient (defaults to `https://engdawood.com`)


## Reference Files (`.claude/`)

Detailed subsystem docs live in `.claude/`. Claude Code loads these on-demand via `@` references:

| File | Contents |
|------|----------|
| `.claude/CLAUDE.md` | Behavioral guidelines (think-before-coding, simplicity, surgical changes) |
| `.claude/CLAUDE.EMDASH.md` | EmDash CMS — collections, plugins, patches, page structure, common gotchas |
| `.claude/CLAUDE.CLOUDFLARE.md` | Cloudflare / Wrangler — dual-config setup, sandbox behavior, adapter gotchas |
| `.claude/CLAUDE-mcp.md` | MCP server — tool structure, runtime constraints, tool inventory, how to add tools |
| `.claude/rules/dep-pinning.md` | Dependency pinning — Cloudflare adapter/vite-plugin/wrangler triad, upgrade rules, failure signatures |
| `.claude/memory/` | Persistent memories (user, feedback, project, reference); index in `MEMORY.md` |

## Memory

See @.claude/memory/MEMORY.md for saved context from past sessions. Cloud sessions run in throwaway containers, so save new memories here (one file per memory, typed frontmatter, linked from `MEMORY.md`) and commit them, not to `~/.claude/projects/`.

## EmDash CMS

See @CLAUDE.EMDASH.md for collections, plugins, patches, page structure, and common gotchas.

## MCP Server

See @CLAUDE-mcp.md for tool structure, runtime constraints, and how to add tools. For content management tools, use the built-in EmDash MCP (`emdash-admin` in `.mcp.json`).

## Cloudflare / Wrangler

See @CLAUDE.CLOUDFLARE.md for the dual-config setup, sandbox plugin behavior, and known gotchas with the Cloudflare adapter.

## Patches

Two packages are patched via `pnpm patch` (plus two small transitive ones):
- `emdash@1.4.0` — `patches/emdash@1.4.0.patch` (plugin `content.update` promotes `slug`/`status`/etc. out of `data`; create is handled upstream)
- `@emdash-cms/cloudflare@1.4.0` — `patches/@emdash-cms__cloudflare@1.4.0.patch` (sandbox `DEFAULT_LIMITS.subrequests` 10 → 1000; registry plugins' `/admin` routes (e.g. IndexNow `/submissions`, only ~8 plugin calls) failed with "Too many subrequests" even at 50, so the sandbox appears to count more than the plugin's own calls. If this does not fix it, revert the patch. EmDash exposes no option for this limit, and subrequests are not billed)

Declared in `package.json` under `pnpm.patchedDependencies`. Applied automatically after `pnpm install`. If you upgrade emdash or the Cloudflare package, re-apply or update the patch against the new version. After `pnpm patch-commit`, run `pnpm install --lockfile-only` or frozen installs fail.

`wrangler.prod.jsonc` sets `"keep_names": false`: wrangler's default esbuild `keepNames` injects `__name()` into the bundle, and the sandbox runner embeds a function's `toString()` into each plugin isolate where `__name` is undefined ("ROUTE_ERROR: __name is not defined").

## Dependency Pinning

The Cloudflare adapter stack has a peer-dependency chain that must stay in sync. See @rules/dep-pinning.md for upgrade rules and failure signatures.
 