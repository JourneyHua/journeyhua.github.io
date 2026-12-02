import type { APIRoute } from 'astro';
import { readSnapshot } from '../lib/snapshot';
export const GET: APIRoute = ({ site }) => {
 const snapshot = readSnapshot();
 const origin = site || new URL('https://io.ihua.run');
 const paths = ['/', ...snapshot.projects.map((p) => '/projects/' + p.slug + '/')];
 const xml = '<?xml version="1.0" encoding="UTF-8"?><urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">' + paths.map((path) => '<url><loc>' + new URL(path, origin).href.replace(/&/g,'&amp;') + '</loc></url>').join('') + '</urlset>';
 return new Response(xml, { headers: { 'Content-Type': 'application/xml; charset=utf-8' } });
};
