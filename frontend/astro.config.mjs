import { defineConfig } from 'astro/config';

const site = process.env.PUBLIC_SITE_URL || 'https://io.ihua.run';
const siteUrl = new URL(site);
if (siteUrl.protocol !== 'https:' || siteUrl.username || siteUrl.password) {
  throw new Error('PUBLIC_SITE_URL must be an HTTPS URL without credentials');
}

export default defineConfig({ site: siteUrl.origin, output: 'static', trailingSlash: 'always', build: { format: 'directory' } });
