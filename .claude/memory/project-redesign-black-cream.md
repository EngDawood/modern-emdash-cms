---
name: project-redesign-black-cream
description: Site redesign decisions (Dec 2026) - Claude structure + Svelte editorial touches, black primary; homepage and inner pages done
type: project
---

The user compared four homepage prototypes built from VoltAgent/awesome-design-md and chose **Claude** for structure while keeping **Svelte**'s editorial elegance (newspaper front page, dotted table of contents). Primary color is black, like every.to. Layout inspiration: codybrowndesign.com. The spec is `DESIGN.md/engdawood.com.md`; the other files in `DESIGN.md/` belong to other sites, do not touch them.

Batch 1 (homepage, header, footer, colors, fonts) merged in PR #89. Batch 2 (all inner pages) is on `feat/pensive-noether-atvp52`.

Not redesigned: `/pricing` and the Hero, Features, Testimonials and Pricing blocks. They use undefined variables such as `--color-primary` and have no live content.

Known fault that predates the redesign: the sidebar search widget submits to `/search`, which redirects to the homepage and loses the query.

**Why:** The user asked for a staged rollout, then approved carrying the same design to the inner pages.

**How to apply:** Reuse the shared page pieces listed in `CLAUDE.md` (Design System) instead of new per-page styles.
