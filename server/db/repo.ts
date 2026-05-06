// Drizzle-backed implementations for sentence + attempt persistence + pool ops.

import { createHash } from 'node:crypto';
import { and, desc, eq, sql } from 'drizzle-orm';
import { db } from './client';
import { attempts, poolLocks, sentences, type DbAttempt, type DbSentence } from './schema';
import type {
  AiTiming,
  Attempt,
  Length,
  Level,
  Mistake,
  Sentence,
  Verdict,
} from '../types';

const POOL_LOCK_TTL_MS = Number(Bun.env.POOL_LOCK_TTL_MS ?? 60_000);
const RECYCLE_AFTER_WRONG = Number(Bun.env.POOL_RECYCLE_AFTER_WRONG ?? 3);

export function normalizeTopic(topic: string): string {
  return topic.trim().toLowerCase();
}

const hashVn = (vn: string): string =>
  createHash('sha1').update(vn.trim().toLowerCase()).digest('hex');

function rowToSentence(r: DbSentence): Sentence {
  return {
    id: r.id,
    vn: r.vn,
    reference_en: r.referenceEn,
    chips: r.chips,
    notes: r.notes,
    level: r.level as Level,
    topic: r.topic,
    length: r.length as Length,
    timing: (r.timing ?? undefined) as AiTiming | undefined,
    createdAt: r.createdAt.toISOString(),
  };
}

function rowToAttempt(r: DbAttempt): Attempt {
  return {
    id: r.id,
    sentenceId: r.sentenceId,
    userAnswer: r.userAnswer,
    score: r.score,
    verdict: r.verdict as Verdict,
    mistakes: (r.mistakes ?? []) as Mistake[],
    alternatives: r.alternatives,
    timing: (r.timing ?? undefined) as AiTiming | undefined,
    createdAt: r.createdAt.toISOString(),
  };
}

// Insert sentence; if vn_hash already exists, return existing row instead.
export async function appendSentence(
  s: Omit<Sentence, 'id' | 'createdAt'>,
): Promise<Sentence> {
  const vnHash = hashVn(s.vn);

  const inserted = await db
    .insert(sentences)
    .values({
      vn: s.vn,
      vnHash,
      referenceEn: s.reference_en,
      chips: s.chips,
      notes: s.notes,
      level: s.level,
      topic: s.topic,
      length: s.length,
      timing: (s.timing ?? null) as DbSentence['timing'],
    })
    .onConflictDoNothing({ target: sentences.vnHash })
    .returning();

  if (inserted[0]) return rowToSentence(inserted[0]);

  const [existing] = await db
    .select()
    .from(sentences)
    .where(eq(sentences.vnHash, vnHash))
    .limit(1);
  if (!existing) throw new Error('appendSentence: upsert lost the row');
  return rowToSentence(existing);
}

export async function findSentenceById(id: string): Promise<Sentence | null> {
  const [row] = await db.select().from(sentences).where(eq(sentences.id, id)).limit(1);
  return row ? rowToSentence(row) : null;
}

export async function recentSentences(limit = 1000): Promise<Sentence[]> {
  const rows = await db
    .select()
    .from(sentences)
    .orderBy(desc(sentences.createdAt))
    .limit(limit);
  return rows.map(rowToSentence);
}

export async function recordAttempt(
  input: Omit<Attempt, 'id' | 'createdAt'>,
): Promise<Attempt> {
  const [row] = await db
    .insert(attempts)
    .values({
      sentenceId: input.sentenceId,
      userAnswer: input.userAnswer,
      score: input.score,
      verdict: input.verdict,
      mistakes: input.mistakes as DbAttempt['mistakes'],
      alternatives: input.alternatives,
      timing: (input.timing ?? null) as DbAttempt['timing'],
    })
    .returning();
  if (!row) throw new Error('recordAttempt: insert returned no row');
  return rowToAttempt(row);
}

export async function recentAttempts(
  sentenceId: string,
  limit = 20,
): Promise<Attempt[]> {
  const rows = await db
    .select()
    .from(attempts)
    .where(eq(attempts.sentenceId, sentenceId))
    .orderBy(desc(attempts.createdAt))
    .limit(limit);
  return rows.map(rowToAttempt);
}

// =============================================================================
// Pool operations
// =============================================================================

// Atomic pick: select a pickable sentence (pending OR served-but-recyclable),
// flip status to 'served', stamp served_at. Uses FOR UPDATE SKIP LOCKED so two
// concurrent callers never hand out the same row. Returns null when pool empty.
export async function pickNextForPool(
  level: Level,
  topic: string,
  length: Length,
): Promise<Sentence | null> {
  const topicNorm = normalizeTopic(topic);
  return db.transaction(async tx => {
    const pickable = sql`(
      ${sentences.status} = 'pending'
      OR (${sentences.status} = 'served' AND ${sentences.wrongAttempts} >= ${RECYCLE_AFTER_WRONG})
    )`;
    const rows = await tx
      .select()
      .from(sentences)
      .where(
        and(
          eq(sentences.level, level),
          eq(sentences.topicNorm, topicNorm),
          eq(sentences.length, length),
          pickable,
        ),
      )
      // Pending first, then recyclable served. Within each group, oldest first.
      .orderBy(sql`(${sentences.status} = 'pending') DESC`, sentences.createdAt)
      .limit(1)
      .for('update', { skipLocked: true });
    const row = rows[0];
    if (!row) return null;
    await tx
      .update(sentences)
      .set({ status: 'served', servedAt: new Date(), wrongAttempts: 0 })
      .where(eq(sentences.id, row.id));
    return rowToSentence({ ...row, status: 'served', wrongAttempts: 0, servedAt: new Date() });
  });
}

export async function pendingCount(
  level: Level,
  topic: string,
  length: Length,
): Promise<number> {
  const topicNorm = normalizeTopic(topic);
  const [row] = await db
    .select({ n: sql<number>`count(*)::int` })
    .from(sentences)
    .where(
      and(
        eq(sentences.level, level),
        eq(sentences.topicNorm, topicNorm),
        eq(sentences.length, length),
        eq(sentences.status, 'pending'),
      ),
    );
  return row?.n ?? 0;
}

export async function markPassed(sentenceId: string): Promise<void> {
  await db
    .update(sentences)
    .set({ status: 'passed' })
    .where(eq(sentences.id, sentenceId));
}

export async function bumpWrongAttempt(sentenceId: string): Promise<void> {
  await db
    .update(sentences)
    .set({ wrongAttempts: sql`${sentences.wrongAttempts} + 1` })
    .where(eq(sentences.id, sentenceId));
}

// Bulk insert. Skips rows whose vn_hash already exists (LLM duplicates absorbed silently).
// Returns the number of rows actually inserted.
export interface NewPoolSentence {
  vn: string;
  reference_en: string;
  chips: string[];
  notes: string;
  level: Level;
  topic: string;
  length: Length;
  timing?: AiTiming;
}

export async function insertBatch(rows: NewPoolSentence[]): Promise<number> {
  if (rows.length === 0) return 0;
  const values = rows.map(r => ({
    vn: r.vn,
    vnHash: hashVn(r.vn),
    referenceEn: r.reference_en,
    chips: r.chips,
    notes: r.notes,
    level: r.level,
    topic: r.topic,
    topicNorm: normalizeTopic(r.topic),
    length: r.length,
    status: 'pending' as const,
    timing: (r.timing ?? null) as DbSentence['timing'],
  }));
  const inserted = await db
    .insert(sentences)
    .values(values)
    .onConflictDoNothing({ target: sentences.vnHash })
    .returning({ id: sentences.id });
  return inserted.length;
}

// Try to claim the refill lock for a pool key. Returns true on success.
// If a lock exists but is older than POOL_LOCK_TTL_MS, it's reclaimed (one retry).
export async function tryAcquireRefillLock(key: string): Promise<boolean> {
  const claimed = await db
    .insert(poolLocks)
    .values({ key })
    .onConflictDoNothing({ target: poolLocks.key })
    .returning({ key: poolLocks.key });
  if (claimed.length > 0) return true;

  // Reclaim stale lock.
  const ttlSec = Math.ceil(POOL_LOCK_TTL_MS / 1000);
  const deleted = await db
    .delete(poolLocks)
    .where(
      and(
        eq(poolLocks.key, key),
        sql`${poolLocks.acquiredAt} < NOW() - (${ttlSec}::int * INTERVAL '1 second')`,
      ),
    )
    .returning({ key: poolLocks.key });
  if (deleted.length === 0) return false;

  const retry = await db
    .insert(poolLocks)
    .values({ key })
    .onConflictDoNothing({ target: poolLocks.key })
    .returning({ key: poolLocks.key });
  return retry.length > 0;
}

export async function releaseRefillLock(key: string): Promise<void> {
  await db.delete(poolLocks).where(eq(poolLocks.key, key));
}
