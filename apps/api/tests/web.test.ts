import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { createApp } from '../src/graphql/yoga.js';
import { createProjectRegistry } from '../src/projects/registry.js';
import { readWebFile } from '../src/web.js';
import { withDataDir } from './helpers/seed.js';

type App = ReturnType<typeof createApp>;

const INDEX = '<!doctype html><title>Story Timeline</title>';
const SCRIPT = 'console.log("app")';

/** Runs `check` against an app that serves a small built web folder. A secret file sits next to the folder, outside it. */
async function withWebApp(check: (yoga: App, webDir: string) => Promise<void>, webDir?: string | null) {
  const parent = await mkdtemp(join(tmpdir(), 'story-web-'));
  try {
    const dir = join(parent, 'web');
    await mkdir(join(dir, 'assets'), { recursive: true });
    await writeFile(join(dir, 'index.html'), INDEX);
    await writeFile(join(dir, 'favicon.svg'), '<svg xmlns="http://www.w3.org/2000/svg"/>');
    await writeFile(join(dir, 'assets', 'index-abc123.js'), SCRIPT);
    await writeFile(join(dir, 'assets', 'index-abc123.css'), 'body{}');
    await writeFile(join(dir, 'assets', 'geist-latin.woff2'), new Uint8Array([0x77, 0x4f, 0x46, 0x32]));
    await writeFile(join(parent, 'secret.txt'), 'secret');
    await withDataDir(async (dataDir) => {
      const registry = createProjectRegistry(dataDir);
      try {
        await check(createApp(registry, { webDir: webDir === null ? undefined : (webDir ?? dir) }), dir);
      } finally {
        await registry.close();
      }
    });
  } finally {
    await rm(parent, { recursive: true, force: true });
  }
}

test('the web app is served on /, with index.html never cached', async () => {
  await withWebApp(async (yoga) => {
    const page = await yoga.fetch('http://localhost:4000/');
    assert.equal(page.status, 200);
    assert.equal(page.headers.get('content-type'), 'text/html; charset=utf-8');
    assert.equal(page.headers.get('cache-control'), 'no-cache');
    assert.equal(await page.text(), INDEX);
    const index = await yoga.fetch('http://localhost:4000/index.html');
    assert.equal(index.headers.get('cache-control'), 'no-cache');
  });
});

test('files get their content type, and /assets/ files are cached for good', async () => {
  await withWebApp(async (yoga) => {
    const script = await yoga.fetch('http://localhost:4000/assets/index-abc123.js');
    assert.equal(script.status, 200);
    assert.equal(script.headers.get('content-type'), 'text/javascript; charset=utf-8');
    assert.equal(script.headers.get('cache-control'), 'public, max-age=31536000, immutable');
    assert.equal(await script.text(), SCRIPT);
    const css = await yoga.fetch('http://localhost:4000/assets/index-abc123.css');
    assert.equal(css.headers.get('content-type'), 'text/css; charset=utf-8');
    const font = await yoga.fetch('http://localhost:4000/assets/geist-latin.woff2');
    assert.equal(font.headers.get('content-type'), 'font/woff2');
    assert.deepEqual(new Uint8Array(await font.arrayBuffer()), new Uint8Array([0x77, 0x4f, 0x46, 0x32]));
    const icon = await yoga.fetch('http://localhost:4000/favicon.svg');
    assert.equal(icon.headers.get('content-type'), 'image/svg+xml');
    assert.equal(icon.headers.get('cache-control'), null);
  });
});

test('an unknown path without an extension gets index.html; a missing file gets 404', async () => {
  await withWebApp(async (yoga) => {
    for (const path of ['/projects/odyssey', '/timeline', '/assets']) {
      const page = await yoga.fetch(`http://localhost:4000${path}`);
      assert.equal(page.status, 200, path);
      assert.equal(await page.text(), INDEX, path);
    }
    const missing = await yoga.fetch('http://localhost:4000/assets/missing-123.js');
    assert.equal(missing.status, 404);
  });
});

test('HEAD sends the headers without a body', async () => {
  await withWebApp(async (yoga) => {
    const head = await yoga.fetch('http://localhost:4000/assets/index-abc123.js', { method: 'HEAD' });
    assert.equal(head.status, 200);
    assert.equal(head.headers.get('content-length'), String(SCRIPT.length));
    assert.equal(await head.text(), '');
  });
});

test('a path outside the web folder is refused', async () => {
  await withWebApp(async (yoga, webDir) => {
    for (const path of ['/..%2Fsecret.txt', '/..%2f..%2fsecret.txt', '/assets/..%2F..%2Fsecret.txt', '/..%5Csecret.txt', '/..%2Fsecret']) {
      const response = await yoga.fetch(`http://localhost:4000${path}`);
      assert.notEqual(response.status, 200, path);
      assert.doesNotMatch(await response.text(), /secret$|Story Timeline/, path);
    }
    // The URL parser removes plain `..` segments, so these stay inside the folder.
    assert.equal((await yoga.fetch('http://localhost:4000/../secret.txt')).status, 404);
    assert.equal((await yoga.fetch('http://localhost:4000/%2e%2e/secret.txt')).status, 404);

    for (const path of ['/../secret.txt', '/../../etc/passwd', '/assets/../../secret.txt', '/../web-other/index.html', '/../secret']) {
      assert.equal((await readWebFile(webDir, path)).status, 403, path);
    }
    assert.equal((await readWebFile(webDir, '/%E0%A4%A')).status, 400, 'bad escape');
    assert.equal((await readWebFile(webDir, '/index.html%00.js')).status, 400, 'NUL byte');
  });
});

test('/graphql still answers queries and the GraphiQL page', async () => {
  await withWebApp(async (yoga) => {
    const query = await yoga.fetch('http://localhost:4000/graphql', {
      method: 'POST',
      headers: { origin: 'http://localhost:4000', 'content-type': 'application/json' },
      body: JSON.stringify({ query: '{ projects { id } }' }),
    });
    assert.equal(query.status, 200);
    assert.deepEqual((await query.json()).data.projects.map((p: { id: string }) => p.id), ['demo', 'empty']);
    const get = await yoga.fetch(`http://localhost:4000/graphql?query=${encodeURIComponent('{ __typename }')}`);
    assert.deepEqual(await get.json(), { data: { __typename: 'Query' } });
    const page = await yoga.fetch('http://localhost:4000/graphql', { headers: { accept: 'text/html' } });
    assert.match(await page.text(), /graphiql/i);
  });
});

test('the web app answers only GET and HEAD, and the Host check covers it', async () => {
  await withWebApp(async (yoga) => {
    const post = await yoga.fetch('http://localhost:4000/', { method: 'POST', body: 'x' });
    assert.notEqual(await post.text(), INDEX);
    const rebound = await yoga.fetch('http://evil.example:4000/', { headers: { host: 'evil.example:4000' } });
    assert.equal(rebound.status, 403);
  });
});

test('without a web folder, / is not served', async () => {
  await withWebApp(async (yoga) => {
    const page = await yoga.fetch('http://localhost:4000/');
    assert.equal(page.status, 404);
    assert.notEqual(await page.text(), INDEX);
  }, null);
});
