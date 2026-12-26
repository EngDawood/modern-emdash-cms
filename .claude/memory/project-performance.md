---
name: project-performance
description: Speed findings and fixes after the redesign (Dec 2026) - version-keyed page cache, Worker placed near D1, small favicon
type: project
---

Lighthouse on 16 live pages before the fixes: mobile 89 to 100, desktop 99 to 100. Best Practices stays at 81 because of Cloudflare's own bot-check script, not site code.

Uncached pages took 1 to 8s from the US. D1 is in London and R2 in Western Europe, about 110ms per round trip, and a cold isolate spent about 2s reading registry plugins from R2 one file at a time. Fix: `placement.region` in `wrangler.prod.jsonc` plus `coalesce: true`. Compare the `server-timing` header (`rt.registry`, `render`, `db.total`) on `/ar/contact?cb=<random>` after deploy; before it was about 1900 / 1000 / 1900 ms.

The favicon is a site setting, not code. It is now a 64x64 file (media `01MAT13A2JEM1YV39NRCHYB5Z7`); the old 476KB image was `01KR1F0ECDW6AX06FXGPCYZBF9`, still used as the logo.

**Why:** The user asked to fix every item found by the Lighthouse run.

**How to apply:** If placement does not help, remove the `placement` block. Do not enable D1 read replicas while it is there.
