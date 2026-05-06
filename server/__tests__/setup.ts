// Test harness: guards against running tests on a non-test DB and provides reset helpers.

import { sql } from 'drizzle-orm';
import { db, pool } from '../db/client';

const url = Bun.env.DATABASE_URL ?? '';
if (!/test/i.test(url)) {
  throw new Error(
    `[tests] refusing to run: DATABASE_URL must include "test" (got ${url || '<empty>'}). Use .env.test.`,
  );
}

export async function resetDb(): Promise<void> {
  await db.execute(sql`TRUNCATE TABLE attempts, sentences, pool_locks RESTART IDENTITY CASCADE`);
}

// Pool intentionally NOT closed in afterAll: it's a module singleton shared across test files.
// Bun's test runner exits the process when complete, releasing sockets.
export { pool };
