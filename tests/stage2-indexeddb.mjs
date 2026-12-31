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
    import { ALL_STORE_NAMES } from '${srcRoot}/storage/entityRegistry';
    import {
      exportBackupEnvelope,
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
    import { createBackupEnvelope } from '${srcRoot}/storage/backupFormat';
    import { StorageBusyError, withStorageLock } from '${srcRoot}/storage/operationLock';

    (window as any).__TIA__ = {
      db,
      TiaStudioDatabase,
      ALL_STORE_NAMES,
      exportBackupEnvelope,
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

        // Reset clean DB
        await T.db.delete();
        await T.db.open();

        // 1. Empty database export + integrity validation
        const emptyExp = await T.exportBackupEnvelope(T.db, { exportedAt: now });
        const metaAfterEmptyExp = await T.db.studioMeta.get('primary');
        check('Empty DB export has valid SHA-256 and 12 stores',
          emptyExp.envelope.totalRecords === 0 &&
          emptyExp.envelope.integrity.algorithm === 'SHA-256' &&
          Object.keys(emptyExp.envelope.stores).length === 12 &&
          metaAfterEmptyExp?.lastBackupAt === now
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

        // Incompatible revision refuses safely
        await T.db.revisions.put({
          id: 'rev-corrupt', entityType: 'idea', entityId: 'idea-1', revision: 99,
          snapshotJson: '{"id":"idea-1","title":""}', reason: 'corrupt', createdAt: now,
        });
        let corruptBlocked = false;
        try { await T.restoreRevision('rev-corrupt', { confirmed: true }); } catch { corruptBlocked = true; }
        check('Corrupt/incompatible revision refused safely', corruptBlocked);
        await T.db.revisions.delete('rev-corrupt');

        // 4. Populate full interconnected entities across stores
        const char1 = await T.saveRecord('character', {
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

        // 5. Complete export -> validate -> restore into FRESH database!
        const fullExp = await T.exportBackupEnvelope(T.db, { exportedAt: '2026-12-31T14:00:00.000Z' });
        const origCounts = fullExp.envelope.storeCounts;

        // Wipe DB completely (simulate fresh install on new Android device)
        await T.db.delete();
        await T.db.open();
        const freshPreview = await T.validateAndPreviewBackup(fullExp.json, fullExp.fileName, T.db);
        check('Full backup validates on fresh DB with 0 errors and 0 broken refs',
          freshPreview.canImport && freshPreview.integrityValid && freshPreview.relationshipIssues.length === 0 && freshPreview.conflictRecordsCount === 0
        );
        const freshImport = await T.executeBackupImport(freshPreview, 'merge_preserve', { confirmed: true });
        check('Fresh DB import succeeds with exact records restored', freshImport.finalStatus === 'success' && freshImport.added > 0);

        for (const name of T.ALL_STORE_NAMES) {
          if (name === 'activity') continue; // import adds 1 summary activity log
          const actualCount = await T.db.table(name).count();
          if (name === 'studioMeta') check('studioMeta restored', actualCount === 1);
          else check('Restored count matches for ' + name, actualCount === origCounts[name], 'got ' + actualCount + ' vs ' + origCounts[name]);
        }
        const restoredEp = await T.db.episodes.get('ep-1');
        check('Restored relationship intact (ep-1.ideaId === idea-1)', restoredEp?.ideaId === 'idea-1');

        // 6. Invalid backup checks (corrupt JSON, missing store, future schema, tampered hash, oversized, unsafe URL)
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

        // 7. Conflicts, merge_preserve, merge_overwrite, replace_all (revision preservation!)
        await T.saveRecord('idea', { ...(await T.db.ideas.get('idea-1')), title: 'Local Edited Title' });
        const revCountBeforeMerge = await T.db.revisions.count();
        const conflictPreview = await T.validateAndPreviewBackup(fullExp.json, fullExp.fileName, T.db);
        check('Conflict detected against local edit', conflictPreview.conflictRecordsCount >= 1);

        // merge_preserve leaves local record untouched
        await T.executeBackupImport(conflictPreview, 'merge_preserve', { confirmed: true });
        check('merge_preserve does NOT overwrite local edit', (await T.db.ideas.get('idea-1')).title === 'Local Edited Title');

        // merge_overwrite snapshots local edit BEFORE updating
        const owRes = await T.executeBackupImport(conflictPreview, 'merge_overwrite', { confirmed: true });
        check('merge_overwrite updates record and saves pre-import snapshot',
          (await T.db.ideas.get('idea-1')).title === 'The Clockmaker Vault' &&
          owRes.preUpdateSnapshotsCreated >= 1 &&
          (await T.db.revisions.count()) >= revCountBeforeMerge + 1
        );

        // replace_all requires destructiveConfirmed AND preserves ALL existing revision history
        const revCountBeforeReplace = await T.db.revisions.count();
        let replaceBlockedWithoutConfirm = false;
        try { await T.executeBackupImport(conflictPreview, 'replace_all', { confirmed: true, destructiveConfirmed: false }); }
        catch { replaceBlockedWithoutConfirm = true; }
        check('replace_all blocked without destructiveConfirmed', replaceBlockedWithoutConfirm);

        const repRes = await T.executeBackupImport(conflictPreview, 'replace_all', { confirmed: true, destructiveConfirmed: true });
        check('replace_all preserves existing local revision history',
          repRes.revisionsPreserved === revCountBeforeReplace &&
          (await T.db.revisions.count()) >= revCountBeforeReplace
        );

        // 8. REAL MULTI-STORE TRANSACTION ROLLBACK TEST
        const beforeIdeas = await T.db.ideas.toArray();
        const beforeRevs = await T.db.revisions.count();
        const beforeEps = await T.db.episodes.toArray();
        const modStores = structuredClone(fullExp.envelope.stores);
        modStores.ideas[0].title = 'SHOULD ROLLBACK';
        modStores.episodes.push({
          ...ep1.record, id: 'ep-rollback-should-not-exist', archiveCode: 'EP-999', title: 'Rollback Ep',
        });
        const modEnv = await T.createBackupEnvelope(modStores, { exportedAt: '2026-12-31T15:00:00.000Z' });
        const modPrev = await T.validateAndPreviewBackup(JSON.stringify(modEnv), 'rb.json', T.db);
        let rollbackThrew = false;
        try {
          await T.executeBackupImport(modPrev, 'merge_overwrite', {
            confirmed: true,
            _injectErrorAfterWrites: 2,
          });
        } catch { rollbackThrew = true; }
        const afterIdeas = await T.db.ideas.toArray();
        const afterRevs = await T.db.revisions.count();
        const afterEps = await T.db.episodes.toArray();
        check('Deliberate mid-transaction failure rolls back ALL stores completely',
          rollbackThrew &&
          JSON.stringify(beforeIdeas) === JSON.stringify(afterIdeas) &&
          beforeRevs === afterRevs &&
          JSON.stringify(beforeEps) === JSON.stringify(afterEps)
        );

        // 9. Trash soft delete, recovery, conflict, relationship warning, permanent delete, Empty Trash
        await T.softDeleteRecord('idea', 'idea-1');
        const trashed1 = await T.listTrashedRecords();
        check('Soft delete moves idea-1 to Trash', trashed1.some((i) => i.id === 'idea-1'));
        check('Active idea count excludes trashed record', (await T.db.ideas.toArray()).filter((r) => r.deletedAt === null).length === 0);

        // Seed colliding active idea with same archiveCode IDEA-001
        await T.saveRecord('idea', {
          id: 'idea-collision', archiveCode: 'IDEA-001', title: 'Colliding Active',
          genre: '', hook: '', premise: '', rating: null, status: 'spark', notes: '',
          createdAt: now, updatedAt: now, deletedAt: null, revision: 1,
        });
        const colRes = await T.restoreFromTrash('idea', 'idea-1');
        check('Trash restore blocks archiveCode conflict safely', colRes.restored === 0 && colRes.conflicts.length === 1);

        // Move colliding record to Trash too, then bulk restore idea-1 cleanly
        await T.softDeleteRecord('idea', 'idea-collision');
        const bulkRes = await T.restoreMultipleFromTrash([{ entityType: 'idea', id: 'idea-1' }]);
        check('Trash restore succeeds once conflict cleared', bulkRes.restored === 1 && (await T.db.ideas.get('idea-1')).deletedAt === null);

        // Permanent delete refuses without confirmation, preserves revisions when confirmed
        const revBeforePerm = await T.db.revisions.count();
        let permRefused = false;
        try { await T.permanentlyDeleteRecord('idea', 'idea-collision', { confirmed: false }); } catch { permRefused = true; }
        check('Permanent delete refused without confirmed:true', permRefused);
        const permRes = await T.permanentlyDeleteRecord('idea', 'idea-collision', { confirmed: true });
        check('Permanent delete removes entity and preserves revisions',
          permRes.deleted === 1 &&
          !(await T.db.ideas.get('idea-collision')) &&
          (await T.db.revisions.count()) >= revBeforePerm
        );

        // Empty Trash removes all trashed records atomically and preserves revisions
        await T.softDeleteRecord('character', 'char-1');
        await T.softDeleteRecord('episode', 'ep-1');
        const revBeforeEmpty = await T.db.revisions.count();
        const emptyRes = await T.emptyTrash({ confirmed: true });
        check('Empty Trash deletes trashed records and preserves revisions',
          emptyRes.deleted === 2 &&
          (await T.listTrashedRecords()).length === 0 &&
          (await T.db.revisions.count()) >= revBeforeEmpty
        );

        // 10. Operation lock prevents concurrent overlapping calls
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
    proc.kill('SIGTERM');
    await new Promise((r) => {
      if (proc.exitCode !== null) r();
      else proc.once('exit', r);
    });
    server.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
    fs.rmSync(chromeDir, { recursive: true, force: true });
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
