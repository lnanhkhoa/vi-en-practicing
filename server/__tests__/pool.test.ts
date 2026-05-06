import { beforeEach, describe, expect, test } from 'bun:test';
import { resetDb } from './setup';
import { db } from '../db/client';
import { sentences } from '../db/schema';
import { __setZaiForTests } from '../zai';
import { ensurePool } from '../pool';
import { insertBatch, pendingCount } from '../db/repo';

const KEY = { level: 'A1' as const, topic: 'pool-topic', length: 'short' as const };

let batchCalls = 0;
let streamCalls = 0;

beforeEach(async () => {
  await resetDb();
  batchCalls = 0;
  streamCalls = 0;
  __setZaiForTests({
    generateSentenceStream: async (req) => {
      streamCalls++;
      // Tiny delay so concurrent callers actually overlap on the lock.
      await new Promise(r => setTimeout(r, 20));
      return {
        sentence: {
          vn: `Quick ${streamCalls}.`,
          reference_en: `Quick sentence ${streamCalls}.`,
          chips: ['Quick', `sentence ${streamCalls}.`],
          notes: '',
          level: req.level,
          topic: req.topic,
          length: req.length,
        },
        timing: { fetch_ms: 1, parse_ms: 0, total_ms: 1 },
      };
    },
    generateSentenceBatch: async (req, count) => {
      batchCalls++;
      await new Promise(r => setTimeout(r, 30));
      return {
        sentences: Array.from({ length: count }, (_, i) => ({
          vn: `Câu ${batchCalls}-${i}.`,
          reference_en: `Sent ${batchCalls}-${i}.`,
          chips: ['Sent', `${batchCalls}-${i}.`],
          notes: '',
          level: req.level,
          topic: req.topic,
          length: req.length,
        })),
        timing: { fetch_ms: 1, parse_ms: 0, total_ms: 1 },
        rejected: 0,
      };
    },
  });
});

describe('ensurePool', () => {
  test('empty pool triggers quickfill (1 sentence) and background batch', async () => {
    await ensurePool(KEY);
    // ensurePool returns after quickfill; only the streaming call should be done synchronously.
    expect(streamCalls).toBe(1);
    expect(await pendingCount(KEY.level, KEY.topic, KEY.length)).toBeGreaterThan(0);
    // Wait for the background batch to land its rows.
    await new Promise(r => setTimeout(r, 200));
    expect(batchCalls).toBe(1);
  });

  test('pending at-or-above watermark skips refill', async () => {
    await insertBatch(
      Array.from({ length: 10 }, (_, i) => ({
        vn: `Seed ${i}.`,
        reference_en: `Seed ${i}.`,
        chips: ['Seed', `${i}.`],
        notes: '',
        level: KEY.level,
        topic: KEY.topic,
        length: KEY.length,
      })),
    );
    await ensurePool(KEY);
    expect(batchCalls).toBe(0);
  });

  test('pending below watermark fires background refill', async () => {
    // Seed 2 sentences so pending (2) < REFILL_WATERMARK (3) triggers the bg refill branch.
    await insertBatch(
      Array.from({ length: 2 }, (_, i) => ({
        vn: `Low ${i}.`,
        reference_en: `Low ${i}.`,
        chips: ['Low', `${i}.`],
        notes: '',
        level: KEY.level,
        topic: KEY.topic,
        length: KEY.length,
      })),
    );
    await ensurePool(KEY);
    // ensurePool returns immediately for non-empty pool; background refill races.
    await new Promise(r => setTimeout(r, 200));
    expect(batchCalls).toBe(1);
    expect(await pendingCount(KEY.level, KEY.topic, KEY.length)).toBeGreaterThan(2);
  });

  test('concurrent ensurePool against empty pool runs quickfill once', async () => {
    await Promise.all([ensurePool(KEY), ensurePool(KEY), ensurePool(KEY)]);
    expect(streamCalls).toBe(1);
    // Background batch lands shortly after.
    await new Promise(r => setTimeout(r, 200));
    expect(batchCalls).toBe(1);
    const rows = await db.select().from(sentences);
    expect(rows.length).toBeGreaterThan(0);
  });
});
