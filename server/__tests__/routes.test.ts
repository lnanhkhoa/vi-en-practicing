import { beforeEach, describe, expect, test } from 'bun:test';
import { eq } from 'drizzle-orm';
import { resetDb } from './setup';
import { handleRequest } from '../index';
import { __setZaiForTests } from '../zai';
import { db } from '../db/client';
import { sentences } from '../db/schema';
import type { Sentence } from '../types';

// Stub z.ai once for the whole suite. No network calls.
let quickCounter = 0;
__setZaiForTests({
  generateSentenceStream: async (req) => {
    quickCounter++;
    return {
      sentence: {
        vn: `Câu nhanh ${quickCounter}.`,
        reference_en: `Quick sentence ${quickCounter}.`,
        chips: ['Quick', `sentence ${quickCounter}.`],
        notes: '',
        level: req.level,
        topic: req.topic,
        length: req.length,
      },
      timing: { fetch_ms: 1, parse_ms: 0, total_ms: 1 },
    };
  },
  generateSentenceBatch: async (req, count) => ({
    // Produce `count` distinct sentences so vn_hash dedup doesn't collapse them.
    sentences: Array.from({ length: count }, (_, i) => ({
      vn: `Câu batch ${quickCounter}-${i}.`,
      reference_en: `Batch sentence ${quickCounter}-${i}.`,
      chips: ['Batch', `sentence ${quickCounter}-${i}.`],
      notes: '',
      level: req.level,
      topic: req.topic,
      length: req.length,
    })),
    timing: { fetch_ms: 1, parse_ms: 0, total_ms: 1 },
    rejected: 0,
  }),
  gradeAnswer: async () => ({
    result: {
      score: 95,
      verdict: 'correct',
      mistakes: [],
      alternatives: [],
      reference: 'Quick sentence 1.',
    },
    timing: { fetch_ms: 1, parse_ms: 0, total_ms: 1 },
  }),
});

const post = (path: string, body: unknown) =>
  handleRequest(
    new Request(`http://test${path}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    }),
  );

const get = (path: string) =>
  handleRequest(new Request(`http://test${path}`));

beforeEach(async () => {
  await resetDb();
});

describe('GET /api/health', () => {
  test('returns ok', async () => {
    const res = await get('/api/health');
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true });
  });
});

describe('GET /api/next-sentence', () => {
  test('returns a sentence + triggers quickfill on cold pool', async () => {
    const res = await get('/api/next-sentence?level=A1&topic=daily%20life&length=short');
    expect(res.status).toBe(200);
    const body = (await res.json()) as Sentence;
    expect(body.id).toMatch(/^[0-9a-f-]{36}$/);
    expect(body.vn).toMatch(/^Câu nhanh \d+/);
    expect(body.chips.length).toBeGreaterThan(0);

    // Quickfill served the streaming sentence; background batch fills the rest after we yield.
    await new Promise(r => setTimeout(r, 200));
    const remaining = await db.select().from(sentences);
    // 1 (quick, now served) + 9 (background batch with POOL_SIZE=10) = 10 rows total.
    expect(remaining.length).toBeGreaterThanOrEqual(2);
    expect(remaining.filter(r => r.status === 'served').length).toBe(1);
  });

  test('rejects invalid level', async () => {
    const res = await get('/api/next-sentence?level=Z9&topic=x&length=short');
    expect(res.status).toBe(400);
  });

  test('rejects invalid length', async () => {
    const res = await get('/api/next-sentence?level=A1&topic=x&length=huge');
    expect(res.status).toBe(400);
  });

  test('serves distinct sentences across consecutive calls', async () => {
    // First call triggers quickfill + bg batch. Wait for the bg batch to land before the rest.
    const first = await get('/api/next-sentence?level=A1&topic=greeting&length=short');
    expect(first.status).toBe(200);
    await new Promise(r => setTimeout(r, 200));
    const ids: string[] = [(await first.json() as Sentence).id];
    for (let i = 0; i < 4; i++) {
      const res = await get('/api/next-sentence?level=A1&topic=greeting&length=short');
      const b = (await res.json()) as Sentence;
      ids.push(b.id);
    }
    expect(new Set(ids).size).toBe(5);
  });
});

describe('POST /api/grade lifecycle', () => {
  async function pickOne() {
    const res = await get('/api/next-sentence?level=A1&topic=greeting&length=short');
    return (await res.json()) as Sentence;
  }

  test('verdict=correct marks sentence as passed', async () => {
    const s = await pickOne();
    const res = await post('/api/grade', { id: s.id, user_answer: 'Wrong but mock returns correct.' });
    expect(res.status).toBe(200);
    // Lifecycle update is fire-and-forget; await microtask drain.
    await new Promise(r => setTimeout(r, 50));
    const [row] = await db.select().from(sentences).where(eq(sentences.id, s.id));
    expect(row?.status).toBe('passed');
  });

  test('exact-match fast-path also marks passed', async () => {
    const s = await pickOne();
    // user_answer matches the mocked reference_en after normalization.
    const res = await post('/api/grade', { id: s.id, user_answer: s.reference_en });
    expect(res.status).toBe(200);
    const body = (await res.json()) as { score: number; timing: { total_ms: number } };
    expect(body.score).toBe(100);
    expect(body.timing.total_ms).toBe(0);
    await new Promise(r => setTimeout(r, 50));
    const [row] = await db.select().from(sentences).where(eq(sentences.id, s.id));
    expect(row?.status).toBe('passed');
  });

  test('returns 404 for unknown id', async () => {
    const res = await post('/api/grade', {
      id: '00000000-0000-0000-0000-000000000000',
      user_answer: 'x',
    });
    expect(res.status).toBe(404);
  });

  test('returns 400 for missing id', async () => {
    const res = await post('/api/grade', { user_answer: 'x' });
    expect(res.status).toBe(400);
  });
});

describe('GET /api/attempts', () => {
  test('rejects malformed sentenceId', async () => {
    const res = await get('/api/attempts?sentenceId=bad');
    expect(res.status).toBe(400);
  });
});

describe('removed routes', () => {
  test('POST /api/generate is gone', async () => {
    const res = await post('/api/generate', { level: 'A1', topic: 'x', length: 'short' });
    expect(res.status).toBe(404);
  });

  test('POST /api/generate-stream is gone', async () => {
    const res = await post('/api/generate-stream', { level: 'A1', topic: 'x', length: 'short' });
    expect(res.status).toBe(404);
  });
});
