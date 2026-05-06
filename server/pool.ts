// Pool manager: keeps the per-(level, topic, length) sentence pool stocked.
//
// Cold pool (pending=0): "quickfill" — generate ONE sentence via streaming for fast TTFB
// (~2-4s), insert it so the caller's pickNext succeeds, then fire-and-forget a full batch
// for the remaining pool capacity. The lock stays held across both phases so concurrent
// callers wait via pendingCount poll rather than firing duplicate batches.
//
// Warm pool below watermark: fire-and-forget background batch.

import {
  insertBatch,
  normalizeTopic,
  pendingCount,
  releaseRefillLock,
  tryAcquireRefillLock,
} from './db/repo';
import type { PoolKey } from './types';
import { zai, ZaiError } from './zai';

const POOL_SIZE = Number(Bun.env.POOL_SIZE ?? 10);
const REFILL_WATERMARK = Number(Bun.env.POOL_REFILL_WATERMARK ?? 3);
const ZAI_TIMEOUT_MS = Number(Bun.env.ZAI_TIMEOUT_MS ?? 120_000);
const POLL_INTERVAL_MS = Number(Bun.env.POOL_POLL_INTERVAL_MS ?? 250);

export function poolKeyStr(k: PoolKey): string {
  return `${k.level}|${normalizeTopic(k.topic)}|${k.length}`;
}

// Public entry. Guarantees that pickNextForPool will find at least one row when this resolves
// (or throws ZaiError on refill failure).
export async function ensurePool(k: PoolKey): Promise<void> {
  const pending = await pendingCount(k.level, k.topic, k.length);
  console.log(
    `[pool] state level=${k.level} topic=${normalizeTopic(k.topic)} length=${k.length} pending=${pending}`,
  );
  if (pending === 0) {
    await quickfillEmpty(k);
    return;
  }
  if (pending < REFILL_WATERMARK) {
    void refillBackground(k).catch(err => console.error('[pool] bg refill failed', err));
  }
}

// Cold-pool path: generate one sentence fast (streaming), then refill the rest in the background.
// The caller (ensurePool) only waits for the single sentence to land — typically 2-4s.
async function quickfillEmpty(k: PoolKey): Promise<void> {
  const lockKey = poolKeyStr(k);
  const got = await tryAcquireRefillLock(lockKey);
  if (!got) {
    // Another request is already filling. Wait for the first row to land.
    await waitForPending(k, ZAI_TIMEOUT_MS);
    return;
  }
  // Whether quickfill kicked off the bg task is tracked so the lock owner is unambiguous.
  let bgScheduled = false;
  try {
    const t0 = performance.now();
    const { sentence } = await zai.generateSentenceStream(
      { level: k.level, topic: k.topic, length: k.length },
      () => undefined,
    );
    await insertBatch([sentence]);
    console.log(`[pool] quickfill key=${lockKey} took=${Math.round(performance.now() - t0)}ms`);

    // Background fill for the remaining capacity. Lock ownership transfers to backgroundFill.
    void backgroundFill(k, lockKey).catch(err => {
      console.error('[pool] bg fill after quickfill failed', err);
      // Best-effort cleanup if backgroundFill never reached its finally.
      void releaseRefillLock(lockKey).catch(() => undefined);
    });
    bgScheduled = true;
  } finally {
    // Only release the lock here if we never scheduled the bg task (e.g. quickfill threw).
    if (!bgScheduled) {
      await releaseRefillLock(lockKey).catch(() => undefined);
    }
  }
}

// Owns the lock until the batch finishes. Inserts sentences when ready.
async function backgroundFill(k: PoolKey, lockKey: string): Promise<void> {
  try {
    // POOL_SIZE - 1 because quickfill already inserted one row.
    const remaining = Math.max(1, POOL_SIZE - 1);
    const { sentences, rejected } = await zai.generateSentenceBatch(
      { level: k.level, topic: k.topic, length: k.length },
      remaining,
    );
    const inserted = await insertBatch(sentences);
    console.log(
      `[pool] refill key=${lockKey} mode=quickfill-bg got=${sentences.length} inserted=${inserted} rejected=${rejected}`,
    );
  } finally {
    await releaseRefillLock(lockKey);
  }
}

// Warm-pool path: fire-and-forget batch when pending dips below the watermark.
async function refillBackground(k: PoolKey): Promise<void> {
  const lockKey = poolKeyStr(k);
  const got = await tryAcquireRefillLock(lockKey);
  if (!got) return;
  try {
    const { sentences, rejected } = await zai.generateSentenceBatch(
      { level: k.level, topic: k.topic, length: k.length },
      POOL_SIZE,
    );
    const inserted = await insertBatch(sentences);
    console.log(
      `[pool] refill key=${lockKey} mode=background got=${sentences.length} inserted=${inserted} rejected=${rejected}`,
    );
  } finally {
    await releaseRefillLock(lockKey);
  }
}

// Poll pendingCount until > 0 or timeout. Used by waiters when another request holds the lock.
async function waitForPending(k: PoolKey, timeoutMs: number): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    await new Promise(r => setTimeout(r, POLL_INTERVAL_MS));
    const n = await pendingCount(k.level, k.topic, k.length);
    if (n > 0) return;
  }
  throw new ZaiError('pool refill timed out waiting for another request');
}
