import { loadLocalEnv } from './env.js';
import { createApp } from './app.js';
import { readConfig } from './config.js';
import { MemoryStore, PostgresStore } from './store.js';

loadLocalEnv();
const config = readConfig();
const store = config.databaseUrl ? new PostgresStore(config.databaseUrl) : new MemoryStore();
const app = await createApp({ config, store, logger: true });
for (const signal of ['SIGINT', 'SIGTERM'] as const) process.once(signal, async () => { await app.close(); process.exit(0); });
try { await app.listen({ host: config.host, port: config.port }); }
catch (error) { await app.close(); throw error; }
