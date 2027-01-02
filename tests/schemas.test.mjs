import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { build } from 'esbuild';

const TS_Z = '2026-12-30T16:30:00.000Z';
const TS_Z_NO_MS = '2026-12-30T16:30:00Z';
const TS_PLUS = '2026-12-30T22:00:00+05:30';
const TS_MINUS = '2026-12-30T08:30:00-08:00';

const BASE = {
  id: 'rec-001',
  archiveCode: 'TIA-001',
  createdAt: TS_Z,
  updatedAt: TS_Z,
};

let tmpDir;
let schemas;
let workflow;

before(async () => {
  tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tia-schema-tests-'));
  const schemasOut = path.join(tmpDir, 'schemas.mjs');
  const workflowOut = path.join(tmpDir, 'workflow.mjs');

  await build({
    entryPoints: ['src/domain/schemas.ts'],
    bundle: true,
    platform: 'node',
    format: 'esm',
    outfile: schemasOut,
    logLevel: 'silent',
  });

  await build({
    entryPoints: ['src/domain/workflow.ts'],
    bundle: true,
    platform: 'node',
    format: 'esm',
    outfile: workflowOut,
    logLevel: 'silent',
  });

  schemas = await import(schemasOut);
  workflow = await import(workflowOut);
});

after(() => {
  if (tmpDir) {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

describe('Schema version', () => {
  it('sets ARCHIVE_SCHEMA_VERSION to 2 while preserving v1 constant', () => {
    assert.equal(schemas.ARCHIVE_SCHEMA_VERSION, 2);
    assert.equal(schemas.LEGACY_ARCHIVE_SCHEMA_VERSION_V1, 1);
  });
});

describe('isoTimestampSchema', () => {
  it('accepts Z and positive/negative timezone offsets', () => {
    assert.equal(schemas.isoTimestampSchema.safeParse(TS_Z).success, true);
    assert.equal(schemas.isoTimestampSchema.safeParse(TS_Z_NO_MS).success, true);
    assert.equal(schemas.isoTimestampSchema.safeParse(TS_PLUS).success, true);
    assert.equal(schemas.isoTimestampSchema.safeParse(TS_MINUS).success, true);
  });

  it('rejects timestamps missing offset, date-only values, and invalid dates', () => {
    assert.equal(schemas.isoTimestampSchema.safeParse('2026-12-30T16:30:00').success, false);
    assert.equal(schemas.isoTimestampSchema.safeParse('2026-12-30').success, false);
    assert.equal(schemas.isoTimestampSchema.safeParse('2026-13-45T00:00:00Z').success, false);
    assert.equal(schemas.isoTimestampSchema.safeParse('not-a-timestamp').success, false);
    assert.equal(schemas.isoTimestampSchema.safeParse('').success, false);
  });
});

describe('baseRecordSchema', () => {
  it('applies nullable/default fields and accepts soft-delete timestamps', () => {
    const parsed = schemas.baseRecordSchema.parse(BASE);
    assert.equal(parsed.deletedAt, null);
    assert.equal(parsed.revision, 1);

    const softDeleted = schemas.baseRecordSchema.parse({
      ...BASE,
      deletedAt: TS_PLUS,
      revision: 3,
    });
    assert.equal(softDeleted.deletedAt, TS_PLUS);
    assert.equal(softDeleted.revision, 3);
  });

  it('enforces safe integer revision >= 1 and non-empty identifiers', () => {
    assert.equal(schemas.baseRecordSchema.safeParse({ ...BASE, id: '' }).success, false);
    assert.equal(schemas.baseRecordSchema.safeParse({ ...BASE, archiveCode: '' }).success, false);
    assert.equal(schemas.baseRecordSchema.safeParse({ ...BASE, revision: 0 }).success, false);
    assert.equal(schemas.baseRecordSchema.safeParse({ ...BASE, revision: -1 }).success, false);
    assert.equal(schemas.baseRecordSchema.safeParse({ ...BASE, revision: 1.5 }).success, false);
    assert.equal(schemas.baseRecordSchema.safeParse({ ...BASE, revision: Number.NaN }).success, false);
    assert.equal(schemas.baseRecordSchema.safeParse({ ...BASE, revision: Number.POSITIVE_INFINITY }).success, false);
    assert.equal(
      schemas.baseRecordSchema.safeParse({ ...BASE, revision: Number.MAX_SAFE_INTEGER + 1 }).success,
      false,
    );
  });
});

describe('approvalStatusSchema', () => {
  it('accepts all valid approval statuses and rejects unknown ones', () => {
    for (const status of ['draft', 'pending_review', 'changes_requested', 'approved']) {
      assert.equal(schemas.approvalStatusSchema.safeParse(status).success, true);
    }
    assert.equal(schemas.approvalStatusSchema.safeParse('published').success, false);
  });
});

describe('ideaSchema', () => {
  it('applies defaults and validates rating integer boundaries', () => {
    const minimal = schemas.ideaSchema.parse({ ...BASE, title: 'Glass Archive' });
    assert.equal(minimal.genre, '');
    assert.equal(minimal.hook, '');
    assert.equal(minimal.premise, '');
    assert.equal(minimal.rating, null);
    assert.equal(minimal.status, 'spark');
    assert.equal(minimal.notes, '');

    assert.equal(schemas.ideaSchema.safeParse({ ...BASE, title: 'Min', rating: 1 }).success, true);
    assert.equal(schemas.ideaSchema.safeParse({ ...BASE, title: 'Max', rating: 5 }).success, true);
    assert.equal(schemas.ideaSchema.safeParse({ ...BASE, title: 'Zero', rating: 0 }).success, false);
    assert.equal(schemas.ideaSchema.safeParse({ ...BASE, title: 'High', rating: 6 }).success, false);
    assert.equal(schemas.ideaSchema.safeParse({ ...BASE, title: 'Float', rating: 3.5 }).success, false);
    assert.equal(schemas.ideaSchema.safeParse({ ...BASE, title: '' }).success, false);
    assert.equal(schemas.ideaSchema.safeParse({ ...BASE, title: 'x'.repeat(161) }).success, false);
    assert.equal(schemas.ideaSchema.safeParse({ ...BASE, title: 'Ok', genre: 'x'.repeat(61) }).success, false);
    assert.equal(schemas.ideaSchema.safeParse({ ...BASE, title: 'Ok', hook: 'x'.repeat(401) }).success, false);
    assert.equal(schemas.ideaSchema.safeParse({ ...BASE, title: 'Ok', status: 'invalid' }).success, false);
  });
});

describe('universeEntrySchema', () => {
  it('accepts all categories, defaults canonStatus to provisional, and preserves legacy v1 schema', () => {
    for (const category of [
      'canon',
      'rule',
      'location',
      'organization',
      'timeline',
      'lore',
      'symbol',
      'mythology',
      'continuity',
    ]) {
      assert.equal(
        schemas.universeEntrySchema.safeParse({ ...BASE, universeId: 'unv-1', title: 'Entry', category }).success,
        true,
      );
    }
    assert.equal(
      schemas.universeEntrySchema.safeParse({ ...BASE, title: 'Missing Universe', category: 'rule' }).success,
      false,
    );
    const first = schemas.universeEntrySchema.parse({
      ...BASE,
      universeId: 'unv-1',
      title: 'Law 1',
      category: 'rule',
      approvalStatus: 'approved',
    });
    const second = schemas.universeEntrySchema.parse({
      ...BASE,
      universeId: 'unv-1',
      title: 'Law 2',
      category: 'rule',
    });
    first.tags.push('immutable');
    assert.deepEqual(second.tags, []);
    assert.equal(first.approvalStatus, 'approved');
    assert.equal(first.canonStatus, 'provisional'); // Never infer confirmed_canon!
    assert.equal(second.approvalStatus, 'draft');
    assert.equal(
      schemas.universeEntrySchema.safeParse({ ...BASE, universeId: 'unv-1', title: 'Bad', category: 'unknown' }).success,
      false,
    );

    // Legacy v1 schema still accepts historical Stage 1–3 records without universeId
    assert.equal(
      schemas.legacyUniverseEntryV1Schema.safeParse({
        ...BASE,
        title: 'Legacy Entry',
        category: 'canon',
        approvalStatus: 'approved',
      }).success,
      true,
    );
  });
});

describe('characterRelationshipSchema & characterSchema', () => {
  it('validates character records, nested relationships, and nullable Drive metadata', () => {
    const rel = schemas.characterRelationshipSchema.parse({
      targetCharacterId: 'char-2',
      relation: 'Mentor',
    });
    assert.equal(rel.notes, '');
    assert.equal(
      schemas.characterRelationshipSchema.safeParse({ targetCharacterId: '', relation: 'Mentor' }).success,
      false,
    );
    assert.equal(
      schemas.characterRelationshipSchema.safeParse({ targetCharacterId: 'c2', relation: 'x'.repeat(81) }).success,
      false,
    );

    const char = schemas.characterSchema.parse({ ...BASE, name: 'The Archivist' });
    assert.equal(char.driveReferenceFileId, null);
    assert.equal(char.driveReferenceUrl, '');
    assert.deepEqual(char.relationships, []);
    assert.equal(char.approvalStatus, 'draft');
    assert.equal(schemas.characterSchema.safeParse({ ...BASE, name: '' }).success, false);
  });
});

describe('scriptSchema', () => {
  it('validates nullable episodeId and estimatedDurationSec integer bounds', () => {
    const script = schemas.scriptSchema.parse({ ...BASE, title: 'Draft 1' });
    assert.equal(script.episodeId, null);
    assert.equal(script.estimatedDurationSec, null);
    assert.equal(script.approvalStatus, 'draft');

    assert.equal(
      schemas.scriptSchema.safeParse({ ...BASE, title: 'D', estimatedDurationSec: 0 }).success,
      true,
    );
    assert.equal(
      schemas.scriptSchema.safeParse({ ...BASE, title: 'D', estimatedDurationSec: -1 }).success,
      false,
    );
    assert.equal(
      schemas.scriptSchema.safeParse({ ...BASE, title: 'D', estimatedDurationSec: 12.5 }).success,
      false,
    );
  });
});

describe('sceneSchema & qcChecklistItemSchema', () => {
  it('validates scene order >= 1 integer and checklist defaults', () => {
    const scene = schemas.sceneSchema.parse({ id: 'sc-1', order: 1, title: 'Opening Vault' });
    assert.deepEqual(scene.shots, []);
    assert.deepEqual(scene.assetIds, []);
    assert.equal(schemas.sceneSchema.safeParse({ id: 'sc-1', order: 0, title: 'Bad' }).success, false);
    assert.equal(schemas.sceneSchema.safeParse({ id: 'sc-1', order: 1.2, title: 'Bad' }).success, false);

    const qc = schemas.qcChecklistItemSchema.parse({ id: 'qc-1', label: 'Audio levels checked' });
    assert.equal(qc.checked, false);
    assert.equal(schemas.qcChecklistItemSchema.safeParse({ id: '', label: 'Bad' }).success, false);
  });
});

describe('episodeSchema', () => {
  it('accepts all 11 workflow stages and rejects unknown or prototype keys', () => {
    const defaults = schemas.episodeSchema.parse({ ...BASE, title: 'Episode 1' });
    assert.equal(defaults.stage, 'Idea');
    assert.equal(defaults.narrationStatus, 'not_started');
    assert.equal(defaults.editingStatus, 'not_started');
    assert.equal(defaults.targetPublishDate, null);

    for (const stage of workflow.WORKFLOW_STAGES) {
      assert.equal(
        schemas.episodeSchema.safeParse({ ...BASE, title: 'Ep', stage }).success,
        true,
        `Stage ${stage} should be valid`,
      );
    }

    assert.equal(schemas.episodeSchema.safeParse({ ...BASE, title: 'Ep', stage: 'Unknown' }).success, false);
    assert.equal(schemas.episodeSchema.safeParse({ ...BASE, title: 'Ep', stage: '__proto__' }).success, false);
    assert.equal(
      schemas.episodeSchema.safeParse({ ...BASE, title: 'Ep', narrationStatus: 'done' }).success,
      false,
    );
  });
});

describe('assetSchema', () => {
  it('accepts valid Drive URLs and all asset types, rejects malformed URLs', () => {
    for (const assetType of ['image', 'audio', 'video', 'reference_sheet', 'document', 'other']) {
      const parsed = schemas.assetSchema.parse({
        ...BASE,
        title: 'Asset',
        assetType,
        driveUrl: 'https://drive.google.com/file/d/1AbC_xyz/view',
      });
      assert.equal(parsed.driveFileId, null);
    }
    assert.equal(
      schemas.assetSchema.safeParse({
        ...BASE,
        title: 'Bad URL',
        assetType: 'image',
        driveUrl: 'not-a-url',
      }).success,
      false,
    );
    assert.equal(
      schemas.assetSchema.safeParse({
        ...BASE,
        title: 'Empty URL',
        assetType: 'image',
        driveUrl: '',
      }).success,
      false,
    );
  });
});

describe('promptSchema & publishingRecordSchema', () => {
  it('validates prompt categories and publishing platforms/statuses', () => {
    for (const category of ['image', 'character_consistency', 'environment', 'motion']) {
      assert.equal(
        schemas.promptSchema.safeParse({ ...BASE, title: 'Prompt', category }).success,
        true,
      );
    }
    assert.equal(schemas.promptSchema.safeParse({ ...BASE, title: 'Bad', category: 'audio' }).success, false);

    for (const platform of ['youtube', 'instagram', 'facebook']) {
      const pub = schemas.publishingRecordSchema.parse({ ...BASE, episodeId: 'ep-1', platform });
      assert.equal(pub.uploadStatus, 'draft');
      assert.equal(pub.publishDate, null);
    }
    assert.equal(
      schemas.publishingRecordSchema.safeParse({ ...BASE, episodeId: 'ep-1', platform: 'tiktok' }).success,
      false,
    );
    assert.equal(
      schemas.publishingRecordSchema.safeParse({ ...BASE, episodeId: '', platform: 'youtube' }).success,
      false,
    );
  });
});

describe('analyticsRecordSchema', () => {
  it('enforces integer counts, non-negative durations, and 0..100 percentages', () => {
    const parsed = schemas.analyticsRecordSchema.parse({
      ...BASE,
      episodeId: 'ep-1',
      platform: 'youtube',
      recordedForDate: '2026-12-30',
      views: 0,
      averageViewDurationSec: 42.5,
      viewedPercent: 72.4,
      swipedPercent: 27.6,
    });
    assert.equal(parsed.subscribersGained, 0);
    assert.equal(parsed.commentsCount, 0);

    const defaults = schemas.analyticsRecordSchema.parse({
      ...BASE,
      episodeId: 'ep-1',
      platform: 'instagram',
      recordedForDate: '2026-12-30',
    });
    assert.equal(defaults.averageViewDurationSec, null);
    assert.equal(defaults.viewedPercent, null);
    assert.equal(defaults.swipedPercent, null);

    const baseAnalytics = { ...BASE, episodeId: 'ep-1', platform: 'facebook', recordedForDate: '2026-12-30' };
    assert.equal(schemas.analyticsRecordSchema.safeParse({ ...baseAnalytics, views: -1 }).success, false);
    assert.equal(schemas.analyticsRecordSchema.safeParse({ ...baseAnalytics, views: 10.5 }).success, false);
    assert.equal(schemas.analyticsRecordSchema.safeParse({ ...baseAnalytics, subscribersGained: -1 }).success, false);
    assert.equal(schemas.analyticsRecordSchema.safeParse({ ...baseAnalytics, commentsCount: 1.5 }).success, false);
    assert.equal(schemas.analyticsRecordSchema.safeParse({ ...baseAnalytics, averageViewDurationSec: -0.1 }).success, false);
    assert.equal(schemas.analyticsRecordSchema.safeParse({ ...baseAnalytics, viewedPercent: -0.1 }).success, false);
    assert.equal(schemas.analyticsRecordSchema.safeParse({ ...baseAnalytics, viewedPercent: 100.1 }).success, false);
    assert.equal(schemas.analyticsRecordSchema.safeParse({ ...baseAnalytics, swipedPercent: 101 }).success, false);
  });
});

describe('entityTypeSchema, revisionSnapshotSchema, activityEventSchema & studioMetaSchema', () => {
  it('validates entity types, revision snapshots, activity events, and studio metadata', () => {
    const entityTypes = [
      'idea',
      'universe_entry',
      'character',
      'script',
      'episode',
      'asset',
      'prompt',
      'publishing_record',
      'analytics_record',
    ];
    for (const t of entityTypes) {
      assert.equal(schemas.entityTypeSchema.safeParse(t).success, true);
    }
    assert.equal(schemas.entityTypeSchema.safeParse('unknown').success, false);

    const rev = schemas.revisionSnapshotSchema.parse({
      id: 'rev-1',
      entityType: 'idea',
      entityId: 'rec-001',
      revision: 1,
      snapshotJson: '{}',
      createdAt: TS_Z,
    });
    assert.equal(rev.reason, 'save');
    assert.equal(
      schemas.revisionSnapshotSchema.safeParse({
        id: 'rev-1',
        entityType: 'idea',
        entityId: 'rec-001',
        revision: 0,
        snapshotJson: '{}',
        createdAt: TS_Z,
      }).success,
      false,
    );
    assert.equal(
      schemas.revisionSnapshotSchema.safeParse({
        id: 'rev-1',
        entityType: 'idea',
        entityId: 'rec-001',
        revision: 1,
        snapshotJson: '{',
        createdAt: TS_Z,
      }).success,
      false,
    );

    const act = schemas.activityEventSchema.parse({
      id: 'act-1',
      entityType: 'episode',
      entityId: 'ep-1',
      action: 'stage_changed',
      summary: 'Moved to Review',
      createdAt: TS_MINUS,
    });
    assert.equal(act.archiveCode, '');
    assert.equal(
      schemas.activityEventSchema.parse({
        id: 'act-soft',
        entityType: 'idea',
        entityId: 'idea-1',
        action: 'soft_deleted',
        summary: 'Moved to Trash',
        createdAt: TS_Z,
      }).action,
      'soft_deleted',
    );
    assert.equal(
      schemas.activityEventSchema.parse({
        id: 'act-perm',
        entityType: 'idea',
        entityId: 'idea-1',
        action: 'permanently_deleted',
        summary: 'Permanently deleted from Trash',
        createdAt: TS_Z,
      }).action,
      'permanently_deleted',
    );
    assert.equal(
      schemas.activityEventSchema.safeParse({
        id: 'act-1',
        entityType: 'episode',
        entityId: 'ep-1',
        action: 'invalid',
        summary: 'Bad',
        createdAt: TS_Z,
      }).success,
      false,
    );

    const meta = schemas.studioMetaSchema.parse({
      key: 'primary',
      schemaVersion: 1,
      updatedAt: TS_Z,
    });
    assert.equal(meta.lastBackupAt, null);
    assert.equal(meta.lastBackupRecordCount, null);
    assert.equal(meta.driveRootFolder, '/THE_IMPOSSIBLE_ARCHIVE');
    assert.equal(
      schemas.studioMetaSchema.safeParse({ key: 'secondary', schemaVersion: 1, updatedAt: TS_Z }).success,
      false,
    );
    assert.equal(
      schemas.studioMetaSchema.safeParse({ key: 'primary', schemaVersion: 1.5, updatedAt: TS_Z }).success,
      false,
    );
    assert.equal(
      schemas.studioMetaSchema.safeParse({
        key: 'primary',
        schemaVersion: 1,
        lastBackupRecordCount: -1,
        updatedAt: TS_Z,
      }).success,
      false,
    );
  });
});

describe('Stage 1 stored-data compatibility', () => {
  it('validates previously persisted Stage 1 studioMeta, idea, script, and episode records unchanged', () => {
    const storedMeta = {
      key: 'primary',
      schemaVersion: 1,
      lastBackupAt: null,
      lastBackupRecordCount: null,
      driveRootFolder: '/THE_IMPOSSIBLE_ARCHIVE',
      updatedAt: '2026-12-29T16:13:50.748Z',
    };
    const storedIdea = {
      id: 'audit-idea-1',
      archiveCode: 'IDEA-001',
      title: 'Audit Idea',
      genre: 'Mystery',
      hook: '',
      premise: '',
      rating: 4,
      status: 'spark',
      notes: '',
      createdAt: '2026-12-29T16:13:50.748Z',
      updatedAt: '2026-12-29T16:13:50.748Z',
      deletedAt: null,
      revision: 1,
    };
    const storedSoftDeletedIdea = {
      ...storedIdea,
      id: 'audit-idea-deleted',
      archiveCode: 'IDEA-002',
      rating: null,
      status: 'archived',
      deletedAt: '2026-12-29T16:13:50.748Z',
    };
    const storedEpisode = {
      id: 'audit-ep-1',
      archiveCode: 'EP-001',
      title: 'Audit Episode In Review',
      stage: 'Review',
      ideaId: 'audit-idea-1',
      scriptId: null,
      approvalStatus: 'pending_review',
      targetPublishDate: null,
      narrationStatus: 'not_started',
      editingStatus: 'not_started',
      scenes: [],
      qcChecklist: [],
      notes: '',
      createdAt: '2026-12-29T16:13:50.748Z',
      updatedAt: '2026-12-29T16:13:50.748Z',
      deletedAt: null,
      revision: 1,
    };
    const storedScript = {
      id: 'audit-scr-1',
      archiveCode: 'SCR-001',
      title: 'Audit Script',
      episodeId: 'audit-ep-1',
      body: '',
      narration: '',
      editorialFeedback: '',
      approvalStatus: 'draft',
      estimatedDurationSec: null,
      createdAt: '2026-12-29T16:13:50.748Z',
      updatedAt: '2026-12-29T16:13:50.748Z',
      deletedAt: null,
      revision: 1,
    };

    assert.deepEqual(schemas.studioMetaSchema.parse(storedMeta), storedMeta);
    assert.deepEqual(schemas.ideaSchema.parse(storedIdea), { ...storedIdea, universeId: null });
    assert.deepEqual(schemas.ideaSchema.parse(storedSoftDeletedIdea), {
      ...storedSoftDeletedIdea,
      universeId: null,
    });
    assert.deepEqual(schemas.episodeSchema.parse(storedEpisode), storedEpisode);
    assert.deepEqual(schemas.scriptSchema.parse(storedScript), storedScript);
  });
});

describe('Stage 4 M0 schemas (canonStatus, universe, universeLink)', () => {
  it('validates canonStatusSchema, universeSchema, and universeLinkSchema boundaries', () => {
    for (const cs of ['confirmed_canon', 'provisional', 'deprecated', 'unresolved']) {
      assert.equal(schemas.canonStatusSchema.safeParse(cs).success, true);
    }
    assert.equal(schemas.canonStatusSchema.safeParse('approved').success, false);

    const universe = schemas.universeSchema.parse({ ...BASE, name: 'The Glass Meridian' });
    assert.equal(universe.status, 'active');
    assert.deepEqual(universe.themes, []);
    assert.equal(schemas.universeSchema.safeParse({ ...BASE, name: '' }).success, false);

    const link = schemas.universeLinkSchema.parse({
      ...BASE,
      universeId: 'unv-1',
      sourceEntityType: 'universe_entry',
      sourceId: 'uen-1',
      targetEntityType: 'idea',
      targetId: 'idea-1',
      relationType: 'references',
    });
    assert.equal(link.isCrossUniverse, false);
    assert.equal(link.targetUniverseId, null);
    assert.equal(link.canonStatus, 'provisional');
    assert.equal(schemas.SYMMETRIC_UNIVERSE_LINK_RELATIONS.has('associated_with'), true);
    assert.equal(schemas.SYMMETRIC_UNIVERSE_LINK_RELATIONS.has('opposes'), true);
    assert.equal(schemas.SYMMETRIC_UNIVERSE_LINK_RELATIONS.has('contradicts'), true);
    assert.equal(schemas.SYMMETRIC_UNIVERSE_LINK_RELATIONS.has('located_in'), false);
    assert.equal(
      schemas.universeLinkSchema.safeParse({
        ...BASE,
        universeId: '',
        sourceEntityType: 'universe_entry',
        sourceId: 'uen-1',
        targetEntityType: 'universe_entry',
        targetId: 'uen-2',
        relationType: 'located_in',
      }).success,
      false,
    );
  });
});
