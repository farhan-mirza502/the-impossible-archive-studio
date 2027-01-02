import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { build } from 'esbuild';

let tmpDir;
let fmt;
let diff;
let lock;
let reg;

function makeEmptyStores() {
  return Object.fromEntries(reg.ALL_STORE_NAMES.map((name) => [name, []]));
}

before(async () => {
  tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tia-s2-unit-'));
  const bundle = async (entry, out) => {
    const outPath = path.join(tmpDir, out);
    await build({
      entryPoints: [entry],
      bundle: true,
      platform: 'node',
      format: 'esm',
      alias: { '@': path.resolve('src') },
      outfile: outPath,
      logLevel: 'silent',
    });
    return import(outPath);
  };

  fmt = await bundle('src/storage/backupFormat.ts', 'backupFormat.mjs');
  diff = await bundle('src/storage/diff.ts', 'diff.mjs');
  lock = await bundle('src/storage/operationLock.ts', 'operationLock.mjs');
  reg = await bundle('src/storage/entityRegistry.ts', 'entityRegistry.mjs');
});

after(() => {
  if (tmpDir) fs.rmSync(tmpDir, { recursive: true, force: true });
});

describe('canonicalizeJson', () => {
  it('produces identical output regardless of object key insertion order', () => {
    const a = { z: 1, a: { d: 4, b: 2 }, arr: [{ y: 1, x: 2 }] };
    const b = { arr: [{ x: 2, y: 1 }], a: { b: 2, d: 4 }, z: 1 };
    assert.equal(fmt.canonicalizeJson(a), fmt.canonicalizeJson(b));
  });

  it('normalizes -0 and rejects circular references and non-finite numbers', () => {
    assert.equal(fmt.canonicalizeJson(-0), '0');
    assert.throws(() => fmt.canonicalizeJson(Number.NaN));
    assert.throws(() => fmt.canonicalizeJson(Number.POSITIVE_INFINITY));
    const circular = {};
    circular.self = circular;
    assert.throws(() => fmt.canonicalizeJson(circular), /Circular/);
  });
});

describe('hasDangerousKey', () => {
  it('detects prototype-pollution keys nested inside arrays and objects', () => {
    assert.equal(fmt.hasDangerousKey({ safe: 1, nested: [{ ok: true }] }), null);
    assert.equal(fmt.hasDangerousKey(JSON.parse('{"__proto__":{"polluted":true}}')), '__proto__');
    assert.equal(fmt.hasDangerousKey({ items: [{ constructor: 'bad' }] }), 'constructor');
    assert.equal(fmt.hasDangerousKey({ a: { b: { prototype: {} } } }), 'prototype');
  });
});

describe('createBackupEnvelope & verifyBackupIntegrity', () => {
  it('produces valid SHA-256 integrity hash invariant to JSON key reordering', async () => {
    const stores = makeEmptyStores();
    stores.ideas.push({
      id: 'i-1',
      archiveCode: 'IDEA-001',
      title: 'The Quiet Vault',
      createdAt: '2026-12-31T10:00:00.000Z',
      updatedAt: '2026-12-31T10:00:00.000Z',
      deletedAt: null,
      revision: 1,
    });

    const envelope = await fmt.createBackupEnvelope(stores, {
      exportedAt: '2026-12-31T12:00:00.000Z',
    });

    assert.equal(envelope.format, 'tia-studio-backup');
    assert.equal(envelope.formatVersion, 1);
    assert.equal(envelope.schemaVersion, 2);
    assert.equal(envelope.totalRecords, 1);
    assert.equal(envelope.storeCounts.ideas, 1);
    assert.equal(envelope.integrity.algorithm, 'SHA-256');
    assert.match(envelope.integrity.digest, /^[a-f0-9]{64}$/);
    assert.equal(fmt.buildBackupFilename(envelope.exportedAt), 'TIA-Studio-Backup-2026-12-31.json');

    const check = await fmt.verifyBackupIntegrity(envelope);
    assert.equal(check.valid, true);

    // Reorder keys in record and verify hash STILL validates
    const reordered = structuredClone(envelope);
    reordered.stores.ideas = [{ revision: 1, title: 'The Quiet Vault', id: 'i-1', archiveCode: 'IDEA-001', deletedAt: null, updatedAt: '2026-12-31T10:00:00.000Z', createdAt: '2026-12-31T10:00:00.000Z' }];
    assert.equal((await fmt.verifyBackupIntegrity(reordered)).valid, true);

    // Tamper with a single character and verify hash fails
    const tampered = structuredClone(envelope);
    tampered.stores.ideas[0].title = 'The Loud Vault';
    assert.equal((await fmt.verifyBackupIntegrity(tampered)).valid, false);
  });
});

describe('isSafeHttpUrl & validateRecordSafety', () => {
  it('blocks javascript:, data:, and file: URLs and invalid snapshotJson', () => {
    assert.equal(fmt.isSafeHttpUrl('https://drive.google.com/file/d/123/view'), true);
    assert.equal(fmt.isSafeHttpUrl('http://example.com'), true);
    assert.equal(fmt.isSafeHttpUrl('javascript:alert(1)'), false);
    assert.equal(fmt.isSafeHttpUrl('data:text/html,<script>alert(1)</script>'), false);
    assert.equal(fmt.isSafeHttpUrl('file:///etc/passwd'), false);

    assert.ok(fmt.validateRecordSafety('assets', { driveUrl: 'javascript:alert(1)' }));
    assert.equal(fmt.validateRecordSafety('assets', { driveUrl: 'https://drive.google.com/file/d/x/view' }), null);
    assert.ok(fmt.validateRecordSafety('characters', { driveReferenceUrl: 'data:text/plain,hi' }));
    assert.equal(fmt.validateRecordSafety('characters', { driveReferenceUrl: '' }), null);
    assert.ok(fmt.validateRecordSafety('revisions', { snapshotJson: '{broken' }));
    assert.ok(fmt.validateRecordSafety('revisions', { snapshotJson: '{"__proto__":{}}' }));
  });
});

describe('checkRelationshipIntegrity', () => {
  it('flags missing, trashed, and trashed-source references accurately', () => {
    const stores = makeEmptyStores();
    stores.ideas.push({ id: 'idea-trashed', archiveCode: 'IDEA-1', deletedAt: '2026-12-31T10:00:00.000Z' });
    stores.episodes.push({
      id: 'ep-1',
      archiveCode: 'EP-001',
      ideaId: 'idea-trashed',
      scriptId: 'scr-missing',
      scenes: [{ assetIds: ['ast-missing'] }],
      deletedAt: null,
    });
    stores.scripts.push({ id: 'scr-1', archiveCode: 'SCR-001', episodeId: 'ep-missing', deletedAt: null });
    stores.publishingRecords.push({
      id: 'pub-trashed',
      archiveCode: 'PUB-001',
      episodeId: 'ep-gone',
      deletedAt: '2026-12-31T10:00:00.000Z',
    });

    const issues = fmt.checkRelationshipIntegrity(stores);
    assert.equal(issues.length, 5);
    assert.equal(issues.filter((i) => !i.sourceDeleted && i.kind === 'trashed').length, 1);
    assert.equal(issues.filter((i) => !i.sourceDeleted && i.kind === 'missing').length, 3);
    assert.equal(issues.filter((i) => i.sourceDeleted && i.kind === 'missing').length, 1);
  });
});

describe('checkDuplicateArchiveCodes', () => {
  it('flags duplicate active archiveCodes and ignores trashed duplicates', () => {
    const stores = makeEmptyStores();
    stores.ideas.push(
      { id: 'i-1', archiveCode: 'IDEA-001', deletedAt: null },
      { id: 'i-2', archiveCode: 'IDEA-001', deletedAt: null },
      { id: 'i-3', archiveCode: 'IDEA-002', deletedAt: null },
      { id: 'i-4', archiveCode: 'IDEA-002', deletedAt: '2026-12-31T10:00:00.000Z' },
    );

    const dups = fmt.checkDuplicateArchiveCodes(stores);
    assert.equal(dups.length, 1);
    assert.equal(dups[0].archiveCode, 'IDEA-001');
    assert.deepEqual(dups[0].ids, ['i-1', 'i-2']);
  });
});

describe('computeDatabaseSnapshotDigest', () => {
  it('is invariant to record order and key order, and changes on edits', async () => {
    const a = makeEmptyStores();
    a.ideas.push(
      { id: 'b', title: 'B' },
      { id: 'a', title: 'A' },
    );
    const b = makeEmptyStores();
    b.ideas.push(
      { title: 'A', id: 'a' },
      { title: 'B', id: 'b' },
    );
    assert.equal(
      await fmt.computeDatabaseSnapshotDigest(a),
      await fmt.computeDatabaseSnapshotDigest(b),
    );

    const c = structuredClone(b);
    c.studioMeta.push({ key: 'primary', updatedAt: '2026-12-31T10:00:00.000Z' });
    assert.notEqual(
      await fmt.computeDatabaseSnapshotDigest(a),
      await fmt.computeDatabaseSnapshotDigest(c),
    );
  });
});

describe('computeRecordDiff & hasMeaningfulRecordChange', () => {
  it('ignores volatile updatedAt/revision fields and detects real edits', () => {
    const prev = { id: '1', title: 'Old', updatedAt: '2026-12-30T00:00:00Z', revision: 1, tags: ['a'] };
    const metaOnly = { id: '1', title: 'Old', updatedAt: '2026-12-31T00:00:00Z', revision: 2, tags: ['a'] };
    assert.equal(diff.hasMeaningfulRecordChange(prev, metaOnly), false);

    const edited = { id: '1', title: 'New', updatedAt: '2026-12-31T00:00:00Z', revision: 2, tags: ['a', 'b'] };
    assert.equal(diff.hasMeaningfulRecordChange(prev, edited), true);
    const entries = diff.computeRecordDiff(prev, edited);
    assert.equal(entries.length, 2);
    assert.deepEqual(entries.map((e) => e.field), ['tags', 'title']);
  });
});

describe('withStorageLock', () => {
  it('blocks overlapping storage operations and releases lock after failure', async () => {
    let release;
    const p1 = lock.withStorageLock('import', () => new Promise((res) => { release = res; }));
    await assert.rejects(
      () => lock.withStorageLock('export', async () => 'nope'),
      (err) => err instanceof lock.StorageBusyError,
    );
    release('done');
    assert.equal(await p1, 'done');

    await assert.rejects(() => lock.withStorageLock('failing', async () => { throw new Error('boom'); }), /boom/);
    assert.equal(lock.getActiveStorageOperation(), null);
    assert.equal(await lock.withStorageLock('next', async () => 42), 42);
  });
});
