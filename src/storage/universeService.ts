import { useCallback, useState } from 'react';
import { useLiveQuery } from 'dexie-react-hooks';
import {
  universeEntrySchema,
  universeLinkSchema,
  universeSchema,
  type ApprovalStatus,
  type CanonStatus,
  type ContinuityKind,
  type ContinuityResolutionStatus,
  type EntityType,
  type UniverseEntryCategory,
  type UniverseEntryRecord,
  type UniverseLinkRecord,
  type UniverseLinkRelation,
  type UniverseRecord,
  type UniverseStatus,
} from '@/domain/schemas';
import { db, type TiaStudioDatabase } from './database';
import {
  restoreFromTrash,
  saveRecord,
  softDeleteRecord,
  type SaveRecordResult,
  type TrashRestoreResult,
} from './mutations';
import type { AsyncState } from './repository';

export const DEFAULT_UNIVERSE_LIST_LIMIT = 50;
export const DEFAULT_UNIVERSE_ENTRY_LIMIT = 100;
export const DEFAULT_UNIVERSE_LINK_LIMIT = 100;

export const UNIVERSE_ENTRY_CODE_PREFIX: Record<UniverseEntryCategory, string> = {
  canon: 'CAN',
  rule: 'WRL',
  location: 'LOC',
  organization: 'ORG',
  timeline: 'TIM',
  lore: 'LOR',
  symbol: 'SYM',
  mythology: 'MYT',
  continuity: 'CON',
};

export interface UniverseFormInput {
  archiveCode: string;
  name: string;
  description: string;
  genre: string;
  subgenre: string;
  corePremise: string;
  themes: string[];
  atmosphere: string;
  identityNotes: string;
  status: UniverseStatus;
}

export interface UniverseEntryFormInput {
  universeId: string;
  archiveCode: string;
  title: string;
  category: UniverseEntryCategory;
  subtype: string;
  summary: string;
  details: string;
  canonStatus: CanonStatus;
  approvalStatus: ApprovalStatus;
  eraOrDate: string;
  chronologySortKey: number | null;
  parentEntryId: string | null;
  limitations: string;
  objectives: string;
  continuityKind: ContinuityKind | null;
  resolutionStatus: ContinuityResolutionStatus | null;
  decisionReason: string;
  supersededByEntryId: string | null;
  tags: string[];
}

export interface UniverseLinkFormInput {
  universeId: string;
  targetUniverseId: string | null;
  isCrossUniverse: boolean;
  archiveCode: string;
  sourceEntityType: EntityType;
  sourceId: string;
  targetEntityType: EntityType;
  targetId: string;
  relationType: UniverseLinkRelation;
  canonStatus: CanonStatus;
  notes: string;
}

export type UniverseSortOption = 'updated_desc' | 'updated_asc' | 'title_asc' | 'code_asc' | 'created_desc' | 'chronology_asc';

export interface UniverseEntryFilterCriteria {
  search: string;
  category: 'all' | UniverseEntryCategory;
  canonStatus: 'all' | CanonStatus;
  approvalStatus: 'all' | ApprovalStatus;
  tag: string; // 'all' or specific tag
  subtype: string; // 'all' or specific subtype
  sort: UniverseSortOption;
}

export const DEFAULT_UNIVERSE_ENTRY_FILTERS: UniverseEntryFilterCriteria = {
  search: '',
  category: 'all',
  canonStatus: 'all',
  approvalStatus: 'all',
  tag: 'all',
  subtype: 'all',
  sort: 'updated_desc',
};

export interface ContinuityWarning {
  kind:
    | 'canon_links_deprecated'
    | 'superseded_still_canon'
    | 'open_contradiction'
    | 'duplicate_title';
  severity: 'warn' | 'info';
  entryIds: string[];
  linkIds?: string[];
  message: string;
}

export interface TimelinePartitions {
  ordered: UniverseEntryRecord[];
  undated: UniverseEntryRecord[];
}

function makeEntityId(prefix: string): string {
  if (typeof globalThis.crypto?.randomUUID === 'function') {
    return `${prefix}-${globalThis.crypto.randomUUID()}`;
  }
  return `${prefix}-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
}

export function createUniverseId(): string {
  return makeEntityId('unv');
}

export function createUniverseEntryId(): string {
  return makeEntityId('uen');
}

export function createUniverseLinkId(): string {
  return makeEntityId('ulk');
}

function nextPrefixedCode(
  prefix: string,
  existingRecords: ReadonlyArray<{ archiveCode: string }>,
): string {
  const pattern = new RegExp(`^${prefix}-(\\d+)$`, 'i');
  let maxNumber = 0;
  for (const row of existingRecords) {
    const match = pattern.exec(row.archiveCode.trim());
    if (!match) continue;
    const num = Number.parseInt(match[1], 10);
    if (Number.isFinite(num) && num > maxNumber) {
      maxNumber = num;
    }
  }
  return `${prefix}-${String(maxNumber + 1).padStart(3, '0')}`;
}

/**
 * Generates the next `UNV-XXX` archive code scanning BOTH active and trashed rows.
 */
export function generateNextUniverseArchiveCode(
  existingUniverses: ReadonlyArray<Pick<UniverseRecord, 'archiveCode'>>,
): string {
  return nextPrefixedCode('UNV', existingUniverses);
}

/**
 * Generates the next category-prefixed archive code (e.g., `WRL-001`, `LOC-001`,
 * `ORG-001`, `TIM-001`, `LOR-001`, `CON-001`) scanning BOTH active and trashed rows
 * across the store to prevent code collisions during Trash restoration.
 */
export function generateNextUniverseEntryArchiveCode(
  category: UniverseEntryCategory,
  existingEntries: ReadonlyArray<Pick<UniverseEntryRecord, 'archiveCode'>>,
): string {
  return nextPrefixedCode(UNIVERSE_ENTRY_CODE_PREFIX[category], existingEntries);
}

/**
 * Generates the next `LNK-XXX` archive code scanning BOTH active and trashed rows.
 */
export function generateNextUniverseLinkArchiveCode(
  existingLinks: ReadonlyArray<Pick<UniverseLinkRecord, 'archiveCode'>>,
): string {
  return nextPrefixedCode('LNK', existingLinks);
}

function normalizeStringList(values: ReadonlyArray<string>): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const raw of values) {
    const trimmed = raw.trim();
    if (!trimmed) continue;
    const key = trimmed.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(trimmed);
  }
  return out;
}

export function validateUniverseDraft(
  input: UniverseFormInput,
  metadata: {
    id: string;
    createdAt: string;
    updatedAt: string;
    deletedAt: string | null;
    revision: number;
  },
): { ok: true; record: UniverseRecord } | { ok: false; message: string; fieldErrors: Record<string, string> } {
  const parsed = universeSchema.safeParse({
    id: metadata.id,
    archiveCode: input.archiveCode.trim(),
    name: input.name.trim(),
    description: input.description,
    genre: input.genre.trim(),
    subgenre: input.subgenre.trim(),
    corePremise: input.corePremise,
    themes: normalizeStringList(input.themes),
    atmosphere: input.atmosphere.trim(),
    identityNotes: input.identityNotes,
    status: input.status,
    createdAt: metadata.createdAt,
    updatedAt: metadata.updatedAt,
    deletedAt: metadata.deletedAt,
    revision: metadata.revision,
  });

  if (parsed.success) {
    return { ok: true, record: parsed.data };
  }
  const fieldErrors: Record<string, string> = {};
  for (const issue of parsed.error.issues) {
    const key = String(issue.path[0] ?? 'form');
    if (fieldErrors[key]) continue;
    if (key === 'archiveCode') {
      fieldErrors.archiveCode = 'Archive ID is required (e.g., UNV-001).';
    } else if (key === 'name') {
      fieldErrors.name =
        input.name.trim().length === 0
          ? 'Universe name is required.'
          : 'Universe name must be 160 characters or fewer.';
    } else if (key === 'genre') {
      fieldErrors.genre = 'Genre must be 80 characters or fewer.';
    } else if (key === 'subgenre') {
      fieldErrors.subgenre = 'Subgenre must be 80 characters or fewer.';
    } else if (key === 'atmosphere') {
      fieldErrors.atmosphere = 'Atmosphere must be 400 characters or fewer.';
    } else if (key === 'themes') {
      fieldErrors.themes = 'Each theme must be 60 characters or fewer.';
    } else if (key === 'status') {
      fieldErrors.status = 'Choose a valid universe status (Active or Archived).';
    } else {
      fieldErrors[key] = issue.message;
    }
  }
  return {
    ok: false,
    fieldErrors,
    message: Object.values(fieldErrors)[0] ?? 'Please check the highlighted fields.',
  };
}

export function validateUniverseEntryDraft(
  input: UniverseEntryFormInput,
  metadata: {
    id: string;
    createdAt: string;
    updatedAt: string;
    deletedAt: string | null;
    revision: number;
  },
): { ok: true; record: UniverseEntryRecord } | { ok: false; message: string; fieldErrors: Record<string, string> } {
  const parsed = universeEntrySchema.safeParse({
    id: metadata.id,
    universeId: input.universeId.trim(),
    archiveCode: input.archiveCode.trim(),
    title: input.title.trim(),
    category: input.category,
    subtype: input.subtype.trim(),
    summary: input.summary,
    details: input.details,
    canonStatus: input.canonStatus,
    approvalStatus: input.approvalStatus,
    eraOrDate: input.eraOrDate.trim(),
    chronologySortKey: input.chronologySortKey,
    parentEntryId: input.parentEntryId ? input.parentEntryId.trim() : null,
    limitations: input.limitations,
    objectives: input.objectives,
    continuityKind: input.continuityKind,
    resolutionStatus: input.resolutionStatus,
    decisionReason: input.decisionReason,
    supersededByEntryId: input.supersededByEntryId ? input.supersededByEntryId.trim() : null,
    tags: normalizeStringList(input.tags),
    createdAt: metadata.createdAt,
    updatedAt: metadata.updatedAt,
    deletedAt: metadata.deletedAt,
    revision: metadata.revision,
  });

  if (parsed.success) {
    return { ok: true, record: parsed.data };
  }
  const fieldErrors: Record<string, string> = {};
  for (const issue of parsed.error.issues) {
    const key = String(issue.path[0] ?? 'form');
    if (fieldErrors[key]) continue;
    if (key === 'universeId') {
      fieldErrors.universeId = 'A valid parent universe is required.';
    } else if (key === 'archiveCode') {
      fieldErrors.archiveCode = 'Archive ID is required (e.g., WRL-001, LOC-001).';
    } else if (key === 'title') {
      fieldErrors.title =
        input.title.trim().length === 0
          ? 'Entry title is required.'
          : 'Entry title must be 160 characters or fewer.';
    } else if (key === 'category') {
      fieldErrors.category = 'Choose a valid entry category.';
    } else if (key === 'subtype') {
      fieldErrors.subtype = 'Subtype must be 60 characters or fewer.';
    } else if (key === 'eraOrDate') {
      fieldErrors.eraOrDate = 'Era / date label must be 80 characters or fewer.';
    } else if (key === 'chronologySortKey') {
      fieldErrors.chronologySortKey = 'Chronology sort key must be a finite number (or left blank).';
    } else if (key === 'canonStatus') {
      fieldErrors.canonStatus = 'Choose a valid canon status.';
    } else if (key === 'approvalStatus') {
      fieldErrors.approvalStatus = 'Choose a valid editorial approval status.';
    } else if (key === 'continuityKind') {
      fieldErrors.continuityKind = 'Choose a valid continuity classification.';
    } else if (key === 'resolutionStatus') {
      fieldErrors.resolutionStatus = 'Choose a valid resolution status.';
    } else if (key === 'tags') {
      fieldErrors.tags = 'Each tag must be 60 characters or fewer.';
    } else {
      fieldErrors[key] = issue.message;
    }
  }
  return {
    ok: false,
    fieldErrors,
    message: Object.values(fieldErrors)[0] ?? 'Please check the highlighted fields.',
  };
}

export function validateUniverseLinkDraft(
  input: UniverseLinkFormInput,
  metadata: {
    id: string;
    createdAt: string;
    updatedAt: string;
    deletedAt: string | null;
    revision: number;
  },
): { ok: true; record: UniverseLinkRecord } | { ok: false; message: string; fieldErrors: Record<string, string> } {
  const parsed = universeLinkSchema.safeParse({
    id: metadata.id,
    universeId: input.universeId.trim(),
    targetUniverseId: input.targetUniverseId ? input.targetUniverseId.trim() : null,
    isCrossUniverse: Boolean(input.isCrossUniverse),
    archiveCode: input.archiveCode.trim(),
    sourceEntityType: input.sourceEntityType,
    sourceId: input.sourceId.trim(),
    targetEntityType: input.targetEntityType,
    targetId: input.targetId.trim(),
    relationType: input.relationType,
    canonStatus: input.canonStatus,
    notes: input.notes,
    createdAt: metadata.createdAt,
    updatedAt: metadata.updatedAt,
    deletedAt: metadata.deletedAt,
    revision: metadata.revision,
  });

  if (parsed.success) {
    return { ok: true, record: parsed.data };
  }
  const fieldErrors: Record<string, string> = {};
  for (const issue of parsed.error.issues) {
    const key = String(issue.path[0] ?? 'form');
    if (!fieldErrors[key]) fieldErrors[key] = issue.message;
  }
  return {
    ok: false,
    fieldErrors,
    message: Object.values(fieldErrors)[0] ?? 'Invalid universe relationship record.',
  };
}

const TEXT_COLLATOR = new Intl.Collator(undefined, { sensitivity: 'base' });
const NUMERIC_COLLATOR = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' });

/**
 * Pure deterministic search/filter/sort pipeline scoped strictly to one universe.
 */
export function filterAndSortUniverseEntries(
  entries: ReadonlyArray<UniverseEntryRecord>,
  universeId: string,
  criteria: UniverseEntryFilterCriteria,
): UniverseEntryRecord[] {
  const query = criteria.search.trim().toLowerCase();
  const tagFilter = criteria.tag.trim().toLowerCase();
  const subtypeFilter = criteria.subtype.trim().toLowerCase();

  const filtered = entries.filter((entry) => {
    if (entry.deletedAt !== null) return false;
    if (entry.universeId !== universeId) return false;
    if (criteria.category !== 'all' && entry.category !== criteria.category) return false;
    if (criteria.canonStatus !== 'all' && entry.canonStatus !== criteria.canonStatus) return false;
    if (criteria.approvalStatus !== 'all' && entry.approvalStatus !== criteria.approvalStatus) {
      return false;
    }
    if (tagFilter && tagFilter !== 'all') {
      if (!entry.tags.some((t) => t.trim().toLowerCase() === tagFilter)) return false;
    }
    if (subtypeFilter && subtypeFilter !== 'all') {
      if (entry.subtype.trim().toLowerCase() !== subtypeFilter) return false;
    }
    if (query) {
      const haystack = [
        entry.archiveCode,
        entry.title,
        entry.category,
        entry.subtype,
        entry.summary,
        entry.details,
        entry.eraOrDate,
        entry.limitations,
        entry.objectives,
        entry.decisionReason,
        entry.tags.join(' '),
      ]
        .join('\n')
        .toLowerCase();
      if (!haystack.includes(query)) return false;
    }
    return true;
  });

  const sorted = [...filtered];
  sorted.sort((a, b) => {
    switch (criteria.sort) {
      case 'updated_asc':
        return a.updatedAt.localeCompare(b.updatedAt) || a.archiveCode.localeCompare(b.archiveCode);
      case 'created_desc':
        return b.createdAt.localeCompare(a.createdAt) || a.archiveCode.localeCompare(b.archiveCode);
      case 'title_asc':
        return (
          TEXT_COLLATOR.compare(a.title, b.title) ||
          a.archiveCode.localeCompare(b.archiveCode)
        );
      case 'code_asc':
        return NUMERIC_COLLATOR.compare(a.archiveCode, b.archiveCode);
      case 'chronology_asc': {
        const ak = a.chronologySortKey;
        const bk = b.chronologySortKey;
        if (ak !== null && bk !== null && ak !== bk) return ak - bk;
        if (ak !== null && bk === null) return -1;
        if (ak === null && bk !== null) return 1;
        return (
          NUMERIC_COLLATOR.compare(a.eraOrDate, b.eraOrDate) ||
          a.createdAt.localeCompare(b.createdAt)
        );
      }
      case 'updated_desc':
      default:
        return b.updatedAt.localeCompare(a.updatedAt) || a.archiveCode.localeCompare(b.archiveCode);
    }
  });

  return sorted;
}

/**
 * Deterministic timeline ordering separating events with explicit numeric
 * `chronologySortKey` from undated/approximate events.
 */
export function partitionTimelineEvents(
  entries: ReadonlyArray<UniverseEntryRecord>,
  universeId: string,
): TimelinePartitions {
  const events = entries.filter(
    (e) => e.deletedAt === null && e.universeId === universeId && e.category === 'timeline',
  );
  const ordered = events
    .filter((e) => e.chronologySortKey !== null)
    .sort((a, b) => {
      const diff = (a.chronologySortKey ?? 0) - (b.chronologySortKey ?? 0);
      if (diff !== 0) return diff;
      return (
        a.eraOrDate.localeCompare(b.eraOrDate, undefined, { numeric: true, sensitivity: 'base' }) ||
        a.createdAt.localeCompare(b.createdAt)
      );
    });
  const undated = events
    .filter((e) => e.chronologySortKey === null)
    .sort(
      (a, b) =>
        a.eraOrDate.localeCompare(b.eraOrDate, undefined, { numeric: true, sensitivity: 'base' }) ||
        a.createdAt.localeCompare(b.createdAt),
    );
  return { ordered, undated };
}

/**
 * Pure deterministic continuity warnings for a single universe.
 * Zero AI / external calls — reports only verifiable structural facts.
 */
export function computeUniverseContinuityWarnings(
  universeId: string,
  entries: ReadonlyArray<UniverseEntryRecord>,
  links: ReadonlyArray<UniverseLinkRecord>,
): ContinuityWarning[] {
  const warnings: ContinuityWarning[] = [];
  const activeEntries = entries.filter((e) => e.deletedAt === null && e.universeId === universeId);
  const entryById = new Map(activeEntries.map((e) => [e.id, e]));
  const activeLinks = links.filter(
    (l) => l.deletedAt === null && (l.universeId === universeId || l.targetUniverseId === universeId),
  );

  // 1. Confirmed canon entry linked to a deprecated entry
  for (const link of activeLinks) {
    if (link.sourceEntityType !== 'universe_entry' || link.targetEntityType !== 'universe_entry') {
      continue;
    }
    const src = entryById.get(link.sourceId);
    const tgt = entryById.get(link.targetId);
    if (!src || !tgt) continue;

    if (src.canonStatus === 'confirmed_canon' && tgt.canonStatus === 'deprecated') {
      warnings.push({
        kind: 'canon_links_deprecated',
        severity: 'warn',
        entryIds: [src.id, tgt.id],
        linkIds: [link.id],
        message: `Confirmed canon "${src.title}" (${src.archiveCode}) links to deprecated entry "${tgt.title}" (${tgt.archiveCode}).`,
      });
    } else if (tgt.canonStatus === 'confirmed_canon' && src.canonStatus === 'deprecated') {
      warnings.push({
        kind: 'canon_links_deprecated',
        severity: 'warn',
        entryIds: [tgt.id, src.id],
        linkIds: [link.id],
        message: `Confirmed canon "${tgt.title}" (${tgt.archiveCode}) links to deprecated entry "${src.title}" (${src.archiveCode}).`,
      });
    }
  }

  // 2. Confirmed canon entry with supersededByEntryId populated
  for (const entry of activeEntries) {
    if (entry.canonStatus === 'confirmed_canon' && entry.supersededByEntryId) {
      warnings.push({
        kind: 'superseded_still_canon',
        severity: 'warn',
        entryIds: [entry.id, entry.supersededByEntryId],
        message: `"${entry.title}" (${entry.archiveCode}) is marked Confirmed Canon while pointing to a superseding entry.`,
      });
    }

    // 3. Open potential contradictions (intentionally ignores intentional_mystery!)
    if (
      entry.category === 'continuity' &&
      entry.continuityKind === 'potential_contradiction' &&
      entry.resolutionStatus === 'open'
    ) {
      warnings.push({
        kind: 'open_contradiction',
        severity: 'warn',
        entryIds: [entry.id],
        message: `Open potential contradiction: "${entry.title}" (${entry.archiveCode}).`,
      });
    }
  }

  // 4. Duplicate normalized title within same (universeId, category)
  const byTitleKey = new Map<string, UniverseEntryRecord[]>();
  for (const entry of activeEntries) {
    const key = `${entry.category}::${entry.title.trim().toLowerCase()}`;
    const list = byTitleKey.get(key) ?? [];
    list.push(entry);
    byTitleKey.set(key, list);
  }
  for (const group of byTitleKey.values()) {
    if (group.length > 1) {
      warnings.push({
        kind: 'duplicate_title',
        severity: 'info',
        entryIds: group.map((g) => g.id),
        message: `Multiple active ${group[0].category} entries share the title "${group[0].title}".`,
      });
    }
  }

  return warnings;
}

// =============================================================================
// CRUD operations (strictly routed through Stage 2 mutation layer)
// =============================================================================

export async function createUniverse(
  input: UniverseFormInput,
  options?: { id?: string; database?: TiaStudioDatabase },
): Promise<SaveRecordResult<UniverseRecord>> {
  const now = new Date().toISOString();
  const validated = validateUniverseDraft(input, {
    id: options?.id ?? createUniverseId(),
    createdAt: now,
    updatedAt: now,
    deletedAt: null,
    revision: 1,
  });
  if (!validated.ok) throw new Error(validated.message);
  return saveRecord('universe', validated.record, {
    reason: 'Universe created',
    database: options?.database,
  });
}

export async function updateUniverse(
  existing: UniverseRecord,
  input: UniverseFormInput,
  options?: { reason?: string; database?: TiaStudioDatabase },
): Promise<SaveRecordResult<UniverseRecord>> {
  const now = new Date().toISOString();
  const validated = validateUniverseDraft(input, {
    id: existing.id,
    createdAt: existing.createdAt,
    updatedAt: now,
    deletedAt: existing.deletedAt,
    revision: existing.revision,
  });
  if (!validated.ok) throw new Error(validated.message);
  return saveRecord('universe', validated.record, {
    reason: options?.reason?.trim() || 'Universe updated',
    database: options?.database,
  });
}

export async function createUniverseEntry(
  input: UniverseEntryFormInput,
  options?: { id?: string; database?: TiaStudioDatabase },
): Promise<SaveRecordResult<UniverseEntryRecord>> {
  const now = new Date().toISOString();
  const validated = validateUniverseEntryDraft(input, {
    id: options?.id ?? createUniverseEntryId(),
    createdAt: now,
    updatedAt: now,
    deletedAt: null,
    revision: 1,
  });
  if (!validated.ok) throw new Error(validated.message);
  return saveRecord('universe_entry', validated.record, {
    reason: 'Entry created',
    database: options?.database,
  });
}

export async function updateUniverseEntry(
  existing: UniverseEntryRecord,
  input: UniverseEntryFormInput,
  options?: { reason?: string; database?: TiaStudioDatabase },
): Promise<SaveRecordResult<UniverseEntryRecord>> {
  const now = new Date().toISOString();
  const validated = validateUniverseEntryDraft(input, {
    id: existing.id,
    createdAt: existing.createdAt,
    updatedAt: now,
    deletedAt: existing.deletedAt,
    revision: existing.revision,
  });
  if (!validated.ok) throw new Error(validated.message);
  return saveRecord('universe_entry', validated.record, {
    reason: options?.reason?.trim() || input.decisionReason.trim() || 'Entry updated',
    database: options?.database,
  });
}

export async function createUniverseLink(
  input: UniverseLinkFormInput,
  options?: { id?: string; database?: TiaStudioDatabase },
): Promise<SaveRecordResult<UniverseLinkRecord>> {
  const now = new Date().toISOString();
  const validated = validateUniverseLinkDraft(input, {
    id: options?.id ?? createUniverseLinkId(),
    createdAt: now,
    updatedAt: now,
    deletedAt: null,
    revision: 1,
  });
  if (!validated.ok) throw new Error(validated.message);
  return saveRecord('universe_link', validated.record, {
    reason: 'Relationship created',
    database: options?.database,
  });
}

export async function updateUniverseLink(
  existing: UniverseLinkRecord,
  input: UniverseLinkFormInput,
  options?: { reason?: string; database?: TiaStudioDatabase },
): Promise<SaveRecordResult<UniverseLinkRecord>> {
  const now = new Date().toISOString();
  const validated = validateUniverseLinkDraft(input, {
    id: existing.id,
    createdAt: existing.createdAt,
    updatedAt: now,
    deletedAt: existing.deletedAt,
    revision: existing.revision,
  });
  if (!validated.ok) throw new Error(validated.message);
  return saveRecord('universe_link', validated.record, {
    reason: options?.reason?.trim() || 'Relationship updated',
    database: options?.database,
  });
}

export async function deleteUniverseToTrash(
  id: string,
  options?: { database?: TiaStudioDatabase },
): Promise<UniverseRecord> {
  return (await softDeleteRecord('universe', id, { database: options?.database })) as UniverseRecord;
}

export async function deleteUniverseEntryToTrash(
  id: string,
  options?: { database?: TiaStudioDatabase },
): Promise<UniverseEntryRecord> {
  return (await softDeleteRecord('universe_entry', id, {
    database: options?.database,
  })) as UniverseEntryRecord;
}

export async function deleteUniverseLinkToTrash(
  id: string,
  options?: { database?: TiaStudioDatabase },
): Promise<UniverseLinkRecord> {
  return (await softDeleteRecord('universe_link', id, {
    database: options?.database,
  })) as UniverseLinkRecord;
}

export async function restoreUniverseRecordFromTrash(
  entityType: 'universe' | 'universe_entry' | 'universe_link',
  id: string,
  options?: { database?: TiaStudioDatabase },
): Promise<TrashRestoreResult> {
  return restoreFromTrash(entityType, id, { database: options?.database });
}

// =============================================================================
// Indexed, bounded queries (never scans full DB unnecessarily)
// =============================================================================

function clampListLimit(rawLimit: number | undefined, fallback: number): number {
  const value = rawLimit ?? fallback;
  if (!Number.isFinite(value)) return fallback;
  return Math.max(0, Math.floor(value));
}

export async function listActiveUniverses(
  options?: { limit?: number; database?: TiaStudioDatabase },
): Promise<UniverseRecord[]> {
  const database = options?.database ?? db;
  const limit = clampListLimit(options?.limit, DEFAULT_UNIVERSE_LIST_LIMIT);
  if (limit === 0) return [];
  // Walks `updatedAt` in reverse order and stops once `limit` active rows are collected.
  // IndexedDB cannot index `null`, so soft-deleted rows encountered before `limit` are skipped in-cursor.
  return database.universes
    .orderBy('updatedAt')
    .reverse()
    .filter((r) => r.deletedAt === null)
    .limit(limit)
    .toArray();
}

export async function listEntriesByUniverse(
  universeId: string,
  options?: {
    category?: UniverseEntryCategory;
    limit?: number;
    database?: TiaStudioDatabase;
  },
): Promise<UniverseEntryRecord[]> {
  const database = options?.database ?? db;
  const limit = clampListLimit(options?.limit, DEFAULT_UNIVERSE_ENTRY_LIMIT);
  if (limit === 0) return [];
  const category = options?.category;
  // Scoped strictly to `universeId` via its index; trashed/non-matching rows are filtered in-cursor.
  // Sorting by `updatedAt` happens within that single-universe slice before slicing to `limit`
  // so callers always receive the most recently updated entries (no compound [universeId+updatedAt] index).
  const rows = await database.universeEntries
    .where('universeId')
    .equals(universeId)
    .filter((r) => r.deletedAt === null && (!category || r.category === category))
    .toArray();
  return rows
    .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
    .slice(0, limit);
}

export async function listTimelineEventsByUniverse(
  universeId: string,
  options?: { database?: TiaStudioDatabase },
): Promise<TimelinePartitions> {
  const database = options?.database ?? db;
  // Scoped via `universeId` index; non-timeline and trashed rows are skipped before materializing.
  const rows = await database.universeEntries
    .where('universeId')
    .equals(universeId)
    .filter((r) => r.deletedAt === null && r.category === 'timeline')
    .toArray();
  return partitionTimelineEvents(rows, universeId);
}

export async function listLinksByUniverse(
  universeId: string,
  options?: { limit?: number; database?: TiaStudioDatabase },
): Promise<UniverseLinkRecord[]> {
  const database = options?.database ?? db;
  const limit = clampListLimit(options?.limit, DEFAULT_UNIVERSE_LINK_LIMIT);
  if (limit === 0) return [];
  // Outgoing links use the `universeId` index; incoming cross-universe links use the
  // `targetUniverseId` index (which automatically omits `null` intra-universe links in IndexedDB).
  // Sorting the merged union by `updatedAt` before slicing ensures accurate recency order.
  const [outgoing, incomingCross] = await Promise.all([
    database.universeLinks
      .where('universeId')
      .equals(universeId)
      .filter((r) => r.deletedAt === null)
      .toArray(),
    database.universeLinks
      .where('targetUniverseId')
      .equals(universeId)
      .filter((r) => r.deletedAt === null)
      .toArray(),
  ]);
  const byId = new Map<string, UniverseLinkRecord>();
  for (const row of outgoing) {
    byId.set(row.id, row);
  }
  for (const row of incomingCross) {
    byId.set(row.id, row);
  }
  return Array.from(byId.values())
    .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
    .slice(0, limit);
}

export async function listLinksForRecord(
  entityType: EntityType,
  entityId: string,
  options?: { limit?: number; database?: TiaStudioDatabase },
): Promise<{ outgoing: UniverseLinkRecord[]; incoming: UniverseLinkRecord[] }> {
  const database = options?.database ?? db;
  const limit = clampListLimit(options?.limit, DEFAULT_UNIVERSE_LINK_LIMIT);
  if (limit === 0) return { outgoing: [], incoming: [] };
  const [outgoing, incoming] = await Promise.all([
    database.universeLinks
      .where('[sourceEntityType+sourceId]')
      .equals([entityType, entityId])
      .filter((r) => r.deletedAt === null)
      .limit(limit)
      .toArray(),
    database.universeLinks
      .where('[targetEntityType+targetId]')
      .equals([entityType, entityId])
      .filter((r) => r.deletedAt === null)
      .limit(limit)
      .toArray(),
  ]);
  return { outgoing, incoming };
}

function formatStorageError(err: unknown): string {
  if (err instanceof Error && err.message) return err.message;
  return 'Unable to read Universe Bible data from local IndexedDB storage.';
}

/**
 * Reactive bounded list of active universes with explicit loading/ready/error states.
 */
export function useUniversesList(limit = DEFAULT_UNIVERSE_LIST_LIMIT): AsyncState<UniverseRecord[]> {
  const [attempt, setAttempt] = useState(0);
  const retry = useCallback(() => setAttempt((n) => n + 1), []);

  const result = useLiveQuery(
    async (): Promise<{ ok: true; data: UniverseRecord[] } | { ok: false; error: string }> => {
      try {
        if (typeof indexedDB === 'undefined') {
          return { ok: false, error: 'IndexedDB is unavailable in this browser environment.' };
        }
        const data = await listActiveUniverses({ limit });
        return { ok: true, data };
      } catch (err) {
        return { ok: false, error: formatStorageError(err) };
      }
    },
    [limit, attempt],
  );

  if (result === undefined) return { status: 'loading', data: null, error: null, retry };
  if (!result.ok) return { status: 'error', data: null, error: result.error, retry };
  return { status: 'ready', data: result.data, error: null, retry };
}

/**
 * Reactive bounded list of active entries scoped strictly to one universe.
 */
export function useUniverseEntries(
  universeId: string | undefined,
  options?: { category?: UniverseEntryCategory; limit?: number },
): AsyncState<UniverseEntryRecord[]> {
  const [attempt, setAttempt] = useState(0);
  const retry = useCallback(() => setAttempt((n) => n + 1), []);

  const result = useLiveQuery(
    async (): Promise<
      { ok: true; data: UniverseEntryRecord[] } | { ok: false; error: string }
    > => {
      try {
        if (typeof indexedDB === 'undefined') {
          return { ok: false, error: 'IndexedDB is unavailable in this browser environment.' };
        }
        if (!universeId) return { ok: true, data: [] };
        const data = await listEntriesByUniverse(universeId, options);
        return { ok: true, data };
      } catch (err) {
        return { ok: false, error: formatStorageError(err) };
      }
    },
    [universeId, options?.category, options?.limit, attempt],
  );

  if (result === undefined) return { status: 'loading', data: null, error: null, retry };
  if (!result.ok) return { status: 'error', data: null, error: result.error, retry };
  return { status: 'ready', data: result.data, error: null, retry };
}

// =============================================================================
// M1 — Multiple Universe Management helpers & reactive hooks
// =============================================================================

export type UniverseListSortOption =
  | 'updated_desc'
  | 'updated_asc'
  | 'created_desc'
  | 'name_asc'
  | 'code_asc';

export interface UniverseFilterCriteria {
  search: string;
  status: 'all' | UniverseStatus;
  genre: string; // 'all' or specific genre
  sort: UniverseListSortOption;
}

export const DEFAULT_UNIVERSE_FILTERS: UniverseFilterCriteria = {
  search: '',
  status: 'all',
  genre: 'all',
  sort: 'updated_desc',
};

export interface UniverseLibrarySnapshot {
  universes: UniverseRecord[];
  trashedCount: number;
}

export interface UniverseDetailData {
  universe: UniverseRecord;
  linkedEntryCount: number;
  linkedLinkCount: number;
  linkedIdeaCount: number;
}

export function listUniverseGenres(universes: ReadonlyArray<UniverseRecord>): string[] {
  const byLower = new Map<string, string>();
  for (const universe of universes) {
    const trimmed = universe.genre.trim();
    if (!trimmed) continue;
    const key = trimmed.toLowerCase();
    if (!byLower.has(key)) {
      byLower.set(key, trimmed);
    }
  }
  return Array.from(byLower.values()).sort((a, b) =>
    a.localeCompare(b, undefined, { sensitivity: 'base' }),
  );
}

/**
 * Pure, deterministic search / filter / sort pipeline for Universe Library lists.
 * Always excludes soft-deleted (Trash) universes.
 */
export function filterAndSortUniverses(
  universes: ReadonlyArray<UniverseRecord>,
  criteria: UniverseFilterCriteria,
): UniverseRecord[] {
  const query = criteria.search.trim().toLowerCase();
  const genreFilter = criteria.genre.trim().toLowerCase();

  const filtered = universes.filter((universe) => {
    if (universe.deletedAt !== null) return false;
    if (criteria.status !== 'all' && universe.status !== criteria.status) return false;

    if (genreFilter && genreFilter !== 'all') {
      if (universe.genre.trim().toLowerCase() !== genreFilter) return false;
    }

    if (query) {
      const haystack = [
        universe.archiveCode,
        universe.name,
        universe.description,
        universe.genre,
        universe.subgenre,
        universe.corePremise,
        universe.atmosphere,
        universe.identityNotes,
        ...universe.themes,
      ]
        .join('\n')
        .toLowerCase();
      if (!haystack.includes(query)) return false;
    }

    return true;
  });

  const sorted = [...filtered];
  sorted.sort((a, b) => {
    switch (criteria.sort) {
      case 'updated_asc':
        return a.updatedAt.localeCompare(b.updatedAt) || a.archiveCode.localeCompare(b.archiveCode);
      case 'created_desc':
        return b.createdAt.localeCompare(a.createdAt) || a.archiveCode.localeCompare(b.archiveCode);
      case 'name_asc':
        return (
          a.name.localeCompare(b.name, undefined, { sensitivity: 'base' }) ||
          a.archiveCode.localeCompare(b.archiveCode)
        );
      case 'code_asc':
        return a.archiveCode.localeCompare(b.archiveCode, undefined, {
          numeric: true,
          sensitivity: 'base',
        });
      case 'updated_desc':
      default:
        return b.updatedAt.localeCompare(a.updatedAt) || a.archiveCode.localeCompare(b.archiveCode);
    }
  });

  return sorted;
}

/**
 * Reads all stored universes (active + trashed) for collision-safe `UNV-XXX` code generation.
 */
export async function listAllUniversesForCodeGen(
  database: TiaStudioDatabase = db,
): Promise<UniverseRecord[]> {
  return database.universes.toArray();
}

export async function getUniverseById(
  id: string,
  database: TiaStudioDatabase = db,
): Promise<UniverseRecord | null> {
  const found = await database.universes.get(id);
  return found ?? null;
}

/**
 * Reactive Universe Library hook returning active universes (bounded) and exact
 * trashed universe count in a single readonly IndexedDB transaction.
 */
export function useUniverseLibrarySnapshot(
  limit = DEFAULT_UNIVERSE_LIST_LIMIT,
): AsyncState<UniverseLibrarySnapshot> {
  const [attempt, setAttempt] = useState(0);
  const retry = useCallback(() => setAttempt((n) => n + 1), []);

  const result = useLiveQuery(
    async (): Promise<
      { ok: true; data: UniverseLibrarySnapshot } | { ok: false; error: string }
    > => {
      try {
        if (typeof indexedDB === 'undefined') {
          return { ok: false, error: 'IndexedDB is unavailable in this browser environment.' };
        }
        const safeLimit = clampListLimit(limit, DEFAULT_UNIVERSE_LIST_LIMIT);
        const snapshot = await db.transaction('r', db.universes, async () => {
          const all = await db.universes.orderBy('updatedAt').reverse().toArray();
          const active: UniverseRecord[] = [];
          let trashedCount = 0;
          for (const row of all) {
            if (row.deletedAt === null) {
              if (active.length < safeLimit) active.push(row);
            } else {
              trashedCount += 1;
            }
          }
          return { universes: active, trashedCount };
        });
        return { ok: true, data: snapshot };
      } catch (err) {
        return { ok: false, error: formatStorageError(err) };
      }
    },
    [limit, attempt],
  );

  if (result === undefined) return { status: 'loading', data: null, error: null, retry };
  if (!result.ok) return { status: 'error', data: null, error: result.error, retry };
  return { status: 'ready', data: result.data, error: null, retry };
}

/**
 * Reactive Universe Detail hook returning the stored universe record alongside
 * read-only active linked record counts via indexed queries in one readonly transaction.
 */
export function useUniverseDetail(id: string | undefined): AsyncState<UniverseDetailData | null> {
  const [attempt, setAttempt] = useState(0);
  const retry = useCallback(() => setAttempt((n) => n + 1), []);

  const result = useLiveQuery(
    async (): Promise<
      { ok: true; data: UniverseDetailData | null } | { ok: false; error: string }
    > => {
      try {
        if (typeof indexedDB === 'undefined') {
          return { ok: false, error: 'IndexedDB is unavailable in this browser environment.' };
        }
        if (!id) {
          return { ok: true, data: null };
        }
        const data = await db.transaction(
          'r',
          [db.universes, db.universeEntries, db.universeLinks, db.ideas],
          async () => {
            const universe = await db.universes.get(id);
            if (!universe) return null;

            const [linkedEntryCount, outgoingLinks, incomingLinks, linkedIdeaCount] =
              await Promise.all([
                db.universeEntries
                  .where('universeId')
                  .equals(id)
                  .filter((r) => r.deletedAt === null)
                  .count(),
                db.universeLinks
                  .where('universeId')
                  .equals(id)
                  .filter((r) => r.deletedAt === null)
                  .primaryKeys(),
                db.universeLinks
                  .where('targetUniverseId')
                  .equals(id)
                  .filter((r) => r.deletedAt === null)
                  .primaryKeys(),
                db.ideas
                  .where('universeId')
                  .equals(id)
                  .filter((r) => r.deletedAt === null)
                  .count(),
              ]);

            const uniqueLinkIds = new Set<string>([
              ...outgoingLinks.map(String),
              ...incomingLinks.map(String),
            ]);

            return {
              universe,
              linkedEntryCount,
              linkedLinkCount: uniqueLinkIds.size,
              linkedIdeaCount,
            };
          },
        );
        return { ok: true, data };
      } catch (err) {
        return { ok: false, error: formatStorageError(err) };
      }
    },
    [id, attempt],
  );

  if (result === undefined) return { status: 'loading', data: null, error: null, retry };
  if (!result.ok) return { status: 'error', data: null, error: result.error, retry };
  return { status: 'ready', data: result.data, error: null, retry };
}

// =============================================================================
// M2 — Universe Entry Management helpers & reactive hooks
// =============================================================================

export const UNIVERSE_ENTRIES_PAGE_SIZE = 100;

export interface UniverseEntriesSnapshot {
  universe: UniverseRecord | null;
  entries: UniverseEntryRecord[];
  totalActiveCount: number;
  trashedCount: number;
  canonCount: number;
  provisionalCount: number;
  unresolvedCount: number;
  openContinuityCount: number;
}

export interface RelatedEntrySummary {
  id: string;
  archiveCode: string;
  title: string;
  category: UniverseEntryCategory;
  canonStatus: CanonStatus;
  deletedAt: string | null;
}

export interface UniverseEntryDetailData {
  universe: UniverseRecord | null;
  entry: UniverseEntryRecord | null;
  parentEntry: RelatedEntrySummary | null;
  supersededByEntry: RelatedEntrySummary | null;
  outgoingLinks: UniverseLinkRecord[];
  incomingLinks: UniverseLinkRecord[];
  continuityWarnings: ContinuityWarning[];
}

function summarizeEntry(row: UniverseEntryRecord | undefined): RelatedEntrySummary | null {
  if (!row) return null;
  return {
    id: row.id,
    archiveCode: row.archiveCode,
    title: row.title,
    category: row.category,
    canonStatus: row.canonStatus,
    deletedAt: row.deletedAt,
  };
}

function uniqueSortedCaseInsensitive(values: ReadonlyArray<string>): string[] {
  const byLower = new Map<string, string>();
  for (const raw of values) {
    const trimmed = raw.trim();
    if (!trimmed) continue;
    const key = trimmed.toLowerCase();
    if (!byLower.has(key)) {
      byLower.set(key, trimmed);
    }
  }
  return Array.from(byLower.values()).sort((a, b) =>
    a.localeCompare(b, undefined, { sensitivity: 'base' }),
  );
}

export function listUniverseEntryTags(entries: ReadonlyArray<UniverseEntryRecord>): string[] {
  const tags: string[] = [];
  for (const entry of entries) {
    if (entry.deletedAt !== null) continue;
    for (const tag of entry.tags) tags.push(tag);
  }
  return uniqueSortedCaseInsensitive(tags);
}

export function listUniverseEntrySubtypes(entries: ReadonlyArray<UniverseEntryRecord>): string[] {
  return uniqueSortedCaseInsensitive(
    entries.filter((e) => e.deletedAt === null).map((e) => e.subtype),
  );
}

/**
 * Reads all stored universe entries (active + trashed across all universes)
 * for collision-safe category-prefixed archive code generation.
 */
export async function listAllUniverseEntriesForCodeGen(
  database: TiaStudioDatabase = db,
): Promise<UniverseEntryRecord[]> {
  return database.universeEntries.toArray();
}

export async function getUniverseEntryById(
  id: string,
  database: TiaStudioDatabase = db,
): Promise<UniverseEntryRecord | null> {
  const found = await database.universeEntries.get(id);
  return found ?? null;
}

/**
 * Reactive snapshot of ALL entries scoped strictly to one universe inside a
 * single readonly transaction. Returning all active entries for the universe
 * lets search, filters, sorting, and counts remain exact even past 100 entries,
 * while the directory UI paginates rendering in 100-item increments.
 */
export function useUniverseEntriesSnapshot(
  universeId: string | undefined,
): AsyncState<UniverseEntriesSnapshot> {
  const [attempt, setAttempt] = useState(0);
  const retry = useCallback(() => setAttempt((n) => n + 1), []);

  const result = useLiveQuery(
    async (): Promise<
      { ok: true; data: UniverseEntriesSnapshot } | { ok: false; error: string }
    > => {
      try {
        if (typeof indexedDB === 'undefined') {
          return { ok: false, error: 'IndexedDB is unavailable in this browser environment.' };
        }
        if (!universeId) {
          return {
            ok: true,
            data: {
              universe: null,
              entries: [],
              totalActiveCount: 0,
              trashedCount: 0,
              canonCount: 0,
              provisionalCount: 0,
              unresolvedCount: 0,
              openContinuityCount: 0,
            },
          };
        }
        const data = await db.transaction('r', [db.universes, db.universeEntries], async () => {
          const [universe, allRows] = await Promise.all([
            db.universes.get(universeId),
            db.universeEntries.where('universeId').equals(universeId).toArray(),
          ]);

          const entries: UniverseEntryRecord[] = [];
          let trashedCount = 0;
          let canonCount = 0;
          let provisionalCount = 0;
          let unresolvedCount = 0;
          let openContinuityCount = 0;

          for (const row of allRows) {
            if (row.deletedAt !== null) {
              trashedCount += 1;
              continue;
            }
            entries.push(row);
            if (row.canonStatus === 'confirmed_canon') canonCount += 1;
            else if (row.canonStatus === 'provisional') provisionalCount += 1;
            else if (row.canonStatus === 'unresolved') unresolvedCount += 1;
            if (
              row.category === 'continuity' &&
              row.continuityKind === 'potential_contradiction' &&
              row.resolutionStatus === 'open'
            ) {
              openContinuityCount += 1;
            }
          }

          return {
            universe: universe ?? null,
            entries,
            totalActiveCount: entries.length,
            trashedCount,
            canonCount,
            provisionalCount,
            unresolvedCount,
            openContinuityCount,
          };
        });
        return { ok: true, data };
      } catch (err) {
        return { ok: false, error: formatStorageError(err) };
      }
    },
    [universeId, attempt],
  );

  if (result === undefined) return { status: 'loading', data: null, error: null, retry };
  if (!result.ok) return { status: 'error', data: null, error: result.error, retry };
  return { status: 'ready', data: result.data, error: null, retry };
}

/**
 * Reactive detail loader for a single universe entry, returning read-only
 * parent/superseding summaries, indexed relationships, and deterministic
 * continuity warnings scoped to this entry.
 */
export function useUniverseEntryDetail(
  universeId: string | undefined,
  entryId: string | undefined,
): AsyncState<UniverseEntryDetailData> {
  const [attempt, setAttempt] = useState(0);
  const retry = useCallback(() => setAttempt((n) => n + 1), []);

  const result = useLiveQuery(
    async (): Promise<
      { ok: true; data: UniverseEntryDetailData } | { ok: false; error: string }
    > => {
      try {
        if (typeof indexedDB === 'undefined') {
          return { ok: false, error: 'IndexedDB is unavailable in this browser environment.' };
        }
        if (!universeId || !entryId) {
          return {
            ok: true,
            data: {
              universe: null,
              entry: null,
              parentEntry: null,
              supersededByEntry: null,
              outgoingLinks: [],
              incomingLinks: [],
              continuityWarnings: [],
            },
          };
        }

        const data = await db.transaction(
          'r',
          [db.universes, db.universeEntries, db.universeLinks],
          async () => {
            const [universe, universeEntries, outgoingLinks, incomingLinks] = await Promise.all([
              db.universes.get(universeId),
              db.universeEntries.where('universeId').equals(universeId).toArray(),
              db.universeLinks
                .where('[sourceEntityType+sourceId]')
                .equals(['universe_entry', entryId])
                .filter((r) => r.deletedAt === null)
                .toArray(),
              db.universeLinks
                .where('[targetEntityType+targetId]')
                .equals(['universe_entry', entryId])
                .filter((r) => r.deletedAt === null)
                .toArray(),
            ]);

            const entryById = new Map(universeEntries.map((r) => [r.id, r]));
            const entry = entryById.get(entryId) ?? null;
            if (!entry) {
              return {
                universe: universe ?? null,
                entry: null,
                parentEntry: null,
                supersededByEntry: null,
                outgoingLinks: [],
                incomingLinks: [],
                continuityWarnings: [],
              };
            }

            const relevantLinks = [...outgoingLinks, ...incomingLinks];
            const warnings =
              entry.deletedAt === null
                ? computeUniverseContinuityWarnings(universeId, universeEntries, relevantLinks).filter(
                    (w) => w.entryIds.includes(entry.id),
                  )
                : [];

            return {
              universe: universe ?? null,
              entry,
              parentEntry: entry.parentEntryId ? summarizeEntry(entryById.get(entry.parentEntryId)) : null,
              supersededByEntry: entry.supersededByEntryId
                ? summarizeEntry(entryById.get(entry.supersededByEntryId))
                : null,
              outgoingLinks,
              incomingLinks,
              continuityWarnings: warnings,
            };
          },
        );
        return { ok: true, data };
      } catch (err) {
        return { ok: false, error: formatStorageError(err) };
      }
    },
    [universeId, entryId, attempt],
  );

  if (result === undefined) return { status: 'loading', data: null, error: null, retry };
  if (!result.ok) return { status: 'error', data: null, error: result.error, retry };
  return { status: 'ready', data: result.data, error: null, retry };
}


