import type {
  ApprovalStatus,
  CanonStatus,
  ContinuityKind,
  ContinuityResolutionStatus,
  UniverseEntryCategory,
} from '@/domain/schemas';
import type { UniverseSortOption } from '@/storage/universeService';

export const ENTRY_CATEGORY_ORDER: readonly UniverseEntryCategory[] = [
  'canon',
  'rule',
  'location',
  'organization',
  'timeline',
  'lore',
  'symbol',
  'mythology',
  'continuity',
] as const;

export interface EntryCategoryMeta {
  label: string;
  shortLabel: string;
  prefix: string;
  description: string;
  subtypePlaceholder: string;
  showLimitations: boolean;
  showObjectives: boolean;
  showEraOrDate: boolean;
  showChronology: boolean;
  showContinuity: boolean;
}

export const ENTRY_CATEGORY_META: Record<UniverseEntryCategory, EntryCategoryMeta> = {
  canon: {
    label: 'Canon',
    shortLabel: 'Canon',
    prefix: 'CAN',
    description: 'Core established facts and anchor truths of this universe.',
    subtypePlaceholder: 'e.g., Core Fact, Origin Truth',
    showLimitations: false,
    showObjectives: false,
    showEraOrDate: true,
    showChronology: false,
    showContinuity: false,
  },
  rule: {
    label: 'World Rule',
    shortLabel: 'Rule',
    prefix: 'WRL',
    description: 'Physical, technological, supernatural, or social laws and their limits.',
    subtypePlaceholder: 'e.g., Physical Law, Supernatural Rule',
    showLimitations: true,
    showObjectives: false,
    showEraOrDate: false,
    showChronology: false,
    showContinuity: false,
  },
  location: {
    label: 'Location',
    shortLabel: 'Location',
    prefix: 'LOC',
    description: 'Countries, cities, buildings, regions, and fictional environments.',
    subtypePlaceholder: 'e.g., City, Facility, Region',
    showLimitations: false,
    showObjectives: false,
    showEraOrDate: true,
    showChronology: false,
    showContinuity: false,
  },
  organization: {
    label: 'Organization',
    shortLabel: 'Org',
    prefix: 'ORG',
    description: 'Institutions, secret orders, corporations, and factions.',
    subtypePlaceholder: 'e.g., Secret Order, Institution',
    showLimitations: true,
    showObjectives: true,
    showEraOrDate: true,
    showChronology: false,
    showContinuity: false,
  },
  timeline: {
    label: 'Timeline Event',
    shortLabel: 'Timeline',
    prefix: 'TIM',
    description: 'Historical events, eras, turning points, and consequences.',
    subtypePlaceholder: 'e.g., Historical Event, Era',
    showLimitations: false,
    showObjectives: false,
    showEraOrDate: true,
    showChronology: true,
    showContinuity: false,
  },
  lore: {
    label: 'Lore & Concept',
    shortLabel: 'Lore',
    prefix: 'LOR',
    description: 'Terminology, technologies, artifacts, and recurring fictional concepts.',
    subtypePlaceholder: 'e.g., Artifact, Terminology, Tech',
    showLimitations: true,
    showObjectives: false,
    showEraOrDate: true,
    showChronology: false,
    showContinuity: false,
  },
  symbol: {
    label: 'Symbol',
    shortLabel: 'Symbol',
    prefix: 'SYM',
    description: 'Recurring visual motifs, emblems, signals, and archival markers.',
    subtypePlaceholder: 'e.g., Emblem, Motif, Signal',
    showLimitations: false,
    showObjectives: false,
    showEraOrDate: false,
    showChronology: false,
    showContinuity: false,
  },
  mythology: {
    label: 'Mythology',
    shortLabel: 'Mythology',
    prefix: 'MYT',
    description: 'In-world myths, legends, folklore, and contested oral histories.',
    subtypePlaceholder: 'e.g., Legend, Folklore, Prophecy',
    showLimitations: false,
    showObjectives: false,
    showEraOrDate: true,
    showChronology: false,
    showContinuity: false,
  },
  continuity: {
    label: 'Continuity Note',
    shortLabel: 'Continuity',
    prefix: 'CON',
    description: 'Facts to preserve, open questions, contradictions, and intentional mysteries.',
    subtypePlaceholder: 'e.g., Canon Decision, Retcon Note',
    showLimitations: false,
    showObjectives: false,
    showEraOrDate: false,
    showChronology: false,
    showContinuity: true,
  },
};

export const CANON_STATUS_ORDER: readonly CanonStatus[] = [
  'confirmed_canon',
  'provisional',
  'unresolved',
  'deprecated',
] as const;

export const CANON_STATUS_META: Record<
  CanonStatus,
  { label: string; shortLabel: string; description: string; badgeClass: string }
> = {
  confirmed_canon: {
    label: 'Confirmed Canon',
    shortLabel: 'Confirmed',
    description: 'Officially established fact inside the universe. Stories must not contradict it.',
    badgeClass: 'badge badge--brass',
  },
  provisional: {
    label: 'Provisional',
    shortLabel: 'Provisional',
    description: 'Working worldbuilding still under development; not yet permanently locked.',
    badgeClass: 'badge badge--warn',
  },
  unresolved: {
    label: 'Unresolved',
    shortLabel: 'Unresolved',
    description: 'Open question or decision awaiting explicit canonical confirmation.',
    badgeClass: 'badge',
  },
  deprecated: {
    label: 'Deprecated',
    shortLabel: 'Deprecated',
    description: 'No longer valid canon. Preserved strictly for historical reference.',
    badgeClass: 'badge badge--error',
  },
};

export const APPROVAL_STATUS_ORDER: readonly ApprovalStatus[] = [
  'draft',
  'pending_review',
  'changes_requested',
  'approved',
] as const;

export const APPROVAL_STATUS_META: Record<
  ApprovalStatus,
  { label: string; shortLabel: string; description: string; badgeClass: string }
> = {
  draft: {
    label: 'Draft',
    shortLabel: 'Draft',
    description: 'Editorial writing is still in progress.',
    badgeClass: 'badge',
  },
  pending_review: {
    label: 'Pending Review',
    shortLabel: 'In Review',
    description: 'Awaiting editorial review (tracked on Command Center).',
    badgeClass: 'badge badge--warn',
  },
  changes_requested: {
    label: 'Changes Requested',
    shortLabel: 'Changes Req.',
    description: 'Needs editorial revision before sign-off.',
    badgeClass: 'badge badge--error',
  },
  approved: {
    label: 'Approved',
    shortLabel: 'Approved',
    description: 'Editorial text approved. Does NOT automatically promote Canon Status.',
    badgeClass: 'badge badge--ok',
  },
};

export const CONTINUITY_KIND_ORDER: readonly ContinuityKind[] = [
  'must_preserve',
  'open_question',
  'potential_contradiction',
  'intentional_mystery',
  'canonical_decision',
] as const;

export const CONTINUITY_KIND_META: Record<
  ContinuityKind,
  { label: string; description: string }
> = {
  must_preserve: {
    label: 'Must Preserve',
    description: 'Critical detail writers must never accidentally break.',
  },
  open_question: {
    label: 'Open Question',
    description: 'Worldbuilding question awaiting an answer.',
  },
  potential_contradiction: {
    label: 'Potential Contradiction',
    description: 'Possible inconsistency flagged for manual review.',
  },
  intentional_mystery: {
    label: 'Intentional Mystery',
    description: 'Deliberately unanswered — excluded from contradiction warnings.',
  },
  canonical_decision: {
    label: 'Canonical Decision',
    description: 'Documented choice explaining why canon changed or settled.',
  },
};

export const RESOLUTION_STATUS_ORDER: readonly ContinuityResolutionStatus[] = [
  'open',
  'resolved',
  'accepted_mystery',
] as const;

export const RESOLUTION_STATUS_META: Record<
  ContinuityResolutionStatus,
  { label: string; badgeClass: string }
> = {
  open: { label: 'Open', badgeClass: 'badge badge--warn' },
  resolved: { label: 'Resolved', badgeClass: 'badge badge--ok' },
  accepted_mystery: { label: 'Accepted Mystery', badgeClass: 'badge' },
};

export const ENTRY_SORT_OPTIONS: ReadonlyArray<{
  value: UniverseSortOption;
  label: string;
}> = [
  { value: 'updated_desc', label: 'Recently updated' },
  { value: 'updated_asc', label: 'Least recently updated' },
  { value: 'created_desc', label: 'Newest created' },
  { value: 'title_asc', label: 'Title (A → Z)' },
  { value: 'code_asc', label: 'Archive ID (ascending)' },
  { value: 'chronology_asc', label: 'Chronology (earliest first)' },
];

export function isValidEntryCategory(raw: string | null): raw is UniverseEntryCategory {
  return raw !== null && (ENTRY_CATEGORY_ORDER as readonly string[]).includes(raw);
}
