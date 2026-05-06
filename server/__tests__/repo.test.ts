import { beforeEach, describe, expect, test } from 'bun:test';
import { eq } from 'drizzle-orm';
import { resetDb } from './setup';
import { db } from '../db/client';
import { sentences } from '../db/schema';
import {
  appendSentence,
  bumpWrongAttempt,
  findSentenceById,
  insertBatch,
  markPassed,
  pendingCount,
  pickNextForPool,
  recentSentences,
  recordAttempt,
  recentAttempts,
  releaseRefillLock,
  tryAcquireRefillLock,
} from '../db/repo';

const baseSentence = {
  vn: 'Tôi học tiếng Anh.',
  reference_en: 'I study English.',
  chips: ['I', 'study', 'English'],
  notes: 'present simple',
  level: 'A1' as const,
  topic: 'daily life',
  length: 'short' as const,
  timing: { fetch_ms: 100, parse_ms: 1, total_ms: 101 },
};

beforeEach(async () => {
  await resetDb();
});

describe('appendSentence', () => {
  test('inserts a new row and persists chips + timing', async () => {
    const s = await appendSentence(baseSentence);
    expect(s.id).toMatch(/^[0-9a-f-]{36}$/);
    expect(s.chips).toEqual(['I', 'study', 'English']);
    expect(s.timing).toEqual({ fetch_ms: 100, parse_ms: 1, total_ms: 101 });
    expect(s.createdAt).toMatch(/T/);
  });

  test('returns existing row on duplicate vn (idempotent)', async () => {
    const a = await appendSentence(baseSentence);
    const b = await appendSentence({ ...baseSentence });
    expect(b.id).toBe(a.id);
    const all = await recentSentences();
    expect(all.length).toBe(1);
  });

  test('treats whitespace and case differences as duplicates via vn_hash', async () => {
    const a = await appendSentence(baseSentence);
    const b = await appendSentence({ ...baseSentence, vn: '  TÔI HỌC TIẾNG ANH.  ' });
    expect(b.id).toBe(a.id);
  });
});

describe('findSentenceById', () => {
  test('returns null for missing id', async () => {
    const r = await findSentenceById('00000000-0000-0000-0000-000000000000');
    expect(r).toBeNull();
  });

  test('returns row for existing id', async () => {
    const s = await appendSentence(baseSentence);
    const r = await findSentenceById(s.id);
    expect(r?.vn).toBe(baseSentence.vn);
  });
});

describe('recentSentences', () => {
  test('orders by createdAt desc and respects limit', async () => {
    const s1 = await appendSentence(baseSentence);
    const s2 = await appendSentence({ ...baseSentence, vn: 'Tôi đọc sách.' });
    const r = await recentSentences(10);
    expect(r.length).toBe(2);
    expect(r[0]!.id).toBe(s2.id);
    expect(r[1]!.id).toBe(s1.id);
  });
});

describe('attempts', () => {
  test('recordAttempt persists row and recentAttempts filters by sentence', async () => {
    const s = await appendSentence(baseSentence);
    const a = await recordAttempt({
      sentenceId: s.id,
      userAnswer: 'I learn English',
      score: 75,
      verdict: 'close',
      mistakes: [{ span: 'learn', issue: 'tense', fix: 'study' }],
      alternatives: ['I am studying English'],
      timing: { fetch_ms: 50, parse_ms: 1, total_ms: 51 },
    });
    expect(a.score).toBe(75);
    expect(a.verdict).toBe('close');
    expect(a.mistakes[0]?.fix).toBe('study');

    const list = await recentAttempts(s.id);
    expect(list.length).toBe(1);
    expect(list[0]!.id).toBe(a.id);
  });

  test('deleting a sentence cascades attempts', async () => {
    const s = await appendSentence(baseSentence);
    await recordAttempt({
      sentenceId: s.id,
      userAnswer: 'x',
      score: 10,
      verdict: 'wrong',
      mistakes: [],
      alternatives: [],
    });
    await db.delete(sentences).where(eq(sentences.id, s.id));
    const list = await recentAttempts(s.id);
    expect(list.length).toBe(0);
  });
});

// =============================================================================
// Pool repo tests
// =============================================================================

const POOL_KEY = { level: 'A1' as const, topic: 'daily life', length: 'short' as const };

async function seedPool(n: number): Promise<string[]> {
  const rows = Array.from({ length: n }, (_, i) => ({
    vn: `Câu pool ${i}.`,
    reference_en: `Pool sentence ${i}.`,
    chips: ['Pool', `sentence ${i}.`],
    notes: '',
    level: POOL_KEY.level,
    topic: POOL_KEY.topic,
    length: POOL_KEY.length,
  }));
  await insertBatch(rows);
  const all = await db.select().from(sentences);
  return all.map(r => r.id);
}

describe('pickNextForPool', () => {
  test('returns null on empty pool', async () => {
    const r = await pickNextForPool(POOL_KEY.level, POOL_KEY.topic, POOL_KEY.length);
    expect(r).toBeNull();
  });

  test('flips status pending → served', async () => {
    await seedPool(1);
    const r = await pickNextForPool(POOL_KEY.level, POOL_KEY.topic, POOL_KEY.length);
    expect(r).not.toBeNull();
    const [row] = await db.select().from(sentences).where(eq(sentences.id, r!.id));
    expect(row?.status).toBe('served');
    expect(row?.servedAt).toBeTruthy();
  });

  test('concurrent picks hand out distinct rows', async () => {
    await seedPool(5);
    const results = await Promise.all([
      pickNextForPool(POOL_KEY.level, POOL_KEY.topic, POOL_KEY.length),
      pickNextForPool(POOL_KEY.level, POOL_KEY.topic, POOL_KEY.length),
      pickNextForPool(POOL_KEY.level, POOL_KEY.topic, POOL_KEY.length),
      pickNextForPool(POOL_KEY.level, POOL_KEY.topic, POOL_KEY.length),
      pickNextForPool(POOL_KEY.level, POOL_KEY.topic, POOL_KEY.length),
    ]);
    const ids = results.map(r => r?.id).filter((id): id is string => !!id);
    expect(ids.length).toBe(5);
    expect(new Set(ids).size).toBe(5);
  });

  test('recycles served-but-failed sentence after wrong_attempts threshold', async () => {
    const ids = await seedPool(1);
    const sid = ids[0]!;
    // Pick once → status='served', wrong_attempts=0.
    const a = await pickNextForPool(POOL_KEY.level, POOL_KEY.topic, POOL_KEY.length);
    expect(a?.id).toBe(sid);
    // Bump wrong attempts to 3 (the recycle threshold).
    await bumpWrongAttempt(sid);
    await bumpWrongAttempt(sid);
    await bumpWrongAttempt(sid);
    // Pick again — should recycle the same row, not return null.
    const b = await pickNextForPool(POOL_KEY.level, POOL_KEY.topic, POOL_KEY.length);
    expect(b?.id).toBe(sid);
    const [row] = await db.select().from(sentences).where(eq(sentences.id, sid));
    expect(row?.wrongAttempts).toBe(0); // counter reset on recycle
  });
});

describe('pendingCount', () => {
  test('counts only pending rows for the key', async () => {
    await seedPool(3);
    expect(await pendingCount(POOL_KEY.level, POOL_KEY.topic, POOL_KEY.length)).toBe(3);
    await pickNextForPool(POOL_KEY.level, POOL_KEY.topic, POOL_KEY.length);
    expect(await pendingCount(POOL_KEY.level, POOL_KEY.topic, POOL_KEY.length)).toBe(2);
  });

  test('topic_norm equality (loose match)', async () => {
    await seedPool(1);
    expect(await pendingCount('A1', '  DAILY LIFE  ', 'short')).toBe(1);
  });
});

describe('markPassed / bumpWrongAttempt', () => {
  test('markPassed sets status', async () => {
    const ids = await seedPool(1);
    await markPassed(ids[0]!);
    const [row] = await db.select().from(sentences).where(eq(sentences.id, ids[0]!));
    expect(row?.status).toBe('passed');
  });

  test('bumpWrongAttempt increments counter', async () => {
    const ids = await seedPool(1);
    await bumpWrongAttempt(ids[0]!);
    await bumpWrongAttempt(ids[0]!);
    const [row] = await db.select().from(sentences).where(eq(sentences.id, ids[0]!));
    expect(row?.wrongAttempts).toBe(2);
  });
});

describe('refill lock', () => {
  test('first acquire wins, second returns false', async () => {
    const a = await tryAcquireRefillLock('A1|x|short');
    const b = await tryAcquireRefillLock('A1|x|short');
    expect(a).toBe(true);
    expect(b).toBe(false);
    await releaseRefillLock('A1|x|short');
    const c = await tryAcquireRefillLock('A1|x|short');
    expect(c).toBe(true);
  });
});
