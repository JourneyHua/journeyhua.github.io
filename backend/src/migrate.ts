import { readFile } from 'node:fs/promises';
import pg from 'pg';
import { initialState } from './state.js';
import { loadLocalEnv } from './env.js';

loadLocalEnv();

if (!process.env.DATABASE_URL) throw new Error('DATABASE_URL is required to migrate');
const pool = new pg.Pool({ connectionString: process.env.DATABASE_URL });
const client = await pool.connect();
try {
  await client.query('BEGIN');
  await client.query('SELECT pg_advisory_xact_lock(71603821)');
  await client.query('CREATE TABLE IF NOT EXISTS portfolio_migrations (name TEXT PRIMARY KEY, applied_at TIMESTAMPTZ NOT NULL DEFAULT now())');
  const name = '001_state.sql';
  const applied = await client.query('SELECT name FROM portfolio_migrations WHERE name = $1', [name]);
  if (!applied.rowCount) {
    await client.query(await readFile(new URL('../migrations/001_state.sql', import.meta.url), 'utf8'));
    await client.query('INSERT INTO portfolio_migrations (name) VALUES ($1)', [name]);
  }
  await client.query('INSERT INTO portfolio_state (id, data) VALUES (1, $1::jsonb) ON CONFLICT (id) DO NOTHING', [JSON.stringify(initialState())]);
  await client.query('COMMIT'); console.log('Database migrations complete');
} catch (error) { await client.query('ROLLBACK'); throw error; }
finally { client.release(); await pool.end(); }
