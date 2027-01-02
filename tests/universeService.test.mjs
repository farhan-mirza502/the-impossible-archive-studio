import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { build } from 'esbuild';

async function loadUniverseService() {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tia-unv-unit-'));
  const outfile = path.join(tmpDir, 'universeService.mjs');
  await build({
    entryPoints: [path.resolve('src/storage/universeService.ts')],
    bundle: true,
    format: 'esm',
    platform: 'node',
    outfile,
    alias: { '@': path.resolve('src') },
    absWorkingDir: process.cwd(),
    nodePaths: [path.resolve('node_modules')],
  });
  const mod = await import(`${outfile}?t=${Date.now()}`);
  fs.rmSync(tmpDir, { recursive: true, force: true });
  return mod;
}

const unvSvc = await loadUniverseService();

const BASE_META = {
  id: 'unv-test-1',
  createdAt: '2027-01-01T10:00:00.000Z',
  updatedAt: '2027-01-01T10:00:00.000Z',
  deletedAt: null,
  revision: 1,
};

function makeUniverse(overrides = {}) {
  return {
    id: 'unv-1',
    archiveCode: 'UNV-001',
    name: 'The Hollow Meridian',
    description: 'An archipelago where tides erase memory.',
    genre: 'Psychological Mystery',
    subgenre: 'Speculative Noir',
    corePremise: 'Every high tide subtracts one hour from living memory.',
    themes: ['Memory', 'Consent'],
    atmosphere: 'Damp fog and brass instruments.',
    identityNotes: 'Avoid bright neon palettes.',
    status: 'active',
    createdAt: '2027-01-01T10:00:00.000Z',
    updatedAt: '2027-01-02T10:00:00.000Z',
    deletedAt: null,
    revision: 1,
    ...overrides,
  };
}

test('generateNextUniverseArchiveCode returns sequential UNV-XXX and skips trashed codes', () => {
  assert.equal(unvSvc.generateNextUniverseArchiveCode([]), 'UNV-001');
  assert.equal(
    unvSvc.generateNextUniverseArchiveCode([
      { archiveCode: 'UNV-001' },
      { archiveCode: 'unv-004' },
      { archiveCode: 'UNV-MIG-010' },
    ]),
    'UNV-005',
  );
  // Even when UNV-007 is trashed, caller passes all rows so UNV-008 is returned.
  assert.equal(
    unvSvc.generateNextUniverseArchiveCode([
      { archiveCode: 'UNV-001' },
      { archiveCode: 'UNV-007' },
    ]),
    'UNV-008',
  );
});

test('validateUniverseDraft accepts valid minimal and full universe drafts and deduplicates themes', () => {
  const minimal = unvSvc.validateUniverseDraft(
    {
      archiveCode: '  UNV-001  ',
      name: '  Clockwork Archive  ',
      description: '',
      genre: '',
      subgenre: '',
      corePremise: '',
      themes: [],
      atmosphere: '',
      identityNotes: '',
      status: 'active',
    },
    BASE_META,
  );
  assert.equal(minimal.ok, true);
  assert.equal(minimal.record.archiveCode, 'UNV-001');
  assert.equal(minimal.record.name, 'Clockwork Archive');
  assert.deepEqual(minimal.record.themes, []);

  const full = unvSvc.validateUniverseDraft(
    {
      archiveCode: 'UNV-002',
      name: 'Glass Ledger',
      description: 'World description',
      genre: '  Mystery  ',
      subgenre: '  Noir  ',
      corePremise: 'Core premise',
      themes: [' Memory ', 'memory', '', 'Grief'],
      atmosphere: '  Cold slate rain  ',
      identityNotes: 'Keep restrained',
      status: 'archived',
    },
    BASE_META,
  );
  assert.equal(full.ok, true);
  assert.equal(full.record.genre, 'Mystery');
  assert.equal(full.record.subgenre, 'Noir');
  assert.deepEqual(full.record.themes, ['Memory', 'Grief']);
  assert.equal(full.record.status, 'archived');
});

test('validateUniverseDraft rejects invalid required fields and boundary overflows with clear errors', () => {
  const missingName = unvSvc.validateUniverseDraft(
    {
      archiveCode: 'UNV-001',
      name: '   ',
      description: '',
      genre: '',
      subgenre: '',
      corePremise: '',
      themes: [],
      atmosphere: '',
      identityNotes: '',
      status: 'active',
    },
    BASE_META,
  );
  assert.equal(missingName.ok, false);
  assert.match(missingName.fieldErrors.name, /required/i);

  const missingCode = unvSvc.validateUniverseDraft(
    {
      archiveCode: ' ',
      name: 'Valid Name',
      description: '',
      genre: '',
      subgenre: '',
      corePremise: '',
      themes: [],
      atmosphere: '',
      identityNotes: '',
      status: 'active',
    },
    BASE_META,
  );
  assert.equal(missingCode.ok, false);
  assert.match(missingCode.fieldErrors.archiveCode, /Archive ID/i);

  const longFields = unvSvc.validateUniverseDraft(
    {
      archiveCode: 'UNV-001',
      name: 'a'.repeat(161),
      description: '',
      genre: 'g'.repeat(81),
      subgenre: 's'.repeat(81),
      corePremise: '',
      themes: ['t'.repeat(61)],
      atmosphere: 'x'.repeat(401),
      identityNotes: '',
      status: 'invalid',
    },
    BASE_META,
  );
  assert.equal(longFields.ok, false);
  assert.ok(longFields.fieldErrors.name);
  assert.ok(longFields.fieldErrors.genre);
  assert.ok(longFields.fieldErrors.subgenre);
  assert.ok(longFields.fieldErrors.themes);
  assert.ok(longFields.fieldErrors.atmosphere);
  assert.ok(longFields.fieldErrors.status);
});

test('listUniverseGenres deduplicates case-insensitively and ignores blanks', () => {
  const genres = unvSvc.listUniverseGenres([
    makeUniverse({ id: '1', genre: 'Sci-Fi' }),
    makeUniverse({ id: '2', genre: 'sci-fi' }),
    makeUniverse({ id: '3', genre: '   ' }),
    makeUniverse({ id: '4', genre: 'Horror' }),
  ]);
  assert.deepEqual(genres, ['Horror', 'Sci-Fi']);
});

test('filterAndSortUniverses excludes trashed records and supports search, filters, and sorting', () => {
  const items = [
    makeUniverse({
      id: 'u1',
      archiveCode: 'UNV-002',
      name: 'Boreal Archive',
      genre: 'Mystery',
      status: 'active',
      themes: ['Ice', 'Silence'],
      createdAt: '2027-01-01T01:00:00.000Z',
      updatedAt: '2027-01-03T01:00:00.000Z',
    }),
    makeUniverse({
      id: 'u2',
      archiveCode: 'UNV-001',
      name: 'Ashen Meridian',
      genre: 'Sci-Fi',
      status: 'archived',
      themes: ['Ash', 'Time'],
      atmosphere: 'Volcanic dusk',
      createdAt: '2027-01-02T01:00:00.000Z',
      updatedAt: '2027-01-01T01:00:00.000Z',
    }),
    makeUniverse({
      id: 'u3',
      archiveCode: 'UNV-010',
      name: 'Zero Point',
      genre: 'mystery',
      status: 'active',
      themes: ['Void'],
      createdAt: '2027-01-04T01:00:00.000Z',
      updatedAt: '2027-01-02T01:00:00.000Z',
    }),
    makeUniverse({
      id: 'u-trash',
      archiveCode: 'UNV-003',
      name: 'Deleted World',
      genre: 'Mystery',
      status: 'active',
      deletedAt: '2027-01-05T00:00:00.000Z',
    }),
  ];

  // Excludes trashed
  const all = unvSvc.filterAndSortUniverses(items, unvSvc.DEFAULT_UNIVERSE_FILTERS);
  assert.deepEqual(
    all.map((u) => u.id),
    ['u1', 'u3', 'u2'],
  );

  // Status filter
  assert.deepEqual(
    unvSvc.filterAndSortUniverses(items, { ...unvSvc.DEFAULT_UNIVERSE_FILTERS, status: 'archived' }).map((u) => u.id),
    ['u2'],
  );

  // Genre filter (case-insensitive)
  assert.deepEqual(
    unvSvc.filterAndSortUniverses(items, { ...unvSvc.DEFAULT_UNIVERSE_FILTERS, genre: 'MYSTERY' }).map((u) => u.id),
    ['u1', 'u3'],
  );

  // Search across theme and atmosphere
  assert.deepEqual(
    unvSvc.filterAndSortUniverses(items, { ...unvSvc.DEFAULT_UNIVERSE_FILTERS, search: 'volcanic' }).map((u) => u.id),
    ['u2'],
  );
  assert.deepEqual(
    unvSvc.filterAndSortUniverses(items, { ...unvSvc.DEFAULT_UNIVERSE_FILTERS, search: 'silence' }).map((u) => u.id),
    ['u1'],
  );

  // No results
  assert.deepEqual(
    unvSvc.filterAndSortUniverses(items, { ...unvSvc.DEFAULT_UNIVERSE_FILTERS, search: 'nonexistent-xyz' }),
    [],
  );

  // Sorting modes
  assert.deepEqual(
    unvSvc.filterAndSortUniverses(items, { ...unvSvc.DEFAULT_UNIVERSE_FILTERS, sort: 'updated_asc' }).map((u) => u.id),
    ['u2', 'u3', 'u1'],
  );
  assert.deepEqual(
    unvSvc.filterAndSortUniverses(items, { ...unvSvc.DEFAULT_UNIVERSE_FILTERS, sort: 'created_desc' }).map((u) => u.id),
    ['u3', 'u2', 'u1'],
  );
  assert.deepEqual(
    unvSvc.filterAndSortUniverses(items, { ...unvSvc.DEFAULT_UNIVERSE_FILTERS, sort: 'name_asc' }).map((u) => u.id),
    ['u2', 'u1', 'u3'],
  );
  assert.deepEqual(
    unvSvc.filterAndSortUniverses(items, { ...unvSvc.DEFAULT_UNIVERSE_FILTERS, sort: 'code_asc' }).map((u) => u.id),
    ['u2', 'u1', 'u3'],
  );
});
