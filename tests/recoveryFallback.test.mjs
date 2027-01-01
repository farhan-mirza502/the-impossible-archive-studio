import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';

const ROOT = path.resolve(import.meta.dirname, '..');
const INDEX_HTML = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8');

function extractInlineRecoveryScript() {
  const match = INDEX_HTML.match(/<script>\s*([\s\S]*?)<\/script>/);
  assert.ok(match, 'inline recovery <script> must exist in index.html');
  assert.ok(
    INDEX_HTML.indexOf(match[0]) < INDEX_HTML.indexOf('</head>'),
    'recovery script must be in <head> before Vite-injected assets',
  );
  return match[1];
}

function createFakeElement(tagName, attrs = {}) {
  const listeners = new Map();
  const el = {
    tagName: tagName.toUpperCase(),
    attrs: { ...attrs },
    children: [],
    childNodes: [],
    style: { cssText: '' },
    textContent: '',
    type: attrs.type || '',
    rel: attrs.rel || '',
    src: attrs.src || '',
    href: attrs.href || '',
    get firstChild() {
      return this.children[0] || null;
    },
    getAttribute(name) {
      return Object.prototype.hasOwnProperty.call(this.attrs, name) ? this.attrs[name] : null;
    },
    setAttribute(name, value) {
      this.attrs[name] = String(value);
    },
    appendChild(child) {
      this.children.push(child);
      this.childNodes = this.children;
      return child;
    },
    removeChild(child) {
      const idx = this.children.indexOf(child);
      if (idx !== -1) this.children.splice(idx, 1);
      this.childNodes = this.children;
      return child;
    },
    addEventListener(type, fn) {
      const arr = listeners.get(type) || [];
      arr.push(fn);
      listeners.set(type, arr);
    },
    click() {
      for (const fn of listeners.get('click') || []) fn();
    },
  };
  return el;
}

function findByTag(node, tag) {
  if (!node) return [];
  const results = node.tagName === tag.toUpperCase() ? [node] : [];
  for (const child of node.children || []) {
    results.push(...findByTag(child, tag));
  }
  return results;
}

function runRecoveryHarness({ rootPresent = true, rootChildren = [] } = {}) {
  const scriptCode = extractInlineRecoveryScript();
  const winListeners = new Map();
  const docListeners = new Map();
  let reloadCount = 0;
  let storageTouched = false;
  let timeoutFn = null;

  const root = createFakeElement('div');
  for (const child of rootChildren) root.appendChild(child);
  let hasRoot = rootPresent;

  const sandbox = {
    URL,
    window: {
      location: {
        href: 'https://the-impossible-archive-studio.pages.dev/',
        origin: 'https://the-impossible-archive-studio.pages.dev',
        reload() {
          reloadCount += 1;
        },
      },
      addEventListener(type, fn) {
        const arr = winListeners.get(type) || [];
        arr.push(fn);
        winListeners.set(type, arr);
      },
      setTimeout(fn) {
        timeoutFn = fn;
        return 1;
      },
    },
    document: {
      getElementById(id) {
        return id === 'root' && hasRoot ? root : null;
      },
      createElement(tag) {
        return createFakeElement(tag);
      },
      addEventListener(type, fn) {
        const arr = docListeners.get(type) || [];
        arr.push(fn);
        docListeners.set(type, arr);
      },
    },
    indexedDB: new Proxy(
      {},
      {
        get() {
          storageTouched = true;
          throw new Error('indexedDB must not be touched by recovery fallback');
        },
      },
    ),
    localStorage: new Proxy(
      {},
      {
        get() {
          storageTouched = true;
          throw new Error('localStorage must not be touched by recovery fallback');
        },
      },
    ),
  };

  vm.runInNewContext(scriptCode, sandbox);

  return {
    root,
    attachRoot() {
      hasRoot = true;
    },
    dispatchWindow(type, event) {
      for (const fn of winListeners.get(type) || []) fn(event);
    },
    dispatchDocument(type, event = {}) {
      for (const fn of docListeners.get(type) || []) fn(event);
    },
    triggerTimeout() {
      if (timeoutFn) timeoutFn();
    },
    getReloadCount: () => reloadCount,
    wasStorageTouched: () => storageTouched,
    getRenderedText() {
      const texts = [];
      const walk = (n) => {
        if (n.textContent) texts.push(n.textContent);
        for (const c of n.children || []) walk(c);
      };
      walk(root);
      return texts.join(' | ');
    },
  };
}

test('triggers recovery on module script failure and strips query strings and fragments', () => {
  const h = runRecoveryHarness();
  h.dispatchWindow('error', {
    target: createFakeElement('script', {
      type: 'module',
      src: '/assets/index-ABC123-r2.js?token=supersecret#section',
    }),
  });

  const text = h.getRenderedText();
  assert.match(text, /TIA STUDIO — RECOVERY/);
  assert.match(text, /SCRIPT \/assets\/index-ABC123-r2\.js/);
  assert.doesNotMatch(text, /token=supersecret/);
  assert.doesNotMatch(text, /#section/);
  assert.equal(h.wasStorageTouched(), false);

  const buttons = findByTag(h.root, 'button');
  assert.equal(buttons.length, 1);
  buttons[0].click();
  assert.equal(h.getReloadCount(), 1);
  assert.equal(h.wasStorageTouched(), false);
});

test('triggers recovery on stylesheet link failure and strips query strings and fragments', () => {
  const h = runRecoveryHarness();
  h.dispatchWindow('error', {
    target: createFakeElement('link', {
      rel: 'stylesheet',
      href: 'https://the-impossible-archive-studio.pages.dev/assets/index-DEF456-r2.css?v=99#hash',
    }),
  });

  const text = h.getRenderedText();
  assert.match(text, /LINK \/assets\/index-DEF456-r2\.css/);
  assert.doesNotMatch(text, /v=99/);
  assert.doesNotMatch(text, /#hash/);
  assert.equal(h.wasStorageTouched(), false);
});

test('ignores modulepreload link failures so hints are never immediately fatal', () => {
  const h = runRecoveryHarness();
  h.dispatchWindow('error', {
    target: createFakeElement('link', {
      rel: 'modulepreload',
      href: '/assets/vendor-XYZ789-r2.js',
    }),
  });
  assert.equal(h.root.children.length, 0);
});

test('ignores icon, non-module scripts, non-asset paths, and cross-origin failures', () => {
  const h = runRecoveryHarness();
  h.dispatchWindow('error', {
    target: createFakeElement('link', { rel: 'icon', href: '/assets/favicon.svg' }),
  });
  h.dispatchWindow('error', {
    target: createFakeElement('script', { type: 'text/javascript', src: '/assets/legacy.js' }),
  });
  h.dispatchWindow('error', {
    target: createFakeElement('script', { type: 'module', src: '/other/script.js' }),
  });
  h.dispatchWindow('error', {
    target: createFakeElement('script', {
      type: 'module',
      src: 'https://evil.example/assets/index.js?leak=1',
    }),
  });
  assert.equal(h.root.children.length, 0);
});

test('never overwrites an already mounted React root', () => {
  const mounted = createFakeElement('div');
  mounted.textContent = 'Command Center';
  const h = runRecoveryHarness({ rootChildren: [mounted] });
  h.dispatchWindow('error', {
    target: createFakeElement('script', { type: 'module', src: '/assets/index-ABC123-r2.js' }),
  });
  h.triggerTimeout();
  assert.equal(h.root.children.length, 1);
  assert.equal(h.root.children[0].textContent, 'Command Center');
});

test('queues recovery if fatal error fires in <head> before #root exists and renders on DOMContentLoaded', () => {
  const h = runRecoveryHarness({ rootPresent: false });
  h.dispatchWindow('error', {
    target: createFakeElement('script', { type: 'module', src: '/assets/index-HEAD-r2.js' }),
  });
  assert.equal(h.root.children.length, 0);
  h.attachRoot();
  h.dispatchDocument('DOMContentLoaded');
  assert.match(h.getRenderedText(), /SCRIPT \/assets\/index-HEAD-r2\.js/);
});

test('vite:preloadError sanitizes chunk path and strips query string', () => {
  const h = runRecoveryHarness();
  h.dispatchWindow('vite:preloadError', {
    payload: {
      message: 'Failed to fetch dynamically imported module: https://the-impossible-archive-studio.pages.dev/assets/chunk-123-r2.js?secret=abc',
    },
  });
  const text = h.getRenderedText();
  assert.match(text, /chunk-123-r2\.js/);
  assert.doesNotMatch(text, /secret=abc/);
});

test('vite.config.ts configures rotated -r2 filenames with content hashes', () => {
  const viteConfig = fs.readFileSync(path.join(ROOT, 'vite.config.ts'), 'utf8');
  assert.match(viteConfig, /entryFileNames:\s*'assets\/\[name\]-\[hash\]-r2\.js'/);
  assert.match(viteConfig, /chunkFileNames:\s*'assets\/\[name\]-\[hash\]-r2\.js'/);
  assert.match(viteConfig, /assetFileNames:\s*'assets\/\[name\]-\[hash\]-r2\[extname\]'/);
});
