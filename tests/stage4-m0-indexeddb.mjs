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
  throw new Error('Headless Chrome/Chromium binary not found for Stage 4 M0 IndexedDB integration tests.');
}

async function waitForJson(url, tries = 30) {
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

async function main() {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tia-stage4-m0-idb-'));
  const userDataDir = path.join(tmpDir, 'chrome-profile');
  fs.mkdirSync(userDataDir, { recursive: true });
  const entryPath = path.join(tmpDir, 'entry.ts');
  const bundlePath = path.join(tmpDir, 'bundle.js');

  fs.writeFileSync(
    entryPath,
    `
    import Dexie from 'dexie';
    import * as schemas from '${path.resolve('src/domain/schemas.ts').replace(/\\/g, '/')}';
    import * as dbMod from '${path.resolve('src/storage/database.ts').replace(/\\/g, '/')}';
    import * as reg from '${path.resolve('src/storage/entityRegistry.ts').replace(/\\/g, '/')}';
    import * as fmt from '${path.resolve('src/storage/backupFormat.ts').replace(/\\/g, '/')}';
    import * as svc from '${path.resolve('src/storage/backupService.ts').replace(/\\/g, '/')}';
    import * as mut from '${path.resolve('src/storage/mutations.ts').replace(/\\/g, '/')}';
    import * as unv from '${path.resolve('src/storage/universeService.ts').replace(/\\/g, '/')}';
    import * as ideas from '${path.resolve('src/storage/ideasService.ts').replace(/\\/g, '/')}';
    import * as repo from '${path.resolve('src/storage/repository.ts').replace(/\\/g, '/')}';

    window.__TIA_M0__ = {
      Dexie,
      ...schemas,
      ...dbMod,
      ...reg,
      ...fmt,
      ...svc,
      ...mut,
      ...unv,
      ...ideas,
      ...repo,
    };
    `,
    'utf8',
  );

  await build({
    entryPoints: [entryPath],
    bundle: true,
    format: 'iife',
    platform: 'browser',
    target: 'es2022',
    outfile: bundlePath,
    absWorkingDir: process.cwd(),
    nodePaths: [path.resolve('node_modules')],
    alias: { '@': path.resolve('src') },
    logLevel: 'silent',
  });

  const bundleCode = fs.readFileSync(bundlePath, 'utf8');
  const server = http.createServer((req, res) => {
    if (req.url === '/bundle.js') {
      res.writeHead(200, { 'Content-Type': 'application/javascript; charset=utf-8' });
      res.end(bundleCode);
      return;
    }
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
    res.end('<!doctype html><html><head><meta charset="utf-8"></head><body><script src="/bundle.js"></script></body></html>');
  });

  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const httpPort = server.address().port;
  const debugPort = 9400 + Math.floor(Math.random() * 400);

  const chrome = spawn(
    CHROME_PATH,
    [
      '--headless=new',
      '--no-sandbox',
      '--disable-gpu',
      '--disable-dev-shm-usage',
      `--user-data-dir=${userDataDir}`,
      `--remote-debugging-port=${debugPort}`,
      'about:blank',
    ],
    { stdio: 'ignore' },
  );

  let ws;
  try {
    const targets = await waitForJson(`http://127.0.0.1:${debugPort}/json`);
    const pageTarget = targets.find((t) => t.type === 'page');
    ws = new WebSocket(pageTarget.webSocketDebuggerUrl);
    await new Promise((res, rej) => {
      ws.onopen = res;
      ws.onerror = rej;
    });

    let msgId = 0;
    const pending = new Map();
    ws.onmessage = (ev) => {
      const msg = JSON.parse(ev.data);
      if (msg.id && pending.has(msg.id)) {
        const { res, rej } = pending.get(msg.id);
        pending.delete(msg.id);
        if (msg.error) rej(new Error(JSON.stringify(msg.error)));
        else res(msg.result);
      }
    };
    const call = (method, params = {}) =>
      new Promise((res, rej) => {
        const id = ++msgId;
        pending.set(id, { res, rej });
        ws.send(JSON.stringify({ id, method, params }));
      });
    const evalAsync = async (expression) => {
      const out = await call('Runtime.evaluate', {
        expression,
        awaitPromise: true,
        returnByValue: true,
      });
      if (out.exceptionDetails) {
        throw new Error('Browser exception: ' + JSON.stringify(out.exceptionDetails));
      }
      return out.result.value;
    };

    await call('Page.enable');
    await call('Runtime.enable');
    await call('Page.navigate', { url: `http://127.0.0.1:${httpPort}/` });
    for (let i = 0; i < 40; i += 1) {
      if (await evalAsync('Boolean(window.__TIA_M0__)')) break;
      await new Promise((r) => setTimeout(r, 150));
    }

    const report = await evalAsync(`
      (async () => {
        const T = window.__TIA_M0__;
        const results = [];
        const check = (name, ok, detail = '') => {
          results.push({ name, ok: Boolean(ok), detail });
          if (!ok) throw new Error('FAIL: ' + name + ' ' + detail);
        };
        const expectThrow = async (name, fn, substr = '') => {
          let threw = false;
          let msg = '';
          try {
            await fn();
          } catch (err) {
            threw = true;
            msg = err instanceof Error ? err.message : String(err);
          }
          check(name, threw && (!substr || msg.toLowerCase().includes(substr.toLowerCase())), msg);
          return msg;
        };
        const canon = (v) => T.canonicalizeJson(v);
        const snap14 = async (database) => {
          const snap = {};
          for (const s of T.ALL_STORE_NAMES) {
            const rows = await database.table(s).toArray();
            rows.sort((a, b) => {
              const ka = T.getStorePrimaryKey(s, a);
              const kb = T.getStorePrimaryKey(s, b);
              return ka < kb ? -1 : ka > kb ? 1 : 0;
            });
            snap[s] = rows;
          }
          return snap;
        };
        const equal14 = (a, b) => {
          const diffs = [];
          for (const s of T.ALL_STORE_NAMES) {
            if (canon(a[s]) !== canon(b[s])) diffs.push(s);
          }
          return diffs;
        };
        const makeV1Envelope = async (v1Stores, exportedAt = '2026-12-30T12:00:00.000Z') => {
          const storeCounts = {};
          let totalRecords = 0;
          for (const name of T.V1_ALL_STORE_NAMES) {
            storeCounts[name] = v1Stores[name].length;
            totalRecords += v1Stores[name].length;
          }
          const payload = {
            format: T.BACKUP_FORMAT_ID,
            formatVersion: T.BACKUP_FORMAT_VERSION,
            appVersion: '0.1.0',
            schemaVersion: 1,
            exportedAt,
            storeCounts,
            totalRecords,
            stores: v1Stores,
          };
          const digest = await T.sha256Hex(T.canonicalizeJson(payload));
          return {
            ...payload,
            integrity: {
              algorithm: 'SHA-256',
              canonicalization: 'sorted-keys-json-v1',
              digest,
            },
          };
        };
        const emptyV1Stores = () =>
          Object.fromEntries(T.V1_ALL_STORE_NAMES.map((s) => [s, []]));

        // ============================================================
        // 1. Dexie version, DB name, 14 stores, and preserved indexes
        // ============================================================
        check('DATABASE_NAME stays tia_studio_archive_v1', T.DATABASE_NAME === 'tia_studio_archive_v1');
        check('ARCHIVE_SCHEMA_VERSION is 2', T.ARCHIVE_SCHEMA_VERSION === 2);
        const freshDb = new T.TiaStudioDatabase('tia_m0_fresh_' + Date.now(), { attachHandlers: false });
        await freshDb.open();
        check('Dexie verno matches ARCHIVE_SCHEMA_VERSION (2)', freshDb.verno === 2);
        const tableNames = freshDb.tables.map((t) => t.name).sort();
        const expectedNames = [...T.ALL_STORE_NAMES].sort();
        check('All 14 v2 stores provisioned', canon(tableNames) === canon(expectedNames), tableNames.join(','));
        // Check all v1 indexes preserved
        for (const store of T.V1_ALL_STORE_NAMES) {
          const v1Idx = T.V1_STORE_DEFINITIONS[store].split(',').map((s) => s.trim()).slice(1);
          const actualIdx = freshDb.table(store).schema.indexes.map((i) => i.name);
          const missing = v1Idx.filter((idx) => !actualIdx.includes(idx));
          check('v1 indexes preserved for ' + store, missing.length === 0, 'missing: ' + missing.join(','));
        }
        await freshDb.delete();

        // ============================================================
        // 2. Empty v1 → v2 migration (zero fabricated universes!)
        // ============================================================
        const emptyName = 'tia_m0_empty_v1_' + Date.now();
        const v1Empty = new T.Dexie(emptyName);
        v1Empty.version(1).stores(T.V1_STORE_DEFINITIONS);
        await v1Empty.open();
        const v1EmptyMeta = {
          key: 'primary',
          schemaVersion: 1,
          lastBackupAt: '2026-12-29T10:00:00.000Z',
          lastBackupRecordCount: 0,
          driveRootFolder: '/THE_IMPOSSIBLE_ARCHIVE',
          updatedAt: '2026-12-29T10:00:00.000Z',
        };
        await v1Empty.table('studioMeta').put(v1EmptyMeta);
        v1Empty.close();

        const v2Empty = new T.TiaStudioDatabase(emptyName, { attachHandlers: false });
        await v2Empty.open();
        check(
          'Empty v1 DB upgrades to v2 with 0 fabricated universes/entries/links',
          v2Empty.verno === 2 &&
            (await v2Empty.universes.count()) === 0 &&
            (await v2Empty.universeEntries.count()) === 0 &&
            (await v2Empty.universeLinks.count()) === 0
        );
        const migratedEmptyMeta = await v2Empty.studioMeta.get('primary');
        check(
          'Empty v1 studioMeta preserves backup fields and bumps schemaVersion to 2',
          canon(migratedEmptyMeta) === canon({ ...v1EmptyMeta, schemaVersion: 2 })
        );
        await v2Empty.delete();

        // ============================================================
        // 3. Populated v1 → v2 migration (ALL 4 approvalStatuses + trashed + deep content compare)
        // ============================================================
        const popName = 'tia_m0_pop_v1_' + Date.now();
        const ts1 = '2026-12-20T09:00:00.000Z';
        const ts2 = '2026-12-25T14:30:00.000Z';
        const tsDel = '2026-12-26T08:00:00.000Z';
        const v1Idea = {
          id: 'idea-v1-1', archiveCode: 'IDEA-001', title: 'Glass Door', genre: 'Mystery',
          hook: 'A door remembers', premise: 'Premise', rating: 5, status: 'shortlisted',
          notes: 'Keep exact', createdAt: ts1, updatedAt: ts2, deletedAt: null, revision: 2,
        };
        const v1Char = {
          id: 'char-v1-1', archiveCode: 'CHR-001', name: 'Mara Vance', role: 'Archivist',
          description: 'Lead', visualRules: 'Coat', driveReferenceUrl: '', driveReferenceFileId: null,
          relationships: [], approvalStatus: 'approved', createdAt: ts1, updatedAt: ts2, deletedAt: null, revision: 1,
        };
        const v1Ep = {
          id: 'ep-v1-1', archiveCode: 'EP-001', title: 'Pilot', stage: 'Review',
          ideaId: 'idea-v1-1', scriptId: null, approvalStatus: 'pending_review', targetPublishDate: null,
          narrationStatus: 'not_started', editingStatus: 'not_started', scenes: [], qcChecklist: [],
          notes: '', createdAt: ts1, updatedAt: ts2, deletedAt: null, revision: 1,
        };
        const v1Script = {
          id: 'scr-v1-1', archiveCode: 'SCR-001', title: 'Pilot Draft', episodeId: 'ep-v1-1',
          body: 'Line 1', narration: 'VO', editorialFeedback: '', approvalStatus: 'draft',
          estimatedDurationSec: 45, createdAt: ts1, updatedAt: ts2, deletedAt: null, revision: 1,
        };
        const v1Entries = [
          { id: 'ue-draft', archiveCode: 'CAN-001', title: 'Draft Canon', category: 'canon', summary: 'S1', details: 'D1', approvalStatus: 'draft', eraOrDate: '1999', tags: ['t1'], createdAt: ts1, updatedAt: ts1, deletedAt: null, revision: 1 },
          { id: 'ue-pending', archiveCode: 'RUL-001', title: 'Pending Rule', category: 'rule', summary: 'S2', details: 'D2', approvalStatus: 'pending_review', eraOrDate: '', tags: [], createdAt: ts1, updatedAt: ts1, deletedAt: null, revision: 2 },
          { id: 'ue-changes', archiveCode: 'LOC-001', title: 'Changes Loc', category: 'location', summary: 'S3', details: 'D3', approvalStatus: 'changes_requested', eraOrDate: '', tags: [], createdAt: ts1, updatedAt: ts1, deletedAt: null, revision: 3 },
          { id: 'ue-approved', archiveCode: 'MYT-001', title: 'Approved Myth', category: 'mythology', summary: 'S4', details: 'D4', approvalStatus: 'approved', eraOrDate: 'Age 1', tags: ['old'], createdAt: ts1, updatedAt: ts2, deletedAt: null, revision: 4 },
          { id: 'ue-trashed', archiveCode: 'SYM-001', title: 'Trashed Symbol', category: 'symbol', summary: 'S5', details: 'D5', approvalStatus: 'approved', eraOrDate: '', tags: [], createdAt: ts1, updatedAt: tsDel, deletedAt: tsDel, revision: 5 },
        ];
        const v1Rev = {
          id: 'rev-v1-ue', entityType: 'universe_entry', entityId: 'ue-approved', revision: 3,
          snapshotJson: JSON.stringify({ ...v1Entries[3], title: 'Old Approved Myth Title', revision: 3 }),
          reason: 'Legacy v1 edit', createdAt: ts1,
        };
        const v1Act = {
          id: 'act-v1-1', entityType: 'universe_entry', entityId: 'ue-approved', archiveCode: 'MYT-001',
          action: 'updated', summary: 'Legacy update', createdAt: ts2,
        };

        const v1Pop = new T.Dexie(popName);
        v1Pop.version(1).stores(T.V1_STORE_DEFINITIONS);
        await v1Pop.open();
        await v1Pop.table('ideas').put(v1Idea);
        await v1Pop.table('characters').put(v1Char);
        await v1Pop.table('episodes').put(v1Ep);
        await v1Pop.table('scripts').put(v1Script);
        await v1Pop.table('universeEntries').bulkPut(v1Entries);
        await v1Pop.table('revisions').put(v1Rev);
        await v1Pop.table('activity').put(v1Act);
        await v1Pop.table('studioMeta').put(v1EmptyMeta);
        v1Pop.close();

        const v2Pop = new T.TiaStudioDatabase(popName, { attachHandlers: false });
        await v2Pop.open();

        // Deep content preservation across all non-universe stores
        check('Populated v1 idea preserved byte-for-byte', canon(await v2Pop.ideas.get('idea-v1-1')) === canon(v1Idea));
        check('Populated v1 character preserved byte-for-byte', canon(await v2Pop.characters.get('char-v1-1')) === canon(v1Char));
        check('Populated v1 episode preserved byte-for-byte', canon(await v2Pop.episodes.get('ep-v1-1')) === canon(v1Ep));
        check('Populated v1 script preserved byte-for-byte', canon(await v2Pop.scripts.get('scr-v1-1')) === canon(v1Script));
        check('Populated v1 revision preserved byte-for-byte', canon(await v2Pop.revisions.get('rev-v1-ue')) === canon(v1Rev));
        check('Populated v1 activity preserved byte-for-byte', canon(await v2Pop.activity.get('act-v1-1')) === canon(v1Act));

        const migratedUnvs = await v2Pop.universes.toArray();
        check(
          'Populated v1 DB creates exactly 1 UNV-001 container with boundary timestamps',
          migratedUnvs.length === 1 &&
            migratedUnvs[0].id === 'unv-migrated-v1' &&
            migratedUnvs[0].archiveCode === 'UNV-001' &&
            migratedUnvs[0].createdAt === ts1 &&
            migratedUnvs[0].updatedAt === tsDel
        );

        for (const orig of v1Entries) {
          const mig = await v2Pop.universeEntries.get(orig.id);
          check(
            'Legacy entry ' + orig.id + ' preserves fields, approvalStatus, deletedAt, revision and forces canonStatus=provisional',
            mig.archiveCode === orig.archiveCode &&
              mig.title === orig.title &&
              mig.category === orig.category &&
              mig.summary === orig.summary &&
              mig.details === orig.details &&
              mig.approvalStatus === orig.approvalStatus &&
              mig.canonStatus === 'provisional' &&
              mig.universeId === 'unv-migrated-v1' &&
              mig.eraOrDate === orig.eraOrDate &&
              canon(mig.tags) === canon(orig.tags) &&
              mig.createdAt === orig.createdAt &&
              mig.updatedAt === orig.updatedAt &&
              mig.deletedAt === orig.deletedAt &&
              mig.revision === orig.revision
          );
        }

        // ============================================================
        // 4. Pre-v2 revision restoration compatibility (on populated v2Pop!)
        // ============================================================
        const revRestoreRes = await T.restoreRevision('rev-v1-ue', { confirmed: true, database: v2Pop });
        const afterRevEntry = await v2Pop.universeEntries.get('ue-approved');
        check(
          'Pre-v2 revision restore preserves universeId, sets canonStatus=provisional, and keeps pre-restore snapshot',
          revRestoreRes.preRestoreRevisionId !== null &&
            afterRevEntry.title === 'Old Approved Myth Title' &&
            afterRevEntry.universeId === 'unv-migrated-v1' &&
            afterRevEntry.approvalStatus === 'approved' &&
            afterRevEntry.canonStatus === 'provisional' &&
            afterRevEntry.revision === 5
        );

        // Deleted pre-v2 snapshot (no v2 row exists) MUST be blocked safely
        const orphanRev = {
          id: 'rev-v1-gone', entityType: 'universe_entry', entityId: 'ue-permanently-deleted', revision: 1,
          snapshotJson: JSON.stringify({
            id: 'ue-permanently-deleted', archiveCode: 'CAN-999', title: 'Gone', category: 'canon',
            summary: '', details: '', approvalStatus: 'approved', eraOrDate: '', tags: [],
            createdAt: ts1, updatedAt: ts1, deletedAt: null, revision: 1,
          }),
          reason: 'Pre-v2 deleted entry', createdAt: ts1,
        };
        await v2Pop.revisions.put(orphanRev);
        const snapBeforeOrphanRev = await snap14(v2Pop);
        await expectThrow(
          'Pre-v2 revision restore for permanently deleted entry blocked safely',
          () => T.restoreRevision('rev-v1-gone', { confirmed: true, database: v2Pop }),
          'universe identity cannot be recovered',
        );
        check('All 14 stores unchanged after blocked pre-v2 revision restore', equal14(snapBeforeOrphanRev, await snap14(v2Pop)).length === 0);

        await v2Pop.delete();

        // ============================================================
        // 5. Migration failure atomic rollback & retry
        // ============================================================
        const rbName = 'tia_m0_upgrade_rb_' + Date.now();
        const v1Rb = new T.Dexie(rbName);
        v1Rb.version(1).stores(T.V1_STORE_DEFINITIONS);
        await v1Rb.open();
        await v1Rb.table('ideas').put(v1Idea);
        await v1Rb.table('universeEntries').put(v1Entries[3]);
        v1Rb.close();

        const v2Fail = new T.TiaStudioDatabase(rbName, {
          attachHandlers: false,
          _injectUpgradeErrorBeforeComplete: true,
        });
        await expectThrow('Injected upgrade error aborts v1→v2 migration', () => v2Fail.open(), 'Simulated v1→v2');
        v2Fail.close();

        const v1Check = new T.Dexie(rbName);
        await v1Check.open();
        check(
          'Failed upgrade rolled back atomically: DB stayed at v1 with original idea and entry intact',
          v1Check.verno === 1 &&
            !v1Check.tables.some((t) => t.name === 'universes') &&
            canon(await v1Check.table('ideas').get('idea-v1-1')) === canon(v1Idea) &&
            canon(await v1Check.table('universeEntries').get('ue-approved')) === canon(v1Entries[3])
        );
        v1Check.close();

        const v2Retry = new T.TiaStudioDatabase(rbName, { attachHandlers: false });
        await v2Retry.open();
        check(
          'Retry upgrade succeeds cleanly to v2 with canonStatus=provisional',
          v2Retry.verno === 2 &&
            (await v2Retry.universeEntries.get('ue-approved')).canonStatus === 'provisional'
        );
        await v2Retry.delete();

        // ============================================================
        // 6. Multi-tab versionchange & blocked handler verification
        // ============================================================
        const mtName = 'tia_m0_multitab_' + Date.now();
        let vcFired = false;
        let blockedFired = false;
        const tabOld = new T.Dexie(mtName);
        tabOld.version(1).stores(T.V1_STORE_DEFINITIONS);
        T.attachDatabaseUpgradeHandlers(tabOld, { onVersionChange: () => { vcFired = true; } });
        await tabOld.open();

        const tabNew = new T.TiaStudioDatabase(mtName, { attachHandlers: false });
        T.attachDatabaseUpgradeHandlers(tabNew, { onBlocked: () => { blockedFired = true; } });
        await tabNew.open();
        check('Multi-tab versionchange closed older v1 connection cleanly and upgraded to v2', vcFired === true && tabNew.verno === 2);
        await tabNew.delete();

        // Use a raw IndexedDB v1 connection without auto-close to force a genuine blocked event
        const blkName = 'tia_m0_blocked_' + Date.now();
        const blkSetup = new T.Dexie(blkName);
        blkSetup.version(1).stores(T.V1_STORE_DEFINITIONS);
        await blkSetup.open();
        blkSetup.close();

        const rawOld = await new Promise((resolve, reject) => {
          const req = indexedDB.open(blkName);
          req.onsuccess = () => resolve(req.result);
          req.onerror = () => reject(req.error);
        });

        const blkNew = new T.TiaStudioDatabase(blkName, { attachHandlers: false });
        let sawBlocked = false;
        let resolveBlocked;
        const blockedPromise = new Promise((resolve) => {
          resolveBlocked = resolve;
          setTimeout(() => {
            try { rawOld.close(); } catch {}
            resolve('timeout');
          }, 4000);
        });
        blkNew.on('blocked', () => {
          sawBlocked = true;
          rawOld.close();
          resolveBlocked('blocked');
        });
        await Promise.all([blkNew.open(), blockedPromise]);
        check('Multi-tab blocked event fires cleanly until older tab closes', sawBlocked === true && blkNew.verno === 2);
        await blkNew.delete();

        // ============================================================
        // 7. v1 Backup SHA-256 verification, migration, idempotency & collision safety
        // ============================================================
        const bDb = new T.TiaStudioDatabase('tia_m0_backup_' + Date.now(), { attachHandlers: false });
        await bDb.open();

        // 7a. Empty v1 backup
        const emptyV1Env = await makeV1Envelope(emptyV1Stores());
        const emptyV1Prev = await T.validateAndPreviewBackup(JSON.stringify(emptyV1Env), 'v1-empty.json', bDb);
        check(
          'Empty v1 backup verifies SHA-256 and migrates cleanly with 0 universes',
          emptyV1Prev.canImport &&
            emptyV1Prev.integrityValid &&
            emptyV1Prev.migratedFromSchemaVersion === 1 &&
            emptyV1Prev.envelope.stores.universes.length === 0
        );

        // 7b. Populated v1 backup (all 4 approvalStatuses + trashed + rev + act)
        const popV1Stores = emptyV1Stores();
        popV1Stores.ideas.push(v1Idea);
        popV1Stores.universeEntries.push(...v1Entries);
        popV1Stores.revisions.push(v1Rev);
        popV1Stores.activity.push(v1Act);
        popV1Stores.studioMeta.push(v1EmptyMeta);
        const popV1Env = await makeV1Envelope(popV1Stores, '2026-12-30T10:00:00.000Z');

        // Tampered v1 backup MUST fail SHA-256 before migration
        const tampered = JSON.parse(JSON.stringify(popV1Env));
        tampered.stores.universeEntries[0].title = 'TAMPERED';
        const tamperedPrev = await T.validateAndPreviewBackup(JSON.stringify(tampered), 'tampered.json', bDb);
        check('Tampered v1 backup fails raw SHA-256 before migration', !tamperedPrev.canImport && !tamperedPrev.integrityValid && tamperedPrev.migratedFromSchemaVersion === null);

        // Missing v1 store rejected
        const missingStore = JSON.parse(JSON.stringify(popV1Env));
        delete missingStore.stores.prompts;
        const missingPrev = await T.validateAndPreviewBackup(JSON.stringify(missingStore), 'missing.json', bDb);
        check('v1 backup missing store rejected', !missingPrev.canImport);

        // Future schemaVersion rejected
        const futureEnv = { ...popV1Env, schemaVersion: 3 };
        const futurePrev = await T.validateAndPreviewBackup(JSON.stringify(futureEnv), 'future.json', bDb);
        check('Unsupported future schemaVersion 3 rejected', !futurePrev.canImport);

        // Import valid populated v1 backup into empty v2 DB
        const popV1Prev = await T.validateAndPreviewBackup(JSON.stringify(popV1Env), 'v1-pop.json', bDb);
        check('Populated v1 backup previews validly with original SHA-256 digest', popV1Prev.canImport && popV1Prev.originalDigest === popV1Env.integrity.digest);
        await T.executeBackupImport(popV1Prev, 'merge_preserve', { confirmed: true, database: bDb });
        check(
          'Imported v1 backup preserves approvalStatus=approved while setting canonStatus=provisional and keeping trashed entry & v1 revision verbatim',
          (await bDb.universeEntries.get('ue-approved')).approvalStatus === 'approved' &&
            (await bDb.universeEntries.get('ue-approved')).canonStatus === 'provisional' &&
            (await bDb.universeEntries.get('ue-trashed')).deletedAt === tsDel &&
            canon(await bDb.revisions.get('rev-v1-ue')) === canon(v1Rev) &&
            canon(await bDb.activity.get('act-v1-1')) === canon(v1Act)
        );

        // Re-importing the exact same v1 backup is idempotent (reuses same container)
        const reimportPrev = await T.validateAndPreviewBackup(JSON.stringify(popV1Env), 'v1-pop.json', bDb);
        check(
          'Re-importing identical v1 backup is idempotent (no duplicate universe)',
          reimportPrev.canImport && reimportPrev.migratedUniverse?.reusedExistingContainer === true
        );

        // Different v1 backup when UNV-001 exists locally remaps to UNV-MIG-001 without overwriting!
        const secondV1Stores = emptyV1Stores();
        secondV1Stores.universeEntries.push({
          id: 'ue-b2-1', archiveCode: 'CAN-002', title: 'Second Backup Canon', category: 'canon',
          summary: '', details: '', approvalStatus: 'approved', eraOrDate: '', tags: [],
          createdAt: ts1, updatedAt: ts2, deletedAt: null, revision: 1,
        });
        const secondV1Env = await makeV1Envelope(secondV1Stores, '2026-12-30T18:00:00.000Z');
        const secondPrev = await T.validateAndPreviewBackup(JSON.stringify(secondV1Env), 'v1-second.json', bDb);
        check(
          'Second distinct v1 backup remaps UNV-001 -> UNV-MIG-001 without colliding with existing UNV-001',
          secondPrev.canImport &&
            secondPrev.migratedUniverse?.archiveCode === 'UNV-MIG-001' &&
            secondPrev.migratedUniverse?.codeWasRemapped === true
        );
        const origUnvBefore = await bDb.universes.get(popV1Prev.migratedUniverse.id);
        await T.executeBackupImport(secondPrev, 'merge_overwrite', { confirmed: true, database: bDb });
        check(
          'Even in merge_overwrite, second v1 backup never overwrites original UNV-001 universe',
          canon(await bDb.universes.get(popV1Prev.migratedUniverse.id)) === canon(origUnvBefore) &&
            (await bDb.universes.count()) === 2
        );

        // Also test remapping when UNV-001 is SOFT-DELETED locally
        const trashedUnvDb = new T.TiaStudioDatabase('tia_m0_trashed_unv_' + Date.now(), { attachHandlers: false });
        await trashedUnvDb.open();
        await trashedUnvDb.universes.put({
          id: 'unv-trashed-local', archiveCode: 'UNV-001', name: 'Old Trashed', description: '',
          genre: '', subgenre: '', corePremise: '', themes: [], atmosphere: '', identityNotes: '',
          status: 'archived', createdAt: ts1, updatedAt: tsDel, deletedAt: tsDel, revision: 2,
        });
        const vsTrashedPrev = await T.validateAndPreviewBackup(JSON.stringify(secondV1Env), 'v1-vs-trashed.json', trashedUnvDb);
        check(
          'Legacy v1 backup avoids colliding with a SOFT-DELETED local UNV-001',
          vsTrashedPrev.migratedUniverse?.archiveCode === 'UNV-MIG-001'
        );
        await trashedUnvDb.delete();

        await bDb.delete();

        // ============================================================
        // 8. universeService CRUD, cycles, symmetric duplicates, cross-universe, Trash & continuity
        // ============================================================
        const uDb = new T.TiaStudioDatabase('tia_m0_unv_svc_' + Date.now(), { attachHandlers: false });
        await uDb.open();

        const uA = await T.createUniverse({ archiveCode: 'UNV-001', name: 'Archive Alpha', description: '', genre: 'Mystery', subgenre: '', corePremise: 'P', themes: ['Memory'], atmosphere: 'Dark', identityNotes: '', status: 'active' }, { database: uDb });
        const uB = await T.createUniverse({ archiveCode: 'UNV-002', name: 'Archive Beta', description: '', genre: 'Sci-Fi', subgenre: '', corePremise: 'Q', themes: [], atmosphere: '', identityNotes: '', status: 'active' }, { database: uDb });

        // Category code prefixes
        check('WRL-001 generated for rule', T.generateNextUniverseEntryArchiveCode('rule', []) === 'WRL-001');
        check('LOC-001 generated for location', T.generateNextUniverseEntryArchiveCode('location', []) === 'LOC-001');
        check('ORG-001 generated for organization', T.generateNextUniverseEntryArchiveCode('organization', []) === 'ORG-001');
        check('TIM-001 generated for timeline', T.generateNextUniverseEntryArchiveCode('timeline', []) === 'TIM-001');
        check('LOR-001 generated for lore', T.generateNextUniverseEntryArchiveCode('lore', []) === 'LOR-001');
        check('CON-001 generated for continuity', T.generateNextUniverseEntryArchiveCode('continuity', []) === 'CON-001');

        const baseEntry = {
          universeId: uA.record.id, subtype: '', summary: '', details: '', canonStatus: 'provisional',
          approvalStatus: 'draft', eraOrDate: '', chronologySortKey: null, parentEntryId: null,
          limitations: '', objectives: '', continuityKind: null, resolutionStatus: null,
          decisionReason: '', supersededByEntryId: null, tags: [],
        };
        const locCountry = await T.createUniverseEntry({ ...baseEntry, archiveCode: 'LOC-001', title: 'Sunken Republic', category: 'location' }, { database: uDb });
        const locCity = await T.createUniverseEntry({ ...baseEntry, archiveCode: 'LOC-002', title: 'Port Glass', category: 'location', parentEntryId: locCountry.record.id }, { database: uDb });
        const locTower = await T.createUniverseEntry({ ...baseEntry, archiveCode: 'LOC-003', title: 'Clock Tower', category: 'location', parentEntryId: locCity.record.id }, { database: uDb });
        const betaEntry = await T.createUniverseEntry({ ...baseEntry, universeId: uB.record.id, archiveCode: 'LOC-004', title: 'Orbit Station', category: 'location' }, { database: uDb });

        // Self-parent blocked
        await expectThrow(
          'Self-parenting blocked',
          () => T.updateUniverseEntry(locCountry.record, { ...locCountry.record, parentEntryId: locCountry.record.id }, { database: uDb }),
          'self-reference',
        );
        // 3-node parent cycle blocked (Country -> Tower -> City -> Country)
        await expectThrow(
          '3-node parent hierarchy cycle blocked',
          () => T.updateUniverseEntry(locCountry.record, { ...locCountry.record, parentEntryId: locTower.record.id }, { database: uDb }),
          'cycle',
        );
        // Cross-universe parent blocked
        await expectThrow(
          'Cross-universe parentEntryId blocked',
          () => T.updateUniverseEntry(locTower.record, { ...locTower.record, parentEntryId: betaEntry.record.id }, { database: uDb }),
          'different universe',
        );

        // Unassigned Idea allowed in link; assigned Idea in another universe blocked unless cross-universe
        const ideaUnassigned = await T.createIdea({ archiveCode: 'IDEA-001', title: 'Loose Spark', genre: '', hook: '', premise: '', rating: null, status: 'spark', notes: '' }, { database: uDb });
        const ideaBeta = await T.createIdea({ universeId: uB.record.id, archiveCode: 'IDEA-002', title: 'Beta Spark', genre: '', hook: '', premise: '', rating: null, status: 'spark', notes: '' }, { database: uDb });

        const baseLink = {
          universeId: uA.record.id, targetUniverseId: null, isCrossUniverse: false,
          sourceEntityType: 'universe_entry', sourceId: locCountry.record.id,
          canonStatus: 'provisional', notes: '',
        };
        const lnkIdea = await T.createUniverseLink({ ...baseLink, archiveCode: 'LNK-001', targetEntityType: 'idea', targetId: ideaUnassigned.record.id, relationType: 'references' }, { database: uDb });
        check('Link to unassigned Idea (universeId=null) succeeds', lnkIdea.created === true);

        await expectThrow(
          'Link to Universe B Idea without isCrossUniverse blocked',
          () => T.createUniverseLink({ ...baseLink, archiveCode: 'LNK-002', targetEntityType: 'idea', targetId: ideaBeta.record.id, relationType: 'references' }, { database: uDb }),
          'cross-universe',
        );

        // Self-link blocked
        await expectThrow(
          'Self-link blocked',
          () => T.createUniverseLink({ ...baseLink, archiveCode: 'LNK-003', targetEntityType: 'universe_entry', targetId: locCountry.record.id, relationType: 'associated_with' }, { database: uDb }),
          'self-reference',
        );

        // Directed & symmetric duplicate links blocked
        const lnkSym = await T.createUniverseLink({ ...baseLink, archiveCode: 'LNK-004', targetEntityType: 'universe_entry', targetId: locCity.record.id, relationType: 'associated_with' }, { database: uDb });
        await expectThrow(
          'Reversed duplicate symmetric link blocked',
          () => T.createUniverseLink({ ...baseLink, archiveCode: 'LNK-005', sourceId: locCity.record.id, targetEntityType: 'universe_entry', targetId: locCountry.record.id, relationType: 'associated_with' }, { database: uDb }),
          'Duplicate symmetric',
        );

        // Explicit cross-universe link succeeds
        const lnkCross = await T.createUniverseLink({
          ...baseLink, isCrossUniverse: true, targetUniverseId: uB.record.id,
          archiveCode: 'LNK-006', targetEntityType: 'universe_entry', targetId: betaEntry.record.id,
          relationType: 'references',
        }, { database: uDb });
        check('Explicit cross-universe link succeeds', lnkCross.created === true);

        // targetUniverseId index exists and listLinksByUniverse retrieves incoming cross-universe links via index (no full-table scan)
        const hasTargetUniverseIndex = uDb.universeLinks.schema.indexes.some((idx) => idx.name === 'targetUniverseId');
        check('v2 universeLinks store defines targetUniverseId index', hasTargetUniverseIndex);
        const origLinksToArray = uDb.universeLinks.toArray.bind(uDb.universeLinks);
        let fullTableScanCalled = false;
        uDb.universeLinks.toArray = (...args) => {
          fullTableScanCalled = true;
          return origLinksToArray(...args);
        };
        const whereCalls = [];
        const origLinksWhere = uDb.universeLinks.where.bind(uDb.universeLinks);
        uDb.universeLinks.where = (indexOrCrit) => {
          whereCalls.push(indexOrCrit);
          return origLinksWhere(indexOrCrit);
        };
        let betaLinks = [];
        let betaLinksZero = [];
        let alphaLinksLimited = [];
        try {
          betaLinks = await T.listLinksByUniverse(uB.record.id, { database: uDb });
          betaLinksZero = await T.listLinksByUniverse(uB.record.id, { limit: 0, database: uDb });
          alphaLinksLimited = await T.listLinksByUniverse(uA.record.id, { limit: 1, database: uDb });
        } finally {
          uDb.universeLinks.toArray = origLinksToArray;
          uDb.universeLinks.where = origLinksWhere;
        }
        check(
          'listLinksByUniverse returns incoming cross-universe link via targetUniverseId index without full-table scan',
          !fullTableScanCalled &&
            whereCalls.includes('universeId') &&
            whereCalls.includes('targetUniverseId') &&
            betaLinks.length === 1 &&
            betaLinks[0].id === lnkCross.record.id &&
            betaLinksZero.length === 0 &&
            alphaLinksLimited.length === 1
        );

        // Bidirectional lookup & limits
        const biLinks = await T.listLinksForRecord('universe_entry', locCity.record.id, { database: uDb });
        const biLinksZero = await T.listLinksForRecord('universe_entry', locCity.record.id, { limit: 0, database: uDb });
        const biLinksOne = await T.listLinksForRecord('universe_entry', locCountry.record.id, { limit: 1, database: uDb });
        check(
          'Bidirectional lookup returns incoming associated_with link and respects limits',
          biLinks.incoming.length === 1 &&
            biLinks.incoming[0].id === lnkSym.record.id &&
            biLinksZero.outgoing.length === 0 &&
            biLinksZero.incoming.length === 0 &&
            biLinksOne.outgoing.length === 1
        );

        // listActiveUniverses & listEntriesByUniverse limit checks
        const unvAll = await T.listActiveUniverses({ limit: 10, database: uDb });
        const unvTopOne = await T.listActiveUniverses({ limit: 1, database: uDb });
        const unvZero = await T.listActiveUniverses({ limit: 0, database: uDb });
        const entLocLimited = await T.listEntriesByUniverse(uA.record.id, { category: 'location', limit: 2, database: uDb });
        const entZero = await T.listEntriesByUniverse(uA.record.id, { limit: 0, database: uDb });
        check(
          'listActiveUniverses and listEntriesByUniverse enforce bounded limits cleanly',
          unvAll.length === 2 &&
            unvTopOne.length === 1 &&
            unvTopOne[0].id === unvAll[0].id &&
            unvZero.length === 0 &&
            entLocLimited.length === 2 &&
            entLocLimited.every((e) => e.category === 'location' && e.universeId === uA.record.id) &&
            entZero.length === 0
        );

        // Supersedes link cycle blocked
        await T.createUniverseLink({ ...baseLink, archiveCode: 'LNK-007', targetEntityType: 'universe_entry', targetId: locCity.record.id, relationType: 'supersedes' }, { database: uDb });
        await expectThrow(
          'Circular supersedes link chain blocked',
          () => T.createUniverseLink({ ...baseLink, archiveCode: 'LNK-008', sourceId: locCity.record.id, targetEntityType: 'universe_entry', targetId: locCountry.record.id, relationType: 'supersedes' }, { database: uDb }),
          'Circular "supersedes"',
        );

        // Timeline partitioning + deterministic continuity warnings
        const tLate = await T.createUniverseEntry({ ...baseEntry, archiveCode: 'TIM-001', title: 'Collapse', category: 'timeline', eraOrDate: 'Year 90', chronologySortKey: 90 }, { database: uDb });
        const tEarly = await T.createUniverseEntry({ ...baseEntry, archiveCode: 'TIM-002', title: 'Founding', category: 'timeline', eraOrDate: 'Year 1', chronologySortKey: 1 }, { database: uDb });
        const tUndated = await T.createUniverseEntry({ ...baseEntry, archiveCode: 'TIM-003', title: 'Whisper', category: 'timeline', eraOrDate: 'Unknown Era', chronologySortKey: null }, { database: uDb });
        const tl = await T.listTimelineEventsByUniverse(uA.record.id, { database: uDb });
        check(
          'Timeline partitions ordered (1 before 90) and undated separately',
          tl.ordered.map((e) => e.id).join(',') === [tEarly.record.id, tLate.record.id].join(',') &&
            tl.undated.length === 1 && tl.undated[0].id === tUndated.record.id
        );

        const cRule = await T.createUniverseEntry({ ...baseEntry, archiveCode: 'WRL-001', title: 'Iron Law', category: 'rule', canonStatus: 'confirmed_canon' }, { database: uDb });
        const dRule = await T.createUniverseEntry({ ...baseEntry, archiveCode: 'WRL-002', title: 'Old Law', category: 'rule', canonStatus: 'deprecated' }, { database: uDb });
        await T.createUniverseLink({ ...baseLink, archiveCode: 'LNK-009', sourceId: cRule.record.id, targetEntityType: 'universe_entry', targetId: dRule.record.id, relationType: 'references' }, { database: uDb });
        const contra = await T.createUniverseEntry({ ...baseEntry, archiveCode: 'CON-001', title: 'Two Moons?', category: 'continuity', continuityKind: 'potential_contradiction', resolutionStatus: 'open' }, { database: uDb });
        await T.createUniverseEntry({ ...baseEntry, archiveCode: 'CON-002', title: 'Missing Year', category: 'continuity', continuityKind: 'intentional_mystery', resolutionStatus: 'accepted_mystery' }, { database: uDb });

        const warnings = T.computeUniverseContinuityWarnings(
          uA.record.id,
          await uDb.universeEntries.toArray(),
          await uDb.universeLinks.toArray(),
        );
        check(
          'Continuity warnings flag canon->deprecated and open contradiction, ignore intentional mystery',
          warnings.some((w) => w.kind === 'canon_links_deprecated') &&
            warnings.some((w) => w.kind === 'open_contradiction' && w.entryIds.includes(contra.record.id)) &&
            !warnings.some((w) => w.message.includes('Missing Year'))
        );

        // Orphan / dependent deletion protection
        await expectThrow('Deleting universe with active entries blocked', () => T.deleteUniverseToTrash(uA.record.id, { database: uDb }), 'depend');
        await expectThrow('Deleting entry with active child/links blocked', () => T.deleteUniverseEntryToTrash(locCountry.record.id, { database: uDb }), 'depend');
        await T.deleteUniverseLinkToTrash(lnkSym.record.id, { database: uDb });
        check('Deleting link keeps both connected endpoints active', (await uDb.universeEntries.get(locCountry.record.id)).deletedAt === null && (await uDb.universeEntries.get(locCity.record.id)).deletedAt === null);
        // Generate link code skips trashed LNK-009
        check('Link code generator skips trashed codes', T.generateNextUniverseLinkArchiveCode(await uDb.universeLinks.toArray()) === 'LNK-010');

        // ============================================================
        // 9. Complete 14-store v2 export → fresh DB import + rollback + merge_overwrite orphan block
        // ============================================================
        const v2Exp = await T.exportBackupEnvelope(uDb, { exportedAt: '2027-01-01T12:00:00.000Z' });
        const freshV2 = new T.TiaStudioDatabase('tia_m0_roundtrip_' + Date.now(), { attachHandlers: false });
        await freshV2.open();
        const v2Prev = await T.validateAndPreviewBackup(v2Exp.json, 'v2.json', freshV2);
        check('v2 14-store backup previews cleanly', v2Prev.canImport && v2Prev.integrityValid && v2Prev.schemaVersion === 2);
        await T.executeBackupImport(v2Prev, 'merge_preserve', { confirmed: true, database: freshV2 });

        // Compare full 14-store content equality (excluding import summary activity row)
        const srcSnap = await snap14(uDb);
        const dstSnap = await snap14(freshV2);
        const dstActFiltered = dstSnap.activity.filter((a) => a.entityId !== 'system-backup-import');
        const dstMetaCheck = { ...dstSnap.studioMeta[0], updatedAt: srcSnap.studioMeta[0]?.updatedAt };
        let rtDiffs = [];
        for (const s of T.ALL_STORE_NAMES) {
          if (s === 'activity') {
            if (canon(srcSnap.activity) !== canon(dstActFiltered)) rtDiffs.push(s);
          } else if (s === 'studioMeta') {
            // freshV2 initializes studioMeta; uDb had none
            continue;
          } else if (canon(srcSnap[s]) !== canon(dstSnap[s])) {
            rtDiffs.push(s);
          }
        }
        check('v2 14-store export/import preserves exact record contents across all stores', rtDiffs.length === 0, rtDiffs.join(','));

        // Cross-universe merge_overwrite orphan guard
        const moveStores = JSON.parse(JSON.stringify(v2Exp.envelope.stores));
        const movedTarget = moveStores.universeEntries.find((e) => e.id === locCity.record.id);
        movedTarget.universeId = uB.record.id;
        movedTarget.parentEntryId = null;
        movedTarget.title = 'Moved To Beta';
        // Make standalone backup consistent internally? Move only entry inside a minimal backup with both universes
        const partialMoveStores = Object.fromEntries(T.ALL_STORE_NAMES.map((s) => [s, []]));
        partialMoveStores.universes = moveStores.universes;
        partialMoveStores.universeEntries = [movedTarget];
        const partialMoveEnv = await T.createBackupEnvelope(partialMoveStores, { exportedAt: '2027-01-01T13:00:00.000Z' });
        const movePrev = await T.validateAndPreviewBackup(JSON.stringify(partialMoveEnv), 'move.json', uDb);
        check(
          'merge_overwrite BLOCKED when moving entry to another universe would orphan active child/links',
          movePrev.blockedByMode.merge_overwrite.length > 0 && movePrev.blockedByMode.merge_preserve.length === 0
        );

        // 14-store atomic rollback during merge_overwrite
        const beforeRbSnap = await snap14(uDb);
        const modStores = JSON.parse(JSON.stringify(v2Exp.envelope.stores));
        modStores.universes[0].name = 'SHOULD ROLL BACK';
        const modEnv = await T.createBackupEnvelope(modStores, { exportedAt: '2027-01-01T14:00:00.000Z' });
        const modPrev = await T.validateAndPreviewBackup(JSON.stringify(modEnv), 'mod.json', uDb);
        await expectThrow(
          'Simulated mid-transaction import error throws cleanly',
          () => T.executeBackupImport(modPrev, 'merge_overwrite', { confirmed: true, database: uDb, _injectErrorAfterWrites: 1 }),
          'Simulated multi-store',
        );
        const rbDiffs = equal14(beforeRbSnap, await snap14(uDb));
        check('ALL 14 stores unchanged after simulated merge_overwrite rollback', rbDiffs.length === 0, rbDiffs.join(','));

        // Batch Trash restore of Universe + Entry + Link together
        const batchDb = new T.TiaStudioDatabase('tia_m0_batch_trash_' + Date.now(), { attachHandlers: false });
        await batchDb.open();
        const bu = await T.createUniverse({ archiveCode: 'UNV-001', name: 'Batch U', description: '', genre: '', subgenre: '', corePremise: '', themes: [], atmosphere: '', identityNotes: '', status: 'active' }, { database: batchDb });
        const be1 = await T.createUniverseEntry({ ...baseEntry, universeId: bu.record.id, archiveCode: 'LOC-001', title: 'Batch L1', category: 'location' }, { database: batchDb });
        const be2 = await T.createUniverseEntry({ ...baseEntry, universeId: bu.record.id, archiveCode: 'LOC-002', title: 'Batch L2', category: 'location', parentEntryId: be1.record.id }, { database: batchDb });
        const bl = await T.createUniverseLink({ ...baseLink, universeId: bu.record.id, sourceId: be1.record.id, archiveCode: 'LNK-001', targetEntityType: 'universe_entry', targetId: be2.record.id, relationType: 'associated_with' }, { database: batchDb });
        await T.deleteUniverseLinkToTrash(bl.record.id, { database: batchDb });
        await T.deleteUniverseEntryToTrash(be2.record.id, { database: batchDb });
        await T.deleteUniverseEntryToTrash(be1.record.id, { database: batchDb });
        await T.deleteUniverseToTrash(bu.record.id, { database: batchDb });

        // Individual restore of child entry blocked while parent/universe in Trash
        const singleChildRes = await T.restoreUniverseRecordFromTrash('universe_entry', be2.record.id, { database: batchDb });
        check('Individual Trash restore blocked while universe & parent are in Trash', singleChildRes.restored === 0 && singleChildRes.blockedByRelationships.length === 1);

        // Combined batch restore succeeds atomically
        const batchRes = await T.restoreMultipleFromTrash([
          { entityType: 'universe', id: bu.record.id },
          { entityType: 'universe_entry', id: be1.record.id },
          { entityType: 'universe_entry', id: be2.record.id },
          { entityType: 'universe_link', id: bl.record.id },
        ], { database: batchDb });
        check('Batch Trash restore restores Universe + Entries + Link atomically', batchRes.restored === 4 && batchRes.blockedByRelationships.length === 0 && batchRes.conflicts.length === 0);

        // ============================================================
        // 11. Regression: single-tx readOverviewSnapshot & post-v1-import Idea save
        // ============================================================
        const origDefaultTx = T.db.transaction.bind(T.db);
        const overviewTxModes = [];
        T.db.transaction = (mode, tables, fn) => {
          overviewTxModes.push(mode);
          return origDefaultTx(mode, tables, fn);
        };
        let snapRes = null;
        try {
          if (!T.db.isOpen()) await T.db.open();
          snapRes = await T.readOverviewSnapshot();
        } finally {
          T.db.transaction = origDefaultTx;
        }
        check(
          'readOverviewSnapshot executes all 14 store reads in 1 readonly transaction',
          overviewTxModes.length === 1 && overviewTxModes[0] === 'r' && snapRes?.health.available === true
        );

        const postImpDb = new T.TiaStudioDatabase('tia_m0_post_imp_save_' + Date.now(), { attachHandlers: false });
        await postImpDb.open();
        const postImpV1Prev = await T.validateAndPreviewBackup(JSON.stringify(popV1Env), 'post-imp.json', postImpDb);
        await T.executeBackupImport(postImpV1Prev, 'merge_preserve', { confirmed: true, database: postImpDb });
        const savedAfterImp = await T.createIdea(
          { archiveCode: 'IDEA-099', title: 'Post-Import Spark', genre: 'Mystery', hook: 'H', premise: 'P', rating: 4, status: 'spark', notes: '' },
          { database: postImpDb },
        );
        const savedAfterImpAct = await postImpDb.activity.where('entityId').equals(savedAfterImp.record.id).toArray();
        check(
          'First Idea save immediately after v1 backup import succeeds with created activity',
          savedAfterImp.created === true &&
            savedAfterImp.record.revision === 1 &&
            savedAfterImpAct.length === 1 &&
            savedAfterImpAct[0].action === 'created'
        );
        await postImpDb.delete();

        await batchDb.delete();
        await freshV2.delete();
        await uDb.delete();

        return { totalChecks: results.length, passed: results.filter((r) => r.ok).length, results };
      })()
    `);

    console.log(JSON.stringify(report, null, 2));
    console.log(`\nALL ${report.passed} REAL-INDEXEDDB STAGE 4 M0 CHECKS PASSED!`);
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
