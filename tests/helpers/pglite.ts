/**
 * In-process Postgres (PGlite + pgvector) with Supabase-like roles, for
 * testing the real SQL files and their Row Level Security policies.
 */

import fs from 'node:fs';
import path from 'node:path';
import { PGlite } from '@electric-sql/pglite';
import { vector } from '@electric-sql/pglite/vector';

const ROOT = path.resolve(import.meta.dirname, '..', '..');

export function readSql(relative: string): string {
  return fs.readFileSync(path.join(ROOT, relative), 'utf8');
}

export function migrationFiles(): string[] {
  const dir = path.join(ROOT, 'supabase', 'migrations');
  return fs
    .readdirSync(dir)
    .filter((f) => f.endsWith('.sql'))
    .sort()
    .map((f) => path.join('supabase', 'migrations', f));
}

export async function createDatabase(vectorSchema: 'extensions' | 'public' = 'extensions') {
  const db = new PGlite({ extensions: { vector } });
  await db.exec(readSql('tests/helpers/supabase-stubs.sql'));
  await db.exec(`CREATE EXTENSION vector WITH SCHEMA ${vectorSchema};`);
  return db;
}

/** Run `sql` as a Supabase role, optionally as a signed-in user */
export async function asRole<T = Record<string, unknown>>(
  db: PGlite,
  role: 'anon' | 'authenticated',
  userId: string | null,
  sql: string,
  params: unknown[] = []
) {
  await db.exec(`RESET ROLE; SELECT set_config('request.jwt.claim.sub', '${userId ?? ''}', false);`);
  await db.exec(`SET ROLE ${role};`);
  try {
    return await db.query<T>(sql, params);
  } finally {
    await db.exec('RESET ROLE;');
  }
}

/** Like asRole, but returns the error message instead of throwing */
export async function tryAsRole(
  db: PGlite,
  role: 'anon' | 'authenticated',
  userId: string | null,
  sql: string,
  params: unknown[] = []
): Promise<{ rows?: Record<string, unknown>[]; error?: string }> {
  try {
    const result = await asRole(db, role, userId, sql, params);
    return { rows: result.rows };
  } catch (error) {
    return { error: (error as Error).message };
  }
}

export const embedding = (first: number) =>
  '[' + Array.from({ length: 1536 }, (_, i) => (i === 0 ? first : 0.01)).join(',') + ']';
