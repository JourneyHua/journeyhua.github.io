import assert from 'node:assert/strict';
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import test from 'node:test';

const root = fileURLToPath(new URL('../', import.meta.url));
const output = fileURLToPath(new URL('./.generated-route-test/', import.meta.url));
const astro = fileURLToPath(new URL('../node_modules/astro/astro.js', import.meta.url));
const fixture = fileURLToPath(new URL('./fixtures/reviewed-snapshot.json', import.meta.url));
function build(snapshotPath: string) {
  return spawnSync(process.execPath, [astro, 'build', '--outDir', output], { cwd:root, env:{ ...process.env, PUBLISH_SNAPSHOT_PATH:snapshotPath, PUBLIC_SITE_URL:'https://portfolio.example.test', PUBLIC_API_URL:'https://admin.example.test' }, encoding:'utf8', timeout:90000 });
}

test('Astro builds real detail, alias, metadata, zero-trust text and same-origin admin routes', () => {
  try {
    const result = build(fixture);
    assert.equal(result.status,0,result.stdout + result.stderr);
    const home = readFileSync(output + '/index.html','utf8');
    const detail = readFileSync(output + '/projects/render-fixture/index.html','utf8');
    const alias = readFileSync(output + '/projects/old-render-fixture/index.html','utf8');
    const privatePage = readFileSync(output + '/projects/independent-fixture/index.html','utf8');
    const admin = readFileSync(output + '/admin/index.html','utf8');
    const sitemap = readFileSync(output + '/sitemap.xml','utf8');
    const robots = readFileSync(output + '/robots.txt','utf8');
    const oldBlog = readFileSync(output + '/404.html','utf8');
    assert.match(home,/href="https:\/\/admin.example.test\/admin\/"/);
    assert.match(home,/私有项目/);
    assert.match(detail,/rel="canonical" href="https:\/\/portfolio.example.test\/projects\/render-fixture\/"/);
    assert.match(detail,/property="og:title"/);
    assert.match(detail,/application\/ld\+json/);
    const article = detail.slice(detail.indexOf('<article class="project-detail">'),detail.indexOf('</article>'));
    assert.equal(article.includes('<script>alert('),false);
    assert.equal(article.includes('<img src=x'),false);
    const structured = detail.match(/<script type="application\/ld\+json">(.*?)<\/script>/)?.[1];
    assert.ok(structured);
    assert.equal(JSON.parse(structured).description,'<script>alert("fixture")</script> is plain text, never markup.');
    assert.match(detail,/&lt;script&gt;/);
    assert.match(detail,/\\u003cscript\\u003e/);
    assert.match(alias,/http-equiv="refresh" content="0;url=\/projects\/render-fixture\/"/);
    assert.match(alias,/rel="canonical" href="https:\/\/portfolio.example.test\/projects\/render-fixture\/"/);
    assert.match(privatePage,/私有项目/);
    assert.equal(privatePage.includes('查看源代码'),false);
    assert.match(admin,/noindex,nofollow/);
    assert.match(admin,/href="\/auth\/github\/login"/);
    assert.match(sitemap,/https:\/\/portfolio.example.test\/projects\/render-fixture\//);
    assert.equal(sitemap.includes('old-render-fixture'),false);
    assert.equal(sitemap.includes('/admin/'),false);
    assert.match(robots,/Disallow: \/admin\//);
    assert.match(oldBlog,/404/);
    assert.equal(existsSync(output + '/projects/fake-project/index.html'),false);
    const defaultSnapshot = JSON.parse(readFileSync(new URL('../data/published.json',import.meta.url),'utf8'));
    assert.equal(defaultSnapshot.projects.length,0,'fixtures never enter production snapshot');
  } finally { rmSync(output,{recursive:true,force:true}); }
});

test('Astro build fails closed on additional private fields in supplied snapshot', () => {
  const bad = fileURLToPath(new URL('./.generated-invalid-snapshot.json',import.meta.url));
  try {
    mkdirSync(root + '/test',{recursive:true});
    const snapshot = JSON.parse(readFileSync(fixture,'utf8'));
    snapshot.projects[0].repositoryId = 'private-provider-identifier';
    writeFileSync(bad,JSON.stringify(snapshot));
    const result = build(bad);
    assert.notEqual(result.status,0,'a leaked private field must fail the real static build');
    assert.match(result.stdout + result.stderr,/unrecognized_keys|Unrecognized key/);
  } finally { rmSync(bad,{force:true}); rmSync(output,{recursive:true,force:true}); }
});
