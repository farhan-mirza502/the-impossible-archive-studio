import assert from 'node:assert/strict';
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
  throw new Error('Headless Chrome/Chromium binary not found for Stage 3 IndexedDB integration tests.');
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

async function main() {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tia-s3-idb-'));
  const chromeDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tia-s3-chrome-'));
  const bundlePath = path.join(tmpDir, 'harness.js');
  const harnessEntry = path.join(tmpDir, 'entry.ts');
  const srcRoot = path.resolve('src');

  fs.writeFileSync(
    harnessEntry,
    `
    import { db } from '${srcRoot}/storage/database';
    import {
      createIdea,
      updateIdea,
      deleteIdeaToTrash,
      restoreIdeaFromTrash,
      listActiveIdeas,
      listAllIdeasForCodeGen,
      generateNextIdeaArchiveCode,
      filterAndSortIdeas,
      DEFAULT_IDEA_FILTERS,
    } from '${srcRoot}/storage/ideasService';
    import { listRevisions, restoreRevision, saveRecord } from '${srcRoot}/storage/mutations';
    import {
      exportBackupEnvelope,
      validateAndPreviewBackup,
      executeBackupImport,
    } from '${srcRoot}/storage/backupService';

    (window as any).__TIA_S3__ = {
      db,
      createIdea,
      updateIdea,
      deleteIdeaToTrash,
      restoreIdeaFromTrash,
      listActiveIdeas,
      listAllIdeasForCodeGen,
      generateNextIdeaArchiveCode,
      filterAndSortIdeas,
      DEFAULT_IDEA_FILTERS,
      listRevisions,
      restoreRevision,
      saveRecord,
      exportBackupEnvelope,
      validateAndPreviewBackup,
      executeBackupImport,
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

  const server = http.createServer((req, res) => {
    if (req.url === '/harness.js') {
      res.writeHead(200, { 'Content-Type': 'application/javascript; charset=utf-8' });
      res.end(fs.readFileSync(bundlePath));
      return;
    }
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
    res.end('<!doctype html><title>TIA Stage 3 Idea Vault IDB Tests</title><script src="/harness.js"></script>');
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const { port: httpPort } = server.address();

  const cdpPort = 9271;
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
      const ready = await cdp.eval('Boolean(window.__TIA_S3__)');
      if (ready) break;
      await new Promise((r) => setTimeout(r, 150));
    }

    const report = await cdp.eval(`
      (async () => {
        const T = window.__TIA_S3__;
        const results = [];
        const check = (name, ok, detail = '') => {
          results.push({ name, ok: Boolean(ok), detail });
          if (!ok) throw new Error('FAIL: ' + name + ' ' + detail);
        };

        await T.db.delete();
        await T.db.open();

        // 1. Auto archiveCode generation on empty DB
        const code1 = T.generateNextIdeaArchiveCode(await T.listAllIdeasForCodeGen(T.db));
        check('First generated archive code is IDEA-001', code1 === 'IDEA-001');

        // 2. Required-field validation blocks malformed ideas cleanly
        let emptyTitleRejected = false;
        try {
          await T.createIdea({
            archiveCode: code1, title: '   ', genre: '', hook: '', premise: '',
            rating: null, status: 'spark', notes: '',
          }, { database: T.db });
        } catch { emptyTitleRejected = true; }
        check('Blank title rejected before IndexedDB write',
          emptyTitleRejected && (await T.db.ideas.count()) === 0
        );

        let badRatingRejected = false;
        try {
          await T.createIdea({
            archiveCode: code1, title: 'Bad Rating', genre: '', hook: '', premise: '',
            rating: 6, status: 'spark', notes: '',
          }, { database: T.db });
        } catch { badRatingRejected = true; }
        check('Out-of-range rating rejected before IndexedDB write',
          badRatingRejected && (await T.db.ideas.count()) === 0
        );

        // 3. Create valid idea via createIdea -> persists with rev 1 and created activity event
        const created1 = await T.createIdea({
          archiveCode: code1,
          title: 'The Seventh Ledger',
          genre: 'Gothic Mystery',
          hook: 'Every time someone signs the ledger, a day vanishes from town memory.',
          premise: 'A night archivist realizes the missing dates match unsolved disappearances.',
          rating: 5,
          status: 'spark',
          notes: 'Shoot desk scenes with brass lamp contrast.',
        }, { database: T.db });
        check('createIdea persists rev 1 with generated idea-* id',
          created1.created &&
          created1.record.id.startsWith('idea-') &&
          created1.record.revision === 1 &&
          created1.record.archiveCode === 'IDEA-001'
        );

        const actsAfterCreate = await T.db.activity.toArray();
        check('createIdea logs created activity event',
          actsAfterCreate.length === 1 &&
          actsAfterCreate[0].action === 'created' &&
          actsAfterCreate[0].entityType === 'idea' &&
          actsAfterCreate[0].entityId === created1.record.id
        );

        // 4. Duplicate active archiveCode blocked
        let dupBlocked = false;
        try {
          await T.createIdea({
            archiveCode: 'IDEA-001',
            title: 'Duplicate Code Idea',
            genre: '', hook: '', premise: '',
            rating: null, status: 'spark', notes: '',
          }, { database: T.db });
        } catch (err) {
          dupBlocked = String(err?.message || '').includes('Duplicate active archive code');
        }
        check('Duplicate active archiveCode rejected cleanly',
          dupBlocked && (await T.db.ideas.count()) === 1
        );

        // 5. No-op update creates NO duplicate revision snapshot
        const noopRes = await T.updateIdea(created1.record, {
          archiveCode: created1.record.archiveCode,
          title: created1.record.title,
          genre: created1.record.genre,
          hook: created1.record.hook,
          premise: created1.record.premise,
          rating: created1.record.rating,
          status: created1.record.status,
          notes: created1.record.notes,
        }, { database: T.db });
        check('No-op update creates zero duplicate snapshots',
          !noopRes.snapshotCreated && noopRes.record.revision === 1 && (await T.db.revisions.count()) === 0
        );

        // 6. Meaningful update creates rev 1 snapshot, increments rev 2, logs updated activity
        const edited = await T.updateIdea(created1.record, {
          archiveCode: created1.record.archiveCode,
          title: 'The Seventh Ledger: Night Shift',
          genre: 'Gothic Mystery',
          hook: 'Whoever signs line seven loses the previous Tuesday.',
          premise: created1.record.premise,
          rating: 5,
          status: 'shortlisted',
          notes: created1.record.notes,
        }, { reason: 'Sharpened Shorts hook', database: T.db });
        const revsAfterEdit = await T.listRevisions({ entityType: 'idea', entityId: created1.record.id, database: T.db });
        check('updateIdea increments revision, writes snapshot with reason, logs updated activity',
          edited.snapshotCreated &&
          edited.record.revision === 2 &&
          edited.record.status === 'shortlisted' &&
          revsAfterEdit.length === 1 &&
          revsAfterEdit[0].reason === 'Sharpened Shorts hook' &&
          (await T.db.activity.toArray()).some((a) => a.action === 'updated' && a.entityId === created1.record.id)
        );

        // 7. Create second idea and confirm sequential code generation + search/filter/sort
        const code2 = T.generateNextIdeaArchiveCode(await T.listAllIdeasForCodeGen(T.db));
        check('Second generated archive code is IDEA-002', code2 === 'IDEA-002');
        const created2 = await T.createIdea({
          archiveCode: code2,
          title: 'Signal Under Ice',
          genre: 'Sci-Fi Horror',
          hook: 'Sonar catches Morse code beneath a frozen lake.',
          premise: 'Researchers realize the signal is repeating their own voices.',
          rating: 4,
          status: 'developing',
          notes: '',
        }, { database: T.db });

        const activeList = await T.listActiveIdeas(T.db);
        const searchHit = T.filterAndSortIdeas(activeList, { ...T.DEFAULT_IDEA_FILTERS, search: 'morse' });
        const genreHit = T.filterAndSortIdeas(activeList, { ...T.DEFAULT_IDEA_FILTERS, genre: 'Gothic Mystery' });
        const sortByCode = T.filterAndSortIdeas(activeList, { ...T.DEFAULT_IDEA_FILTERS, sort: 'code_asc' });
        check('Search, genre filter, and code sort return expected stored ideas',
          searchHit.length === 1 && searchHit[0].id === created2.record.id &&
          genreHit.length === 1 && genreHit[0].id === created1.record.id &&
          sortByCode.map((i) => i.archiveCode).join(',') === 'IDEA-001,IDEA-002'
        );

        // 8. Stage 2 revision restore works on Idea Vault revisions
        const restoreRevRes = await T.restoreRevision(revsAfterEdit[0].id, { confirmed: true, database: T.db });
        check('Stage 2 restoreRevision restores original title and keeps pre-restore snapshot',
          restoreRevRes.record.title === 'The Seventh Ledger' &&
          restoreRevRes.record.revision === 3 &&
          Boolean(restoreRevRes.preRestoreRevisionId)
        );

        // 9. Persistence across database close/reopen (browser refresh simulation)
        await T.db.close();
        await T.db.open();
        const reloaded = await T.listActiveIdeas(T.db);
        check('Ideas persist accurately across DB close/reopen',
          reloaded.length === 2 &&
          reloaded.some((i) => i.id === created1.record.id && i.title === 'The Seventh Ledger' && i.revision === 3) &&
          reloaded.some((i) => i.id === created2.record.id && i.archiveCode === 'IDEA-002')
        );

        // 10. Soft delete & Trash recovery via Stage 2 infrastructure
        await T.deleteIdeaToTrash(created2.record.id, { database: T.db });
        const activeAfterTrash = await T.listActiveIdeas(T.db);
        const trashedRow = await T.db.ideas.get(created2.record.id);
        check('Soft delete hides idea from active list and logs soft_deleted',
          activeAfterTrash.length === 1 &&
          typeof trashedRow?.deletedAt === 'string' &&
          (await T.db.activity.toArray()).some((a) => a.entityId === created2.record.id && a.action === 'soft_deleted')
        );

        // Next generated code skips trashed IDEA-002
        const code3 = T.generateNextIdeaArchiveCode(await T.listAllIdeasForCodeGen(T.db));
        check('Archive code generator skips trashed IDEA-002 and produces IDEA-003', code3 === 'IDEA-003');

        // Restore from Trash
        const trashRestore = await T.restoreIdeaFromTrash(created2.record.id, { database: T.db });
        check('Restore from Trash brings IDEA-002 back to active list',
          trashRestore.restored === 1 &&
          (await T.db.ideas.get(created2.record.id))?.deletedAt === null
        );

        // 11. Dependent active Episode blocks moving referenced Idea to Trash
        const now = new Date().toISOString();
        await T.saveRecord('episode', {
          id: 'ep-link-1', archiveCode: 'EP-001', title: 'Linked Episode', stage: 'Idea',
          ideaId: created1.record.id, scriptId: null, approvalStatus: 'draft',
          targetPublishDate: null, narrationStatus: 'not_started', editingStatus: 'not_started',
          scenes: [], qcChecklist: [], notes: '',
          createdAt: now, updatedAt: now, deletedAt: null, revision: 1,
        }, { database: T.db });
        let depErr = null;
        try {
          await T.deleteIdeaToTrash(created1.record.id, { database: T.db });
        } catch (err) { depErr = err; }
        check('Active linked Episode blocks moving idea to Trash (DependentRecordsError)',
          depErr?.name === 'DependentRecordsError' &&
          (await T.db.ideas.get(created1.record.id))?.deletedAt === null
        );

        // 12. Backup export & fresh-DB import preserves new ideas, revisions, and activity
        const backup = await T.exportBackupEnvelope(T.db);
        check('Backup export includes both newly created ideas with valid SHA-256',
          backup.envelope.storeCounts.ideas === 2 &&
          backup.envelope.integrity.algorithm === 'SHA-256'
        );

        await T.db.delete();
        await T.db.open();
        const preview = await T.validateAndPreviewBackup(backup.json, backup.fileName, T.db);
        check('Backup preview validates cleanly on fresh DB',
          preview.canImport && preview.integrityValid && preview.relationshipIssues.length === 0
        );
        const imported = await T.executeBackupImport(preview, 'merge_preserve', { confirmed: true, database: T.db });
        check('Fresh-DB import restores both ideas, revisions, and linked episode cleanly',
          imported.finalStatus === 'success' &&
          (await T.db.ideas.count()) === 2 &&
          (await T.db.episodes.count()) === 1 &&
          (await T.db.revisions.count()) === backup.envelope.storeCounts.revisions
        );

        return { totalChecks: results.length, passed: results.filter((r) => r.ok).length, results };
      })()
    `);

    console.log(JSON.stringify(report, null, 2));
    assert.equal(report.passed, report.totalChecks);
    console.log(`\nALL ${report.totalChecks} REAL-INDEXEDDB STAGE 3 IDEA VAULT CHECKS PASSED!`);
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
