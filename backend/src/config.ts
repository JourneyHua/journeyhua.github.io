import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { z } from 'zod';

export interface AppCredentials { appId: string; privateKey: string; installationId: string; }
export interface Config {
  production: boolean; host: string; port: number; publicApiUrl: string; origin: string;
  publicSiteUrl?: string; sessionSecret?: string;
  databaseUrl?: string; memoryStore: boolean; frontendDist: string;
  oauth?: { clientId: string; clientSecret: string }; reader?: AppCredentials; publisher?: AppCredentials;
  publishRepository: string; publishRef: string; agentToken?: string; schedulerToken?: string; deployToken?: string;
}
const appCredentials = (env: NodeJS.ProcessEnv, prefix: string): AppCredentials | undefined => {
  const appId = env[prefix + '_ID']; const privateKey = env[prefix + '_PRIVATE_KEY'];
  const installationId = env[prefix + '_INSTALLATION_ID'];
  if (!appId || !privateKey || !installationId) return undefined;
  if (!/^\d+$/.test(appId) || !/^\d+$/.test(installationId)) throw new Error(prefix + ' IDs must be numeric');
  return { appId, privateKey: privateKey.replace(/\\n/g, '\n'), installationId };
};
export function readConfig(env: NodeJS.ProcessEnv = process.env): Config {
  const production = env.NODE_ENV === 'production';
  const memoryStore = env.MEMORY_STORE === 'true';
  if (production && (!env.DATABASE_URL || memoryStore)) throw new Error('Production requires DATABASE_URL and MEMORY_STORE must not be true');
  if (!env.DATABASE_URL && !memoryStore) throw new Error('Set DATABASE_URL, or explicitly MEMORY_STORE=true for local development/tests');
  const api = new URL(env.PUBLIC_API_URL || 'http://localhost:3000');
  if (!['http:', 'https:'].includes(api.protocol) || api.username || api.password || api.pathname !== '/' || api.search || api.hash) throw new Error('PUBLIC_API_URL must be an HTTP(S) origin');
  if (production && api.protocol !== 'https:') throw new Error('Production PUBLIC_API_URL must use HTTPS');
  if (env.ADMIN_GITHUB_LOGIN && env.ADMIN_GITHUB_LOGIN !== 'JourneyHua') throw new Error('ADMIN_GITHUB_LOGIN must be JourneyHua');
  if (env.PUBLISH_WORKFLOW_ID && env.PUBLISH_WORKFLOW_ID !== 'publish.yml') throw new Error('PUBLISH_WORKFLOW_ID must be publish.yml');
  for (const name of ['SESSION_SECRET']) if (env[name] && env[name]!.length < 32) throw new Error(name + ' must contain at least 32 characters');
  const publishRepository = env.PUBLISH_REPOSITORY || 'JourneyHua/journeyhua.github.io';
  z.string().regex(/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/).parse(publishRepository);
  if (publishRepository.toLowerCase() !== 'journeyhua/journeyhua.github.io') throw new Error('Publisher is restricted to JourneyHua/journeyhua.github.io');
  const tokens = [env.AGENT_TOKEN, env.SCHEDULER_TOKEN, env.DEPLOY_TOKEN].filter((token): token is string => !!token);
  if (tokens.some(token => token.length < 32)) throw new Error('Capability tokens must contain at least 32 characters');
  if (new Set(tokens).size !== tokens.length) throw new Error('AGENT_TOKEN, SCHEDULER_TOKEN and DEPLOY_TOKEN must be distinct');
  return {
    production, memoryStore, databaseUrl: env.DATABASE_URL, host: env.HOST || '0.0.0.0',
    port: z.coerce.number().int().min(1).max(65535).parse(env.PORT || 3000),
    publicApiUrl: api.origin, origin: api.origin, publicSiteUrl: env.PUBLIC_SITE_URL,
    sessionSecret: env.SESSION_SECRET,
    frontendDist: resolve(env.FRONTEND_DIST || fileURLToPath(new URL('../../frontend/dist', import.meta.url))),
    oauth: env.GITHUB_OAUTH_CLIENT_ID && env.GITHUB_OAUTH_CLIENT_SECRET ? { clientId: env.GITHUB_OAUTH_CLIENT_ID, clientSecret: env.GITHUB_OAUTH_CLIENT_SECRET } : undefined,
    reader: appCredentials(env, 'GITHUB_APP'), publisher: appCredentials(env, 'PUBLISHER_APP'),
    publishRepository, publishRef: env.PUBLISH_REF || 'master',
    agentToken: env.AGENT_TOKEN, schedulerToken: env.SCHEDULER_TOKEN, deployToken: env.DEPLOY_TOKEN,
  };
}
