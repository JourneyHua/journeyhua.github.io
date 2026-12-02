import { loadEnvFile } from 'node:process';
import { fileURLToPath } from 'node:url';

/** Local convenience only. Existing process.env wins; production uses platform secrets. */
export function loadLocalEnv() {
  if (process.env.NODE_ENV === 'production') return;
  try { loadEnvFile(fileURLToPath(new URL('../.env', import.meta.url))); }
  catch (error) { if (!(error && typeof error === 'object' && 'code' in error && error.code === 'ENOENT')) throw error; }
}
