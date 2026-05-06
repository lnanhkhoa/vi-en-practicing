import type { Controls, GradeRes, Sentence } from './types';

// Wraps fetch to measure client-observed roundtrip alongside the server-reported AI timing.
async function postJson<T>(path: string, body: unknown): Promise<{ data: T; roundTripMs: number }> {
  const t0 = performance.now();
  const res = await fetch(path, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });
  if (!res.ok) {
    const err = await res.json().catch(() => ({ error: res.statusText })) as { error?: string };
    throw new Error(err.error || `HTTP ${res.status}`);
  }
  const data = (await res.json()) as T;
  return { data, roundTripMs: Math.round(performance.now() - t0) };
}

export interface GenerateResult { sentence: Sentence; roundTripMs: number; }
export interface GradeResult { grade: GradeRes; roundTripMs: number; }
export interface StreamOpts {
  onStarted?: () => void;
  signal?: AbortSignal;
}

// Generic SSE consumer for endpoints that emit started → done → (error). Returns the
// parsed `done` payload of type T.
async function streamSse<T>(
  path: string,
  body: unknown,
  opts: StreamOpts,
): Promise<{ data: T; roundTripMs: number }> {
  const t0 = performance.now();
  const res = await fetch(path, {
    method: 'POST',
    headers: { 'content-type': 'application/json', accept: 'text/event-stream' },
    body: JSON.stringify(body),
    signal: opts.signal,
  });
  if (!res.ok || !res.body) {
    const err = await res.json().catch(() => ({ error: res.statusText })) as { error?: string };
    throw new Error(err.error || `HTTP ${res.status}`);
  }

  const reader = res.body.getReader();
  const decoder = new TextDecoder('utf-8');
  let buf = '';
  let done: T | null = null;
  let errorMsg: string | null = null;

  while (true) {
    const { value, done: streamDone } = await reader.read();
    if (streamDone) break;
    buf += decoder.decode(value, { stream: true });
    let sep: number;
    while ((sep = buf.indexOf('\n\n')) !== -1) {
      const frame = buf.slice(0, sep);
      buf = buf.slice(sep + 2);
      let event = 'message';
      let data = '';
      for (const line of frame.split('\n')) {
        if (line.startsWith('event:')) event = line.slice(6).trim();
        else if (line.startsWith('data:')) data += line.slice(5).trim();
      }
      if (!data) continue;
      if (event === 'started') opts.onStarted?.();
      else if (event === 'done') done = JSON.parse(data) as T;
      else if (event === 'error') errorMsg = (JSON.parse(data) as { error?: string }).error ?? 'stream error';
    }
  }

  if (errorMsg) throw new Error(errorMsg);
  if (!done) throw new Error('stream ended without payload');
  return { data: done, roundTripMs: Math.round(performance.now() - t0) };
}

// Pull the next pickable sentence from the server-side pool. Cold pool triggers a blocking
// batch refill on the server (slow); warm pool returns in <50ms.
export async function nextSentence(
  c: Pick<Controls, 'level' | 'topic' | 'length'>,
): Promise<GenerateResult> {
  const t0 = performance.now();
  const params = new URLSearchParams({ level: c.level, topic: c.topic, length: c.length });
  const res = await fetch(`/api/next-sentence?${params}`);
  if (!res.ok) {
    const err = await res.json().catch(() => ({ error: res.statusText })) as { error?: string };
    throw new Error(err.error || `HTTP ${res.status}`);
  }
  const sentence = (await res.json()) as Sentence;
  return { sentence, roundTripMs: Math.round(performance.now() - t0) };
}

export async function grade(id: string, userAnswer: string): Promise<GradeResult> {
  const { data, roundTripMs } = await postJson<GradeRes>('/api/grade', { id, user_answer: userAnswer });
  return { grade: data, roundTripMs };
}

export async function gradeStream(
  id: string,
  userAnswer: string,
  opts: StreamOpts = {},
): Promise<GradeResult> {
  const { data, roundTripMs } = await streamSse<GradeRes>(
    '/api/grade-stream',
    { id, user_answer: userAnswer },
    opts,
  );
  return { grade: data, roundTripMs };
}
