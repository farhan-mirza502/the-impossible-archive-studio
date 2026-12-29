import { Link } from 'react-router-dom';
import { ArrowLeft, FolderArchive } from 'lucide-react';
import { ModuleIcon } from '@/components/ModuleIcon';
import { EmptyState, ErrorState, LoadingState } from '@/components/StateViews';
import { getModuleById, type ModuleId } from '@/domain/modules';
import type { StudioCounts } from '@/storage/adapter';
import { useStudioOverview } from '@/storage/repository';

const COUNT_KEY_BY_MODULE: Partial<Record<ModuleId, keyof StudioCounts>> = {
  ideas: 'ideas',
  bible: 'universeEntries',
  characters: 'characters',
  scripts: 'scripts',
  episodes: 'episodes',
  assets: 'assets',
  prompts: 'prompts',
  publishing: 'publishingRecords',
  analytics: 'analyticsRecords',
};

const NOUN_BY_MODULE: Partial<Record<ModuleId, { singular: string; plural: string }>> = {
  ideas: { singular: 'idea', plural: 'ideas' },
  bible: { singular: 'universe bible entry', plural: 'universe bible entries' },
  characters: { singular: 'character', plural: 'characters' },
  scripts: { singular: 'script', plural: 'scripts' },
  episodes: { singular: 'episode', plural: 'episodes' },
  assets: { singular: 'asset', plural: 'assets' },
  prompts: { singular: 'prompt', plural: 'prompts' },
  publishing: { singular: 'publishing entry', plural: 'publishing entries' },
  analytics: { singular: 'analytics entry', plural: 'analytics entries' },
};

interface ModulePlaceholderPageProps {
  moduleId: ModuleId;
}

export function ModulePlaceholderPage({ moduleId }: ModulePlaceholderPageProps) {
  const mod = getModuleById(moduleId);
  const overview = useStudioOverview();
  const countKey = COUNT_KEY_BY_MODULE[moduleId];
  const recordCount = countKey && overview.data ? overview.data.counts[countKey] : 0;
  const nouns = NOUN_BY_MODULE[moduleId] ?? {
    singular: `${mod.shortLabel.toLowerCase()} record`,
    plural: `${mod.shortLabel.toLowerCase()} records`,
  };
  const countNoun = recordCount === 1 ? nouns.singular : nouns.plural;
  const recordBadge = recordCount === 1 ? '1 local record' : `${recordCount} local records`;

  return (
    <div className="stack-lg">
      <header className="page-header">
        <div className="page-header__top">
          <span className="eyebrow">
            {mod.code} · {mod.plannedStage}
          </span>
          <span className="badge">Schema Ready</span>
        </div>
        <h1 className="display-title">{mod.title}</h1>
        <p className="page-header__desc">{mod.description}</p>
      </header>

      {overview.status === 'loading' ? (
        <LoadingState label={`Checking local ${mod.shortLabel.toLowerCase()} store…`} rows={2} />
      ) : null}

      {overview.status === 'error' ? (
        <ErrorState
          title="Could not verify module store"
          message={overview.error ?? 'Unknown storage error.'}
          onRetry={overview.retry}
        />
      ) : null}

      {overview.status === 'ready' ? (
        <EmptyState
          icon={<ModuleIcon id={moduleId} size={20} />}
          title={
            recordCount === 0
              ? `No ${nouns.plural} yet`
              : `${recordCount} ${countNoun} stored locally`
          }
          description={
            recordCount === 0
              ? `The IndexedDB table and Zod schema for ${mod.title} are initialized in Stage 1. Full creation, editing, revision history, and filtering arrive in ${mod.plannedStage}.`
              : `Your local IndexedDB store already contains ${recordBadge} for ${mod.title}. The list viewer, editor, revision history, and filtering arrive in ${mod.plannedStage}.`
          }
          badges={
            <>
              <span className="archive-id">{recordBadge}</span>
              <span className="archive-id">{mod.plannedStage}</span>
            </>
          }
          actions={
            <Link to="/" className="btn btn--secondary">
              <ArrowLeft size={15} aria-hidden="true" />
              Back to Command Center
            </Link>
          }
        />
      ) : null}

      <section className="panel stack-md" aria-labelledby={`planned-${mod.id}`}>
        <div className="section-header" style={{ marginBottom: 0 }}>
          <h2 id={`planned-${mod.id}`} className="section-heading">
            Planned in {mod.plannedStage}
          </h2>
          <span className="section-header__meta">SCOPE</span>
        </div>
        <ul className="spec-list">
          {mod.capabilities.map((item) => (
            <li key={item}>{item}</li>
          ))}
        </ul>
      </section>

      {mod.driveFolderHint ? (
        <section className="notice-banner" aria-label="Google Drive Phase A folder convention">
          <FolderArchive size={18} className="notice-banner__icon" aria-hidden="true" />
          <div className="stack-sm" style={{ gap: '4px' }}>
            <span className="entry-row__title">Google Drive storage target (Phase A)</span>
            <p className="body-muted">
              Keep heavy media files in Drive rather than GitHub or IndexedDB:
            </p>
            <code className="archive-id" style={{ whiteSpace: 'normal', wordBreak: 'break-all' }}>
              {mod.driveFolderHint}
            </code>
          </div>
        </section>
      ) : null}
    </div>
  );
}
