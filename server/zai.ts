// z.ai chat client (OpenAI-compatible). Generates sentences and grades answers in JSON mode.

import type { AiTiming, GenerateReq, GenerateRes, GradeReq, GradeRes, Sentence } from './types';

const API_KEY = Bun.env.ZAI_API_KEY ?? '';
// Both default to glm-5-turbo (speed-tuned). Grade overridable to glm-5/glm-5.1 if more nuance needed.
const GENERATE_MODEL = Bun.env.ZAI_GENERATE_MODEL ?? Bun.env.ZAI_MODEL ?? 'glm-5-turbo';
const GRADE_MODEL = Bun.env.ZAI_GRADE_MODEL ?? Bun.env.ZAI_MODEL ?? 'glm-5-turbo';
const BASE_URL = (Bun.env.ZAI_BASE_URL ?? 'https://api.z.ai/api/coding/paas/v4').replace(/\/$/, '');
const TIMEOUT_MS = Number(Bun.env.ZAI_TIMEOUT_MS ?? 120_000);

interface ChatMessage {
  role: 'system' | 'user' | 'assistant';
  content: string;
}

class ZaiError extends Error {
  constructor(msg: string, public status = 502) {
    super(msg);
  }
}

// AiTiming is now defined in ./types.ts and shared with the rest of the app.

interface ChatOpts {
  model: string;
  maxTokens: number;
  // GLM reasoning models think before responding. Disable for tasks that don't need CoT.
  thinking?: 'disabled' | 'enabled';
}

async function chatJson<T>(
  messages: ChatMessage[],
  label: string,
  opts: ChatOpts,
): Promise<{ data: T; timing: AiTiming }> {
  if (!API_KEY) throw new ZaiError('ZAI_API_KEY not set', 500);
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), TIMEOUT_MS);
  const t0 = performance.now();
  let res: Response;
  try {
    res = await fetch(`${BASE_URL}/chat/completions`, {
      method: 'POST',
      signal: ctrl.signal,
      headers: {
        'content-type': 'application/json',
        authorization: `Bearer ${API_KEY}`,
      },
      body: JSON.stringify({
        model: opts.model,
        messages,
        temperature: 0.6,
        max_tokens: opts.maxTokens,
        response_format: { type: 'json_object' },
        ...(opts.thinking ? { thinking: { type: opts.thinking } } : {}),
      }),
    });
  } catch (err) {
    if ((err as Error).name === 'AbortError') throw new ZaiError('z.ai timeout');
    throw new ZaiError(`z.ai request failed: ${(err as Error).message}`);
  } finally {
    clearTimeout(timer);
  }
  const tFetch = performance.now();

  if (!res.ok) {
    const body = await res.text().catch(() => '');
    throw new ZaiError(`z.ai ${res.status}: ${body.slice(0, 300)}`);
  }
  const data = (await res.json()) as {
    choices?: { message?: { content?: string } }[];
    usage?: { prompt_tokens?: number; completion_tokens?: number; total_tokens?: number };
  };
  const content = data.choices?.[0]?.message?.content?.trim() ?? '';
  if (!content) throw new ZaiError('z.ai returned empty content');

  const tParseStart = performance.now();
  let parsed: T;
  try {
    parsed = JSON.parse(content) as T;
  } catch {
    const m = content.match(/\{[\s\S]*\}/);
    if (!m) throw new ZaiError(`z.ai returned non-JSON: ${content.slice(0, 200)}`);
    try { parsed = JSON.parse(m[0]) as T; }
    catch { throw new ZaiError(`z.ai returned non-JSON: ${content.slice(0, 200)}`); }
  }
  const tParse = performance.now();

  const timing: AiTiming = {
    fetch_ms: Math.round(tFetch - t0),
    parse_ms: Math.round(tParse - tParseStart),
    total_ms: Math.round(tParse - t0),
    prompt_tokens: data.usage?.prompt_tokens,
    completion_tokens: data.usage?.completion_tokens,
    total_tokens: data.usage?.total_tokens,
  };
  console.log(
    `[ai:${label}] model=${opts.model} fetch=${timing.fetch_ms}ms parse=${timing.parse_ms}ms total=${timing.total_ms}ms` +
    (timing.total_tokens ? ` tokens=${timing.prompt_tokens}/${timing.completion_tokens}` : ''),
  );
  return { data: parsed, timing };
}

// SSE streaming variant. Forwards first-token signal via onFirstToken, then accumulates the
// full content and parses it identically to chatJson.
async function chatJsonStream<T>(
  messages: ChatMessage[],
  label: string,
  opts: ChatOpts,
  onFirstToken: () => void,
  externalSignal?: AbortSignal,
): Promise<{ data: T; timing: AiTiming }> {
  if (!API_KEY) throw new ZaiError('ZAI_API_KEY not set', 500);
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), TIMEOUT_MS);
  // Bridge an external abort (e.g. client disconnected) into our controller.
  const onExternalAbort = () => ctrl.abort();
  externalSignal?.addEventListener('abort', onExternalAbort, { once: true });

  const t0 = performance.now();
  let res: Response;
  try {
    res = await fetch(`${BASE_URL}/chat/completions`, {
      method: 'POST',
      signal: ctrl.signal,
      headers: {
        'content-type': 'application/json',
        accept: 'text/event-stream',
        authorization: `Bearer ${API_KEY}`,
      },
      body: JSON.stringify({
        model: opts.model,
        messages,
        temperature: 0.6,
        max_tokens: opts.maxTokens,
        response_format: { type: 'json_object' },
        stream: true,
        stream_options: { include_usage: true },
        ...(opts.thinking ? { thinking: { type: opts.thinking } } : {}),
      }),
    });
  } catch (err) {
    if ((err as Error).name === 'AbortError') throw new ZaiError('z.ai timeout');
    throw new ZaiError(`z.ai stream request failed: ${(err as Error).message}`);
  }

  if (!res.ok || !res.body) {
    clearTimeout(timer);
    externalSignal?.removeEventListener('abort', onExternalAbort);
    const body = res.body ? await res.text().catch(() => '') : '';
    throw new ZaiError(`z.ai ${res.status}: ${body.slice(0, 300)}`);
  }

  const reader = res.body.getReader();
  const decoder = new TextDecoder('utf-8');
  let buf = '';
  let content = '';
  let firstTokenSent = false;
  let tFirstToken = 0;
  let usage: { prompt_tokens?: number; completion_tokens?: number; total_tokens?: number } | undefined;

  try {
    // SSE frames are separated by \n\n. Each frame contains `data: <json>` or `data: [DONE]`.
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      buf += decoder.decode(value, { stream: true });
      let sep: number;
      while ((sep = buf.indexOf('\n\n')) !== -1) {
        const frame = buf.slice(0, sep);
        buf = buf.slice(sep + 2);
        for (const line of frame.split('\n')) {
          if (!line.startsWith('data:')) continue;
          const payload = line.slice(5).trim();
          if (!payload || payload === '[DONE]') continue;
          let chunk: {
            choices?: { delta?: { content?: string } }[];
            usage?: typeof usage;
          };
          try { chunk = JSON.parse(payload); } catch { continue; }
          const delta = chunk.choices?.[0]?.delta?.content;
          if (delta) {
            if (!firstTokenSent) {
              firstTokenSent = true;
              tFirstToken = performance.now();
              try { onFirstToken(); } catch { /* observer error must not abort stream */ }
            }
            content += delta;
          }
          if (chunk.usage) usage = chunk.usage;
        }
      }
    }
  } finally {
    clearTimeout(timer);
    externalSignal?.removeEventListener('abort', onExternalAbort);
  }

  const tFetch = performance.now();
  const trimmed = content.trim();
  if (!trimmed) throw new ZaiError('z.ai stream returned empty content');

  const tParseStart = performance.now();
  let parsed: T;
  try {
    parsed = JSON.parse(trimmed) as T;
  } catch {
    const m = trimmed.match(/\{[\s\S]*\}/);
    if (!m) throw new ZaiError(`z.ai stream returned non-JSON: ${trimmed.slice(0, 200)}`);
    try { parsed = JSON.parse(m[0]) as T; }
    catch { throw new ZaiError(`z.ai stream returned non-JSON: ${trimmed.slice(0, 200)}`); }
  }
  const tParse = performance.now();

  const timing: AiTiming = {
    fetch_ms: Math.round(tFetch - t0),
    parse_ms: Math.round(tParse - tParseStart),
    total_ms: Math.round(tParse - t0),
    prompt_tokens: usage?.prompt_tokens,
    completion_tokens: usage?.completion_tokens,
    total_tokens: usage?.total_tokens,
  };
  const ttft = firstTokenSent ? Math.round(tFirstToken - t0) : null;
  console.log(
    `[ai:${label}:stream] model=${opts.model} ttft=${ttft ?? 'n/a'}ms total=${timing.total_ms}ms` +
    (timing.total_tokens ? ` tokens=${timing.prompt_tokens}/${timing.completion_tokens}` : ''),
  );
  return { data: parsed, timing };
}

const LEN_RULES: Record<GenerateReq['length'], string> = {
  short: '5-8 words',
  medium: '9-14 words',
  long: '15-22 words',
};

const CHIP_RULES = [
  '- "chips" are 5-12 ordered phrase chunks. Joining chips with single spaces MUST equal reference_en (ignoring trailing punctuation).',
  '- Chunk by pedagogical units so learners can study English structure piece by piece. Prefer SMALLER chunks over big clauses.',
  '- Keep these multi-word units together as ONE chip:',
  '  * Phrasal verbs: "look up", "give in", "run out of", "put off".',
  '  * Verb + preposition collocations: "depend on", "consist of", "advised that".',
  '  * Fixed prepositional phrases: "in the morning", "at the risk of", "to prevent".',
  '  * Noun + noun collocations: "sugar intake", "climate change", "risk factor".',
  '  * Determiner/possessive (+ adjective) + noun: "my daily sugar intake", "the doctor".',
  '- Split at clause/phrase boundaries: subject | verb | object/complement | adjuncts.',
  '- Connectors ("that", "which", "and", "but", "to" before infinitive, "because") get their own chip when they introduce a new clause.',
  '- Modals/auxiliaries with the main verb stay together: "should reduce", "have been", "will go".',
  '- Do NOT lump a whole clause into one chip. Example for "The doctor advised that I should reduce my daily sugar intake to prevent the risk of diabetes.":',
  '  ["The doctor", "advised that", "I should reduce", "my daily sugar intake", "to prevent", "the risk of", "diabetes."]',
  '- Trailing punctuation (.,?!) attaches to the preceding chip.',
].join('\n');

const GENERATE_SYSTEM = [
  'You are a Vietnamese-to-English writing tutor.',
  'Output ONLY a JSON object matching this schema:',
  '{"vn": string, "reference_en": string, "chips": string[5..12], "notes": string}',
  'Rules:',
  '- "vn" is a natural Vietnamese sentence appropriate for the requested CEFR level.',
  '- "reference_en" is one canonical English translation.',
  CHIP_RULES,
  '- "notes" is a brief grammar/vocab note (under 15 words).',
  '- No prose outside the JSON object.',
].join('\n');

const GRADE_SYSTEM = [
  'You are a strict but fair English writing grader for Vietnamese learners.',
  'Output ONLY a JSON object matching this schema:',
  '{"score": number 0-100, "verdict": "correct"|"close"|"wrong", "mistakes": [{"span": string, "issue": string, "fix": string}], "alternatives": string[], "reference": string}',
  'Rules:',
  '- score >= 90 -> verdict "correct"; 60-89 -> "close"; <60 -> "wrong".',
  '- "mistakes" lists concrete errors (grammar, word choice, spelling, tense). Empty array if none.',
  '- "alternatives": 1-2 other valid translations (different from reference).',
  '- "reference" echoes the canonical reference translation.',
  '- Treat punctuation/case leniently. Penalize meaning, tense, agreement, and missing words.',
  '- No prose outside the JSON object.',
].join('\n');

function buildGenerateMessages(req: GenerateReq): ChatMessage[] {
  const user = `Generate one Vietnamese sentence.\nLevel: ${req.level}\nTopic: ${req.topic || 'general'}\nLength: ${req.length} (${LEN_RULES[req.length]}).\nReturn the JSON now.`;
  return [
    { role: 'system', content: GENERATE_SYSTEM },
    { role: 'user', content: user },
  ];
}

function shapeGenerated(
  req: GenerateReq,
  out: GenerateRes,
): Omit<Sentence, 'id' | 'createdAt'> {
  if (!out.vn || !out.reference_en || !Array.isArray(out.chips) || out.chips.length < 1) {
    throw new ZaiError('z.ai returned malformed generate payload');
  }
  return {
    vn: out.vn,
    reference_en: out.reference_en,
    chips: out.chips,
    notes: out.notes ?? '',
    level: req.level,
    topic: req.topic,
    length: req.length,
  };
}

export async function generateSentence(
  req: GenerateReq,
): Promise<{ sentence: Omit<Sentence, 'id' | 'createdAt'>; timing: AiTiming }> {
  const { data: out, timing } = await chatJson<GenerateRes>(
    buildGenerateMessages(req),
    'generate',
    { model: GENERATE_MODEL, maxTokens: 500, thinking: 'disabled' },
  );
  return { sentence: shapeGenerated(req, out), timing };
}

const GENERATE_BATCH_SYSTEM = [
  'You are a Vietnamese-to-English writing tutor.',
  'Output ONLY a JSON object: {"sentences": Sentence[]}, where Sentence matches:',
  '{"vn": string, "reference_en": string, "chips": string[5..12], "notes": string}',
  'Generate exactly N distinct sentences for the requested level/topic/length.',
  'Sentences MUST vary in subject, verb, and structure — no two should share the same opening clause.',
  'Per-sentence rules:',
  '- "vn" is a natural Vietnamese sentence appropriate for the requested CEFR level.',
  '- "reference_en" is one canonical English translation.',
  CHIP_RULES,
  '- "notes" is a brief grammar/vocab note (under 15 words).',
  '- No prose outside the JSON object.',
].join('\n');

// Batch generate: one LLM call → array of distinct sentences. Tolerates partial parse
// failures (skips malformed items, returns the rest). Throws only if zero items validate.
export interface BatchGenerateResult {
  sentences: Array<Omit<Sentence, 'id' | 'createdAt'>>;
  timing: AiTiming;
  rejected: number;
}

interface BatchGenerateRaw {
  sentences?: GenerateRes[];
}

export async function generateSentenceBatch(
  req: GenerateReq,
  count: number,
): Promise<BatchGenerateResult> {
  const user = `Generate ${count} distinct Vietnamese sentences.\nLevel: ${req.level}\nTopic: ${req.topic || 'general'}\nLength: ${req.length} (${LEN_RULES[req.length]}).\nReturn the JSON now.`;
  const { data, timing } = await chatJson<BatchGenerateRaw | GenerateRes[]>(
    [
      { role: 'system', content: GENERATE_BATCH_SYSTEM },
      { role: 'user', content: user },
    ],
    'generate-batch',
    // Each sentence ≈ 120-220 tokens with finer chips; 20 sentences ≈ 3-5k. 6000 leaves headroom.
    { model: GENERATE_MODEL, maxTokens: 6000, thinking: 'disabled' },
  );
  // Accept either {sentences: [...]} or a top-level array.
  const items: GenerateRes[] = Array.isArray(data)
    ? data
    : Array.isArray(data?.sentences) ? data.sentences : [];

  const sentences: Array<Omit<Sentence, 'id' | 'createdAt'>> = [];
  let rejected = 0;
  for (const item of items) {
    try {
      sentences.push(shapeGenerated(req, item));
    } catch {
      rejected++;
    }
  }
  console.log(
    `[ai:generate-batch] requested=${count} got=${items.length} accepted=${sentences.length} rejected=${rejected} total_ms=${timing.total_ms}` +
    (timing.total_tokens ? ` tokens=${timing.prompt_tokens}/${timing.completion_tokens}` : ''),
  );
  if (sentences.length === 0) {
    throw new ZaiError('z.ai batch returned zero valid sentences');
  }
  return { sentences, timing, rejected };
}

// Streaming variant: invokes onFirstToken when the model starts producing output (TTFB signal),
// then resolves with the full sentence + timing once the stream completes.
export async function generateSentenceStream(
  req: GenerateReq,
  onFirstToken: () => void,
  signal?: AbortSignal,
): Promise<{ sentence: Omit<Sentence, 'id' | 'createdAt'>; timing: AiTiming }> {
  const { data: out, timing } = await chatJsonStream<GenerateRes>(
    buildGenerateMessages(req),
    'generate',
    { model: GENERATE_MODEL, maxTokens: 500, thinking: 'disabled' },
    onFirstToken,
    signal,
  );
  return { sentence: shapeGenerated(req, out), timing };
}

function buildGradeMessages(s: Sentence, req: GradeReq): ChatMessage[] {
  const user = `Vietnamese: ${s.vn}\nReference: ${s.reference_en}\nLearner: ${req.user_answer}\nReturn the JSON now.`;
  return [
    { role: 'system', content: GRADE_SYSTEM },
    { role: 'user', content: user },
  ];
}

function shapeGraded(s: Sentence, out: GradeRes): GradeRes {
  return {
    score: clampScore(out.score),
    verdict: out.verdict ?? deriveVerdict(out.score),
    mistakes: Array.isArray(out.mistakes) ? out.mistakes : [],
    alternatives: Array.isArray(out.alternatives) ? out.alternatives : [],
    reference: out.reference || s.reference_en,
  };
}

// Cheap normalization for exact-match short-circuit. Strips punctuation, lowercases,
// collapses whitespace. Catches the common case where chip-mode users place chips in the
// correct order — we don't need an LLM round-trip just to tell them they're right.
function normalizeForCompare(s: string): string {
  return s
    .toLowerCase()
    .replace(/[\p{P}\p{S}]/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

// Returns an instant grade if the learner's answer matches the reference under loose
// normalization. Otherwise returns null and the caller falls through to the LLM.
export function tryFastGrade(s: Sentence, req: GradeReq): GradeRes | null {
  const a = normalizeForCompare(req.user_answer);
  const b = normalizeForCompare(s.reference_en);
  if (!a || !b) return null;
  if (a !== b) return null;
  return {
    score: 100,
    verdict: 'correct',
    mistakes: [],
    alternatives: [],
    reference: s.reference_en,
  };
}

export async function gradeAnswer(
  s: Sentence,
  req: GradeReq,
): Promise<{ result: GradeRes; timing: AiTiming }> {
  const { data: out, timing } = await chatJson<GradeRes>(
    buildGradeMessages(s, req),
    'grade',
    { model: GRADE_MODEL, maxTokens: 350, thinking: 'disabled' },
  );
  return { result: shapeGraded(s, out), timing };
}

// Streaming variant: invokes onFirstToken on first delta (TTFB), resolves with full grade.
export async function gradeAnswerStream(
  s: Sentence,
  req: GradeReq,
  onFirstToken: () => void,
  signal?: AbortSignal,
): Promise<{ result: GradeRes; timing: AiTiming }> {
  const { data: out, timing } = await chatJsonStream<GradeRes>(
    buildGradeMessages(s, req),
    'grade',
    { model: GRADE_MODEL, maxTokens: 350, thinking: 'disabled' },
    onFirstToken,
    signal,
  );
  return { result: shapeGraded(s, out), timing };
}

function clampScore(n: unknown): number {
  const v = typeof n === 'number' ? n : Number(n);
  if (!Number.isFinite(v)) return 0;
  return Math.max(0, Math.min(100, Math.round(v)));
}

function deriveVerdict(score: unknown): GradeRes['verdict'] {
  const v = clampScore(score);
  if (v >= 90) return 'correct';
  if (v >= 60) return 'close';
  return 'wrong';
}

// DI seam: production uses real implementations; tests swap via __setZaiForTests.
export interface ZaiClient {
  generateSentence: typeof generateSentence;
  generateSentenceStream: typeof generateSentenceStream;
  generateSentenceBatch: typeof generateSentenceBatch;
  gradeAnswer: typeof gradeAnswer;
  gradeAnswerStream: typeof gradeAnswerStream;
}

export const zai: ZaiClient = {
  generateSentence,
  generateSentenceStream,
  generateSentenceBatch,
  gradeAnswer,
  gradeAnswerStream,
};

export function __setZaiForTests(client: Partial<ZaiClient>): void {
  Object.assign(zai, client);
}

export { ZaiError };
