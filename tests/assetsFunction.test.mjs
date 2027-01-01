import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { onRequest } from '../functions/assets/[[path]].js';

const ROOT = path.resolve(import.meta.dirname, '..');

function makeContext(url, options = {}, assetsHandler) {
  const request = new Request(url, options);
  return {
    request,
    env: {
      ASSETS: {
        fetch: assetsHandler,
      },
    },
  };
}

function assertSecurityHeaders(headers) {
  assert.equal(headers.get('x-frame-options'), 'DENY');
  assert.equal(headers.get('x-content-type-options'), 'nosniff');
  assert.equal(headers.get('referrer-policy'), 'strict-origin-when-cross-origin');
  assert.equal(headers.get('permissions-policy'), 'camera=(), microphone=(), geolocation=()');
}

test('serves existing JS asset with immutable cache, MIME type, ETag, and security headers', async () => {
  const ctx = makeContext(
    'https://the-impossible-archive-studio.pages.dev/assets/index-JINmBLxh.js',
    { method: 'GET' },
    async () =>
      new Response('console.log("ok");', {
        status: 200,
        headers: {
          'Content-Type': 'application/javascript; charset=utf-8',
          ETag: '"abc123"',
          'X-Robots-Tag': 'noindex',
        },
      }),
  );

  const res = await onRequest(ctx);
  assert.equal(res.status, 200);
  assert.equal(res.headers.get('content-type'), 'application/javascript; charset=utf-8');
  assert.equal(res.headers.get('etag'), '"abc123"');
  assert.equal(res.headers.get('cache-control'), 'public, max-age=31536000, immutable');
  assert.equal(res.headers.get('x-robots-tag'), 'noindex');
  assertSecurityHeaders(res.headers);
  assert.equal(await res.text(), 'console.log("ok");');
});

test('serves existing CSS and font assets with immutable cache and HEAD empty body', async () => {
  const cssCtx = makeContext(
    'https://the-impossible-archive-studio.pages.dev/assets/index-Do7FQzcu.css',
    { method: 'HEAD' },
    async () =>
      new Response(null, {
        status: 200,
        headers: {
          'Content-Type': 'text/css; charset=utf-8',
        },
      }),
  );
  const cssRes = await onRequest(cssCtx);
  assert.equal(cssRes.status, 200);
  assert.equal(cssRes.headers.get('content-type'), 'text/css; charset=utf-8');
  assert.equal(cssRes.headers.get('cache-control'), 'public, max-age=31536000, immutable');
  assert.equal(cssRes.body, null);
  assertSecurityHeaders(cssRes.headers);

  const fontCtx = makeContext(
    'https://the-impossible-archive-studio.pages.dev/assets/inter-latin-400-normal-C38fXH4l.woff2',
    { method: 'GET' },
    async () =>
      new Response(new Uint8Array([0x77, 0x4f, 0x46, 0x32]), {
        status: 200,
        headers: {
          'Content-Type': 'font/woff2',
        },
      }),
  );
  const fontRes = await onRequest(fontCtx);
  assert.equal(fontRes.status, 200);
  assert.equal(fontRes.headers.get('content-type'), 'font/woff2');
  assert.equal(fontRes.headers.get('cache-control'), 'public, max-age=31536000, immutable');
  assertSecurityHeaders(fontRes.headers);
});

test('preserves 304 Not Modified with null body and immutable cache for valid asset', async () => {
  const ctx = makeContext(
    'https://the-impossible-archive-studio.pages.dev/assets/vendor-Bj2usitI.js',
    { method: 'GET', headers: { 'If-None-Match': '"v1"' } },
    async () =>
      new Response(null, {
        status: 304,
        headers: {
          ETag: '"v1"',
        },
      }),
  );

  const res = await onRequest(ctx);
  assert.equal(res.status, 304);
  assert.equal(res.body, null);
  assert.equal(res.headers.get('etag'), '"v1"');
  assert.equal(res.headers.get('cache-control'), 'public, max-age=31536000, immutable');
  assertSecurityHeaders(res.headers);
});

test('converts SPA index.html fallback (200 text/html) for missing old Stage 2 asset into genuine 404 no-store', async () => {
  const oldAssets = [
    '/assets/index-DIlIAjri.js',
    '/assets/vendor-Cw4MdKZG.js',
    '/assets/storage-m_q5YWKk.js',
    '/assets/index-D4GR7FeF.css',
  ];

  for (const assetPath of oldAssets) {
    const ctx = makeContext(
      `https://the-impossible-archive-studio.pages.dev${assetPath}`,
      { method: 'GET' },
      async () =>
        new Response('<!doctype html><html></html>', {
          status: 200,
          headers: {
            'Content-Type': 'text/html; charset=utf-8',
            'X-Robots-Tag': 'noindex',
          },
        }),
    );

    const res = await onRequest(ctx);
    assert.equal(res.status, 404, `expected 404 for ${assetPath}`);
    assert.equal(res.headers.get('content-type'), 'text/plain; charset=utf-8');
    assert.equal(res.headers.get('cache-control'), 'no-store, max-age=0');
    assert.equal(res.headers.get('x-robots-tag'), 'noindex');
    assert.equal(await res.text(), 'Not Found');
    assertSecurityHeaders(res.headers);
  }
});

test('normalizes ASSETS 404 response to plain non-cacheable 404 (GET and HEAD)', async () => {
  const getCtx = makeContext(
    'https://the-impossible-archive-studio.pages.dev/assets/missing-hash.js',
    { method: 'GET' },
    async () =>
      new Response('<html>404</html>', {
        status: 404,
        headers: { 'Content-Type': 'text/html; charset=utf-8' },
      }),
  );
  const getRes = await onRequest(getCtx);
  assert.equal(getRes.status, 404);
  assert.equal(getRes.headers.get('content-type'), 'text/plain; charset=utf-8');
  assert.equal(getRes.headers.get('cache-control'), 'no-store, max-age=0');
  assert.equal(await getRes.text(), 'Not Found');
  assertSecurityHeaders(getRes.headers);

  const headCtx = makeContext(
    'https://the-impossible-archive-studio.pages.dev/assets/missing-hash.js',
    { method: 'HEAD' },
    async () => new Response(null, { status: 404 }),
  );
  const headRes = await onRequest(headCtx);
  assert.equal(headRes.status, 404);
  assert.equal(headRes.headers.get('cache-control'), 'no-store, max-age=0');
  assert.equal(headRes.body, null);
});

test('blocks direct access to /assets/404.html and any .html under /assets/*', async () => {
  let fetched = false;
  const ctx = makeContext(
    'https://the-impossible-archive-studio.pages.dev/assets/404.html',
    { method: 'GET' },
    async () => {
      fetched = true;
      return new Response('<html>404</html>', {
        status: 200,
        headers: { 'Content-Type': 'text/html' },
      });
    },
  );
  const res = await onRequest(ctx);
  assert.equal(fetched, false);
  assert.equal(res.status, 404);
  assert.equal(res.headers.get('cache-control'), 'no-store, max-age=0');
});

test('rejects non-GET/HEAD methods with 405 Method Not Allowed and no-store', async () => {
  const ctx = makeContext(
    'https://the-impossible-archive-studio.pages.dev/assets/index-JINmBLxh.js',
    { method: 'POST' },
    async () => {
      throw new Error('ASSETS.fetch should not be called for POST');
    },
  );
  const res = await onRequest(ctx);
  assert.equal(res.status, 405);
  assert.equal(res.headers.get('allow'), 'GET, HEAD');
  assert.equal(res.headers.get('cache-control'), 'no-store, max-age=0');
  assertSecurityHeaders(res.headers);
});

test('validates Cloudflare static config files preserve SPA fallback and safe cache headers', () => {
  const headersContent = fs.readFileSync(path.join(ROOT, 'public/_headers'), 'utf8');
  assert.match(headersContent, /^\/\s*\n\s*Cache-Control:\s*no-cache,\s*must-revalidate/m);
  assert.match(headersContent, /^\/index\.html\s*\n\s*Cache-Control:\s*no-cache,\s*must-revalidate/m);
  assert.doesNotMatch(headersContent, /^\/assets\/\*/m);

  const routes = JSON.parse(fs.readFileSync(path.join(ROOT, 'public/_routes.json'), 'utf8'));
  assert.equal(routes.version, 1);
  assert.deepEqual(routes.include, ['/assets/*']);
  assert.deepEqual(routes.exclude, []);

  assert.equal(fs.existsSync(path.join(ROOT, 'public/assets/404.html')), true);
  assert.equal(
    fs.existsSync(path.join(ROOT, 'public/404.html')),
    false,
    'Root public/404.html must NOT exist so SPA fallback stays enabled',
  );
});
