---
name: project-redesign-black-cream
description: Site redesign decisions (Dec 2026) - Claude structure + Svelte editorial touches, black primary; homepage batch done, inner pages pending
type: project
---

The user compared four homepage prototypes built from VoltAgent/awesome-design-md and chose **Claude** for structure while keeping **Svelte**'s editorial elegance (newspaper front page, dotted table of contents). Primary color is black, like every.to. Layout inspiration: codybrowndesign.com. The spec is `DESIGN.md/engdawood.com.md`; the other files in `DESIGN.md/` belong to other sites, do not touch them.

First batch, on `feat/pensive-noether-atvp52`: homepage, header, footer, colors, fonts. The user reviews it before the inner pages.

Still open for the next batch: articles, archives, projects, contact, FAQ, search. Known faults there that predate the redesign: `/contact` uses undefined `--color-primary` (its icons are white on white) and shows template text ("our team", sales@ / support@); the `/faq` title touches the header.

**Why:** The user asked for a staged rollout with a review after the first batch.

**How to apply:** Reuse `.on-ink`, `--font-display`, `--font-ui` and `getTextDir()` on the inner pages instead of new per-page styles.
