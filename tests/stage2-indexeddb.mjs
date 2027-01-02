import assert from 'node:assert/strict';
import base64Mod from 'node:buffer';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import net from 'node:net';
import crypto from 'node:crypto';
import { spawn } from 'node:child_process';
import { build } from 'esbuild';

const CHROME_PATH = ['/usr/bin/google-chrome', '/usr/bin/chromium', '/usr/bin/chromium-browser'].find((p) =>
  fs.existsSync(p),
);
if (!CHROME_PATH) {
  throw new Error('Headless Chrome/Chromium binary not found for real IndexedDB integration tests.');
}

class CDPClient {
  constructor(wsUrl) {
    const u = new URL(wsUrl);
    this.host = u.hostname;
    this.port = Number(u.port);
    this.path = u.pathname + u.search;
    this.msgId = 0;
    this.buf = Buffer.alloc(0);
    this.pending = new Map();
  }

  async connect() {
    return new Promise((resolve, reject) => {
      this.sock = net.createConnection({ host: this.host, port: this.port });
      this.sock.on('error', reject);
      this.sock.once('connect', () => {
        const key = crypto.randomBytes(16).toString('base64');
        this.sock.write(
          `GET ${this.path} HTTP/1.1\r\n` +
            `Host: ${this.host}:${this.port}\r\n` +
            `Upgrade: websocket\r\n` +
            `Connection: Upgrade\r\n` +
            `Sec-WebSocket-Key: ${key}\r\n` +
            `Sec-WebSocket-Version: 13\r\n\r\n`,
        );
      });
      const onHandshake = (chunk) => {
        this.buf = Buffer.concat([this.buf, chunk]);
        const idx = this.buf.indexOf('\r\n\r\n');
        if (idx === -1) return;
        this.sock.off('data', onHandshake);
        this.buf = this.buf.subarray(idx + 4);
        this.sock.on('data', (c) => this._onData(c));
        this._drain();
        resolve();
      };
      this.sock.on('data', onHandshake);
    });
  }

  _onData(chunk) {
    this.buf = Buffer.concat([this.buf, chunk]);
    this._drain();
  }

  _drain() {
    while (this.buf.length >= 2) {
      const b1 = this.buf[0];
      const b2 = this.buf[1];
      let len = b2 & 0x7f;
      let offset = 2;
      if (len === 126) {
        if (this.buf.length < 4) return;
        len = this.buf.readUInt16BE(2);
        offset = 4;
      } else if (len === 127) {
        if (this.buf.length < 10) return;
        len = Number(this.buf.readBigUInt64BE(2));
        offset = 10;
      }
      if (this.buf.length < offset + len) return;
      const payload = this.buf.subarray(offset, offset + len);
      this.buf = this.buf.subarray(offset + len);
      if ((b1 & 0x0f) === 1) {
        const msg = JSON.parse(payload.toString('utf8'));
        if (msg.id && this.pending.has(msg.id)) {
          const { resolve, reject } = this.pending.get(msg.id);
          this.pending.delete(msg.id);
          if (msg.error) reject(new Error(JSON.stringify(msg.error)));
          else resolve(msg.result);
        }
      }
    }
  }

  call(method, params = {}) {
    this.msgId += 1;
    const id = this.msgId;
    const data = Buffer.from(JSON.stringify({ id, method, params }), 'utf8');
    const mask = crypto.randomBytes(4);
    let header;
    if (data.length < 126) {
      header = Buffer.from([0x81, 0x80 | data.length]);
    } else if (data.length < 65536) {
      header = Buffer.alloc(4);
      header[0] = 0x81;
      header[1] = 0x80 | 126;
      header.writeUInt16BE(data.length, 2);
    } else {
      header = Buffer.alloc(10);
      header[0] = 0x81;
      header[1] = 0x80 | 127;
      header.writeBigUInt64BE(BigInt(data.length), 2);
    }
    const masked = Buffer.alloc(data.length);
    for (let i = 0; i < data.length; i += 1) masked[i] = data[i] ^ mask[i % 4];
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      this.sock.write(Buffer.concat([header, mask, masked]));
    });
  }

  async eval(expression) {
    const res = await this.call('Runtime.evaluate', {
      expression,
      returnByValue: true,
      awaitPromise: true,
    });
    if (res.exceptionDetails) {
      throw new Error(`Browser exception: ${JSON.stringify(res.exceptionDetails)}`);
    }
    return res.result?.value;
  }

  close() {
    try {
      this.sock?.destroy();
    } catch {
      // ignore
    }
  }
}

void base64Mod;

async function main() {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tia-s2-idb-'));
  const chromeDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tia-s2-chrome-'));
  const bundlePath = path.join(tmpDir, 'harness.js');

  // Bundle real Stage 2 storage modules for browser execution
  const harnessEntry = path.join(tmpDir, 'entry.ts');
  const srcRoot = path.resolve('src');
  fs.writeFileSync(
    harnessEntry,
    `
    import { db, TiaStudioDatabase } from '${srcRoot}/storage/database';
    import { ALL_STORE_NAMES, getStorePrimaryKey } from '${srcRoot}/storage/entityRegistry';
    import {
      exportBackupEnvelope,
      recordBackupDownloadInitiated,
      triggerJsonDownload,
      validateAndPreviewBackup,
      executeBackupImport,
    } from '${srcRoot}/storage/backupService';
    import {
      saveRecord,
      listRevisions,
      restoreRevision,
      softDeleteRecord,
      listTrashedRecords,
      restoreFromTrash,
      restoreMultipleFromTrash,
      permanentlyDeleteRecord,
      emptyTrash,
    } from '${srcRoot}/storage/mutations';
    import { canonicalizeJson, createBackupEnvelope } from '${srcRoot}/storage/backupFormat';
    import { StorageBusyError, withStorageLock } from '${srcRoot}/storage/operationLock';

    (window as any).__TIA__ = {
      db,
      TiaStudioDatabase,
      ALL_STORE_NAMES,
      getStorePrimaryKey,
      canonicalizeJson,
      exportBackupEnvelope,
      recordBackupDownloadInitiated,
      triggerJsonDownload,
      validateAndPreviewBackup,
      executeBackupImport,
      saveRecord,
      listRevisions,
      restoreRevision,
      softDeleteRecord,
      listTrashedRecords,
      restoreFromTrash,
      restoreMultipleFromTrash,
      permanentlyDeleteRecord,
      emptyTrash,
      createBackupEnvelope,
      StorageBusyError,
      withStorageLock,
    };
    `,
  );

  await build({
    entryPoints: [harnessEntry],
    bundle: true,
    platform: 'browser',
    format: 'iife',
    alias: { '@': srcRoot },
    outfile: bundlePath,
    logLevel: 'silent',
  });

  // Serve harness over localhost so Web Crypto (crypto.subtle SHA-256) and IndexedDB run in a secure context
  const server = http.createServer((req, res) => {
    if (req.url === '/harness.js') {
      res.writeHead(200, { 'Content-Type': 'application/javascript; charset=utf-8' });
      res.end(fs.readFileSync(bundlePath));
      return;
    }
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
    res.end('<!doctype html><title>TIA Stage 2 IDB Tests</title><script src="/harness.js"></script>');
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const { port: httpPort } = server.address();

  const cdpPort = 9253;
  const proc = spawn(
    CHROME_PATH,
    [
      '--headless=new',
      '--no-sandbox',
      '--disable-gpu',
      '--disable-dev-shm-usage',
      `--remote-debugging-port=${cdpPort}`,
      `--user-data-dir=${chromeDir}`,
      'about:blank',
    ],
    { stdio: 'ignore' },
  );

  let cdp;
  try {
    let targets = [];
    for (let i = 0; i < 40; i += 1) {
      try {
        const resp = await fetch(`http://127.0.0.1:${cdpPort}/json/list`);
        targets = await resp.json();
        if (targets.some((t) => t.type === 'page')) break;
      } catch {
        await new Promise((r) => setTimeout(r, 200));
      }
    }
    const page = targets.find((t) => t.type === 'page');
    cdp = new CDPClient(page.webSocketDebuggerUrl);
    await cdp.connect();
    await cdp.call('Page.enable');
    await cdp.call('Runtime.enable');
    await cdp.call('Page.navigate', { url: `http://127.0.0.1:${httpPort}/` });

    for (let i = 0; i < 40; i += 1) {
      const ready = await cdp.eval('Boolean(window.__TIA__)');
      if (ready) break;
      await new Promise((r) => setTimeout(r, 150));
    }

    const report = await cdp.eval(`
      (async () => {
        const T = window.__TIA__;
        const results = [];
        const check = (name, ok, detail = '') => {
          results.push({ name, ok: Boolean(ok), detail });
          if (!ok) throw new Error('FAIL: ' + name + ' ' + detail);
        };

        const now = '2026-12-31T10:00:00.000Z';

        const snapshotAllStores = async () => {
          const snap = {};
          for (const storeName of T.ALL_STORE_NAMES) {
            const rows = await T.db.table(storeName).toArray();
            rows.sort((a, b) => {
              const ka = T.getStorePrimaryKey(storeName, a);
              const kb = T.getStorePrimaryKey(storeName, b);
              return ka < kb ? -1 : ka > kb ? 1 : 0;
            });
            snap[storeName] = rows;
          }
          return snap;
        };

        const makeRollbackPrep = async (fileName = 'TIA-Studio-PreReplace-Rollback-2026-12-31.json') => {
          const rb = await T.exportBackupEnvelope(T.db, { exportedAt: '2026-12-31T15:30:00.000Z' });
          return {
            fileName,
            byteLength: rb.byteLength,
            exportedAt: rb.envelope.exportedAt,
            digest: rb.envelope.integrity.digest,
            databaseSnapshotDigest: rb.databaseSnapshotDigest,
            totalRecords: rb.envelope.totalRecords,
            downloadInitiatedAt: '2026-12-31T15:30:05.000Z',
          };
        };

        // Reset clean DB
        await T.db.delete();
        await T.db.open();

        // 1. Read-only empty export + download handoff separation + interrupted download handling
        const emptyExp = await T.exportBackupEnvelope(T.db, { exportedAt: now });
        const metaAfterReadOnlyExport = await T.db.studioMeta.get('primary');
        check('exportBackupEnvelope is strictly read-only (does NOT write lastBackupAt)',
          emptyExp.envelope.totalRecords === 0 &&
          emptyExp.envelope.integrity.algorithm === 'SHA-256' &&
          Object.keys(emptyExp.envelope.stores).length === 14 &&
          /^[a-f0-9]{64}$/.test(emptyExp.databaseSnapshotDigest) &&
          metaAfterReadOnlyExport === undefined
        );

        // Simulate interrupted/failing browser download handoff
        const origCreateObjectURL = URL.createObjectURL;
        let downloadFailedAsExpected = false;
        try {
          URL.createObjectURL = () => { throw new Error('Simulated download handoff interruption'); };
          T.triggerJsonDownload(emptyExp.json, emptyExp.fileName);
        } catch (err) {
          downloadFailedAsExpected = String(err?.message || '').includes('interruption');
        } finally {
          URL.createObjectURL = origCreateObjectURL;
        }
        check('Interrupted download handoff throws cleanly and leaves studioMeta unset',
          downloadFailedAsExpected && (await T.db.studioMeta.get('primary')) === undefined
        );

        // Record download initiation only after successful handoff
        await T.recordBackupDownloadInitiated({ initiatedAt: now, totalRecords: 0 }, T.db);
        const metaAfterRecord = await T.db.studioMeta.get('primary');
        check('recordBackupDownloadInitiated updates studioMeta accurately',
          metaAfterRecord?.lastBackupAt === now && metaAfterRecord?.lastBackupRecordCount === 0
        );

        const emptyPreview = await T.validateAndPreviewBackup(emptyExp.json, emptyExp.fileName, T.db);
        check('Empty DB export validates cleanly', emptyPreview.canImport && emptyPreview.integrityValid);

        // 2. Save record, no-op duplicate snapshot suppression, meaningful edit snapshot, invalid save rejected
        const idea1 = {
          id: 'idea-1', archiveCode: 'IDEA-001', title: 'The Clockmaker Vault',
          genre: 'Mystery', hook: 'Time runs backward inside Vault 9.', premise: '',
          rating: 4, status: 'spark', notes: '',
          createdAt: now, updatedAt: now, deletedAt: null, revision: 1,
        };
        const rCreate = await T.saveRecord('idea', idea1);
        check('Initial save creates rev 1 with no prior snapshot', rCreate.created && !rCreate.snapshotCreated && rCreate.record.revision === 1);

        const rNoop = await T.saveRecord('idea', { ...rCreate.record, updatedAt: '2026-12-31T11:00:00.000Z' });
        check('Unchanged save creates NO duplicate revision snapshot', !rNoop.snapshotCreated && rNoop.record.revision === 1);

        const rEdit = await T.saveRecord('idea', { ...rCreate.record, title: 'Vault Nine: Backward Clock' });
        check('Changed save increments rev 2 and creates snapshot', rEdit.snapshotCreated && rEdit.record.revision === 2 && Boolean(rEdit.revisionId));

        let invalidSaveThrew = false;
        try {
          await T.saveRecord('idea', { ...rEdit.record, title: '' });
        } catch { invalidSaveThrew = true; }
        const revsAfterInvalid = await T.listRevisions({ entityType: 'idea', entityId: 'idea-1' });
        check('Failed save throws and creates NO misleading revision', invalidSaveThrew && revsAfterInvalid.length === 1);

        // 3. Revision restoration preserves current version & rejects corrupt snapshots
        const rev1Snap = revsAfterInvalid[0];
        const restoreRes = await T.restoreRevision(rev1Snap.id, { confirmed: true });
        check('Restore increments rev 3 and creates pre-restore snapshot',
          restoreRes.record.title === 'The Clockmaker Vault' &&
          restoreRes.record.revision === 3 &&
          Boolean(restoreRes.preRestoreRevisionId)
        );
        const revsAfterRestore = await T.listRevisions({ entityType: 'idea', entityId: 'idea-1' });
        check('Revision history contains original + pre-restore snapshot', revsAfterRestore.length === 2);

        await T.db.revisions.put({
          id: 'rev-corrupt', entityType: 'idea', entityId: 'idea-1', revision: 99,
          snapshotJson: '{"id":"idea-1","title":""}', reason: 'corrupt', createdAt: now,
        });
        let corruptBlocked = false;
        try { await T.restoreRevision('rev-corrupt', { confirmed: true }); } catch { corruptBlocked = true; }
        check('Corrupt/incompatible revision refused safely', corruptBlocked);
        await T.db.revisions.delete('rev-corrupt');

        // 4. Populate full interconnected entities across stores
        await T.saveRecord('character', {
          id: 'char-1', archiveCode: 'CHR-001', name: 'Elena', role: 'Archivist',
          description: '', visualRules: '', driveReferenceUrl: 'https://drive.google.com/file/d/ref1/view',
          driveReferenceFileId: 'ref1', relationships: [], approvalStatus: 'approved',
          createdAt: now, updatedAt: now, deletedAt: null, revision: 1,
        });
        const ep1 = await T.saveRecord('episode', {
          id: 'ep-1', archiveCode: 'EP-001', title: 'Episode One', stage: 'Review',
          ideaId: 'idea-1', scriptId: null, approvalStatus: 'pending_review',
          targetPublishDate: null, narrationStatus: 'not_started', editingStatus: 'not_started',
          scenes: [{ id: 'sc-1', order: 1, title: 'Opening', summary: '', shots: [], imagePrompt: '', assetIds: [] }],
          qcChecklist: [], notes: '',
          createdAt: now, updatedAt: now, deletedAt: null, revision: 1,
        });
        await T.saveRecord('script', {
          id: 'scr-1', archiveCode: 'SCR-001', title: 'Script One', episodeId: 'ep-1',
          body: 'Line 1', narration: 'Voice 1', editorialFeedback: '', approvalStatus: 'draft',
          estimatedDurationSec: 90, createdAt: now, updatedAt: now, deletedAt: null, revision: 1,
        });
        await T.saveRecord('asset', {
          id: 'ast-1', archiveCode: 'AST-001', title: 'Cover Art', assetType: 'image',
          driveUrl: 'https://drive.google.com/file/d/cov1/view', driveFileId: 'cov1',
          folderPath: '/THE_IMPOSSIBLE_ARCHIVE/02_EPISODES/EP-001/', mimeType: 'image/png',
          linkedEpisodeIds: ['ep-1'], linkedCharacterIds: ['char-1'], notes: '',
          createdAt: now, updatedAt: now, deletedAt: null, revision: 1,
        });

        // 5. Complete export -> validate -> restore into FRESH database (verify ALL 12 stores!)
        const fullExp = await T.exportBackupEnvelope(T.db, { exportedAt: '2026-12-31T14:00:00.000Z' });
        const origCounts = fullExp.envelope.storeCounts;

        await T.db.delete();
        await T.db.open();
        const freshPreview = await T.validateAndPreviewBackup(fullExp.json, fullExp.fileName, T.db);
        check('Full backup validates on fresh DB with 0 errors and 0 broken refs',
          freshPreview.canImport &&
          freshPreview.integrityValid &&
          freshPreview.relationshipIssues.length === 0 &&
          freshPreview.duplicateArchiveCodes.length === 0 &&
          freshPreview.conflictRecordsCount === 0
        );
        const freshImport = await T.executeBackupImport(freshPreview, 'merge_preserve', { confirmed: true });
        check('Fresh DB import succeeds with exact records restored', freshImport.finalStatus === 'success' && freshImport.added > 0);

        for (const name of T.ALL_STORE_NAMES) {
          const actualCount = await T.db.table(name).count();
          if (name === 'studioMeta') {
            const restoredMeta = await T.db.studioMeta.get('primary');
            check('Restored count matches for studioMeta', actualCount === 1 && restoredMeta?.lastBackupAt === now);
          } else if (name === 'activity') {
            const acts = await T.db.activity.toArray();
            const hasImportLog = acts.some((a) => a.archiveCode === 'SYS-IMPORT');
            check('Restored count matches for activity (+1 SYS-IMPORT log)',
              actualCount === origCounts.activity + 1 && hasImportLog,
              'got ' + actualCount + ' vs ' + (origCounts.activity + 1)
            );
          } else {
            check('Restored count matches for ' + name, actualCount === origCounts[name], 'got ' + actualCount + ' vs ' + origCounts[name]);
          }
        }
        const restoredEp = await T.db.episodes.get('ep-1');
        check('Restored relationship intact (ep-1.ideaId === idea-1)', restoredEp?.ideaId === 'idea-1');

        // 6. Invalid backup & security checks
        const badJson = await T.validateAndPreviewBackup('{not-json', 'bad.json', T.db);
        check('Corrupted JSON blocked', !badJson.canImport && badJson.fatalErrors.length > 0);

        const oversized = await T.validateAndPreviewBackup(fullExp.json, 'big.json', T.db, { maxFileBytes: 10 });
        check('Oversized backup blocked', !oversized.canImport);

        const missingStoreObj = JSON.parse(fullExp.json);
        delete missingStoreObj.stores.prompts;
        const missingStorePrev = await T.validateAndPreviewBackup(JSON.stringify(missingStoreObj), 'missing.json', T.db);
        check('Missing store blocked', !missingStorePrev.canImport);

        const futureObj = JSON.parse(fullExp.json);
        futureObj.schemaVersion = 99;
        const futurePrev = await T.validateAndPreviewBackup(JSON.stringify(futureObj), 'future.json', T.db);
        check('Unsupported future schema version blocked', !futurePrev.canImport);

        const tamperedObj = JSON.parse(fullExp.json);
        tamperedObj.stores.ideas[0].title = 'TAMPERED';
        const tamperedPrev = await T.validateAndPreviewBackup(JSON.stringify(tamperedObj), 'tampered.json', T.db);
        check('Tampered SHA-256 backup blocked', !tamperedPrev.canImport && !tamperedPrev.integrityValid);

        const badUrlObj = JSON.parse(fullExp.json);
        badUrlObj.stores.assets[0].driveUrl = 'javascript:alert(1)';
        const badUrlPrev = await T.validateAndPreviewBackup(JSON.stringify(badUrlObj), 'xss.json', T.db);
        check('Unsafe javascript: URL blocked', !badUrlPrev.canImport && badUrlPrev.invalidRecords.length > 0);

        const protoPrev = await T.validateAndPreviewBackup('{"__proto__":{"polluted":true}}', 'proto.json', T.db);
        check('Prototype pollution key blocked', !protoPrev.canImport);

        // 7. Relationship integrity & duplicate archiveCode blocking on import
        // 7a. Active record referencing missing ID -> BLOCKED across ALL 3 modes
        const missingRefStores = structuredClone(fullExp.envelope.stores);
        missingRefStores.episodes[0].ideaId = 'idea-does-not-exist';
        const missingRefEnv = await T.createBackupEnvelope(missingRefStores, { exportedAt: '2026-12-31T14:10:00.000Z' });
        const missingRefPrev = await T.validateAndPreviewBackup(JSON.stringify(missingRefEnv), 'missing-ref.json', T.db);
        check('Import BLOCKED when active record references missing ID',
          !missingRefPrev.canImport &&
          missingRefPrev.blockedByMode.merge_preserve.length > 0 &&
          missingRefPrev.blockedByMode.merge_overwrite.length > 0 &&
          missingRefPrev.blockedByMode.replace_all.length > 0
        );

        // 7b. Active record referencing trashed ID -> BLOCKED across ALL 3 modes
        const trashedRefStores = structuredClone(fullExp.envelope.stores);
        trashedRefStores.ideas[0].deletedAt = '2026-12-31T14:15:00.000Z';
        const trashedRefEnv = await T.createBackupEnvelope(trashedRefStores, { exportedAt: '2026-12-31T14:15:00.000Z' });
        const trashedRefPrev = await T.validateAndPreviewBackup(JSON.stringify(trashedRefEnv), 'trashed-ref.json', T.db);
        check('Import BLOCKED when active record references trashed ID',
          !trashedRefPrev.canImport &&
          trashedRefPrev.blockedByMode.merge_preserve.length > 0 &&
          trashedRefPrev.blockedByMode.merge_overwrite.length > 0 &&
          trashedRefPrev.blockedByMode.replace_all.length > 0
        );

        // 7c. Duplicate active archiveCode inside backup -> BLOCKED
        const dupCodeStores = structuredClone(fullExp.envelope.stores);
        dupCodeStores.ideas.push({
          ...dupCodeStores.ideas[0],
          id: 'idea-dup-code',
          title: 'Second Idea Same Code',
          deletedAt: null,
        });
        const dupCodeEnv = await T.createBackupEnvelope(dupCodeStores, { exportedAt: '2026-12-31T14:20:00.000Z' });
        const dupCodePrev = await T.validateAndPreviewBackup(JSON.stringify(dupCodeEnv), 'dup-code.json', T.db);
        check('Duplicate active archiveCode inside backup BLOCKED',
          !dupCodePrev.canImport && dupCodePrev.duplicateArchiveCodes.length === 1
        );

        // 7d. Cross-DB duplicate archiveCode (different ID, same active code) blocks merge modes
        await T.saveRecord('idea', {
          id: 'idea-local-code', archiveCode: 'IDEA-CROSS', title: 'Local Cross',
          genre: '', hook: '', premise: '', rating: null, status: 'spark', notes: '',
          createdAt: now, updatedAt: now, deletedAt: null, revision: 1,
        });
        const crossOnlyStores = structuredClone(fullExp.envelope.stores);
        crossOnlyStores.ideas.push({
          id: 'idea-incoming-cross', archiveCode: 'IDEA-CROSS', title: 'Incoming Cross',
          genre: '', hook: '', premise: '', rating: null, status: 'spark', notes: '',
          createdAt: now, updatedAt: now, deletedAt: null, revision: 1,
        });
        const crossOnlyEnv = await T.createBackupEnvelope(crossOnlyStores, { exportedAt: '2026-12-31T14:22:00.000Z' });
        const crossPrev = await T.validateAndPreviewBackup(JSON.stringify(crossOnlyEnv), 'cross-dup.json', T.db);
        check('Cross-DB duplicate archiveCode blocks merge_preserve & merge_overwrite while keeping replace_all eligible',
          crossPrev.canImport &&
          crossPrev.blockedByMode.merge_preserve.length > 0 &&
          crossPrev.blockedByMode.merge_overwrite.length > 0 &&
          crossPrev.blockedByMode.replace_all.length === 0
        );
        await T.db.ideas.delete('idea-local-code');

        // 7e. Trashed orphan inside backup stays allowed as informational warning (not active broken link)
        const orphanTrashStores = structuredClone(fullExp.envelope.stores);
        orphanTrashStores.publishingRecords.push({
          id: 'pub-orphan-trashed', archiveCode: 'PUB-999', episodeId: 'ep-permanently-deleted',
          platform: 'youtube', title: 'Old Draft', description: '', uploadStatus: 'draft',
          publishDate: null, publishedUrl: '',
          createdAt: now, updatedAt: now, deletedAt: '2026-12-31T14:00:00.000Z', revision: 1,
        });
        const orphanTrashEnv = await T.createBackupEnvelope(orphanTrashStores, { exportedAt: '2026-12-31T14:25:00.000Z' });
        const orphanTrashPrev = await T.validateAndPreviewBackup(JSON.stringify(orphanTrashEnv), 'orphan-trash.json', T.db);
        check('Trashed orphan inside backup produces warning without falsely bricking backup restore',
          orphanTrashPrev.canImport &&
          orphanTrashPrev.relationshipIssues.some((i) => i.sourceDeleted && i.kind === 'missing')
        );

        // 8. Stale preview detection (DB modified between preview & confirmation)
        const stalePreview = await T.validateAndPreviewBackup(fullExp.json, fullExp.fileName, T.db);
        await T.saveRecord('idea', { ...(await T.db.ideas.get('idea-1')), title: 'Local Edited Title' });
        let staleBlocked = false;
        try {
          await T.executeBackupImport(stalePreview, 'merge_preserve', { confirmed: true });
        } catch (err) {
          staleBlocked = String(err?.message || '').includes('changed after this backup was previewed');
        }
        check('Stale preview rejected cleanly when DB changed before confirmation', staleBlocked);

        // 9. Conflicts, merge_preserve, merge_overwrite, and hardened replace_all rollback enforcement
        const revCountBeforeMerge = await T.db.revisions.count();
        const conflictPreview = await T.validateAndPreviewBackup(fullExp.json, fullExp.fileName, T.db);
        check('Conflict detected against local edit', conflictPreview.conflictRecordsCount >= 1);

        await T.executeBackupImport(conflictPreview, 'merge_preserve', { confirmed: true });
        check('merge_preserve does NOT overwrite local edit', (await T.db.ideas.get('idea-1')).title === 'Local Edited Title');

        // Re-preview (since merge_preserve appended SYS-IMPORT activity event!)
        const overwritePreview = await T.validateAndPreviewBackup(fullExp.json, fullExp.fileName, T.db);
        const owRes = await T.executeBackupImport(overwritePreview, 'merge_overwrite', { confirmed: true });
        check('merge_overwrite updates record and saves pre-import snapshot',
          (await T.db.ideas.get('idea-1')).title === 'The Clockmaker Vault' &&
          owRes.preUpdateSnapshotsCreated >= 1 &&
          (await T.db.revisions.count()) >= revCountBeforeMerge + 1
        );

        // Re-preview for replace_all safeguard tests
        const replacePreview = await T.validateAndPreviewBackup(fullExp.json, fullExp.fileName, T.db);
        const revCountBeforeReplace = await T.db.revisions.count();
        const validRb = await makeRollbackPrep();

        let rbNoDestructive = false;
        try {
          await T.executeBackupImport(replacePreview, 'replace_all', {
            confirmed: true,
            destructiveConfirmed: false,
            rollbackPrepared: validRb,
            rollbackSavedAcknowledged: true,
          });
        } catch { rbNoDestructive = true; }
        check('replace_all blocked without destructiveConfirmed', rbNoDestructive);

        let rbNoPrep = false;
        try {
          await T.executeBackupImport(replacePreview, 'replace_all', {
            confirmed: true,
            destructiveConfirmed: true,
            rollbackPrepared: null,
            rollbackSavedAcknowledged: true,
          });
        } catch { rbNoPrep = true; }
        check('replace_all blocked without rollbackPrepared', rbNoPrep);

        let rbNoAck = false;
        try {
          await T.executeBackupImport(replacePreview, 'replace_all', {
            confirmed: true,
            destructiveConfirmed: true,
            rollbackPrepared: validRb,
            rollbackSavedAcknowledged: false,
          });
        } catch { rbNoAck = true; }
        check('replace_all blocked without rollbackSavedAcknowledged', rbNoAck);

        let rbBadDigest = false;
        try {
          await T.executeBackupImport(replacePreview, 'replace_all', {
            confirmed: true,
            destructiveConfirmed: true,
            rollbackPrepared: { ...validRb, digest: 'not-a-sha256' },
            rollbackSavedAcknowledged: true,
          });
        } catch { rbBadDigest = true; }
        check('replace_all blocked with malformed rollback SHA-256 digest', rbBadDigest);

        let rbStaleDigest = false;
        try {
          await T.executeBackupImport(replacePreview, 'replace_all', {
            confirmed: true,
            destructiveConfirmed: true,
            rollbackPrepared: { ...validRb, databaseSnapshotDigest: '0'.repeat(64) },
            rollbackSavedAcknowledged: true,
          });
        } catch { rbStaleDigest = true; }
        check('replace_all blocked when rollback DB snapshot digest does not match live DB', rbStaleDigest);

        const repRes = await T.executeBackupImport(replacePreview, 'replace_all', {
          confirmed: true,
          destructiveConfirmed: true,
          rollbackPrepared: validRb,
          rollbackSavedAcknowledged: true,
        });
        check('replace_all succeeds with all safeguards and preserves existing local revisions',
          repRes.revisionsPreserved === revCountBeforeReplace &&
          (await T.db.revisions.count()) >= revCountBeforeReplace
        );

        // 10. FULL 12-STORE TRANSACTION ROLLBACK TESTS (merge_overwrite + replace_all)
        const beforeOverwriteAll = await snapshotAllStores();
        const modStores = structuredClone(fullExp.envelope.stores);
        modStores.ideas[0].title = 'SHOULD ROLLBACK OVERWRITE';
        modStores.episodes.push({
          ...ep1.record, id: 'ep-rollback-should-not-exist', archiveCode: 'EP-999', title: 'Rollback Ep',
        });
        const modEnv = await T.createBackupEnvelope(modStores, { exportedAt: '2026-12-31T15:00:00.000Z' });
        const modPrev = await T.validateAndPreviewBackup(JSON.stringify(modEnv), 'rb.json', T.db);
        let owRollbackThrew = false;
        try {
          await T.executeBackupImport(modPrev, 'merge_overwrite', {
            confirmed: true,
            _injectErrorAfterWrites: 2,
          });
        } catch { owRollbackThrew = true; }
        const afterOverwriteAll = await snapshotAllStores();
        check('merge_overwrite simulated failure threw error', owRollbackThrew);
        for (const storeName of T.ALL_STORE_NAMES) {
          check('12-store rollback (merge_overwrite) intact for ' + storeName,
            T.canonicalizeJson(beforeOverwriteAll[storeName]) === T.canonicalizeJson(afterOverwriteAll[storeName])
          );
        }

        const beforeReplaceAll = await snapshotAllStores();
        const rbForFail = await makeRollbackPrep('TIA-Studio-PreReplace-FailTest.json');
        let repRollbackThrew = false;
        try {
          await T.executeBackupImport(modPrev, 'replace_all', {
            confirmed: true,
            destructiveConfirmed: true,
            rollbackPrepared: rbForFail,
            rollbackSavedAcknowledged: true,
            _injectErrorAfterWrites: 2,
          });
        } catch { repRollbackThrew = true; }
        const afterReplaceAll = await snapshotAllStores();
        check('replace_all simulated failure threw error', repRollbackThrew);
        for (const storeName of T.ALL_STORE_NAMES) {
          check('12-store rollback (replace_all) intact for ' + storeName,
            T.canonicalizeJson(beforeReplaceAll[storeName]) === T.canonicalizeJson(afterReplaceAll[storeName])
          );
        }

        // 11. Safe deletion blocking & Trash relationship recovery
        // 11a. softDeleteRecord BLOCKED when active dependent records reference target (all 12 stores unchanged)
        const beforeSoftDelBlocked = await snapshotAllStores();
        let softDelBlockedErr = null;
        try {
          await T.softDeleteRecord('idea', 'idea-1');
        } catch (err) { softDelBlockedErr = err; }
        const afterSoftDelBlocked = await snapshotAllStores();
        check('softDeleteRecord BLOCKED when active episode references idea-1',
          softDelBlockedErr?.name === 'DependentRecordsError' &&
          Array.isArray(softDelBlockedErr?.dependents) &&
          softDelBlockedErr.dependents.some((d) => d.sourceId === 'ep-1' && d.field === 'ideaId') &&
          T.canonicalizeJson(beforeSoftDelBlocked) === T.canonicalizeJson(afterSoftDelBlocked)
        );

        // 11b. softDeleteRecord rollback check on leaf record (all 12 stores unchanged)
        const beforeSoftDelRb = await snapshotAllStores();
        let softDelRbThrew = false;
        try {
          await T.softDeleteRecord('asset', 'ast-1', { _injectErrorBeforeCommit: true });
        } catch { softDelRbThrew = true; }
        const afterSoftDelRb = await snapshotAllStores();
        check('softDeleteRecord simulated failure threw error', softDelRbThrew);
        for (const storeName of T.ALL_STORE_NAMES) {
          check('12-store rollback (softDeleteRecord) intact for ' + storeName,
            T.canonicalizeJson(beforeSoftDelRb[storeName]) === T.canonicalizeJson(afterSoftDelRb[storeName])
          );
        }

        // 11c. Valid leaf-to-root soft deletion: ast-1 -> scr-1 -> ep-1 -> idea-1
        await T.softDeleteRecord('asset', 'ast-1');
        await T.softDeleteRecord('script', 'scr-1');
        await T.softDeleteRecord('episode', 'ep-1');
        await T.softDeleteRecord('idea', 'idea-1');

        const trashedChain = await T.listTrashedRecords();
        const trashIdea = trashedChain.find((i) => i.id === 'idea-1');
        const trashEp = trashedChain.find((i) => i.id === 'ep-1');
        const trashScr = trashedChain.find((i) => i.id === 'scr-1');
        check('listTrashedRecords marks idea-1 individually restorable and ep-1/scr-1 blocked',
          trashIdea?.canRestoreIndividually === true &&
          trashEp?.canRestoreIndividually === false &&
          trashScr?.canRestoreIndividually === false
        );

        const singleEpBlocked = await T.restoreFromTrash('episode', 'ep-1');
        check('Single restore of ep-1 BLOCKED while idea-1 is still trashed',
          singleEpBlocked.restored === 0 &&
          singleEpBlocked.blockedByRelationships.length === 1 &&
          (await T.db.episodes.get('ep-1')).deletedAt !== null
        );

        // Bulk restore full chain [idea-1, ep-1, scr-1, ast-1] together -> succeeds atomically!
        const chainRestoreRes = await T.restoreMultipleFromTrash([
          { entityType: 'idea', id: 'idea-1' },
          { entityType: 'episode', id: 'ep-1' },
          { entityType: 'script', id: 'scr-1' },
          { entityType: 'asset', id: 'ast-1' },
        ]);
        check('Bulk restore of linked chain [idea-1, ep-1, scr-1, ast-1] succeeds atomically',
          chainRestoreRes.restored === 4 &&
          chainRestoreRes.blockedByRelationships.length === 0 &&
          (await T.db.ideas.get('idea-1')).deletedAt === null &&
          (await T.db.episodes.get('ep-1')).deletedAt === null &&
          (await T.db.scripts.get('scr-1')).deletedAt === null &&
          (await T.db.assets.get('ast-1')).deletedAt === null
        );

        // 11d. Mutual character references created safely: char-a -> char-b -> update char-a
        await T.saveRecord('character', {
          id: 'char-a', archiveCode: 'CHR-A', name: 'Marcus', role: 'Lead',
          description: '', visualRules: '', driveReferenceUrl: '', driveReferenceFileId: null,
          relationships: [],
          approvalStatus: 'draft', createdAt: now, updatedAt: now, deletedAt: null, revision: 1,
        });
        await T.saveRecord('character', {
          id: 'char-b', archiveCode: 'CHR-B', name: 'Nadia', role: 'Analyst',
          description: '', visualRules: '', driveReferenceUrl: '', driveReferenceFileId: null,
          relationships: [{ targetCharacterId: 'char-a', relation: 'Partner', notes: '' }],
          approvalStatus: 'draft', createdAt: now, updatedAt: now, deletedAt: null, revision: 1,
        });
        await T.saveRecord('character', {
          ...(await T.db.characters.get('char-a')),
          relationships: [{ targetCharacterId: 'char-b', relation: 'Partner', notes: '' }],
        });

        // Soft-deleting char-a alone while active char-b references it MUST be blocked
        let soloDelCharBlocked = null;
        try { await T.softDeleteRecord('character', 'char-a'); } catch (err) { soloDelCharBlocked = err; }
        check('softDeleteRecord BLOCKED on char-a while active char-b references it',
          soloDelCharBlocked?.name === 'DependentRecordsError'
        );

        // Place both into Trash directly (simulating mutual archive) and verify restore safeguards
        await T.db.characters.put({ ...(await T.db.characters.get('char-a')), deletedAt: now });
        await T.db.characters.put({ ...(await T.db.characters.get('char-b')), deletedAt: now });

        const soloCharABlocked = await T.restoreFromTrash('character', 'char-a');
        check('Single restore of mutually referencing char-a alone is BLOCKED',
          soloCharABlocked.restored === 0 &&
          soloCharABlocked.blockedByRelationships.length === 1 &&
          (await T.db.characters.get('char-a')).deletedAt !== null
        );

        const mutualRestoreRes = await T.restoreMultipleFromTrash([
          { entityType: 'character', id: 'char-a' },
          { entityType: 'character', id: 'char-b' },
        ]);
        check('Bulk restore of mutually referencing [char-a, char-b] succeeds atomically',
          mutualRestoreRes.restored === 2 &&
          mutualRestoreRes.blockedByRelationships.length === 0 &&
          (await T.db.characters.get('char-a')).deletedAt === null &&
          (await T.db.characters.get('char-b')).deletedAt === null
        );

        // 11e. Fixed-point pruning: missing parent blocks child AND grandchild while independent record restores
        await T.db.ideas.put({
          id: 'idea-ok', archiveCode: 'IDEA-OK', title: 'Independent',
          genre: '', hook: '', premise: '', rating: null, status: 'spark', notes: '',
          createdAt: now, updatedAt: now, deletedAt: now, revision: 1,
        });
        await T.db.episodes.put({
          id: 'ep-orphan', archiveCode: 'EP-ORPH', title: 'Orphan Ep', stage: 'Idea',
          ideaId: 'idea-permanently-gone', scriptId: null, approvalStatus: 'draft',
          targetPublishDate: null, narrationStatus: 'not_started', editingStatus: 'not_started',
          scenes: [], qcChecklist: [], notes: '',
          createdAt: now, updatedAt: now, deletedAt: now, revision: 1,
        });
        await T.db.scripts.put({
          id: 'scr-child', archiveCode: 'SCR-ORPH', title: 'Child Script', episodeId: 'ep-orphan',
          body: '', narration: '', editorialFeedback: '', approvalStatus: 'draft',
          estimatedDurationSec: 60, createdAt: now, updatedAt: now, deletedAt: now, revision: 1,
        });
        const pruneRes = await T.restoreMultipleFromTrash([
          { entityType: 'idea', id: 'idea-ok' },
          { entityType: 'episode', id: 'ep-orphan' },
          { entityType: 'script', id: 'scr-child' },
        ]);
        check('Fixed-point pruning restores independent idea-ok and blocks both ep-orphan and scr-child',
          pruneRes.restored === 1 &&
          pruneRes.blockedByRelationships.length === 2 &&
          (await T.db.ideas.get('idea-ok')).deletedAt === null &&
          (await T.db.episodes.get('ep-orphan')).deletedAt !== null &&
          (await T.db.scripts.get('scr-child')).deletedAt !== null
        );

        // 11f. saveRecord integrity checks (duplicate active archiveCode, missing ref, trashed ref, rollback)
        const beforeSaveChecks = await snapshotAllStores();
        let saveDupCodeBlocked = false;
        try {
          await T.saveRecord('idea', {
            id: 'idea-dup-save', archiveCode: 'IDEA-001', title: 'Dup Code',
            genre: '', hook: '', premise: '', rating: null, status: 'spark', notes: '',
            createdAt: now, updatedAt: now, deletedAt: null, revision: 1,
          });
        } catch (err) { saveDupCodeBlocked = String(err?.message || '').includes('Duplicate active archive code'); }
        check('saveRecord BLOCKED duplicate active archiveCode', saveDupCodeBlocked);

        let saveMissingRefBlocked = false;
        try {
          await T.saveRecord('script', {
            id: 'scr-bad-ref', archiveCode: 'SCR-BAD', title: 'Bad Ref Script', episodeId: 'ep-missing-xyz',
            body: '', narration: '', editorialFeedback: '', approvalStatus: 'draft',
            estimatedDurationSec: 30, createdAt: now, updatedAt: now, deletedAt: null, revision: 1,
          });
        } catch (err) { saveMissingRefBlocked = String(err?.message || '').includes('missing reference'); }
        check('saveRecord BLOCKED missing reference', saveMissingRefBlocked);

        // Seed a trashed episode to verify saveRecord blocks referencing a trashed record
        let saveTrashedRefBlocked = false;
        try {
          await T.saveRecord('script', {
            id: 'scr-trash-ref', archiveCode: 'SCR-TRASH', title: 'Trashed Ref Script', episodeId: 'ep-orphan',
            body: '', narration: '', editorialFeedback: '', approvalStatus: 'draft',
            estimatedDurationSec: 30, createdAt: now, updatedAt: now, deletedAt: null, revision: 1,
          });
        } catch (err) { saveTrashedRefBlocked = String(err?.message || '').includes('trashed reference'); }
        check('saveRecord BLOCKED trashed reference', saveTrashedRefBlocked);

        let saveRbThrew = false;
        try {
          await T.saveRecord('idea', {
            id: 'idea-rb-save', archiveCode: 'IDEA-RBSAVE', title: 'Should Rollback',
            genre: '', hook: '', premise: '', rating: null, status: 'spark', notes: '',
            createdAt: now, updatedAt: now, deletedAt: null, revision: 1,
          }, { _injectErrorBeforeCommit: true });
        } catch { saveRbThrew = true; }
        const afterSaveChecks = await snapshotAllStores();
        check('saveRecord failed checks & simulated rollback leave ALL 12 stores unchanged',
          saveRbThrew && T.canonicalizeJson(beforeSaveChecks) === T.canonicalizeJson(afterSaveChecks)
        );

        // 11g. restoreRevision cross-entity validation (missing ref, trashed ref, archiveCode collision, rollback)
        await T.db.revisions.put({
          id: 'rev-missing-ref', entityType: 'script', entityId: 'scr-1', revision: 88,
          snapshotJson: JSON.stringify({
            ...(await T.db.scripts.get('scr-1')),
            episodeId: 'ep-no-longer-exists',
          }),
          reason: 'Old snapshot with missing episode', createdAt: now,
        });
        const beforeRevMissing = await snapshotAllStores();
        let revMissingBlocked = false;
        try { await T.restoreRevision('rev-missing-ref', { confirmed: true }); }
        catch (err) { revMissingBlocked = String(err?.message || '').includes('missing reference'); }
        check('restoreRevision BLOCKED missing reference with ALL 12 stores unchanged',
          revMissingBlocked && T.canonicalizeJson(beforeRevMissing) === T.canonicalizeJson(await snapshotAllStores())
        );

        await T.db.revisions.put({
          id: 'rev-trashed-ref', entityType: 'script', entityId: 'scr-1', revision: 89,
          snapshotJson: JSON.stringify({
            ...(await T.db.scripts.get('scr-1')),
            episodeId: 'ep-orphan',
          }),
          reason: 'Old snapshot with trashed episode', createdAt: now,
        });
        const beforeRevTrashed = await snapshotAllStores();
        let revTrashedBlocked = false;
        try { await T.restoreRevision('rev-trashed-ref', { confirmed: true }); }
        catch (err) { revTrashedBlocked = String(err?.message || '').includes('trashed reference'); }
        check('restoreRevision BLOCKED trashed reference with ALL 12 stores unchanged',
          revTrashedBlocked && T.canonicalizeJson(beforeRevTrashed) === T.canonicalizeJson(await snapshotAllStores())
        );

        // ArchiveCode collision: deleted record snapshot tries to re-create with code now held by active idea-ok
        await T.db.revisions.put({
          id: 'rev-code-collision', entityType: 'idea', entityId: 'idea-deleted-old', revision: 1,
          snapshotJson: JSON.stringify({
            id: 'idea-deleted-old', archiveCode: 'IDEA-OK', title: 'Old Deleted Idea',
            genre: '', hook: '', premise: '', rating: null, status: 'spark', notes: '',
            createdAt: now, updatedAt: now, deletedAt: null, revision: 1,
          }),
          reason: 'Deleted idea colliding with IDEA-OK', createdAt: now,
        });
        const beforeRevCode = await snapshotAllStores();
        let revCodeBlocked = false;
        try { await T.restoreRevision('rev-code-collision', { confirmed: true }); }
        catch (err) { revCodeBlocked = String(err?.message || '').includes('Duplicate active archive code'); }
        check('restoreRevision BLOCKED duplicate active archiveCode with ALL 12 stores unchanged',
          revCodeBlocked && T.canonicalizeJson(beforeRevCode) === T.canonicalizeJson(await snapshotAllStores())
        );

        // Valid revision restore rollback test across ALL 12 stores
        const revValidId = (await T.listRevisions({ entityType: 'idea', entityId: 'idea-1' }))[0].id;
        const beforeRevRb = await snapshotAllStores();
        let revRbThrew = false;
        try {
          await T.restoreRevision(revValidId, { confirmed: true, _injectErrorBeforeCommit: true });
        } catch { revRbThrew = true; }
        const afterRevRb = await snapshotAllStores();
        check('restoreRevision simulated failure threw error', revRbThrew);
        for (const storeName of T.ALL_STORE_NAMES) {
          check('12-store rollback (restoreRevision) intact for ' + storeName,
            T.canonicalizeJson(beforeRevRb[storeName]) === T.canonicalizeJson(afterRevRb[storeName])
          );
        }

        // Clean up test revisions
        await T.db.revisions.delete('rev-missing-ref');
        await T.db.revisions.delete('rev-trashed-ref');
        await T.db.revisions.delete('rev-code-collision');

        // 11h. archiveCode collision & duplicate batch inside Trash restore (clean leaf-to-root via independent idea-ok)
        await T.softDeleteRecord('idea', 'idea-ok');
        await T.saveRecord('idea', {
          id: 'idea-collision', archiveCode: 'IDEA-OK', title: 'Colliding Active',
          genre: '', hook: '', premise: '', rating: null, status: 'spark', notes: '',
          createdAt: now, updatedAt: now, deletedAt: null, revision: 1,
        });
        const colRes = await T.restoreFromTrash('idea', 'idea-ok');
        check('Trash restore blocks archiveCode conflict safely', colRes.restored === 0 && colRes.conflicts.length === 1);

        await T.softDeleteRecord('idea', 'idea-collision');
        const softDelActs = (await T.db.activity.toArray()).filter(
          (a) => a.entityId === 'idea-collision' && a.action === 'soft_deleted',
        );
        const softDelWrongActs = (await T.db.activity.toArray()).filter(
          (a) => a.entityId === 'idea-collision' && a.action === 'permanently_deleted',
        );
        check('softDeleteRecord logs soft_deleted (and not permanently_deleted)',
          softDelActs.length === 1 && softDelWrongActs.length === 0
        );

        const batchDupRes = await T.restoreMultipleFromTrash([
          { entityType: 'idea', id: 'idea-ok' },
          { entityType: 'idea', id: 'idea-collision' },
        ]);
        check('Bulk Trash restore blocks duplicate archiveCode within the same batch',
          batchDupRes.restored === 0 && batchDupRes.conflicts.length === 2
        );

        // 11i. permanentlyDeleteRecord & emptyTrash dependent-blocking + rollback verification
        // Simulate legacy/corrupted trashed record still referenced by active ep-1
        await T.db.ideas.put({ ...(await T.db.ideas.get('idea-1')), deletedAt: now });
        const trashedWithDep = await T.listTrashedRecords();
        const idea1TrashInfo = trashedWithDep.find((i) => i.id === 'idea-1');
        check('listTrashedRecords marks idea-1 canDeletePermanently: false when active ep-1 references it',
          idea1TrashInfo?.canDeletePermanently === false &&
          idea1TrashInfo?.activeDependents.some((d) => d.sourceId === 'ep-1')
        );

        const beforePermBlocked = await snapshotAllStores();
        let permDepBlocked = null;
        try { await T.permanentlyDeleteRecord('idea', 'idea-1', { confirmed: true }); }
        catch (err) { permDepBlocked = err; }
        check('permanentlyDeleteRecord BLOCKED when active ep-1 references idea-1 (all 12 stores unchanged)',
          permDepBlocked?.name === 'DependentRecordsError' &&
          T.canonicalizeJson(beforePermBlocked) === T.canonicalizeJson(await snapshotAllStores())
        );

        const beforeEmptyBlocked = await snapshotAllStores();
        let emptyDepBlocked = null;
        try { await T.emptyTrash({ confirmed: true }); }
        catch (err) { emptyDepBlocked = err; }
        check('emptyTrash BLOCKED atomically when any trashed record has active dependents (nothing deleted)',
          emptyDepBlocked?.name === 'DependentRecordsError' &&
          Boolean(await T.db.ideas.get('idea-collision')) &&
          T.canonicalizeJson(beforeEmptyBlocked) === T.canonicalizeJson(await snapshotAllStores())
        );

        // Restore idea-1 back to active (clear simulated legacy state) before valid delete tests
        await T.db.ideas.put({ ...(await T.db.ideas.get('idea-1')), deletedAt: null });

        // Permanent delete refuses without confirmation, rolls back on failure, preserves revisions when confirmed
        const beforePermRb = await snapshotAllStores();
        let permRefused = false;
        try { await T.permanentlyDeleteRecord('idea', 'idea-collision', { confirmed: false }); } catch { permRefused = true; }
        check('Permanent delete refused without confirmed:true', permRefused);

        let permRbThrew = false;
        try {
          await T.permanentlyDeleteRecord('idea', 'idea-collision', { confirmed: true, _injectErrorBeforeCommit: true });
        } catch { permRbThrew = true; }
        check('permanentlyDeleteRecord simulated failure rolls back ALL 12 stores',
          permRbThrew && T.canonicalizeJson(beforePermRb) === T.canonicalizeJson(await snapshotAllStores())
        );

        const revBeforePerm = await T.db.revisions.count();
        const permRes = await T.permanentlyDeleteRecord('idea', 'idea-collision', { confirmed: true });
        const permActs = (await T.db.activity.toArray()).filter(
          (a) => a.entityId === 'idea-collision' && a.action === 'permanently_deleted',
        );
        const softAfterPermActs = (await T.db.activity.toArray()).filter(
          (a) => a.entityId === 'idea-collision' && a.action === 'soft_deleted',
        );
        check('Permanent delete removes entity, preserves revisions, and logs permanently_deleted',
          permRes.deleted === 1 &&
          !(await T.db.ideas.get('idea-collision')) &&
          (await T.db.revisions.count()) >= revBeforePerm &&
          permActs.length === 1 &&
          softAfterPermActs.length === 1
        );

        // Empty Trash rollback test across ALL 12 stores, then real Empty Trash
        const beforeEmptyRb = await snapshotAllStores();
        let emptyRbThrew = false;
        try {
          await T.emptyTrash({ confirmed: true, _injectErrorBeforeCommit: true });
        } catch { emptyRbThrew = true; }
        const afterEmptyRb = await snapshotAllStores();
        check('emptyTrash simulated failure threw error', emptyRbThrew);
        for (const storeName of T.ALL_STORE_NAMES) {
          check('12-store rollback (emptyTrash) intact for ' + storeName,
            T.canonicalizeJson(beforeEmptyRb[storeName]) === T.canonicalizeJson(afterEmptyRb[storeName])
          );
        }

        const trashedBeforeEmpty = (await T.listTrashedRecords()).length;
        const revBeforeEmpty = await T.db.revisions.count();
        const emptyRes = await T.emptyTrash({ confirmed: true });
        const emptyActs = (await T.db.activity.toArray()).filter(
          (a) => a.entityId === 'system-empty-trash',
        );
        check('Empty Trash deletes all unreferenced trashed records, preserves revisions, and logs permanently_deleted',
          emptyRes.deleted === trashedBeforeEmpty &&
          (await T.listTrashedRecords()).length === 0 &&
          (await T.db.revisions.count()) >= revBeforeEmpty &&
          emptyActs.length === 1 &&
          emptyActs[0].action === 'permanently_deleted'
        );

        // 12. Operation lock prevents concurrent overlapping calls
        let lockErrorCaught = false;
        let releaseLock;
        const hold = T.withStorageLock('held-op', () => new Promise((res) => { releaseLock = res; }));
        try {
          await T.exportBackupEnvelope(T.db);
        } catch (err) {
          lockErrorCaught = err && err.name === 'StorageBusyError';
        }
        releaseLock();
        await hold;
        check('Operation lock prevents concurrent storage operations', lockErrorCaught);

        return { totalChecks: results.length, passed: results.filter((r) => r.ok).length, results };
      })()
    `);

    console.log(JSON.stringify(report, null, 2));
    assert.equal(report.passed, report.totalChecks);
    console.log(`\nALL ${report.totalChecks} REAL-INDEXEDDB STAGE 2 INTEGRATION CHECKS PASSED!`);
  } finally {
    cdp?.close();
    server.closeAllConnections?.();
    server.close();
    proc.kill('SIGTERM');
    await new Promise((r) => {
      if (proc.exitCode !== null) r();
      else {
        const timer = setTimeout(() => {
          proc.kill('SIGKILL');
          r();
        }, 3000);
        proc.once('exit', () => {
          clearTimeout(timer);
          r();
        });
      }
    });
    for (const dir of [tmpDir, chromeDir]) {
      for (let attempt = 0; attempt < 5; attempt += 1) {
        try {
          fs.rmSync(dir, { recursive: true, force: true });
          break;
        } catch (err) {
          if (attempt === 4) {
            if (err && (err.code === 'ENOTEMPTY' || err.code === 'EBUSY')) break;
            throw err;
          }
          await new Promise((r) => setTimeout(r, 150));
        }
      }
    }
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
