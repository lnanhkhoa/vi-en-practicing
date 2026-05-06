# VI → EN Translation Practice

Localhost AI-assisted Vietnamese → English writing practice. Pick a CEFR level / topic / length, get a Vietnamese sentence, translate it (chip board or free-type with hints), get graded.

## Stack

- **Backend:** Bun.serve (TypeScript) on `:3000`
- **Frontend:** Vite + React + TS + Tailwind v4 + shadcn/ui on `:5173` (proxies `/api` to backend)
- **AI:** [z.ai](https://z.ai) `glm-4.6` via OpenAI-compatible chat API
- **Storage:** Postgres + Drizzle ORM (`node-postgres` driver)

## Setup

```bash
cp .env.example .env
# edit .env -> ZAI_API_KEY=...
#              DATABASE_URL=postgres://user:pass@host:5432/dbname

bun install
cd web && bun install && cd ..

# Apply schema to your DB:
bun run db:migrate
```

For tests, also create a separate test DB and:

```bash
cp .env.test.example .env.test
# edit .env.test -> DATABASE_URL must contain the substring "test"

# Apply schema to the test DB:
bun --env-file=.env.test bun run db:migrate
```

## Run

```bash
bun run dev
```

Then open http://localhost:5173

Or run separately:

```bash
bun run dev:server   # :3000
bun run dev:web      # :5173
```

## Scripts

| Script | Purpose |
|--------|---------|
| `bun run dev` | Both backend (`:3000`) + frontend (`:5173`) |
| `bun run dev:server` / `dev:web` | One side at a time |
| `bun run build:web` | Production build of frontend |
| `bun run db:generate` | Generate SQL migration from schema diff |
| `bun run db:migrate` | Apply pending migrations to `DATABASE_URL` |
| `bun run db:push` | Push schema directly (dev shortcut) |
| `bun run db:studio` | Drizzle Studio GUI |
| `bun run test` | Run test suite against `.env.test` DB |

## API

| Method | Path | Body / Query | Returns |
|--------|------|--------------|---------|
| GET  | `/api/health` | – | `{ok:true}` |
| POST | `/api/generate` | `{level, topic, length}` | `{id, vn, reference_en, chips, notes, timing}` |
| POST | `/api/grade` | `{id, user_answer}` | `{score, verdict, mistakes, alternatives, reference, timing}` |
| GET  | `/api/attempts` | `?sentenceId=<uuid>&limit=N` | `Attempt[]` |
| GET  | `/api/export` | – | sentences.json download |

## Modes

- **Easy:** chip board — click chips to assemble translation
- **Normal:** free-type textarea with on-demand incremental hints (free, no score penalty)

## Keyboard

- `⌘/Ctrl + ↩` — submit (Normal mode)
- `Esc` — reset current attempt

## Notes

- AI grading is non-deterministic; treat scores as estimates.
- Sentences are deduped by VN-hash (`vn_hash` UNIQUE column).
- Every grade event is recorded in the `attempts` table; failure to write is logged but doesn't break grading.
- Test runner refuses to run unless `DATABASE_URL` contains `"test"` — guards against wiping dev data.
