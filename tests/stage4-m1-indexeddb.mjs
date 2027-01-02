import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { spawn } from 'node:child_process';
import { build } from 'esbuild';

const CHROME_PATH = ['/usr/bin/google-chrome', '/usr/bin/chromium', '/usr/bin/chromium-browser'].find((p) =>
  fs.existsSync(p),
);
if (!CHROME_PATH) {
  throw new Error('Headless Chrome/Chromium binary not found for Stage 4 M1 IndexedDB tests.');
}

async function waitForJson(url, tries = 40) {
  for (let i = 0; i < tries; i += 1) {
    try {
      const res = await fetch(url);
      if (res.ok) return await res.json();
    } catch {
      // retry
    }
    await new Promise((r) => setTimeout(r, 150));
  }
  throw new Error(`Timed out waiting for ${url}`);
}

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript',
  '.css': 'text/css; charset=utf-8',
  '.woff2': 'font/woff2',
  '.woff': 'font/woff',
  '.json': 'application/json',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
};

async function main() {
  const distDir = path.resolve('dist');
  if (!fs.existsSync(path.join(distDir, 'index.html'))) {
    throw new Error('dist/index.html not found. Run npm run build before test:m1.');
  }

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tia-stage4-m1-idb-'));
  const userDataDir = path.join(tmpDir, 'chrome-profile');
  fs.mkdirSync(userDataDir, { recursive: true });
  const entryPath = path.join(tmpDir, 'entry.ts');
  const bundlePath = path.join(tmpDir, 'bundle.js');

  fs.writeFileSync(
    entryPath,
    `
    import * as schemas from '${path.resolve('src/domain/schemas.ts').replace(/\\/g, '/')}';
    import * as dbMod from '${path.resolve('src/storage/database.ts').replace(/\\/g, '/')}';
    import * as mut from '${path.resolve('src/storage/mutations.ts').replace(/\\/g, '/')}';
    import * as unv from '${path.resolve('src/storage/universeService.ts').replace(/\\/g, '/')}';
    import * as svc from '${path.resolve('src/storage/backupService.ts').replace(/\\/g, '/')}';

    window.__TIA_M1__ = {
      ...schemas,
      ...dbMod,
      ...mut,
      ...unv,
      ...svc,
    };
    `,
    'utf8',
  );

  await build({
    entryPoints: [entryPath],
    bundle: true,
    format: 'iife',
    platform: 'browser',
    outfile: bundlePath,
    alias: { '@': path.resolve('src') },
    absWorkingDir: process.cwd(),
    nodePaths: [path.resolve('node_modules')],
  });

  const server = http.createServer((req, res) => {
    const reqPath = (req.url || '/').split('?')[0];
    if (reqPath === '/__m1_bundle.js') {
      res.writeHead(200, { 'Content-Type': 'application/javascript' });
      fs.createReadStream(bundlePath).pipe(res);
      return;
    }
    if (reqPath === '/__m1_service') {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      res.end('<!doctype html><html><body><script src="/__m1_bundle.js"></script></body></html>');
      return;
    }
    let filePath = path.join(distDir, reqPath === '/' ? 'index.html' : reqPath);
    if (!fs.existsSync(filePath) || fs.statSync(filePath).isDirectory()) {
      if (reqPath.startsWith('/assets/')) {
        res.writeHead(404);
        res.end('Not Found');
        return;
      }
      filePath = path.join(distDir, 'index.html');
    }
    res.writeHead(200, {
      'Content-Type': MIME[path.extname(filePath)] || 'application/octet-stream',
    });
    fs.createReadStream(filePath).pipe(res);
  });

  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const port = server.address().port;
  const baseUrl = `http://127.0.0.1:${port}`;
  const debugPort = 9222 + Math.floor(Math.random() * 500);

  const chrome = spawn(
    CHROME_PATH,
    [
      '--headless=new',
      '--no-sandbox',
      '--disable-gpu',
      '--disable-dev-shm-usage',
      `--remote-debugging-port=${debugPort}`,
      `--user-data-dir=${userDataDir}`,
      'about:blank',
    ],
    { stdio: ['ignore', 'pipe', 'pipe'] },
  );

  let ws;
  try {
    const targets = await waitForJson(`http://127.0.0.1:${debugPort}/json/list`);
    const pageTarget = targets.find((t) => t.type === 'page') ?? targets[0];
    ws = new WebSocket(pageTarget.webSocketDebuggerUrl);
    await new Promise((resolve, reject) => {
      ws.addEventListener('open', resolve, { once: true });
      ws.addEventListener('error', reject, { once: true });
    });

    let msgId = 0;
    const pending = new Map();
    const consoleErrors = [];
    ws.addEventListener('message', (event) => {
      const data = JSON.parse(event.data);
      if (data.id && pending.has(data.id)) {
        const { resolve, reject } = pending.get(data.id);
        pending.delete(data.id);
        if (data.error) reject(new Error(data.error.message));
        else resolve(data.result);
      } else if (data.method === 'Runtime.exceptionThrown') {
        consoleErrors.push(String(data.params?.exceptionDetails?.text || 'exception'));
      } else if (data.method === 'Runtime.consoleAPICalled' && data.params?.type === 'error') {
        consoleErrors.push((data.params.args || []).map((a) => a.value ?? a.description).join(' '));
      }
    });

    const cdp = (method, params = {}) =>
      new Promise((resolve, reject) => {
        const id = ++msgId;
        pending.set(id, { resolve, reject });
        ws.send(JSON.stringify({ id, method, params }));
      });

    const evalAsync = async (expression) => {
      const res = await cdp('Runtime.evaluate', {
        expression,
        awaitPromise: true,
        returnByValue: true,
      });
      if (res.exceptionDetails) {
        throw new Error(
          res.exceptionDetails.exception?.description ||
            res.exceptionDetails.text ||
            'Evaluation failed',
        );
      }
      return res.result?.value;
    };

    await cdp('Page.enable');
    await cdp('Runtime.enable');

    // ============================================================
    // Part A: Service-layer real-IndexedDB integration tests
    // ============================================================
    await cdp('Page.navigate', { url: `${baseUrl}/__m1_service` });
    await evalAsync(`new Promise((r) => { const f = () => window.__TIA_M1__ ? r() : setTimeout(f, 20); f(); })`);

    const svcReport = await evalAsync(`
      (async () => {
        const T = window.__TIA_M1__;
        const results = [];
        const check = (name, ok, detail = '') => {
          results.push({ name, ok: Boolean(ok), detail });
          if (!ok) throw new Error('FAIL: ' + name + (detail ? ' — ' + detail : ''));
        };

        const testDb = new T.TiaStudioDatabase('tia_m1_svc_' + Date.now(), { attachHandlers: false });
        await testDb.open();

        // 1. Empty state
        check('Empty list returns 0 universes', (await T.listAllUniversesForCodeGen(testDb)).length === 0);
        check('Next code on empty DB is UNV-001', T.generateNextUniverseArchiveCode([]) === 'UNV-001');

        // 2. Create universe & verify activity + revision invariants
        const u1 = await T.createUniverse(
          {
            archiveCode: 'UNV-001',
            name: 'The Hollow Meridian',
            description: 'Tidal memory archipelago.',
            genre: 'Mystery',
            subgenre: 'Noir',
            corePremise: 'High tide erases one hour.',
            themes: ['Memory', 'Consent'],
            atmosphere: 'Fog and brass.',
            identityNotes: 'Keep editorial.',
            status: 'active',
          },
          { database: testDb },
        );
        check('createUniverse sets revision 1 and created=true', u1.created === true && u1.record.revision === 1);
        check('getUniverseById retrieves saved universe', (await T.getUniverseById(u1.record.id, testDb))?.name === 'The Hollow Meridian');
        const u1Acts = await testDb.activity.where('entityId').equals(u1.record.id).toArray();
        check('createUniverse logs created activity', u1Acts.length === 1 && u1Acts[0].action === 'created');
        const u1RevsInit = await T.listRevisions({ entityType: 'universe', entityId: u1.record.id, database: testDb });
        check('createUniverse creates zero duplicate revision snapshots', u1RevsInit.length === 0);

        // 3. Duplicate active archiveCode rejected
        let dupBlocked = false;
        try {
          await T.createUniverse(
            {
              archiveCode: 'UNV-001',
              name: 'Duplicate Code World',
              description: '',
              genre: '',
              subgenre: '',
              corePremise: '',
              themes: [],
              atmosphere: '',
              identityNotes: '',
              status: 'active',
            },
            { database: testDb },
          );
        } catch (err) {
          dupBlocked = String(err?.message || '').includes('Duplicate active archive code');
        }
        check('Duplicate active UNV-001 rejected', dupBlocked);

        // 4. Edit universe: creates revision snapshot, preserves unedited fields, logs updated
        const u1Edited = await T.updateUniverse(
          u1.record,
          {
            ...u1.record,
            name: 'The Hollow Meridian (Revised)',
          },
          { reason: 'Tightened title', database: testDb },
        );
        check(
          'updateUniverse increments revision, snapshots rev 1, and preserves unedited fields',
          u1Edited.snapshotCreated === true &&
            u1Edited.record.revision === 2 &&
            u1Edited.record.corePremise === 'High tide erases one hour.' &&
            u1Edited.record.themes.length === 2,
        );
        const u1RevsAfter = await T.listRevisions({ entityType: 'universe', entityId: u1.record.id, database: testDb });
        check('Revision snapshot stores previous title and reason', u1RevsAfter.length === 1 && u1RevsAfter[0].reason === 'Tightened title');

        // 5. No-op edit suppresses duplicate snapshot
        const u1Noop = await T.updateUniverse(u1Edited.record, { ...u1Edited.record }, { database: testDb });
        check('No-op edit does not create duplicate revision snapshot', u1Noop.snapshotCreated === false && u1Noop.record.revision === 2);

        // 6. Move to Trash blocked while active entry depends on universe
        const linkedEntry = await T.createUniverseEntry(
          {
            universeId: u1.record.id,
            archiveCode: 'LOC-001',
            title: 'Salt Wharf',
            category: 'location',
            subtype: '',
            summary: '',
            details: '',
            canonStatus: 'provisional',
            approvalStatus: 'draft',
            eraOrDate: '',
            chronologySortKey: null,
            parentEntryId: null,
            limitations: '',
            objectives: '',
            continuityKind: null,
            resolutionStatus: null,
            decisionReason: '',
            supersededByEntryId: null,
            tags: [],
          },
          { database: testDb },
        );
        let trashBlocked = false;
        try {
          await T.deleteUniverseToTrash(u1.record.id, { database: testDb });
        } catch (err) {
          trashBlocked = err?.name === 'DependentRecordsError';
        }
        check('deleteUniverseToTrash blocked with DependentRecordsError when active entry exists', trashBlocked);

        // Soft-delete entry first, then move universe to Trash
        await T.deleteUniverseEntryToTrash(linkedEntry.record.id, { database: testDb });
        const trashed = await T.deleteUniverseToTrash(u1.record.id, { database: testDb });
        check('deleteUniverseToTrash sets deletedAt without permanently deleting', typeof trashed.deletedAt === 'string' && Boolean(await testDb.universes.get(u1.record.id)));
        const trashActs = (await testDb.activity.where('entityId').equals(u1.record.id).toArray()).filter((a) => a.action === 'soft_deleted');
        check('deleteUniverseToTrash logs soft_deleted activity', trashActs.length === 1);

        // Code generator skips trashed UNV-001
        const allForCode = await T.listAllUniversesForCodeGen(testDb);
        check('Code generation skips trashed UNV-001 -> UNV-002', T.generateNextUniverseArchiveCode(allForCode) === 'UNV-002');

        // Restore universe from Trash
        const restoreRes = await T.restoreUniverseRecordFromTrash('universe', u1.record.id, { database: testDb });
        check('restoreUniverseRecordFromTrash restores universe cleanly', restoreRes.restored === 1 && (await T.getUniverseById(u1.record.id, testDb))?.deletedAt === null);

        // 7. Backup export & re-import preserves universe verbatim
        const beforeExpUnv = await T.getUniverseById(u1.record.id, testDb);
        const exp = await T.exportBackupEnvelope(testDb, { exportedAt: '2027-01-02T10:00:00.000Z' });
        const freshDb = new T.TiaStudioDatabase('tia_m1_restore_' + Date.now(), { attachHandlers: false });
        await freshDb.open();
        const prev = await T.validateAndPreviewBackup(exp.json, 'm1-test.json', freshDb);
        await T.executeBackupImport(prev, 'merge_preserve', { confirmed: true, database: freshDb });
        const restoredUnv = await T.getUniverseById(u1.record.id, freshDb);
        check(
          'Backup export/import preserves universe record verbatim',
          JSON.stringify(restoredUnv) === JSON.stringify(beforeExpUnv),
          'expected rev ' + beforeExpUnv?.revision + ', got ' + restoredUnv?.revision,
        );

        await freshDb.delete();
        await testDb.delete();
        return results;
      })()
    `);

    // ============================================================
    // Part B: Real React UI flow tests against built dist/
    // ============================================================
    await cdp('Page.navigate', { url: `${baseUrl}/bible` });
    await evalAsync(`new Promise((r) => { const f = () => document.body.innerText.includes('No universes yet') ? r() : setTimeout(f, 30); f(); })`);

    const uiResults = [];
    const uiCheck = (name, ok, detail = '') => {
      uiResults.push({ name, ok: Boolean(ok), detail });
      if (!ok) throw new Error('UI FAIL: ' + name + (detail ? ' — ' + detail : ''));
    };

    uiCheck(
      'Empty /bible shows Universe Library empty state and Create First Universe CTA',
      await evalAsync(`document.body.innerText.includes('No universes yet') && Boolean(document.querySelector('#btn-new-universe'))`),
    );

    // Navigate to /bible/new and verify Zod validation on empty name
    await evalAsync(`document.querySelector('#btn-new-universe').click()`);
    await evalAsync(`new Promise((r) => { const f = () => document.querySelector('#universe-name') ? r() : setTimeout(f, 20); f(); })`);
    const prefilledCode = await evalAsync(`document.querySelector('#universe-archive-code').value`);
    uiCheck('Create form prefills UNV-001', prefilledCode === 'UNV-001');

    await evalAsync(`document.querySelector('#btn-save-universe').click()`);
    await evalAsync(`new Promise((r) => setTimeout(r, 80))`);
    uiCheck(
      'Empty name shows Zod validation error without saving',
      await evalAsync(`document.body.innerText.includes('Universe name is required.') && location.pathname === '/bible/new'`),
    );

    // Fill universe form + add theme chip + rapid double-click duplicate submit guard
    await evalAsync(`
      (() => {
        const setVal = (sel, val) => {
          const el = document.querySelector(sel);
          const proto = el.tagName === 'TEXTAREA' ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
          Object.getOwnPropertyDescriptor(proto, 'value').set.call(el, val);
          el.dispatchEvent(new Event('input', { bubbles: true }));
        };
        setVal('#universe-name', 'Obsidian Atlas');
        setVal('#universe-genre', 'Speculative Fiction');
        setVal('#universe-subgenre', 'Archival Mystery');
        setVal('#universe-atmosphere', 'Brass lanterns and quiet rain');
        setVal('#universe-core-premise', 'Every map redraws itself at dawn.');
        setVal('#universe-theme-input', 'Memory');
      })()
    `);
    await evalAsync(`document.querySelector('#btn-add-universe-theme').click()`);
    await evalAsync(`new Promise((r) => setTimeout(r, 40))`);
    // Double-submit synchronously in the same tick
    await evalAsync(`
      (() => {
        const btn = document.querySelector('#btn-save-universe');
        btn.click();
        btn.click();
      })()
    `);
    await evalAsync(`new Promise((r) => { const f = () => /^\\/bible\\/unv-/.test(location.pathname) && document.body.innerText.includes('Obsidian Atlas') ? r() : setTimeout(f, 30); f(); })`);
    const createdPath = await evalAsync(`location.pathname`);
    const detailText = await evalAsync(`document.body.innerText`);
    const unvCountAfterDouble = await evalAsync(`new Promise((res) => { const r = indexedDB.open('tia_studio_archive_v1'); r.onsuccess = () => { const d = r.result; const c = d.transaction('universes', 'readonly').objectStore('universes').count(); c.onsuccess = () => { const v = c.result; d.close(); res(v); }; }; })`);
    uiCheck(
      'Create saves once even on rapid double-click and shows metadata & upcoming M3+ workbenches',
      unvCountAfterDouble === 1 &&
        detailText.includes('Obsidian Atlas') &&
        detailText.includes('Every map redraws itself at dawn.') &&
        /memory/i.test(detailText) &&
        /Browse Entries/i.test(detailText) &&
        detailText.includes('M3+'),
      `count=${unvCountAfterDouble} path=${createdPath} hasPremise=${detailText.includes('Every map redraws itself at dawn.')} hasMemory=${/memory/i.test(detailText)} hasBrowse=${/Browse Entries/i.test(detailText)} hasM3=${detailText.includes('M3+')}`,
    );

    // Edit universe + unsaved changes guard
    await evalAsync(`document.querySelector('#btn-edit-universe').click()`);
    await evalAsync(`new Promise((r) => { const f = () => document.querySelector('#universe-name') ? r() : setTimeout(f, 20); f(); })`);
    await evalAsync(`
      (() => {
        const el = document.querySelector('#universe-name');
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(el, 'Obsidian Atlas II');
        el.dispatchEvent(new Event('input', { bubbles: true }));
      })()
    `);
    // Click Cancel -> discard confirm dialog opens
    await evalAsync(`[...document.querySelectorAll('button')].find(b => /^cancel$/i.test(b.innerText.trim())).click()`);
    await evalAsync(`new Promise((r) => setTimeout(r, 60))`);
    const discardDlgText = await evalAsync(`document.querySelector('[role=alertdialog],[role=dialog]')?.textContent || 'NO_DIALOG'`);
    uiCheck(
      'Editing and cancelling opens unsaved-changes confirmation dialog',
      discardDlgText.includes('Discard unsaved changes?'),
      `dialog=${discardDlgText.slice(0, 120)} path=${await evalAsync('location.pathname')}`,
    );
    // Keep editing -> save revision 2
    await evalAsync(`[...document.querySelectorAll('[role=alertdialog] button,[role=dialog] button')].find(b => /cancel|keep/i.test(b.innerText)).click()`);
    await evalAsync(`new Promise((r) => setTimeout(r, 60))`);
    await evalAsync(`document.querySelector('#btn-save-universe').click()`);
    await evalAsync(`new Promise((r) => { const f = () => location.pathname === ${JSON.stringify(createdPath)} && document.body.innerText.includes('Obsidian Atlas II') ? r() : setTimeout(f, 30); f(); })`);
    await evalAsync(`new Promise((r) => setTimeout(r, 120))`);
    uiCheck(
      'Edit saves revision 2, preserves premise/themes, and displays snapshot',
      await evalAsync(`document.body.innerText.includes('Obsidian Atlas II') && document.body.innerText.includes('Every map redraws itself at dawn.') && /rev 2/i.test(document.body.innerText)`),
    );

    // Return to /bible, verify search & no-results, refresh persistence
    await cdp('Page.navigate', { url: `${baseUrl}/bible` });
    await evalAsync(`new Promise((r) => { const f = () => document.body?.innerText?.includes('Obsidian Atlas II') ? r() : setTimeout(f, 30); f(); })`);
    await evalAsync(`
      (() => {
        const el = document.querySelector('#universes-search-input');
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(el, 'zzz-no-match');
        el.dispatchEvent(new Event('input', { bubbles: true }));
      })()
    `);
    await evalAsync(`new Promise((r) => setTimeout(r, 60))`);
    uiCheck(
      'Universe Library persists across refresh and shows no-results state',
      await evalAsync(`document.body.innerText.includes('No matching universes')`),
    );

    // Move to Trash via detail page ConfirmDialog, then restore from detail route
    await cdp('Page.navigate', { url: `${baseUrl}${createdPath}` });
    await evalAsync(`new Promise((r) => { const f = () => document.querySelector('#btn-trash-universe') ? r() : setTimeout(f, 30); f(); })`);
    await evalAsync(`document.querySelector('#btn-trash-universe').click()`);
    await evalAsync(`new Promise((r) => setTimeout(r, 60))`);
    await evalAsync(`document.querySelector('[role=alertdialog] .btn--danger,[role=dialog] .btn--danger').click()`);
    await evalAsync(`new Promise((r) => { const f = () => location.pathname === '/bible' && document.body?.innerText?.includes('No universes yet') ? r() : setTimeout(f, 30); f(); })`);
    await evalAsync(`new Promise((r) => setTimeout(r, 120))`);
    uiCheck(
      'Moving universe to Trash removes it from active /bible library and surfaces Trash count',
      await evalAsync(`document.body.innerText.includes('No universes yet') && /Trash \\(1\\)/i.test(document.body.innerText)`),
    );

    await cdp('Page.navigate', { url: `${baseUrl}${createdPath}` });
    await evalAsync(`new Promise((r) => { const f = () => document.querySelector('#btn-restore-universe') ? r() : setTimeout(f, 30); f(); })`);
    await evalAsync(`document.querySelector('#btn-restore-universe').click()`);
    await evalAsync(`new Promise((r) => { const f = () => document.querySelector('#btn-edit-universe') ? r() : setTimeout(f, 30); f(); })`);
    uiCheck(
      'Restoring universe from Trash clears deletedAt and shows Edit button again',
      await evalAsync(`Boolean(document.querySelector('#btn-edit-universe')) && document.body.innerText.includes('Restored')`),
    );

    uiCheck('Zero console or runtime errors during M1 UI flows', consoleErrors.length === 0, consoleErrors.join('; '));

    const allResults = [...svcReport, ...uiResults];
    console.log(JSON.stringify({ totalChecks: allResults.length, passed: allResults.filter((r) => r.ok).length, results: allResults }, null, 2));
    console.log(`\nALL ${allResults.length} REAL-INDEXEDDB STAGE 4 M1 CHECKS PASSED!`);
  } finally {
    ws?.close();
    chrome.kill('SIGTERM');
    await new Promise((r) => setTimeout(r, 300));
    server.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
