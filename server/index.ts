// Bun.serve entrypoint. Routes /api/health, /api/next-sentence, /api/grade, /api/grade-stream, /api/attempts.

import { findById } from './store';
import {
  bumpWrongAttempt,
  markPassed,
  pickNextForPool,
  recordAttempt,
  recentAttempts,
} from './db/repo';
import { ensurePool } from './pool';
import { ZaiError, zai, tryFastGrade } from './zai';
import type { AiTiming, GradeReq, GradeRes, Length, Level } from './types';

const ALLOWED_ORIGIN = 'http://localhost:5173';

const VALID_LEVELS: Level[] = ['A1', 'A2', 'B1', 'B2', 'C1'];
const VALID_LENGTHS: Length[] = ['short', 'medium', 'long'];

function corsHeaders(): Record<string, string> {
  return {
    'access-control-allow-origin': ALLOWED_ORIGIN,
    'access-control-allow-methods': 'GET,POST,OPTIONS',
    'access-control-allow-headers': 'content-type',
  };
}

function json(data: unknown, status = 200): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: { 'content-type': 'application/json', ...corsHeaders() },
  });
}

function badRequest(msg: string): Response {
  return json({ error: msg }, 400);
}

class HttpError extends Error {
  constructor(public status: number, msg: string) {
    super(msg);
  }
}

async function readJson<T>(req: Request): Promise<T> {
  try {
    return (await req.json()) as T;
  } catch {
    throw new HttpError(400, 'invalid JSON body');
  }
}

// Returns the next pickable sentence from the pool. Triggers a blocking refill if the pool
// for the requested key is empty, or a background refill if it's below the watermark.
async function handleNextSentence(url: URL): Promise<Response> {
  const level = url.searchParams.get('level') as Level | null;
  const length = url.searchParams.get('length') as Length | null;
  const topic = (url.searchParams.get('topic') ?? '').toString().trim().slice(0, 80);
  if (!level || !VALID_LEVELS.includes(level)) return badRequest('invalid level');
  if (!length || !VALID_LENGTHS.includes(length)) return badRequest('invalid length');

  await ensurePool({ level, topic, length });

  const s = await pickNextForPool(level, topic, length);
  if (!s) return json({ error: 'pool empty after refill' }, 503);

  return json({
    id: s.id,
    vn: s.vn,
    reference_en: s.reference_en,
    chips: s.chips,
    notes: s.notes,
  });
}

// Persist a grade attempt; never block the response on the write.
function persistAttempt(
  sentenceId: string,
  userAnswer: string,
  result: GradeRes,
  timing: AiTiming,
): void {
  void recordAttempt({
    sentenceId,
    userAnswer,
    score: result.score,
    verdict: result.verdict,
    mistakes: result.mistakes,
    alternatives: result.alternatives,
    timing,
  }).catch(err => console.error('[attempts] persist failed', err));
}

// Update sentence lifecycle from a verdict. Best-effort; logs but never throws.
function applyVerdictToLifecycle(sentenceId: string, verdict: GradeRes['verdict']): void {
  const op = verdict === 'correct' ? markPassed(sentenceId) : bumpWrongAttempt(sentenceId);
  void op.catch(err => console.error('[pool] lifecycle update failed', err));
}

// Zero-latency timing payload for fast-path grades.
const FAST_TIMING: AiTiming = { fetch_ms: 0, parse_ms: 0, total_ms: 0 };

async function handleGrade(req: Request): Promise<Response> {
  const body = await readJson<Partial<GradeReq>>(req);
  const id = (body.id ?? '').toString();
  const userAnswer = (body.user_answer ?? '').toString().trim();
  if (!id) return badRequest('missing id');
  if (!userAnswer) return badRequest('missing user_answer');
  const sentence = await findById(id);
  if (!sentence) return json({ error: 'sentence not found' }, 404);

  // Fast-path: exact match (loosely normalized) bypasses the LLM entirely.
  const fast = tryFastGrade(sentence, { id, user_answer: userAnswer });
  if (fast) {
    persistAttempt(sentence.id, userAnswer, fast, FAST_TIMING);
    applyVerdictToLifecycle(sentence.id, fast.verdict);
    console.log('[ai:grade] fast-path exact-match hit');
    return json({ ...fast, timing: FAST_TIMING });
  }

  const { result, timing } = await zai.gradeAnswer(sentence, { id, user_answer: userAnswer });
  persistAttempt(sentence.id, userAnswer, result, timing);
  applyVerdictToLifecycle(sentence.id, result.verdict);
  return json({ ...result, timing });
}

// SSE variant of /api/grade. Same event protocol as before: started → done → (error).
async function handleGradeStream(req: Request): Promise<Response> {
  const body = await readJson<Partial<GradeReq>>(req);
  const id = (body.id ?? '').toString();
  const userAnswer = (body.user_answer ?? '').toString().trim();
  if (!id) return badRequest('missing id');
  if (!userAnswer) return badRequest('missing user_answer');
  const sentence = await findById(id);
  if (!sentence) return json({ error: 'sentence not found' }, 404);

  const stream = new ReadableStream({
    async start(ctrl) {
      const enc = new TextEncoder();
      const send = (event: string, data: unknown) => {
        try {
          ctrl.enqueue(enc.encode(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`));
        } catch {
          // Controller closed (client disconnected); ignore.
        }
      };
      try {
        const fast = tryFastGrade(sentence, { id, user_answer: userAnswer });
        if (fast) {
          persistAttempt(sentence.id, userAnswer, fast, FAST_TIMING);
          applyVerdictToLifecycle(sentence.id, fast.verdict);
          send('started', { ts: Date.now(), fast: true });
          send('done', { ...fast, timing: FAST_TIMING });
          return;
        }
        const { result, timing } = await zai.gradeAnswerStream(
          sentence,
          { id, user_answer: userAnswer },
          () => send('started', { ts: Date.now() }),
          req.signal,
        );
        persistAttempt(sentence.id, userAnswer, result, timing);
        applyVerdictToLifecycle(sentence.id, result.verdict);
        send('done', { ...result, timing });
      } catch (err) {
        const msg =
          err instanceof ZaiError ? err.message : (err as Error)?.message ?? 'internal error';
        send('error', { error: msg });
      } finally {
        try { ctrl.close(); } catch { /* already closed */ }
      }
    },
  });

  return new Response(stream, {
    headers: {
      'content-type': 'text/event-stream; charset=utf-8',
      'cache-control': 'no-cache, no-transform',
      connection: 'keep-alive',
      'x-accel-buffering': 'no',
      ...corsHeaders(),
    },
  });
}

async function handleAttempts(url: URL): Promise<Response> {
  const sid = url.searchParams.get('sentenceId') ?? '';
  if (!/^[0-9a-f-]{36}$/i.test(sid)) return badRequest('invalid sentenceId');
  const lim = Math.max(1, Math.min(100, Number(url.searchParams.get('limit') ?? 20)));
  return json(await recentAttempts(sid, lim));
}

async function dispatch(req: Request, url: URL): Promise<Response> {
  if (url.pathname === '/api/health') return json({ ok: true });
  if (url.pathname === '/api/next-sentence' && req.method === 'GET') return handleNextSentence(url);
  if (url.pathname === '/api/grade' && req.method === 'POST') return handleGrade(req);
  if (url.pathname === '/api/grade-stream' && req.method === 'POST') return handleGradeStream(req);
  if (url.pathname === '/api/attempts' && req.method === 'GET') return handleAttempts(url);
  return json({ error: 'not found' }, 404);
}

// Exported for tests + production server boot.
export async function handleRequest(req: Request): Promise<Response> {
  const url = new URL(req.url);
  if (req.method === 'OPTIONS') {
    return new Response(null, { status: 204, headers: corsHeaders() });
  }
  const t0 = performance.now();
  let res: Response;
  try {
    res = await dispatch(req, url);
  } catch (err) {
    if (err instanceof HttpError) res = json({ error: err.message }, err.status);
    else if (err instanceof ZaiError) res = json({ error: err.message }, err.status ?? 502);
    else {
      console.error('[server]', err);
      res = json({ error: 'internal error' }, 500);
    }
  }
  const dur = Math.round(performance.now() - t0);
  if (url.pathname.startsWith('/api/')) {
    console.log(`[req] ${req.method} ${url.pathname} -> ${res.status} ${dur}ms`);
  }
  return res;
}

// Boot only when this file is the entrypoint (not when imported by tests).
if (import.meta.main) {
  const PORT = Number(Bun.env.PORT ?? 3000);
  // LLM streams can run >10s; raise idle timeout above the upstream ZAI_TIMEOUT_MS (60s default).
  // Bun.serve's idleTimeout is in seconds; max 255. 0 disables.
  const IDLE_TIMEOUT_SEC = Math.min(255, Math.ceil(Number(Bun.env.ZAI_TIMEOUT_MS ?? 60_000) / 1000) + 30);
  Bun.serve({ port: PORT, idleTimeout: IDLE_TIMEOUT_SEC, fetch: handleRequest });
  console.log(`[server] listening on http://localhost:${PORT} (idleTimeout=${IDLE_TIMEOUT_SEC}s)`);
}
