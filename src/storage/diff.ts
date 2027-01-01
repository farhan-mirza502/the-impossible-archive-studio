import { canonicalizeJson } from './backupFormat';

export interface FieldDiffEntry {
  field: string;
  label: string;
  before: string;
  after: string;
  kind: 'changed' | 'added' | 'removed';
}

const IGNORED_CONTENT_FIELDS = new Set(['updatedAt', 'revision']);

function formatFieldLabel(key: string): string {
  return key
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .replace(/_/g, ' ')
    .replace(/^\w/, (c) => c.toUpperCase());
}

function formatDiffValue(value: unknown): string {
  if (value === undefined) return '—';
  if (value === null) return 'Empty (null)';
  if (typeof value === 'boolean') return value ? 'Yes' : 'No';
  if (typeof value === 'number') return String(value);
  if (typeof value === 'string') {
    if (value.length === 0) return 'Empty';
    return value.length > 400 ? `${value.slice(0, 400)}… (${value.length} chars)` : value;
  }
  if (Array.isArray(value)) {
    if (value.length === 0) return 'Empty list';
    const serialized = JSON.stringify(value);
    return serialized.length > 400 ? `${serialized.slice(0, 400)}… (${value.length} items)` : serialized;
  }
  const serialized = JSON.stringify(value);
  return serialized.length > 400 ? `${serialized.slice(0, 400)}…` : serialized;
}

/**
 * Compares two entity record snapshots field-by-field for mobile-friendly
 * vertical before/after inspection (no horizontal scrolling required).
 */
export function computeRecordDiff(
  previous: Record<string, unknown>,
  next: Record<string, unknown>,
  options?: { includeMetadata?: boolean },
): FieldDiffEntry[] {
  const keys = Array.from(new Set([...Object.keys(previous), ...Object.keys(next)])).sort();
  const entries: FieldDiffEntry[] = [];

  for (const key of keys) {
    if (!options?.includeMetadata && IGNORED_CONTENT_FIELDS.has(key)) continue;

    const hasPrev = Object.prototype.hasOwnProperty.call(previous, key);
    const hasNext = Object.prototype.hasOwnProperty.call(next, key);
    const prevVal = previous[key];
    const nextVal = next[key];

    const prevCanonical = hasPrev ? canonicalizeJson(prevVal) : undefined;
    const nextCanonical = hasNext ? canonicalizeJson(nextVal) : undefined;

    if (prevCanonical === nextCanonical) continue;

    entries.push({
      field: key,
      label: formatFieldLabel(key),
      before: formatDiffValue(prevVal),
      after: formatDiffValue(nextVal),
      kind: !hasPrev ? 'added' : !hasNext ? 'removed' : 'changed',
    });
  }

  return entries;
}

/**
 * Determines whether two versions of a record have meaningful content differences
 * (ignoring `updatedAt` and `revision` so no-op saves never create duplicate snapshots).
 */
export function hasMeaningfulRecordChange(
  previous: Record<string, unknown>,
  next: Record<string, unknown>,
): boolean {
  return computeRecordDiff(previous, next, { includeMetadata: false }).length > 0;
}
