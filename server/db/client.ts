// Singleton Postgres pool + Drizzle instance. Lazy boot: connection only opens on first query.

import { Pool } from 'pg';
import { drizzle } from 'drizzle-orm/node-postgres';
import * as schema from './schema';

const url = Bun.env.DATABASE_URL;
if (!url) console.warn('[db] DATABASE_URL not set; queries will fail');

export const pool = new Pool({
  connectionString: url,
  max: 5,
});

export const db = drizzle(pool, { schema, casing: 'snake_case' });
