/**
 * Minimal fake Supabase client for route/pipeline tests.
 *
 * Every query is recorded as { table, ops } and answered by a handler the
 * test provides, so tests can both script responses and assert on what the
 * code asked the database to do.
 */

export interface QueryResult {
  data?: unknown;
  error?: { message: string } | null;
  count?: number | null;
}

export type Op = [string, ...unknown[]];

export interface RecordedQuery {
  table: string;
  ops: Op[];
}

export type Handler = (query: RecordedQuery) => QueryResult | undefined;

const CHAIN_METHODS = [
  'select', 'insert', 'update', 'delete', 'upsert',
  'eq', 'neq', 'in', 'is', 'lt', 'gt', 'lte', 'gte', 'ilike', 'not',
  'order', 'limit', 'range', 'single', 'maybeSingle',
] as const;

export function createFakeSupabase(handler: Handler, user: { id: string } | null = { id: USER_ID }) {
  const calls: RecordedQuery[] = [];

  const run = (query: RecordedQuery): QueryResult => {
    calls.push(query);
    const result = handler(query) ?? {};
    return { data: result.data ?? null, error: result.error ?? null, count: result.count ?? null };
  };

  const makeQuery = (table: string) => {
    const ops: Op[] = [];
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const query: any = {};
    for (const method of CHAIN_METHODS) {
      query[method] = (...args: unknown[]) => {
        ops.push([method, ...args]);
        return query;
      };
    }
    query.then = (resolve: (v: QueryResult) => unknown, reject: (e: unknown) => unknown) =>
      Promise.resolve()
        .then(() => run({ table, ops }))
        .then(resolve, reject);
    return query;
  };

  const client = {
    calls,
    from: (table: string) => makeQuery(table),
    rpc: (name: string, args: unknown) => Promise.resolve(run({ table: `rpc:${name}`, ops: [['args', args]] })),
    auth: {
      getUser: async () => ({ data: { user }, error: user ? null : { message: 'no session' } }),
    },
    storage: {
      from: (bucket: string) => ({
        createSignedUrl: async (path: string, ttl: number) =>
          run({ table: `storage:createSignedUrl`, ops: [['args', bucket, path, ttl]] }),
        remove: async (paths: string[]) =>
          run({ table: `storage:remove`, ops: [['args', bucket, paths]] }),
      }),
    },
  };

  return client;
}

/** Find the first op with this name in a recorded query */
export function op(query: RecordedQuery, name: string): unknown[] | undefined {
  const found = query.ops.find(([method]) => method === name);
  return found ? found.slice(1) : undefined;
}

/** What kind of statement a recorded query is */
export function kind(query: RecordedQuery): 'select' | 'insert' | 'update' | 'delete' | 'upsert' | 'other' {
  const first = query.ops.find(([m]) => ['insert', 'update', 'delete', 'upsert'].includes(m));
  if (first) return first[0] as 'insert' | 'update' | 'delete' | 'upsert';
  return query.ops.some(([m]) => m === 'select') ? 'select' : 'other';
}

export const USER_ID = '11111111-1111-4111-8111-111111111111';
export const OTHER_USER_ID = '22222222-2222-4222-8222-222222222222';
export const PODCAST_ID = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';

export function jsonRequest(url: string, body: unknown, init: RequestInit = {}) {
  return new Request(`http://localhost${url}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
    ...init,
  });
}
