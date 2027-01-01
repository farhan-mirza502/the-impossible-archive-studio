import type { IdeaRecord } from '@/domain/schemas';

export type IdeaStatus = IdeaRecord['status'];

export const IDEA_STATUS_ORDER: readonly IdeaStatus[] = [
  'spark',
  'developing',
  'shortlisted',
  'promoted',
  'archived',
] as const;

export const IDEA_STATUS_META: Record<
  IdeaStatus,
  { label: string; shortLabel: string; description: string; badgeClass: string }
> = {
  spark: {
    label: 'Spark',
    shortLabel: 'Spark',
    description: 'Initial concept captured for future review.',
    badgeClass: 'badge',
  },
  developing: {
    label: 'Developing',
    shortLabel: 'Developing',
    description: 'Actively shaping hook, premise, and core notes.',
    badgeClass: 'badge badge--warn',
  },
  shortlisted: {
    label: 'Shortlisted',
    shortLabel: 'Shortlisted',
    description: 'Strong candidate approved for upcoming slate.',
    badgeClass: 'badge badge--brass',
  },
  promoted: {
    label: 'Promoted',
    shortLabel: 'Promoted',
    description: 'Marked ready for Script Room / Episode Production (Stage 4).',
    badgeClass: 'badge badge--ok',
  },
  archived: {
    label: 'Archived',
    shortLabel: 'Archived',
    description: 'Shelved concept kept intact for future reference.',
    badgeClass: 'badge',
  },
};

export type IdeaRatingFilter =
  | 'all'
  | 'unrated'
  | '5'
  | '4+'
  | '3+'
  | '4'
  | '3'
  | '2'
  | '1';

export const IDEA_RATING_FILTER_OPTIONS: ReadonlyArray<{
  value: IdeaRatingFilter;
  label: string;
}> = [
  { value: 'all', label: 'All ratings' },
  { value: '5', label: '5 / 5 only' },
  { value: '4+', label: '4 / 5 and above' },
  { value: '3+', label: '3 / 5 and above' },
  { value: '3', label: '3 / 5 only' },
  { value: '2', label: '2 / 5 only' },
  { value: '1', label: '1 / 5 only' },
  { value: 'unrated', label: 'Unrated' },
];

export type IdeaSortOption =
  | 'updated_desc'
  | 'updated_asc'
  | 'created_desc'
  | 'rating_desc'
  | 'title_asc'
  | 'code_asc';

export const IDEA_SORT_OPTIONS: ReadonlyArray<{
  value: IdeaSortOption;
  label: string;
}> = [
  { value: 'updated_desc', label: 'Recently updated' },
  { value: 'updated_asc', label: 'Least recently updated' },
  { value: 'created_desc', label: 'Newest captured' },
  { value: 'rating_desc', label: 'Highest rating' },
  { value: 'title_asc', label: 'Title (A → Z)' },
  { value: 'code_asc', label: 'Archive ID (ascending)' },
];

export function formatIdeaDate(iso: string): string {
  const parsed = new Date(iso);
  if (Number.isNaN(parsed.getTime())) return iso;
  return parsed.toLocaleString(undefined, {
    year: 'numeric',
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
}

export function formatIdeaDateShort(iso: string): string {
  const parsed = new Date(iso);
  if (Number.isNaN(parsed.getTime())) return iso;
  return parsed.toLocaleDateString(undefined, {
    year: 'numeric',
    month: 'short',
    day: 'numeric',
  });
}
