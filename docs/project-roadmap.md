# Project Roadmap

VI → EN translation practice tool. Localhost, single-user. Roadmap tracks shipped capabilities and the next set of bets.

**Last updated:** 2026-05-06
**Active branch:** `main`

## Vision

A frictionless local AI coach for Vietnamese → English writing. CEFR-graded sentences, two practice modes (chip board for beginners, free-type with hints for fluency), warm pool so "next sentence" feels instant, durable record of every attempt for review.

## Status Snapshot

| Capability | Status | Notes |
|------------|--------|-------|
| Bun.serve backend with z.ai integration | ✅ Shipped | OpenAI-compatible chat, JSON mode + regex fallback, timing telemetry |
| React + Tailwind v4 + shadcn/ui frontend | ✅ Shipped | Vite dev server proxies `/api` to `:3000` |
| Postgres + Drizzle persistence | ✅ Shipped | Replaced legacy JSON store; migrations committed under `drizzle/` |
| Batch sentence pool + atomic pick | ✅ Shipped | `pool_locks` advisory row, `FOR UPDATE SKIP LOCKED`, recycle-after-wrong |
| Cold-pool quickfill (1-shot streaming → bg batch) | ✅ Shipped | Cold TTFB ≈ 2-4s; warm pool < 50ms |
| SSE grading (`/api/grade-stream`) + fast-grade exact-match shortcut | ✅ Shipped | Bypasses LLM when normalized answer matches reference |
| Test suite (repo + pool + routes) | ✅ Shipped | Real Postgres with `"test"` DB-name guard |
| System architecture doc | 🟡 Stale | Pre-pool refactor; refresh pending |
| `code-standards.md`, `deployment-guide.md`, `design-guidelines.md`, `project-overview-pdr.md` | ⬜ Not yet authored | |

## Completed Phases

| Date | Plan | Outcome |
|------|------|---------|
| 2026-05-05 | [`260505-2244-vi-en-translation-practice`](../plans/260505-2244-vi-en-translation-practice/plan.md) | Initial Bun backend + React frontend + JSON store + z.ai generate/grade. |
| 2026-05-05 | [`260505-2329-shadcn-tailwind-setup`](../plans/260505-2329-shadcn-tailwind-setup/plan.md) | Tailwind v4 + shadcn/ui scaffolding for the web app. |
| 2026-05-05 | [`260505-2337-postgres-drizzle-migration`](../plans/260505-2337-postgres-drizzle-migration/plan.md) | Moved sentences + attempts to Postgres via Drizzle; added test-DB safety guard. |
| 2026-05-06 | [`260506-0030-batch-sentence-pool`](../plans/260506-0030-batch-sentence-pool/plan.md) | Replaced per-click generation with `(level, topic_norm, length)` pool: schema + repo + batch prompt + refill manager + endpoint cutover + client switch + tests. 7/7 phases complete. |

## In-Flight

_None._ Last initiative (batch sentence pool) shipped; no active plan folder.

## Next Up (Proposed, Unscheduled)

Ordered by leverage; each line is a candidate, not a commitment. Pick one before opening the next plan folder.

1. **Refresh `docs/system-architecture.md`** — current file predates the pool/SSE/fast-grade work. Cheapest unblock for future contributors and AI agents.
2. **Attempts review screen** — `/api/attempts` exists but has no UI. Surface recent attempts per sentence so the user can see their own progression.
3. **Pool observability** — log/expose pending counts per `(level, topic, length)` and refill durations. Without this, tuning `POOL_SIZE` / `POOL_REFILL_WATERMARK` is guesswork.
4. **Spaced-repetition pass on `passed` sentences** — today `passed` rows leave the pool forever. Bring back occasionally with a decay schedule so the user revisits earned material.
5. **Topic suggestions / autocomplete** — UX nudge so users don't end up with dozens of near-duplicate `topic_norm` keys (each one a separate cold-pool penalty).
6. **Export improvements** — README mentions `/api/export`, but the route was dropped during the pool refactor. Either re-add or update the README.
7. **Hosted deployment story** — currently localhost-only. Decide if multi-user is in scope; if so, auth + per-user pool partitioning becomes load-bearing.

## Known Gaps & Tech Debt

- **`README.md` API table is stale** — still lists `POST /api/generate` (removed) and `GET /api/export` (no longer implemented). `GET /api/next-sentence`, `POST /api/grade-stream` not documented.
- **`server/zai.ts` is 491 LOC** — over the 200-LOC house limit. Split candidates: prompts, parsers, client transport.
- **No CI** — tests must be run locally; no GitHub Actions wired up.
- **No client-side error surfacing for cold-pool 503** — `pool empty after refill` falls through to a generic message.
- **`data/` legacy JSON dir** — gitignored but still on disk for some users; no migration script to clean it up.

## Decision Log

| Date | Decision | Why |
|------|----------|-----|
| 2026-05-05 | Postgres + Drizzle over `bun:sqlite` | Future-proofing for hosted variant; JSONB for `mistakes`/`timing`. |
| 2026-05-06 | Pool key is strict `(level, lower(trim(topic)), length)` | Fuzzy matching deferred — predictable cold-pool cost beats best-effort merging. |
| 2026-05-06 | Pool size 10, watermark 3 (env-tunable) | Empirically: 10 covers a typical session without burning tokens; watermark 3 keeps refill latency hidden. |
| 2026-05-06 | Recycle after 3 wrong attempts | Forces the user to actually nail a sentence before it leaves the rotation, without trapping them in an infinite loop on hard ones. |
| 2026-05-06 | Quickfill streams 1 sentence then bg-fills the rest | Trades total wall-time for TTFB on cold pools. |

## How This Doc Updates

- Update **Status Snapshot** when a row's status changes.
- Add a row to **Completed Phases** whenever a plan under `plans/` flips to `status: completed`.
- Move items between **Next Up** and **In-Flight** when a plan folder opens; remove from **Next Up** when shipped.
- Append to **Decision Log** when the team locks in a non-obvious tradeoff (kept in plan files until that point).
