import pg from 'pg';
import { initialState, type State } from './state.js';

export interface Store {
  transaction<T>(work: (state: State) => T | Promise<T>): Promise<T>;
  read<T>(work: (state: Readonly<State>) => T): Promise<T>;
  close(): Promise<void>;
}
// Deliberate test/development adapter. The production entrypoint never selects it implicitly.
export class MemoryStore implements Store {
  private state: State; private tail: Promise<unknown> = Promise.resolve();
  constructor(seed: State = initialState()) { this.state = structuredClone(seed); }
  transaction<T>(work: (state: State) => T | Promise<T>): Promise<T> {
    const operation = this.tail.then(async () => {
      const draft = structuredClone(this.state); const result = await work(draft);
      this.state = draft; return structuredClone(result);
    });
    this.tail = operation.catch(() => {}); return operation;
  }
  async read<T>(work: (state: Readonly<State>) => T): Promise<T> { await this.tail; return structuredClone(work(structuredClone(this.state))); }
  async close(): Promise<void> { await this.tail; }
}
export class PostgresStore implements Store {
  readonly pool: pg.Pool;
  constructor(databaseUrl: string) { this.pool = new pg.Pool({ connectionString: databaseUrl, max: 10, connectionTimeoutMillis: 10_000 }); }
  async transaction<T>(work: (state: State) => T | Promise<T>): Promise<T> {
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');
      const row = await client.query<{ data: State }>('SELECT data FROM portfolio_state WHERE id = 1 FOR UPDATE');
      if (!row.rows[0]) throw new Error('Database is not migrated; run pnpm --filter @portfolio/backend migrate');
      const state = row.rows[0].data;
      if (state.schemaVersion !== 1) throw new Error('Unsupported state schema version');
      const result = await work(state);
      await client.query('UPDATE portfolio_state SET data = $1::jsonb, updated_at = now() WHERE id = 1', [JSON.stringify(state)]);
      await client.query('COMMIT'); return structuredClone(result);
    } catch (error) { await client.query('ROLLBACK'); throw error; } finally { client.release(); }
  }
  async read<T>(work: (state: Readonly<State>) => T): Promise<T> {
    const result = await this.pool.query<{ data: State }>('SELECT data FROM portfolio_state WHERE id = 1');
    if (!result.rows[0]) throw new Error('Database is not migrated; run pnpm --filter @portfolio/backend migrate');
    return work(result.rows[0].data);
  }
  async close(): Promise<void> { await this.pool.end(); }
}
