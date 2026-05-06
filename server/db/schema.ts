// Drizzle schema for sentences + attempts + pool locks. Snake-case column names match drizzle config.

import { pgTable, uuid, text, integer, jsonb, timestamp, index, uniqueIndex } from 'drizzle-orm/pg-core';

export const sentences = pgTable(
  'sentences',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    vn: text('vn').notNull(),
    vnHash: text('vn_hash').notNull(),
    referenceEn: text('reference_en').notNull(),
    chips: text('chips').array().notNull(),
    notes: text('notes').notNull().default(''),
    level: text('level').notNull(),
    topic: text('topic').notNull().default(''),
    topicNorm: text('topic_norm').notNull().default(''),
    length: text('length').notNull(),
    // Pool lifecycle: 'pending' (unseen) → 'served' (shown) → 'passed' (graded correct).
    status: text('status').notNull().default('pending'),
    wrongAttempts: integer('wrong_attempts').notNull().default(0),
    servedAt: timestamp('served_at', { withTimezone: true }),
    timing: jsonb('timing'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex('sentences_vn_hash_uq').on(t.vnHash),
    index('sentences_created_at_idx').on(t.createdAt),
    // Pool query: WHERE level=? AND topic_norm=? AND length=? AND status IN (...) ORDER BY created_at
    index('sentences_pool_idx').on(t.level, t.topicNorm, t.length, t.status, t.createdAt),
    index('sentences_status_idx').on(t.status),
  ],
);

// Advisory lock to serialize concurrent batch refills for the same pool key.
// Stale rows (acquired_at older than POOL_LOCK_TTL_MS) are reclaimable by the next requester.
export const poolLocks = pgTable('pool_locks', {
  key: text('key').primaryKey(),
  acquiredAt: timestamp('acquired_at', { withTimezone: true }).notNull().defaultNow(),
});

export type DbPoolLock = typeof poolLocks.$inferSelect;

export const attempts = pgTable(
  'attempts',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    sentenceId: uuid('sentence_id')
      .notNull()
      .references(() => sentences.id, { onDelete: 'cascade' }),
    userAnswer: text('user_answer').notNull(),
    score: integer('score').notNull(),
    verdict: text('verdict').notNull(),
    mistakes: jsonb('mistakes').notNull().default([]),
    alternatives: text('alternatives').array().notNull().default([]),
    timing: jsonb('timing'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index('attempts_sentence_id_idx').on(t.sentenceId),
    index('attempts_created_at_idx').on(t.createdAt),
  ],
);

export type DbSentence = typeof sentences.$inferSelect;
export type DbSentenceInsert = typeof sentences.$inferInsert;
export type DbAttempt = typeof attempts.$inferSelect;
export type DbAttemptInsert = typeof attempts.$inferInsert;
