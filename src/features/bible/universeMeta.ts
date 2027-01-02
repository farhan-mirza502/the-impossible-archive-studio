import type { UniverseStatus } from '@/domain/schemas';
import type { UniverseListSortOption } from '@/storage/universeService';

export const UNIVERSE_STATUS_ORDER: readonly UniverseStatus[] = ['active', 'archived'] as const;

export const UNIVERSE_STATUS_META: Record<
  UniverseStatus,
  { label: string; shortLabel: string; description: string; badgeClass: string }
> = {
  active: {
    label: 'Active',
    shortLabel: 'Active',
    description: 'Currently open for worldbuilding and story development.',
    badgeClass: 'badge badge--brass',
  },
  archived: {
    label: 'Archived',
    shortLabel: 'Archived',
    description: 'Kept read-safe for reference without removing linked records.',
    badgeClass: 'badge',
  },
};

export const UNIVERSE_SORT_OPTIONS: ReadonlyArray<{
  value: UniverseListSortOption;
  label: string;
}> = [
  { value: 'updated_desc', label: 'Recently updated' },
  { value: 'updated_asc', label: 'Least recently updated' },
  { value: 'created_desc', label: 'Newest created' },
  { value: 'name_asc', label: 'Name (A → Z)' },
  { value: 'code_asc', label: 'Archive ID (ascending)' },
];

export function formatUniverseDate(iso: string): string {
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

export function formatUniverseDateShort(iso: string): string {
  const parsed = new Date(iso);
  if (Number.isNaN(parsed.getTime())) return iso;
  return parsed.toLocaleDateString(undefined, {
    year: 'numeric',
    month: 'short',
    day: 'numeric',
  });
}
