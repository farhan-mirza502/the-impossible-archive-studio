import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { build } from 'esbuild';

let tmpDir;
let svc;

const BASE_META = {
  id: 'idea-test-1',
  createdAt: '2027-01-01T10:00:00.000Z',
  updatedAt: '2027-01-01T10:00:00.000Z',
  deletedAt: null,
  revision: 1,
};

function makeIdea(overrides = {}) {
  return {
    id: 'idea-1',
    archiveCode: 'IDEA-001',
    title: 'The Quiet Vault',
    genre: 'Mystery',
    hook: 'Every clock inside Vault 9 runs backwards.',
    premise: 'An archivist discovers a ledger that predicts tomorrow.',
    rating: 4,
    status: 'spark',
    notes: 'Consider rain-slick alley lighting.',
    createdAt: '2027-01-01T10:00:00.000Z',
    updatedAt: '2027-01-01T10:00:00.000Z',
    deletedAt: null,
    revision: 1,
    ...overrides,
  };
}

before(async () => {
  tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tia-s3-unit-'));
  const outPath = path.join(tmpDir, 'ideasService.mjs');
  await build({
    entryPoints: ['src/storage/ideasService.ts'],
    bundle: true,
    platform: 'node',
    format: 'esm',
    alias: { '@': path.resolve('src') },
    outfile: outPath,
    logLevel: 'silent',
  });
  svc = await import(outPath);
});

after(() => {
  if (tmpDir) fs.rmSync(tmpDir, { recursive: true, force: true });
});

describe('generateNextIdeaArchiveCode', () => {
  it('starts at IDEA-001 for an empty vault', () => {
    assert.equal(svc.generateNextIdeaArchiveCode([]), 'IDEA-001');
  });

  it('increments past the highest IDEA-XXX code including trashed entries and ignores custom codes', () => {
    assert.equal(
      svc.generateNextIdeaArchiveCode([
        { archiveCode: 'IDEA-001' },
        { archiveCode: 'IDEA-007' },
        { archiveCode: 'CONCEPT-Z' },
        { archiveCode: 'idea-003' },
      ]),
      'IDEA-008',
    );
    assert.equal(svc.generateNextIdeaArchiveCode([{ archiveCode: 'IDEA-999' }]), 'IDEA-1000');
  });
});

describe('validateIdeaDraft', () => {
  it('accepts valid minimal and full ideas and trims whitespace', () => {
    const res = svc.validateIdeaDraft(
      {
        archiveCode: '  IDEA-001  ',
        title: '  The Seventh Bell  ',
        genre: '  Gothic Mystery ',
        hook: '  Nobody remembers who hung the bell. ',
        premise: 'A village forgets one day every year.',
        rating: 5,
        status: 'shortlisted',
        notes: 'Keep narration slow.',
      },
      BASE_META,
    );
    assert.equal(res.ok, true);
    assert.equal(res.record.archiveCode, 'IDEA-001');
    assert.equal(res.record.title, 'The Seventh Bell');
    assert.equal(res.record.genre, 'Gothic Mystery');
    assert.equal(res.record.hook, 'Nobody remembers who hung the bell.');
    assert.equal(res.record.rating, 5);
  });

  it('rejects empty title, empty archiveCode, oversized fields, and out-of-range ratings', () => {
    const emptyTitle = svc.validateIdeaDraft(
      {
        archiveCode: 'IDEA-001',
        title: '   ',
        genre: '',
        hook: '',
        premise: '',
        rating: null,
        status: 'spark',
        notes: '',
      },
      BASE_META,
    );
    assert.equal(emptyTitle.ok, false);
    assert.ok(emptyTitle.fieldErrors.title);

    const badFields = svc.validateIdeaDraft(
      {
        archiveCode: '  ',
        title: 'x'.repeat(161),
        genre: 'g'.repeat(61),
        hook: 'h'.repeat(401),
        premise: '',
        rating: 6,
        status: 'spark',
        notes: '',
      },
      BASE_META,
    );
    assert.equal(badFields.ok, false);
    assert.ok(badFields.fieldErrors.archiveCode);
    assert.ok(badFields.fieldErrors.title);
    assert.ok(badFields.fieldErrors.genre);
    assert.ok(badFields.fieldErrors.hook);
    assert.ok(badFields.fieldErrors.rating);

    const floatRating = svc.validateIdeaDraft(
      {
        archiveCode: 'IDEA-002',
        title: 'Float Test',
        genre: '',
        hook: '',
        premise: '',
        rating: 3.5,
        status: 'spark',
        notes: '',
      },
      BASE_META,
    );
    assert.equal(floatRating.ok, false);
    assert.ok(floatRating.fieldErrors.rating);
  });
});

describe('listIdeaGenres', () => {
  it('deduplicates case-insensitively, ignores blanks, and sorts alphabetically', () => {
    const genres = svc.listIdeaGenres([
      makeIdea({ id: '1', genre: 'Mystery' }),
      makeIdea({ id: '2', genre: 'mystery' }),
      makeIdea({ id: '3', genre: '' }),
      makeIdea({ id: '4', genre: 'Cosmic Horror' }),
      makeIdea({ id: '5', genre: '  Sci-Fi  ' }),
    ]);
    assert.deepEqual(genres, ['Cosmic Horror', 'Mystery', 'Sci-Fi']);
  });
});

describe('filterAndSortIdeas', () => {
  const sample = [
    makeIdea({
      id: 'i1',
      archiveCode: 'IDEA-001',
      title: 'Beta Clock',
      genre: 'Mystery',
      hook: 'Reverse pendulum',
      status: 'spark',
      rating: 3,
      createdAt: '2027-01-01T08:00:00.000Z',
      updatedAt: '2027-01-01T10:00:00.000Z',
    }),
    makeIdea({
      id: 'i2',
      archiveCode: 'IDEA-002',
      title: 'Alpha Fog',
      genre: 'Horror',
      hook: 'Fog eats streetlamps',
      status: 'shortlisted',
      rating: 5,
      createdAt: '2027-01-01T09:00:00.000Z',
      updatedAt: '2027-01-01T12:00:00.000Z',
    }),
    makeIdea({
      id: 'i3',
      archiveCode: 'IDEA-010',
      title: 'Gamma Echo',
      genre: 'mystery',
      hook: 'A radio station from 1924',
      premise: 'Lighthouse keeper records future broadcasts.',
      notes: 'Use foghorn ambience.',
      status: 'developing',
      rating: null,
      createdAt: '2027-01-01T11:00:00.000Z',
      updatedAt: '2027-01-01T11:00:00.000Z',
    }),
    makeIdea({
      id: 'i4',
      archiveCode: 'IDEA-004',
      title: 'Trashed Concept',
      status: 'archived',
      deletedAt: '2027-01-01T12:30:00.000Z',
    }),
  ];

  it('excludes trashed ideas and filters by status, genre, rating, and full-text search', () => {
    const all = svc.filterAndSortIdeas(sample, svc.DEFAULT_IDEA_FILTERS);
    assert.deepEqual(
      all.map((i) => i.id),
      ['i2', 'i3', 'i1'],
    );

    assert.deepEqual(
      svc.filterAndSortIdeas(sample, { ...svc.DEFAULT_IDEA_FILTERS, status: 'shortlisted' }).map((i) => i.id),
      ['i2'],
    );
    assert.deepEqual(
      svc.filterAndSortIdeas(sample, { ...svc.DEFAULT_IDEA_FILTERS, genre: 'Mystery' }).map((i) => i.id),
      ['i3', 'i1'],
    );
    assert.deepEqual(
      svc.filterAndSortIdeas(sample, { ...svc.DEFAULT_IDEA_FILTERS, rating: 'unrated' }).map((i) => i.id),
      ['i3'],
    );
    assert.deepEqual(
      svc.filterAndSortIdeas(sample, { ...svc.DEFAULT_IDEA_FILTERS, rating: '4+' }).map((i) => i.id),
      ['i2'],
    );
    assert.deepEqual(
      svc.filterAndSortIdeas(sample, { ...svc.DEFAULT_IDEA_FILTERS, search: 'foghorn' }).map((i) => i.id),
      ['i3'],
    );
    assert.deepEqual(
      svc.filterAndSortIdeas(sample, { ...svc.DEFAULT_IDEA_FILTERS, search: 'idea-002' }).map((i) => i.id),
      ['i2'],
    );
  });

  it('sorts deterministically across all sort modes', () => {
    assert.deepEqual(
      svc.filterAndSortIdeas(sample, { ...svc.DEFAULT_IDEA_FILTERS, sort: 'updated_asc' }).map((i) => i.id),
      ['i1', 'i3', 'i2'],
    );
    assert.deepEqual(
      svc.filterAndSortIdeas(sample, { ...svc.DEFAULT_IDEA_FILTERS, sort: 'created_desc' }).map((i) => i.id),
      ['i3', 'i2', 'i1'],
    );
    assert.deepEqual(
      svc.filterAndSortIdeas(sample, { ...svc.DEFAULT_IDEA_FILTERS, sort: 'rating_desc' }).map((i) => i.id),
      ['i2', 'i1', 'i3'],
    );
    assert.deepEqual(
      svc.filterAndSortIdeas(sample, { ...svc.DEFAULT_IDEA_FILTERS, sort: 'title_asc' }).map((i) => i.id),
      ['i2', 'i1', 'i3'],
    );
    assert.deepEqual(
      svc.filterAndSortIdeas(sample, { ...svc.DEFAULT_IDEA_FILTERS, sort: 'code_asc' }).map((i) => i.id),
      ['i1', 'i2', 'i3'],
    );
  });
});
