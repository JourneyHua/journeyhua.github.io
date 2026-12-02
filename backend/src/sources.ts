import { isDefaultAllowedPath, type Repository } from '@portfolio/shared';
import { createHash } from 'node:crypto';
import { requireThat } from './errors.js';
import type { SourceReference } from './state.js';

export const MAX_DOCUMENTS = 32;
export const MAX_DOCUMENT_BYTES = 64 * 1024;
export const MAX_TOTAL_BYTES = 256 * 1024;
export function safeExtraPath(path: string): boolean {
  if (path.length > 240 || path.includes('..') || /[\\%?#:\x00-\x1f]/.test(path) || path.startsWith('/')) return false;
  // An explicit exact document grant, never a directory/glob/source-code/Issue/PR grant.
  return /^(?:docs\/[a-z0-9_./ -]+|[a-z0-9_-]+)\.(?:md|mdx|txt|rst)$/i.test(path)
    && !/(?:^|\/)(?:src|source|issues?|pulls?|pr|node_modules|vendor|\.git)(?:\/|$)/i.test(path);
}
export function allowedPath(path: string, repository: Repository): boolean {
  if (path.includes('..') || /[\\%?#:\x00-\x1f]/.test(path) || path.startsWith('/')) return false;
  return isDefaultAllowedPath(path, repository.private) || (safeExtraPath(path) && repository.extraAllowedPaths.includes(path));
}
export function selectReferences(refs: SourceReference[], repository: Repository): SourceReference[] {
  const selected = refs.filter(ref => allowedPath(ref.path, repository) && ref.size >= 0 && ref.size <= MAX_DOCUMENT_BYTES)
    .sort((a, b) => a.path.localeCompare(b.path));
  requireThat(selected.length <= MAX_DOCUMENTS, 422, 'source_limit', 'Too many allowed documents; reduce the source allowlist');
  return selected;
}
export function sourceHash(repository: Repository, refs: SourceReference[]): string {
  const { sourceHash: _hash, updatedAt: _updatedAt, ...metadata } = repository;
  return createHash('sha256').update(JSON.stringify({ metadata, refs: refs.map(({ path, sha, size }) => ({ path, sha, size })) })).digest('hex');
}
