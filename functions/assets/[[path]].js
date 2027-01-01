/**
 * Cloudflare Pages Function scoped strictly to /assets/* (see public/_routes.json).
 *
 * Guarantees:
 * - Missing hashed assets always return HTTP 404 (text/plain) with Cache-Control: no-store,
 *   never the SPA index.html (200 text/html) and never long-term immutable caching.
 * - Existing valid assets keep their MIME type, ETag, and 1-year immutable caching.
 * - Responses preserve security headers (Cloudflare Pages does not apply public/_headers
 *   to responses returned by Pages Functions).
 */

const SECURITY_HEADERS = {
  'X-Frame-Options': 'DENY',
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'strict-origin-when-cross-origin',
  'Permissions-Policy': 'camera=(), microphone=(), geolocation=()',
};

const IMMUTABLE_CACHE_CONTROL = 'public, max-age=31536000, immutable';
const NO_STORE_CACHE_CONTROL = 'no-store, max-age=0';

/**
 * Copies standard security headers onto a Headers object.
 * @param {Headers} headers
 */
function applySecurityHeaders(headers) {
  for (const [name, value] of Object.entries(SECURITY_HEADERS)) {
    headers.set(name, value);
  }
}

/**
 * Builds a non-cacheable 404 response for missing or disallowed /assets/* requests.
 * @param {string} method
 * @param {Headers | undefined} sourceHeaders
 */
function buildNotFoundResponse(method, sourceHeaders) {
  const headers = new Headers();
  applySecurityHeaders(headers);
  const robotsTag = sourceHeaders?.get('x-robots-tag');
  if (robotsTag) {
    headers.set('X-Robots-Tag', robotsTag);
  }
  headers.set('Content-Type', 'text/plain; charset=utf-8');
  headers.set('Cache-Control', NO_STORE_CACHE_CONTROL);

  return new Response(method === 'HEAD' ? null : 'Not Found', {
    status: 404,
    statusText: 'Not Found',
    headers,
  });
}

/**
 * @param {{ request: Request; env: { ASSETS: { fetch: (req: Request) => Promise<Response> } } }} context
 * @returns {Promise<Response>}
 */
export async function onRequest(context) {
  const { request, env } = context;
  const method = request.method.toUpperCase();

  if (method !== 'GET' && method !== 'HEAD') {
    const headers = new Headers();
    applySecurityHeaders(headers);
    headers.set('Allow', 'GET, HEAD');
    headers.set('Content-Type', 'text/plain; charset=utf-8');
    headers.set('Cache-Control', NO_STORE_CACHE_CONTROL);
    return new Response('Method Not Allowed', {
      status: 405,
      statusText: 'Method Not Allowed',
      headers,
    });
  }

  let pathname = '';
  try {
    pathname = new URL(request.url).pathname;
  } catch {
    return buildNotFoundResponse(method);
  }

  // Never serve HTML documents (including the subdirectory 404.html) from /assets/*.
  if (pathname === '/assets/404.html' || pathname.endsWith('.html')) {
    return buildNotFoundResponse(method);
  }

  const response = await env.ASSETS.fetch(request);
  const contentType = (response.headers.get('content-type') || '').toLowerCase();
  const isSpaFallbackHtml = response.status === 200 && contentType.includes('text/html');

  if (response.status === 404 || isSpaFallbackHtml) {
    return buildNotFoundResponse(method, response.headers);
  }

  const headers = new Headers(response.headers);
  applySecurityHeaders(headers);

  if (response.status === 200 || response.status === 206 || response.status === 304) {
    headers.set('Cache-Control', IMMUTABLE_CACHE_CONTROL);
  } else if (response.status >= 400) {
    headers.set('Cache-Control', NO_STORE_CACHE_CONTROL);
  }

  const hasNoBody = method === 'HEAD' || response.status === 204 || response.status === 304;

  return new Response(hasNoBody ? null : response.body, {
    status: response.status,
    statusText: response.statusText,
    headers,
  });
}
