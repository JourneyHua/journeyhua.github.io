import { readFileSync } from 'node:fs';
import { PublicSnapshotSchema, type PublicSnapshot, type PublicProject } from '@portfolio/shared';

export function parseSnapshot(input: unknown): PublicSnapshot {
  const parsed = PublicSnapshotSchema.parse(input);
  for (const project of parsed.projects) {
    if (project.visibility === 'private-project' && project.links.some(({ url }) => {
      const host = new URL(url).hostname;
      return host === 'github.com' || host === 'api.github.com' || host.endsWith('.githubusercontent.com');
    })) throw new Error('Private public content cannot contain internal GitHub links');
  }
  return parsed;
}

export function readSnapshot(path = process.env.PUBLISH_SNAPSHOT_PATH): PublicSnapshot {
  const source = path || new URL('../../data/published.json', import.meta.url);
  return parseSnapshot(JSON.parse(readFileSync(source, 'utf8')));
}

export function projectRoutes(snapshot: PublicSnapshot) {
  return snapshot.projects.flatMap((project) => [
    { params: { slug: project.slug }, props: { project, alias: false } },
    ...project.aliases.map((slug) => ({ params: { slug }, props: { project, alias: true } })),
  ]);
}

export function orderedProjects(projects: PublicProject[]): PublicProject[] {
  return [...projects].sort((a, b) => Number(b.featured) - Number(a.featured) || a.order - b.order || b.updatedAt.localeCompare(a.updatedAt) || a.slug.localeCompare(b.slug));
}
