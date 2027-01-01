export type ModuleId =
  | 'command'
  | 'ideas'
  | 'bible'
  | 'characters'
  | 'scripts'
  | 'episodes'
  | 'assets'
  | 'prompts'
  | 'publishing'
  | 'analytics'
  | 'system';

export interface StudioModuleDefinition {
  id: ModuleId;
  code: string;
  route: string;
  title: string;
  shortLabel: string;
  description: string;
  plannedStage: string;
  implementedInStage1: boolean;
  navPlacement: 'bottom' | 'drawer';
  capabilities: readonly string[];
  driveFolderHint?: string;
}

export const STUDIO_MODULES: readonly StudioModuleDefinition[] = [
  {
    id: 'command',
    code: 'MOD-01',
    route: '/',
    title: 'Command Center',
    shortLabel: 'Command',
    description:
      'Production overview, real local record counts, workflow status across all eleven stages, storage health, and next actions.',
    plannedStage: 'Stage 1 — Active',
    implementedInStage1: true,
    navPlacement: 'bottom',
    capabilities: [
      'Real-time IndexedDB record counts',
      '11-stage workflow overview',
      'Pending approvals tracker',
      'Local storage & backup health',
    ],
  },
  {
    id: 'ideas',
    code: 'MOD-02',
    route: '/ideas',
    title: 'Idea Vault',
    shortLabel: 'Ideas',
    description:
      'Capture story concepts, titles, genres, hooks, premises, ratings, and development statuses before committing to production.',
    plannedStage: 'Stage 3 — Active',
    implementedInStage1: true,
    navPlacement: 'bottom',
    capabilities: [
      'Concept cards with hook, premise, and notes capture',
      'Search, genre, rating, and development status filters',
      'Promotion status tracking (Script/Episode creation in Stage 4)',
      'Revision snapshots and soft-delete Trash recovery',
    ],
  },
  {
    id: 'episodes',
    code: 'MOD-06',
    route: '/episodes',
    title: 'Episode Production',
    shortLabel: 'Episodes',
    description:
      'Guide every episode from initial idea through final analytics across the 11-stage production pipeline.',
    plannedStage: 'Stage 4',
    implementedInStage1: false,
    navPlacement: 'bottom',
    capabilities: [
      '11-stage workflow state transitions with approval gates',
      'Scene breakdowns and shot lists',
      'Linked image prompts, Drive assets, and narration status',
      'Editing and Quality Control sign-off checklists',
    ],
    driveFolderHint: '/THE_IMPOSSIBLE_ARCHIVE/02_EPISODES/EP-XXX/',
  },
  {
    id: 'scripts',
    code: 'MOD-05',
    route: '/scripts',
    title: 'Script Room',
    shortLabel: 'Scripts',
    description:
      'Store episode scripts, revision drafts, narration notes, editorial feedback, and formal approval status.',
    plannedStage: 'Stage 4',
    implementedInStage1: false,
    navPlacement: 'bottom',
    capabilities: [
      'Distraction-free mobile reading & editing mode',
      'Automatic version history on every saved revision',
      'Narration block separation and timing estimates',
      'Editorial feedback log and approval tracking',
    ],
    driveFolderHint: '/THE_IMPOSSIBLE_ARCHIVE/02_EPISODES/EP-XXX/01_SCRIPTS/',
  },
  {
    id: 'bible',
    code: 'MOD-03',
    route: '/bible',
    title: 'Universe Bible',
    shortLabel: 'Bible',
    description:
      'Preserve established canon, universe laws, timelines, recurring symbols, and approved mythology.',
    plannedStage: 'Stage 3',
    implementedInStage1: false,
    navPlacement: 'drawer',
    capabilities: [
      'Categorized canon rules, timelines, and recurring symbols',
      'Approved vs. proposed mythology flags',
      'Revision history protecting canon continuity',
      'Fast reference search on mobile during writing',
    ],
  },
  {
    id: 'characters',
    code: 'MOD-04',
    route: '/characters',
    title: 'Character Database',
    shortLabel: 'Characters',
    description:
      'Maintain character descriptions, Drive-linked reference sheets, visual consistency rules, and relationships.',
    plannedStage: 'Stage 3',
    implementedInStage1: false,
    navPlacement: 'drawer',
    capabilities: [
      'Visual consistency rules & locked appearance notes',
      'Google Drive reference sheet links (Phase A)',
      'Character-to-character relationship mapping',
      'Linked appearances across episodes and scripts',
    ],
    driveFolderHint: '/THE_IMPOSSIBLE_ARCHIVE/03_CHARACTERS/',
  },
  {
    id: 'assets',
    code: 'MOD-07',
    route: '/assets',
    title: 'Asset Library',
    shortLabel: 'Assets',
    description:
      'Catalog images, audio, video, reference sheets, and production files stored in Google Drive (Phase A link metadata only).',
    plannedStage: 'Stage 5',
    implementedInStage1: false,
    navPlacement: 'drawer',
    capabilities: [
      'Google Drive URL validation & automatic file ID extraction',
      'Zero heavy media stored in GitHub or IndexedDB',
      'One-tap Open in Google Drive Android app links',
      'Standardized folder-path templates by episode & type',
    ],
    driveFolderHint: '/THE_IMPOSSIBLE_ARCHIVE/04_ASSETS/',
  },
  {
    id: 'prompts',
    code: 'MOD-08',
    route: '/prompts',
    title: 'Prompt Library',
    shortLabel: 'Prompts',
    description:
      'Archive reusable image-generation, character-consistency, environment, and motion prompts with fast mobile copy.',
    plannedStage: 'Stage 5',
    implementedInStage1: false,
    navPlacement: 'drawer',
    capabilities: [
      'Categories: Image, Character Consistency, Environment, Motion',
      'Structured variable placeholders (e.g., {{CHARACTER}}, {{LIGHTING}})',
      'One-tap clipboard copy for mobile workflows',
      'Version history for tuned prompts',
    ],
  },
  {
    id: 'publishing',
    code: 'MOD-09',
    route: '/publishing',
    title: 'Publishing Manager',
    shortLabel: 'Publishing',
    description:
      'Coordinate titles, descriptions, upload status, and release dates across YouTube, Instagram, and Facebook.',
    plannedStage: 'Stage 6',
    implementedInStage1: false,
    navPlacement: 'drawer',
    capabilities: [
      'Platform-specific metadata for YouTube, Instagram, Facebook',
      'Draft / Scheduled / Uploaded / Live status tracking',
      'One-tap copy for titles, descriptions, and tags',
      'Release calendar & checklist',
    ],
  },
  {
    id: 'analytics',
    code: 'MOD-10',
    route: '/analytics',
    title: 'Analytics',
    shortLabel: 'Analytics',
    description:
      'Record views, average view duration, viewed-versus-swiped data, retention notes, subscribers gained, and comments.',
    plannedStage: 'Stage 6',
    implementedInStage1: false,
    navPlacement: 'drawer',
    capabilities: [
      'Manual metric entry & optional CSV import (no paid APIs)',
      'Viewed vs. swiped and retention comparisons',
      'Subscribers gained & comment volume per episode',
      'Editorial charts rendered cleanly in brand palette',
    ],
  },
  {
    id: 'system',
    code: 'SYS-01',
    route: '/system',
    title: 'Data, Backups & Recovery',
    shortLabel: 'System',
    description:
      'SHA-256 verified JSON backup export, validate-first safe import, revision history restoration, Trash recovery, and storage health.',
    plannedStage: 'Stage 2 — Active',
    implementedInStage1: true,
    navPlacement: 'drawer',
    capabilities: [
      'Complete 12-store SHA-256 verified JSON backup export',
      'Zero-write import validation, preview & conflict detection',
      'Revision history timeline, vertical diff & safe restore',
      'Soft-delete Trash recovery & confirmed permanent deletion',
    ],
    driveFolderHint: '/THE_IMPOSSIBLE_ARCHIVE/00_BACKUPS/',
  },
];

export function getModuleById(id: ModuleId): StudioModuleDefinition {
  const found = STUDIO_MODULES.find((mod) => mod.id === id);
  if (!found) {
    throw new Error(`Unknown studio module id: ${id}`);
  }
  return found;
}

export const DRAWER_MODULES: readonly StudioModuleDefinition[] = STUDIO_MODULES.filter(
  (mod) => mod.navPlacement === 'drawer',
);
