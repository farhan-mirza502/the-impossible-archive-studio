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
  throw new Error('Headless Chrome/Chromium binary not found for Stage 4 M2 IndexedDB tests.');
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
    throw new Error('dist/index.html not found. Run npm run build before test:m2.');
  }

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tia-stage4-m2-idb-'));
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

    window.__TIA_M2__ = {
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
    if (reqPath === '/__m2_bundle.js') {
      res.writeHead(200, { 'Content-Type': 'application/javascript' });
      fs.createReadStream(bundlePath).pipe(res);
      return;
    }
    if (reqPath === '/__m2_service') {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      res.end('<!doctype html><html><body><script src="/__m2_bundle.js"></script></body></html>');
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
  const debugPort = 9322 + Math.floor(Math.random() * 500);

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
    await cdp('Page.navigate', { url: `${baseUrl}/__m2_service` });
    await evalAsync(`new Promise((r) => { const f = () => window.__TIA_M2__ ? r() : setTimeout(f, 20); f(); })`);

    const svcReport = await evalAsync(`
      (async () => {
        const T = window.__TIA_M2__;
        const results = [];
        const check = (name, ok, detail = '') => {
          results.push({ name, ok: Boolean(ok), detail });
          if (!ok) throw new Error('FAIL: ' + name + (detail ? ' — ' + detail : ''));
        };

        const testDb = new T.TiaStudioDatabase('tia_m2_svc_' + Date.now(), { attachHandlers: false });
        await testDb.open();

        const makeDraft = (universeId, overrides = {}) => ({
          universeId,
          archiveCode: 'CAN-001',
          title: 'Baseline Canon Fact',
          category: 'canon',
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
          ...overrides,
        });

        const uRes = await T.createUniverse(
          {
            archiveCode: 'UNV-001',
            name: 'Meridian Test World',
            description: '',
            genre: 'Mystery',
            subgenre: '',
            corePremise: '',
            themes: [],
            atmosphere: '',
            identityNotes: '',
            status: 'active',
          },
          { database: testDb },
        );
        const uid = uRes.record.id;

        // 1. All 9 categories save with exact expected code prefixes
        const categories = [
          ['canon', 'CAN-001'],
          ['rule', 'WRL-001'],
          ['location', 'LOC-001'],
          ['organization', 'ORG-001'],
          ['timeline', 'TIM-001'],
          ['lore', 'LOR-001'],
          ['symbol', 'SYM-001'],
          ['mythology', 'MYT-001'],
          ['continuity', 'CON-001'],
        ];
        const createdByCat = {};
        for (const [cat, expectedCode] of categories) {
          const existingAll = await T.listAllUniverseEntriesForCodeGen(testDb);
          const nextCode = T.generateNextUniverseEntryArchiveCode(cat, existingAll);
          check('Code prefix for ' + cat + ' is ' + expectedCode, nextCode === expectedCode, 'got ' + nextCode);
          const saved = await T.createUniverseEntry(
            makeDraft(uid, {
              archiveCode: nextCode,
              title: 'Test ' + cat,
              category: cat,
              eraOrDate: cat === 'timeline' ? 'Year 100' : '',
              chronologySortKey: cat === 'timeline' ? 100 : null,
              limitations: cat === 'rule' ? 'Strict tidal limit' : '',
              objectives: cat === 'organization' ? 'Preserve records' : '',
              continuityKind: cat === 'continuity' ? 'potential_contradiction' : null,
              resolutionStatus: cat === 'continuity' ? 'open' : null,
            }),
            { database: testDb },
          );
          createdByCat[cat] = saved.record;
        }
        check('All 9 categories persisted in universeEntries', (await testDb.universeEntries.count()) === 9);

        // 2. Duplicate active archiveCode rejected
        let dupBlocked = false;
        try {
          await T.createUniverseEntry(makeDraft(uid, { archiveCode: 'CAN-001', title: 'Dup' }), { database: testDb });
        } catch (err) {
          dupBlocked = String(err?.message || '').includes('Duplicate active archive code');
        }
        check('Duplicate active CAN-001 rejected', dupBlocked);

        // 3. Edit creates revision snapshot; no-op update skips duplicate snapshot
        const canonEdited = await T.updateUniverseEntry(
          createdByCat.canon,
          makeDraft(uid, {
            archiveCode: 'CAN-001',
            title: 'Updated Canon Fact',
            category: 'canon',
            canonStatus: 'confirmed_canon',
            approvalStatus: 'draft',
            decisionReason: 'Confirmed for season 1.',
          }),
          { reason: 'Promoted to canon', database: testDb },
        );
        check('Edit bumps revision to 2 and creates snapshot', canonEdited.record.revision === 2 && canonEdited.snapshotCreated === true);
        const noop = await T.updateUniverseEntry(
          canonEdited.record,
          makeDraft(uid, {
            archiveCode: 'CAN-001',
            title: 'Updated Canon Fact',
            category: 'canon',
            canonStatus: 'confirmed_canon',
            approvalStatus: 'draft',
            decisionReason: 'Confirmed for season 1.',
          }),
          { reason: 'No-op save', database: testDb },
        );
        check('No-op update preserves revision 2 and creates no duplicate snapshot', noop.record.revision === 2 && noop.snapshotCreated === false);

        // 4. Revision restore returns prior version and snapshots current
        const revs = await T.listRevisions({ entityType: 'universe_entry', entityId: createdByCat.canon.id, database: testDb });
        check('Revision history recorded prior snapshot with reason', revs.length === 1 && revs[0].reason === 'Promoted to canon');
        const restored = await T.restoreRevision(revs[0].id, { confirmed: true, database: testDb });
        check('restoreRevision restores original title and provisional status', restored.record.title === 'Test canon' && restored.record.canonStatus === 'provisional' && restored.record.revision === 3);

        // 5. Continuity warnings flag open contradiction & canon->deprecated, ignore intentional_mystery
        const depEntry = await T.createUniverseEntry(
          makeDraft(uid, {
            archiveCode: 'LOR-002',
            title: 'Deprecated Theory',
            category: 'lore',
            canonStatus: 'deprecated',
          }),
          { database: testDb },
        );
        const confirmedWithSuperseded = await T.createUniverseEntry(
          makeDraft(uid, {
            archiveCode: 'CAN-002',
            title: 'Old Anchor',
            category: 'canon',
            canonStatus: 'confirmed_canon',
            supersededByEntryId: depEntry.record.id,
          }),
          { database: testDb },
        );
        const mysteryEntry = await T.createUniverseEntry(
          makeDraft(uid, {
            archiveCode: 'CON-002',
            title: 'Intentional Mystery Entry',
            category: 'continuity',
            continuityKind: 'intentional_mystery',
            resolutionStatus: 'open',
          }),
          { database: testDb },
        );
        await T.createUniverseLink(
          {
            universeId: uid,
            targetUniverseId: null,
            isCrossUniverse: false,
            archiveCode: 'LNK-001',
            sourceEntityType: 'universe_entry',
            sourceId: confirmedWithSuperseded.record.id,
            targetEntityType: 'universe_entry',
            targetId: depEntry.record.id,
            relationType: 'contradicts',
            canonStatus: 'provisional',
            notes: '',
          },
          { database: testDb },
        );
        const allEntriesNow = await testDb.universeEntries.toArray();
        const allLinksNow = await testDb.universeLinks.toArray();
        const warnings = T.computeUniverseContinuityWarnings(uid, allEntriesNow, allLinksNow);
        check('Flags open_contradiction warning', warnings.some((w) => w.kind === 'open_contradiction'));
        check('Flags superseded_still_canon warning', warnings.some((w) => w.kind === 'superseded_still_canon'));
        check('Flags canon_links_deprecated warning', warnings.some((w) => w.kind === 'canon_links_deprecated'));
        check('Ignores intentional_mystery from warnings', !warnings.some((w) => w.entryIds.includes(mysteryEntry.record.id)));

        // 6. Trash dependency blocking & trashed archive code skip
        let depDeleteBlocked = false;
        try {
          await T.deleteUniverseEntryToTrash(depEntry.record.id, { database: testDb });
        } catch (err) {
          depDeleteBlocked = err instanceof T.DependentRecordsError;
        }
        check('Moving referenced entry to Trash is blocked by DependentRecordsError', depDeleteBlocked);

        const trashedSym = await T.deleteUniverseEntryToTrash(createdByCat.symbol.id, { database: testDb });
        check('Unreferenced entry moves to Trash cleanly', trashedSym.deletedAt !== null);
        const afterTrashAll = await T.listAllUniverseEntriesForCodeGen(testDb);
        check(
          'Code generator skips trashed SYM-001 and returns SYM-002',
          T.generateNextUniverseEntryArchiveCode('symbol', afterTrashAll) === 'SYM-002',
        );
        const restoredSym = await T.restoreUniverseRecordFromTrash('universe_entry', createdByCat.symbol.id, { database: testDb });
        check('Restoring symbol from Trash succeeds with zero conflicts', restoredSym.conflicts.length === 0 && restoredSym.blockedByRelationships.length === 0);

        // 6b. Regression: Trash restore blocks trimmed archiveCode collision against untrimmed active record
        const activeUntrimmed = await testDb.universeEntries.put({
          ...makeDraft(uid, { archiveCode: 'CAN-077 ', title: 'Active Untrimmed' }),
          id: 'uen-untrimmed-active',
          createdAt: '2027-01-01T00:00:00.000Z',
          updatedAt: '2027-01-01T00:00:00.000Z',
          deletedAt: null,
          revision: 1,
        });
        void activeUntrimmed;
        await testDb.universeEntries.put({
          ...makeDraft(uid, { archiveCode: 'CAN-077', title: 'Trashed Matching Trimmed' }),
          id: 'uen-trimmed-trashed',
          createdAt: '2027-01-01T00:00:00.000Z',
          updatedAt: '2027-01-01T00:00:00.000Z',
          deletedAt: '2027-01-01T01:00:00.000Z',
          revision: 2,
        });
        const trimmedRestore = await T.restoreUniverseRecordFromTrash('universe_entry', 'uen-trimmed-trashed', { database: testDb });
        check('Trash restore blocks trimmed archiveCode collision (CAN-077 vs "CAN-077 ")', trimmedRestore.restored === 0 && trimmedRestore.conflicts.length === 1);
        await testDb.universeEntries.delete('uen-untrimmed-active');
        await testDb.universeEntries.delete('uen-trimmed-trashed');

        // 7. Backup export/import round-trip into fresh DB preserves exact entry content
        const exp = await T.exportBackupEnvelope(testDb, { exportedAt: '2027-01-02T10:00:00.000Z' });
        const freshDb = new T.TiaStudioDatabase('tia_m2_restore_' + Date.now(), { attachHandlers: false });
        await freshDb.open();
        const preview = await T.validateAndPreviewBackup(exp.json, 'm2-test.json', freshDb);
        check('Backup preview validates cleanly', preview.canImport === true && preview.envelope !== null);
        await T.executeBackupImport(preview, 'merge_preserve', { confirmed: true, database: freshDb });
        const origRule = await testDb.universeEntries.get(createdByCat.rule.id);
        const restRule = await freshDb.universeEntries.get(createdByCat.rule.id);
        check(
          'Fresh-DB restored entry matches exported record content exactly',
          JSON.stringify(origRule) === JSON.stringify(restRule),
        );

        await testDb.delete();
        await freshDb.delete();
        return results;
      })()
    `);

    // ============================================================
    // Part B: Real-Browser UI & IndexedDB end-to-end checks
    // ============================================================
    const uiResults = [];
    const uiCheck = (name, ok, detail = '') => {
      uiResults.push({ name, ok: Boolean(ok), detail });
      if (!ok) throw new Error('UI FAIL: ' + name + (detail ? ' — ' + detail : ''));
    };

    // Seed one universe + one legacy-shaped entry (approved + provisional) via /__m2_service on same origin
    const seed = await evalAsync(`
      (async () => {
        const T = window.__TIA_M2__;
        const appDb = new T.TiaStudioDatabase(T.DATABASE_NAME);
        await appDb.open();
        const u = await T.createUniverse(
          {
            archiveCode: 'UNV-001',
            name: 'Glass Ledger Universe',
            description: 'Archive universe for M2 UI tests.',
            genre: 'Speculative Fiction',
            subgenre: '',
            corePremise: 'Debt is recorded in glass.',
            themes: ['Debt'],
            atmosphere: 'Quiet slate',
            identityNotes: '',
            status: 'active',
          },
          { database: appDb },
        );
        const legacy = await T.createUniverseEntry(
          {
            universeId: u.record.id,
            archiveCode: 'CAN-001',
            title: 'Legacy Migrated Fact',
            category: 'canon',
            subtype: 'Origin',
            summary: 'Approved in v1, still provisional canon.',
            details: 'Migrated carefully without auto-promoting canon.',
            canonStatus: 'provisional',
            approvalStatus: 'approved',
            eraOrDate: 'Era Zero',
            chronologySortKey: null,
            parentEntryId: null,
            limitations: '',
            objectives: '',
            continuityKind: null,
            resolutionStatus: null,
            decisionReason: '',
            supersededByEntryId: null,
            tags: ['legacy'],
          },
          { database: appDb },
        );
        await appDb.close();
        return { universeId: u.record.id, legacyId: legacy.record.id };
      })()
    `);

    // 1. UniverseDetailPage shows Browse Entries & New Entry actions
    await cdp('Page.navigate', { url: `${baseUrl}/bible/${seed.universeId}` });
    await evalAsync(`new Promise((r) => { const f = () => document.querySelector('#btn-browse-entries') ? r() : setTimeout(f, 30); f(); })`);
    uiCheck(
      'UniverseDetailPage replaces M2 placeholder with Browse Entries (1) and New Entry',
      await evalAsync(`document.querySelector('#btn-browse-entries')?.innerText?.includes('1') && Boolean(document.querySelector('#btn-detail-new-entry')) && /M3\\+/i.test(document.body.innerText)`),
    );

    // 2. Navigate to Entries Directory & verify legacy provisional hint + 44px touch targets
    await evalAsync(`document.querySelector('#btn-browse-entries').click()`);
    await evalAsync(`new Promise((r) => { const f = () => document.body?.innerText?.includes('Legacy Migrated Fact') ? r() : setTimeout(f, 30); f(); })`);
    await evalAsync(`new Promise((r) => setTimeout(r, 80))`);
    uiCheck(
      'Entries Directory renders seeded legacy entry with provisional hint',
      await evalAsync(`document.body.innerText.includes('Legacy Migrated Fact') && /Canon still Provisional/i.test(document.body.innerText)`),
    );

    const minHeights = await evalAsync(`
      (() => {
        const pills = [...document.querySelectorAll('.filter-pill')].map((el) => el.getBoundingClientRect().height);
        const btn = document.querySelector('#btn-new-entry')?.getBoundingClientRect().height || 0;
        return { minPill: pills.length ? Math.min(...pills) : 0, btn };
      })()
    `);
    uiCheck(
      'Primary touch targets on Entries Directory are >= 44px high',
      minHeights.minPill >= 44 && minHeights.btn >= 44,
      JSON.stringify(minHeights),
    );

    // 3. Open Legacy Entry Detail & verify notice banner + independent badges
    await cdp('Page.navigate', { url: `${baseUrl}/bible/${seed.universeId}/entries/${seed.legacyId}` });
    await evalAsync(`new Promise((r) => { const f = () => document.querySelector('#legacy-provisional-notice') ? r() : setTimeout(f, 30); f(); })`);
    uiCheck(
      'Legacy migrated entry displays explicit Provisional vs Approved notice',
      await evalAsync(`Boolean(document.querySelector('#legacy-provisional-notice')) && /Canon:\\s*Provisional/i.test(document.body.innerText) && /Editorial:\\s*Approved/i.test(document.body.innerText)`),
    );

    // Quick status change to Confirmed Canon saves revision 2 and leaves Editorial Approved intact
    await evalAsync(`document.querySelector('#btn-canon-confirmed_canon').click()`);
    await evalAsync(`new Promise((r) => { const f = () => /rev 2/i.test(document.body?.innerText || '') ? r() : setTimeout(f, 30); f(); })`);
    uiCheck(
      'Quick Canon Status change bumps revision and preserves Editorial Approved',
      await evalAsync(`!document.querySelector('#legacy-provisional-notice') && /Canon:\\s*Confirmed Canon/i.test(document.body.innerText) && /Editorial:\\s*Approved/i.test(document.body.innerText)`),
    );

    // 4. Create Entry form: defaults, validation error, category switching hygiene, double-submit guard
    await cdp('Page.navigate', { url: `${baseUrl}/bible/${seed.universeId}/entries/new` });
    await evalAsync(`new Promise((r) => { const f = () => document.querySelector('#entry-title') ? r() : setTimeout(f, 30); f(); })`);
    uiCheck(
      'Create Entry defaults to provisional canonStatus and draft approvalStatus',
      await evalAsync(`document.querySelector('#entry-canon-status').value === 'provisional' && document.querySelector('#entry-approval-status').value === 'draft' && document.querySelector('#entry-archive-code').value === 'CAN-002'`),
    );

    // Validation error on empty title
    await evalAsync(`document.querySelector('#btn-save-entry').click()`);
    await evalAsync(`new Promise((r) => setTimeout(r, 60))`);
    uiCheck(
      'Empty title shows human-friendly Zod validation error',
      await evalAsync(`document.body.innerText.includes('Entry title is required.')`),
    );

    // Category switching hygiene: switch to timeline -> enter chronology -> switch to symbol -> auto-updates code & clears hidden field
    await evalAsync(`
      (() => {
        const sel = document.querySelector('#entry-category');
        Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value').set.call(sel, 'timeline');
        sel.dispatchEvent(new Event('change', { bubbles: true }));
      })()
    `);
    await evalAsync(`new Promise((r) => setTimeout(r, 50))`);
    uiCheck(
      'Switching to timeline updates archive code to TIM-001 and reveals chronology field',
      await evalAsync(`document.querySelector('#entry-archive-code').value === 'TIM-001' && Boolean(document.querySelector('#entry-chronology-key'))`),
    );
    await evalAsync(`
      (() => {
        const ch = document.querySelector('#entry-chronology-key');
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(ch, '1894');
        ch.dispatchEvent(new Event('input', { bubbles: true }));
        const sel = document.querySelector('#entry-category');
        Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value').set.call(sel, 'symbol');
        sel.dispatchEvent(new Event('change', { bubbles: true }));
        const title = document.querySelector('#entry-title');
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(title, 'The Brass Pendulum');
        title.dispatchEvent(new Event('input', { bubbles: true }));
      })()
    `);
    await evalAsync(`new Promise((r) => setTimeout(r, 50))`);
    uiCheck(
      'Switching from timeline to symbol updates code to SYM-001 and hides chronology field',
      await evalAsync(`document.querySelector('#entry-archive-code').value === 'SYM-001' && !document.querySelector('#entry-chronology-key')`),
    );

    // Regression: switching back to timeline restores draft chronology value instead of wiping it
    await evalAsync(`
      (() => {
        const sel = document.querySelector('#entry-category');
        Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value').set.call(sel, 'timeline');
        sel.dispatchEvent(new Event('change', { bubbles: true }));
      })()
    `);
    await evalAsync(`new Promise((r) => setTimeout(r, 40))`);
    uiCheck(
      'Switching back to timeline restores draft chronology value (1894)',
      await evalAsync(`document.querySelector('#entry-chronology-key')?.value === '1894'`),
    );
    await evalAsync(`
      (() => {
        const sel = document.querySelector('#entry-category');
        Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value').set.call(sel, 'symbol');
        sel.dispatchEvent(new Event('change', { bubbles: true }));
      })()
    `);
    await evalAsync(`new Promise((r) => setTimeout(r, 40))`);

    // Rapid double-click duplicate submit guard
    await evalAsync(`
      (() => {
        const btn = document.querySelector('#btn-save-entry');
        btn.click();
        btn.click();
      })()
    `);
    await evalAsync(`new Promise((r) => { const f = () => document.body?.innerText?.includes('The Brass Pendulum') && /^\\/bible\\/[^/]+\\/entries\\/uen-/.test(location.pathname) ? r() : setTimeout(f, 30); f(); })`);
    const createdEntryPath = await evalAsync('location.pathname');
    await evalAsync(`new Promise((r) => setTimeout(r, 120))`);

    // Verify edit + Cancel unsaved changes dialog + save revision
    await cdp('Page.navigate', { url: `${baseUrl}${createdEntryPath}/edit` });
    await evalAsync(`new Promise((r) => { const f = () => document.querySelector('#entry-title') ? r() : setTimeout(f, 30); f(); })`);
    await evalAsync(`
      (() => {
        const title = document.querySelector('#entry-title');
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(title, 'The Brass Pendulum II');
        title.dispatchEvent(new Event('input', { bubbles: true }));
      })()
    `);
    await evalAsync(`[...document.querySelectorAll('button')].find(b => /^cancel$/i.test(b.innerText.trim())).click()`);
    await evalAsync(`new Promise((r) => setTimeout(r, 60))`);
    uiCheck(
      'Editing and cancelling opens unsaved-changes confirmation dialog',
      await evalAsync(`document.querySelector('[role=alertdialog],[role=dialog]')?.textContent?.includes('Discard unsaved changes?')`),
    );
    await evalAsync(`[...document.querySelectorAll('[role=alertdialog] button,[role=dialog] button')].find(b => /cancel|keep/i.test(b.innerText)).click()`);
    await evalAsync(`new Promise((r) => setTimeout(r, 60))`);
    await evalAsync(`document.querySelector('#btn-save-entry').click()`);
    await evalAsync(`new Promise((r) => { const f = () => location.pathname === ${JSON.stringify(createdEntryPath)} && document.body?.innerText?.includes('The Brass Pendulum II') ? r() : setTimeout(f, 30); f(); })`);
    uiCheck(
      'Edit saves revision 2 and displays updated title',
      await evalAsync(`document.body.innerText.includes('The Brass Pendulum II') && /rev 2/i.test(document.body.innerText)`),
    );

    // Move to Trash & restore
    await evalAsync(`document.querySelector('#btn-trash-entry').click()`);
    await evalAsync(`new Promise((r) => setTimeout(r, 60))`);
    await evalAsync(`document.querySelector('[role=alertdialog] .btn--danger,[role=dialog] .btn--danger').click()`);
    await evalAsync(`new Promise((r) => { const f = () => location.pathname === '/bible/${seed.universeId}/entries' && /Trash \\(1\\)/i.test(document.body?.innerText || '') ? r() : setTimeout(f, 30); f(); })`);
    uiCheck(
      'Moving entry to Trash surfaces Trash (1) in Directory',
      await evalAsync(`/Trash \\(1\\)/i.test(document.body.innerText)`),
    );

    await cdp('Page.navigate', { url: `${baseUrl}${createdEntryPath}` });
    await evalAsync(`new Promise((r) => { const f = () => document.querySelector('#btn-restore-entry') ? r() : setTimeout(f, 30); f(); })`);
    await evalAsync(`document.querySelector('#btn-restore-entry').click()`);
    await evalAsync(`new Promise((r) => { const f = () => document.querySelector('#btn-edit-entry') ? r() : setTimeout(f, 30); f(); })`);
    uiCheck(
      'Restoring entry from Trash restores Edit action cleanly',
      await evalAsync(`Boolean(document.querySelector('#btn-edit-entry'))`),
    );

    // 5. Verify exact >100 entry pagination, count accuracy, and search (seed 103 more => 105 total active!)
    await cdp('Page.navigate', { url: `${baseUrl}/__m2_service` });
    await evalAsync(`new Promise((r) => { const f = () => window.__TIA_M2__ ? r() : setTimeout(f, 20); f(); })`);
    const countsCheck = await evalAsync(`
      (async () => {
        const T = window.__TIA_M2__;
        const appDb = new T.TiaStudioDatabase(T.DATABASE_NAME);
        await appDb.open();
        const before = await appDb.universeEntries.where('universeId').equals('${seed.universeId}').count();
        const symCount = (await appDb.universeEntries.toArray()).filter((e) => e.title.startsWith('The Brass Pendulum')).length;
        const rows = [];
        const baseTs = Date.parse('2027-01-01T00:00:00.000Z');
        for (let i = 1; i <= 103; i++) {
          const ts = new Date(baseTs + i * 1000).toISOString();
          rows.push({
            id: 'uen-bulk-' + i,
            universeId: '${seed.universeId}',
            archiveCode: 'LOR-' + String(i).padStart(3, '0'),
            title: i === 103 ? 'Needle Entry One Hundred Five' : 'Bulk Lore Entry ' + i,
            category: 'lore',
            subtype: 'Archive Note',
            summary: 'Pagination test entry ' + i,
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
            tags: ['bulk'],
            createdAt: ts,
            updatedAt: ts,
            deletedAt: null,
            revision: 1,
          });
        }
        await appDb.universeEntries.bulkAdd(rows);
        await appDb.close();
        return { before, symCount, after: before + rows.length };
      })()
    `);
    uiCheck(
      'Double-click created only 1 Brass Pendulum entry',
      countsCheck.symCount === 1 && countsCheck.before === 2,
      JSON.stringify(countsCheck),
    );

    await cdp('Page.navigate', { url: `${baseUrl}/bible/${seed.universeId}/entries` });
    await evalAsync(`new Promise((r) => { const f = () => document.querySelector('#entries-result-count') ? r() : setTimeout(f, 30); f(); })`);
    await evalAsync(`new Promise((r) => setTimeout(r, 80))`);
    const page1CountText = await evalAsync(`document.querySelector('#entries-result-count').innerText.trim()`);
    uiCheck(
      '>100 entries shows exact "100 OF 105 SHOWN" without silent truncation',
      /100 OF 105 SHOWN/i.test(page1CountText) && await evalAsync(`Boolean(document.querySelector('#btn-load-more-entries'))`),
      page1CountText,
    );

    await evalAsync(`document.querySelector('#btn-load-more-entries').click()`);
    await evalAsync(`new Promise((r) => setTimeout(r, 60))`);
    const page2CountText = await evalAsync(`document.querySelector('#entries-result-count').innerText.trim()`);
    uiCheck(
      'Load more reveals all 105 entries accurately',
      /105 OF 105 SHOWN/i.test(page2CountText),
      page2CountText,
    );

    await evalAsync(`
      (() => {
        const el = document.querySelector('#entries-search-input');
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(el, 'Needle Entry One Hundred Five');
        el.dispatchEvent(new Event('input', { bubbles: true }));
      })()
    `);
    await evalAsync(`new Promise((r) => setTimeout(r, 80))`);
    uiCheck(
      'Search finds entry #105 across full universe with accurate total',
      await evalAsync(`document.body.innerText.includes('Needle Entry One Hundred Five') && /1 OF 1 SHOWN \\(105 TOTAL\\)/i.test(document.querySelector('#entries-result-count').innerText)`),
    );

    // Regression: legacy v1 symbol with eraOrDate keeps eraOrDate visible & preserved on edit
    await cdp('Page.navigate', { url: `${baseUrl}/__m2_service` });
    await evalAsync(`new Promise((r) => { const f = () => window.__TIA_M2__ ? r() : setTimeout(f, 20); f(); })`);
    const regSeed = await evalAsync(`
      (async () => {
        const T = window.__TIA_M2__;
        const appDb = new T.TiaStudioDatabase(T.DATABASE_NAME);
        await appDb.open();
        const uTrashed = await T.createUniverse(
          { archiveCode: 'UNV-002', name: 'Trashed Test Universe', description: '', genre: '', subgenre: '', corePremise: '', themes: [], atmosphere: '', identityNotes: '', status: 'active' },
          { database: appDb },
        );
        await T.deleteUniverseToTrash(uTrashed.record.id, { database: appDb });
        const sym = await T.createUniverseEntry(
          {
            universeId: '${seed.universeId}',
            archiveCode: 'SYM-099',
            title: 'Legacy Symbol With Era',
            category: 'symbol',
            subtype: '',
            summary: 'Migrated from v1',
            details: '',
            canonStatus: 'provisional',
            approvalStatus: 'approved',
            eraOrDate: 'Pre-Archive Era',
            chronologySortKey: null,
            parentEntryId: null,
            limitations: '',
            objectives: '',
            continuityKind: null,
            resolutionStatus: null,
            decisionReason: '',
            supersededByEntryId: null,
            tags: ['v1'],
          },
          { database: appDb },
        );
        await appDb.close();
        return { trashedUniverseId: uTrashed.record.id, legacySymId: sym.record.id };
      })()
    `);

    await cdp('Page.navigate', { url: `${baseUrl}/bible/${regSeed.trashedUniverseId}/entries` });
    await evalAsync(`new Promise((r) => { const f = () => document.body?.innerText?.includes('Trashed Test Universe') ? r() : setTimeout(f, 30); f(); })`);
    uiCheck(
      'New Entry link is omitted (not just pointer-events: none) when parent universe is in Trash',
      await evalAsync(`!document.querySelector('#btn-new-entry')`),
    );

    await cdp('Page.navigate', { url: `${baseUrl}/bible/${seed.universeId}/entries/${regSeed.legacySymId}/edit` });
    await evalAsync(`new Promise((r) => { const f = () => document.querySelector('#entry-era-date') ? r() : setTimeout(f, 30); f(); })`);
    uiCheck(
      'Legacy symbol edit keeps eraOrDate visible with preservation notice',
      await evalAsync(`document.querySelector('#entry-era-date')?.value === 'Pre-Archive Era' && /Previously populated fields/i.test(document.body.innerText)`),
    );
    await evalAsync(`
      (() => {
        const title = document.querySelector('#entry-title');
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(title, 'Legacy Symbol Renamed');
        title.dispatchEvent(new Event('input', { bubbles: true }));
      })()
    `);
    await evalAsync(`document.querySelector('#btn-save-entry').click()`);
    await evalAsync(`new Promise((r) => { const f = () => document.body?.innerText?.includes('Legacy Symbol Renamed') && !location.pathname.endsWith('/edit') ? r() : setTimeout(f, 30); f(); })`);
    uiCheck(
      'Saving title change on legacy symbol preserves eraOrDate verbatim',
      await evalAsync(`document.body.innerText.includes('Pre-Archive Era')`),
    );

    uiCheck('Zero console or runtime errors during M2 UI flows', consoleErrors.length === 0, consoleErrors.join('; '));

    const allResults = [...svcReport, ...uiResults];
    console.log(JSON.stringify({ totalChecks: allResults.length, passed: allResults.filter((r) => r.ok).length, results: allResults }, null, 2));
    console.log(`\nALL ${allResults.length} REAL-INDEXEDDB STAGE 4 M2 CHECKS PASSED!`);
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
