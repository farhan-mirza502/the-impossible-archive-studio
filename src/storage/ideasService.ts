import { useCallback, useState } from 'react';
import { useLiveQuery } from 'dexie-react-hooks';
import { ideaSchema, type EpisodeRecord, type IdeaRecord } from '@/domain/schemas';
import type {
  IdeaRatingFilter,
  IdeaSortOption,
  IdeaStatus,
} from '@/features/ideas/ideaMeta';
import { db, type TiaStudioDatabase } from './database';
import {
  restoreFromTrash,
  saveRecord,
  softDeleteRecord,
  type SaveRecordResult,
  type TrashRestoreResult,
} from './mutations';
import type { AsyncState } from './repository';

export interface IdeaFormInput {
  universeId?: string | null;
  archiveCode: string;
  title: string;
  genre: string;
  hook: string;
  premise: string;
  rating: number | null;
  status: IdeaStatus;
  notes: string;
}

export interface IdeaFilterCriteria {
  search: string;
  status: 'all' | IdeaStatus;
  genre: string; // 'all' or specific genre
  rating: IdeaRatingFilter;
  sort: IdeaSortOption;
}

export const DEFAULT_IDEA_FILTERS: IdeaFilterCriteria = {
  search: '',
  status: 'all',
  genre: 'all',
  rating: 'all',
  sort: 'updated_desc',
};

export type IdeaFieldErrors = Partial<Record<keyof IdeaFormInput, string>>;

export type IdeaValidationResult =
  | { ok: true; record: IdeaRecord }
  | { ok: false; fieldErrors: IdeaFieldErrors; message: string };

export interface IdeaDetailData {
  idea: IdeaRecord;
  linkedEpisodes: EpisodeRecord[];
}

export interface IdeasListSnapshot {
  ideas: IdeaRecord[];
  trashedCount: number;
}

const ARCHIVE_CODE_PATTERN = /^IDEA-(\d+)$/i;

export function createIdeaId(): string {
  if (typeof globalThis.crypto?.randomUUID === 'function') {
    return `idea-${globalThis.crypto.randomUUID()}`;
  }
  return `idea-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
}

/**
 * Computes the next sequential `IDEA-XXX` archive code across all stored ideas
 * (including trashed rows so new concepts do not reuse a trashed code).
 */
export function generateNextIdeaArchiveCode(
  existingIdeas: ReadonlyArray<Pick<IdeaRecord, 'archiveCode'>>,
): string {
  let maxNumber = 0;
  for (const row of existingIdeas) {
    const match = ARCHIVE_CODE_PATTERN.exec(row.archiveCode.trim());
    if (!match) continue;
    const num = Number.parseInt(match[1], 10);
    if (Number.isFinite(num) && num > maxNumber) {
      maxNumber = num;
    }
  }
  return `IDEA-${String(maxNumber + 1).padStart(3, '0')}`;
}

/**
 * Normalizes and validates an idea form payload strictly against the Zod
 * `ideaSchema`. Preserves optional nullable `universeId` (default `null`).
 */
export function validateIdeaDraft(
  input: IdeaFormInput,
  metadata: {
    id: string;
    createdAt: string;
    updatedAt: string;
    deletedAt: string | null;
    revision: number;
  },
): IdeaValidationResult {
  const normalized = {
    id: metadata.id,
    universeId:
      typeof input.universeId === 'string' && input.universeId.trim()
        ? input.universeId.trim()
        : null,
    archiveCode: input.archiveCode.trim(),
    title: input.title.trim(),
    genre: input.genre.trim(),
    hook: input.hook.trim(),
    premise: input.premise,
    rating: input.rating,
    status: input.status,
    notes: input.notes,
    createdAt: metadata.createdAt,
    updatedAt: metadata.updatedAt,
    deletedAt: metadata.deletedAt,
    revision: metadata.revision,
  };

  const parsed = ideaSchema.safeParse(normalized);
  if (parsed.success) {
    return { ok: true, record: parsed.data };
  }

  const fieldErrors: IdeaFieldErrors = {};
  for (const issue of parsed.error.issues) {
    const rawKey = String(issue.path[0] ?? '');
    if (!rawKey || fieldErrors[rawKey as keyof IdeaFormInput]) continue;

    if (rawKey === 'archiveCode') {
      fieldErrors.archiveCode = 'Archive ID is required (e.g., IDEA-001).';
    } else if (rawKey === 'title') {
      fieldErrors.title =
        normalized.title.length === 0
          ? 'Title is required.'
          : 'Title must be 160 characters or fewer.';
    } else if (rawKey === 'genre') {
      fieldErrors.genre = 'Genre must be 60 characters or fewer.';
    } else if (rawKey === 'hook') {
      fieldErrors.hook = 'Hook must be 400 characters or fewer.';
    } else if (rawKey === 'rating') {
      fieldErrors.rating = 'Rating must be a whole number between 1 and 5 (or unrated).';
    } else if (rawKey === 'status') {
      fieldErrors.status = 'Choose a valid development status.';
    } else {
      fieldErrors[rawKey as keyof IdeaFormInput] = issue.message;
    }
  }

  const firstMessage =
    Object.values(fieldErrors)[0] ??
    parsed.error.issues[0]?.message ??
    'Please check the highlighted fields.';

  return { ok: false, fieldErrors, message: firstMessage };
}

/**
 * Extracts unique, sorted, non-empty genres from real stored ideas.
 */
export function listIdeaGenres(ideas: ReadonlyArray<IdeaRecord>): string[] {
  const byLower = new Map<string, string>();
  for (const idea of ideas) {
    const trimmed = idea.genre.trim();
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
 * Pure, deterministic search / filter / sort pipeline for Idea Vault lists.
 */
export function filterAndSortIdeas(
  ideas: ReadonlyArray<IdeaRecord>,
  criteria: IdeaFilterCriteria,
): IdeaRecord[] {
  const query = criteria.search.trim().toLowerCase();
  const genreFilter = criteria.genre.trim().toLowerCase();

  const filtered = ideas.filter((idea) => {
    if (idea.deletedAt !== null) return false;
    if (criteria.status !== 'all' && idea.status !== criteria.status) return false;

    if (genreFilter && genreFilter !== 'all') {
      if (idea.genre.trim().toLowerCase() !== genreFilter) return false;
    }

    if (criteria.rating === 'unrated') {
      if (idea.rating !== null) return false;
    } else if (criteria.rating === '4+') {
      if (idea.rating === null || idea.rating < 4) return false;
    } else if (criteria.rating === '3+') {
      if (idea.rating === null || idea.rating < 3) return false;
    } else if (criteria.rating !== 'all') {
      const target = Number.parseInt(criteria.rating, 10);
      if (idea.rating !== target) return false;
    }

    if (query) {
      const haystack = [
        idea.archiveCode,
        idea.title,
        idea.genre,
        idea.hook,
        idea.premise,
        idea.notes,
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
      case 'rating_desc': {
        const ra = a.rating ?? -1;
        const rb = b.rating ?? -1;
        if (rb !== ra) return rb - ra;
        return b.updatedAt.localeCompare(a.updatedAt) || a.title.localeCompare(b.title);
      }
      case 'title_asc':
        return (
          a.title.localeCompare(b.title, undefined, { sensitivity: 'base' }) ||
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

export async function listAllIdeasForCodeGen(database: TiaStudioDatabase = db): Promise<IdeaRecord[]> {
  return database.ideas.toArray();
}

export async function listActiveIdeas(database: TiaStudioDatabase = db): Promise<IdeaRecord[]> {
  const rows = await database.ideas.toArray();
  return rows.filter((r) => r.deletedAt === null);
}

export async function getIdeaById(
  id: string,
  database: TiaStudioDatabase = db,
): Promise<IdeaRecord | null> {
  const found = await database.ideas.get(id);
  return found ?? null;
}

/**
 * Creates a new idea strictly through the Stage 2 `saveRecord()` mutation layer
 * (Zod validation, duplicate active `archiveCode` guard, activity logging, mutex).
 */
export async function createIdea(
  input: IdeaFormInput,
  options?: {
    id?: string;
    database?: TiaStudioDatabase;
  },
): Promise<SaveRecordResult<IdeaRecord>> {
  const now = new Date().toISOString();
  const id = options?.id ?? createIdeaId();
  const validated = validateIdeaDraft(input, {
    id,
    createdAt: now,
    updatedAt: now,
    deletedAt: null,
    revision: 1,
  });

  if (!validated.ok) {
    throw new Error(validated.message);
  }

  return saveRecord('idea', validated.record, {
    reason: 'Initial capture',
    database: options?.database,
  });
}

/**
 * Updates an existing idea strictly through the Stage 2 `saveRecord()` mutation
 * layer (no-op suppression, automatic revision snapshot, revision increment,
 * duplicate active `archiveCode` guard, activity logging, mutex).
 */
export async function updateIdea(
  existing: IdeaRecord,
  input: IdeaFormInput,
  options?: {
    reason?: string;
    database?: TiaStudioDatabase;
  },
): Promise<SaveRecordResult<IdeaRecord>> {
  const now = new Date().toISOString();
  const validated = validateIdeaDraft(
    {
      ...input,
      universeId:
        input.universeId === undefined ? (existing.universeId ?? null) : input.universeId,
    },
    {
      id: existing.id,
      createdAt: existing.createdAt,
      updatedAt: now,
      deletedAt: existing.deletedAt,
      revision: existing.revision,
    },
  );

  if (!validated.ok) {
    throw new Error(validated.message);
  }

  return saveRecord('idea', validated.record, {
    reason: options?.reason?.trim() || 'Idea updated',
    database: options?.database,
  });
}

/**
 * Moves an idea into the existing Stage 2 Trash system (`softDeleteRecord`).
 * Blocks with `DependentRecordsError` if active episodes reference this idea.
 */
export async function deleteIdeaToTrash(
  id: string,
  options?: { database?: TiaStudioDatabase },
): Promise<IdeaRecord> {
  return (await softDeleteRecord('idea', id, { database: options?.database })) as IdeaRecord;
}

/**
 * Restores a trashed idea strictly through the existing Stage 2 recovery layer.
 */
export async function restoreIdeaFromTrash(
  id: string,
  options?: { database?: TiaStudioDatabase },
): Promise<TrashRestoreResult> {
  return restoreFromTrash('idea', id, { database: options?.database });
}

function formatStorageError(err: unknown): string {
  if (err instanceof Error && err.message) return err.message;
  return 'Unable to read ideas from local IndexedDB storage.';
}

/**
 * Reactive Idea Vault list hook with explicit loading, ready, and error states.
 */
export function useIdeasList(): AsyncState<IdeasListSnapshot> {
  const [attempt, setAttempt] = useState(0);
  const retry = useCallback(() => setAttempt((n) => n + 1), []);

  const result = useLiveQuery(
    async (): Promise<
      { ok: true; data: IdeasListSnapshot } | { ok: false; error: string }
    > => {
      try {
        if (typeof indexedDB === 'undefined') {
          return { ok: false, error: 'IndexedDB is unavailable in this browser environment.' };
        }
        const rows = await db.ideas.toArray();
        const ideas = rows.filter((r) => r.deletedAt === null);
        const trashedCount = rows.length - ideas.length;
        return { ok: true, data: { ideas, trashedCount } };
      } catch (err) {
        return { ok: false, error: formatStorageError(err) };
      }
    },
    [attempt],
  );

  if (result === undefined) {
    return { status: 'loading', data: null, error: null, retry };
  }
  if (!result.ok) {
    return { status: 'error', data: null, error: result.error, retry };
  }
  return { status: 'ready', data: result.data, error: null, retry };
}

/**
 * Reactive Idea detail hook reading the record and any active linked episodes.
 */
export function useIdeaDetail(id: string | undefined): AsyncState<IdeaDetailData | null> {
  const [attempt, setAttempt] = useState(0);
  const retry = useCallback(() => setAttempt((n) => n + 1), []);

  const result = useLiveQuery(
    async (): Promise<
      { ok: true; data: IdeaDetailData | null } | { ok: false; error: string }
    > => {
      try {
        if (typeof indexedDB === 'undefined') {
          return { ok: false, error: 'IndexedDB is unavailable in this browser environment.' };
        }
        if (!id) {
          return { ok: true, data: null };
        }
        const idea = await db.ideas.get(id);
        if (!idea) {
          return { ok: true, data: null };
        }
        const allEpisodes = await db.episodes.toArray();
        const linkedEpisodes = allEpisodes.filter(
          (ep) => ep.deletedAt === null && ep.ideaId === idea.id,
        );
        return { ok: true, data: { idea, linkedEpisodes } };
      } catch (err) {
        return { ok: false, error: formatStorageError(err) };
      }
    },
    [id, attempt],
  );

  if (result === undefined) {
    return { status: 'loading', data: null, error: null, retry };
  }
  if (!result.ok) {
    return { status: 'error', data: null, error: result.error, retry };
  }
  return { status: 'ready', data: result.data, error: null, retry };
}
