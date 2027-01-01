import { useEffect, useMemo, useState, type FormEvent } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { AlertTriangle, ArrowLeft, Save } from 'lucide-react';
import { ConfirmDialog } from '@/components/ConfirmDialog';
import { EmptyState, ErrorState, LoadingState } from '@/components/StateViews';
import type { IdeaRecord } from '@/domain/schemas';
import {
  createIdea,
  generateNextIdeaArchiveCode,
  listAllIdeasForCodeGen,
  listIdeaGenres,
  updateIdea,
  validateIdeaDraft,
  type IdeaFieldErrors,
  type IdeaFormInput,
} from '@/storage/ideasService';
import { db } from '@/storage/database';
import {
  IDEA_STATUS_META,
  IDEA_STATUS_ORDER,
  type IdeaStatus,
} from './ideaMeta';

const EMPTY_FORM: IdeaFormInput = {
  archiveCode: '',
  title: '',
  genre: '',
  hook: '',
  premise: '',
  rating: null,
  status: 'spark',
  notes: '',
};

function ideaToForm(idea: IdeaRecord): IdeaFormInput {
  return {
    archiveCode: idea.archiveCode,
    title: idea.title,
    genre: idea.genre,
    hook: idea.hook,
    premise: idea.premise,
    rating: idea.rating,
    status: idea.status,
    notes: idea.notes,
  };
}

function formsEqual(a: IdeaFormInput, b: IdeaFormInput): boolean {
  return (
    a.archiveCode === b.archiveCode &&
    a.title === b.title &&
    a.genre === b.genre &&
    a.hook === b.hook &&
    a.premise === b.premise &&
    a.rating === b.rating &&
    a.status === b.status &&
    a.notes === b.notes
  );
}

interface IdeaEditorPageProps {
  mode: 'create' | 'edit';
}

export function IdeaEditorPage({ mode }: IdeaEditorPageProps) {
  const { id } = useParams();
  const navigate = useNavigate();

  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [existing, setExisting] = useState<IdeaRecord | null>(null);
  const [genreSuggestions, setGenreSuggestions] = useState<string[]>([]);

  const [initialForm, setInitialForm] = useState<IdeaFormInput>(EMPTY_FORM);
  const [form, setForm] = useState<IdeaFormInput>(EMPTY_FORM);
  const [revisionReason, setRevisionReason] = useState('');

  const [fieldErrors, setFieldErrors] = useState<IdeaFieldErrors>({});
  const [submitError, setSubmitError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [discardOpen, setDiscardOpen] = useState(false);

  const loadData = async () => {
    setLoading(true);
    setLoadError(null);
    setSubmitError(null);
    setFieldErrors({});

    try {
      if (typeof indexedDB === 'undefined') {
        throw new Error('IndexedDB is unavailable in this browser environment.');
      }

      const allIdeas = await listAllIdeasForCodeGen(db);
      setGenreSuggestions(listIdeaGenres(allIdeas.filter((r) => r.deletedAt === null)));

      if (mode === 'create') {
        const nextCode = generateNextIdeaArchiveCode(allIdeas);
        const startForm: IdeaFormInput = { ...EMPTY_FORM, archiveCode: nextCode };
        setExisting(null);
        setInitialForm(startForm);
        setForm(startForm);
      } else {
        if (!id) {
          setExisting(null);
        } else {
          const found = await db.ideas.get(id);
          if (!found || found.deletedAt !== null) {
            setExisting(null);
          } else {
            const loaded = ideaToForm(found);
            setExisting(found);
            setInitialForm(loaded);
            setForm(loaded);
          }
        }
      }
    } catch (err) {
      setLoadError(err instanceof Error ? err.message : 'Unable to prepare idea form.');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void loadData();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [mode, id]);

  const isDirty = useMemo(() => !formsEqual(form, initialForm), [form, initialForm]);

  const updateField = <K extends keyof IdeaFormInput>(key: K, value: IdeaFormInput[K]) => {
    setForm((prev) => ({ ...prev, [key]: value }));
    if (fieldErrors[key]) {
      setFieldErrors((prev) => {
        const next = { ...prev };
        delete next[key];
        return next;
      });
    }
    if (submitError) setSubmitError(null);
  };

  const backTarget = mode === 'edit' && existing ? `/ideas/${existing.id}` : '/ideas';

  const handleCancelClick = () => {
    if (saving) return;
    if (isDirty) {
      setDiscardOpen(true);
    } else {
      navigate(backTarget);
    }
  };

  const handleSubmit = async (event: FormEvent) => {
    event.preventDefault();
    if (saving) return;

    const now = new Date().toISOString();
    const previewMeta = existing
      ? {
          id: existing.id,
          createdAt: existing.createdAt,
          updatedAt: now,
          deletedAt: existing.deletedAt,
          revision: existing.revision,
        }
      : {
          id: 'preview-validation-id',
          createdAt: now,
          updatedAt: now,
          deletedAt: null,
          revision: 1,
        };

    const validated = validateIdeaDraft(form, previewMeta);
    if (!validated.ok) {
      setFieldErrors(validated.fieldErrors);
      setSubmitError(validated.message);
      return;
    }

    setSaving(true);
    setFieldErrors({});
    setSubmitError(null);

    try {
      if (mode === 'create') {
        const res = await createIdea(form);
        navigate(`/ideas/${res.record.id}`, {
          replace: true,
          state: { flash: `Created "${res.record.title}" (${res.record.archiveCode}).` },
        });
      } else if (existing) {
        const res = await updateIdea(existing, form, { reason: revisionReason });
        navigate(`/ideas/${res.record.id}`, {
          replace: true,
          state: {
            flash: res.snapshotCreated
              ? `Saved revision ${res.record.revision}. Previous version preserved in Revision History.`
              : 'No content changes detected — existing revision kept unchanged.',
          },
        });
      }
    } catch (err) {
      setSubmitError(
        err instanceof Error ? err.message : 'Unable to save this idea to IndexedDB.',
      );
      setSaving(false);
    }
  };

  return (
    <div className="stack-lg">
      <header className="page-header">
        <div className="page-header__top">
          <button
            type="button"
            className="inline-link"
            style={{ minHeight: 'auto' }}
            onClick={handleCancelClick}
          >
            <ArrowLeft size={14} aria-hidden="true" />
            {mode === 'edit' ? 'Idea Details' : 'Idea Vault'}
          </button>
          <span className="badge badge--brass">
            {mode === 'edit' && existing ? existing.archiveCode : 'New Entry'}
          </span>
        </div>
        <h1 className="display-title">
          {mode === 'edit' ? 'Edit Idea' : 'Capture New Idea'}
        </h1>
        <p className="page-header__desc">
          {mode === 'edit'
            ? 'Updates save atomically through the Stage 2 mutation layer and record a revision snapshot of the previous version.'
            : 'Validated against the archive Zod schema and saved directly to your local IndexedDB Idea Vault.'}
        </p>
      </header>

      {loading ? <LoadingState label="Preparing idea editor…" rows={4} /> : null}

      {!loading && loadError ? (
        <ErrorState
          title="Could not open editor"
          message={loadError}
          onRetry={() => void loadData()}
        />
      ) : null}

      {!loading && !loadError && mode === 'edit' && !existing ? (
        <EmptyState
          icon={<AlertTriangle size={20} strokeWidth={1.6} />}
          title="Idea not available for editing"
          description="This concept does not exist or is currently in Trash. Restore it from Trash before editing."
          actions={
            <>
              <Link to="/ideas" className="btn btn--primary">
                Back to Idea Vault
              </Link>
              <Link to="/system/trash" className="btn btn--secondary">
                Open Trash
              </Link>
            </>
          }
        />
      ) : null}

      {!loading && !loadError && (mode === 'create' || existing) ? (
        <form className="panel stack-md" onSubmit={handleSubmit} noValidate>
          {submitError ? (
            <div className="notice-banner notice-banner--error" role="alert">
              <AlertTriangle size={16} className="notice-banner__icon" aria-hidden="true" />
              <p className="body-muted" style={{ color: '#E7E0D3' }}>
                {submitError}
              </p>
            </div>
          ) : null}

          <div className="form-grid-2">
            <div className="form-field">
              <label htmlFor="idea-archive-code" className="meta-label">
                Archive ID *
              </label>
              <input
                id="idea-archive-code"
                type="text"
                className={`form-input font-mono${fieldErrors.archiveCode ? ' form-input--error' : ''}`}
                value={form.archiveCode}
                onChange={(e) => updateField('archiveCode', e.target.value)}
                placeholder="IDEA-001"
                autoComplete="off"
                autoCapitalize="characters"
                spellCheck={false}
                required
                aria-invalid={!!fieldErrors.archiveCode}
                aria-describedby={fieldErrors.archiveCode ? 'err-archive-code' : undefined}
                disabled={saving}
              />
              {fieldErrors.archiveCode ? (
                <span id="err-archive-code" className="form-field__error">
                  {fieldErrors.archiveCode}
                </span>
              ) : (
                <span className="form-field__hint">Unique active code (e.g., IDEA-001).</span>
              )}
            </div>

            <div className="form-field">
              <label htmlFor="idea-status" className="meta-label">
                Status
              </label>
              <select
                id="idea-status"
                className={`form-select${fieldErrors.status ? ' form-select--error' : ''}`}
                value={form.status}
                onChange={(e) => updateField('status', e.target.value as IdeaStatus)}
                aria-invalid={!!fieldErrors.status}
                disabled={saving}
              >
                {IDEA_STATUS_ORDER.map((status) => (
                  <option key={status} value={status}>
                    {IDEA_STATUS_META[status].label}
                  </option>
                ))}
              </select>
              <span className="form-field__hint">
                {IDEA_STATUS_META[form.status].description}
              </span>
            </div>
          </div>

          <div className="form-field">
            <div className="form-field__head">
              <label htmlFor="idea-title" className="meta-label">
                Title *
              </label>
              <span className="form-field__hint font-mono">{form.title.length}/160</span>
            </div>
            <input
              id="idea-title"
              type="text"
              className={`form-input${fieldErrors.title ? ' form-input--error' : ''}`}
              value={form.title}
              onChange={(e) => updateField('title', e.target.value)}
              placeholder="e.g., The Clockmaker's Seventh Ledger"
              maxLength={160}
              required
              aria-invalid={!!fieldErrors.title}
              aria-describedby={fieldErrors.title ? 'err-title' : undefined}
              disabled={saving}
            />
            {fieldErrors.title ? (
              <span id="err-title" className="form-field__error">
                {fieldErrors.title}
              </span>
            ) : null}
          </div>

          <div className="form-grid-2">
            <div className="form-field">
              <div className="form-field__head">
                <label htmlFor="idea-genre" className="meta-label">
                  Genre
                </label>
                <span className="form-field__hint font-mono">{form.genre.length}/60</span>
              </div>
              <input
                id="idea-genre"
                type="text"
                list="idea-genre-suggestions"
                className={`form-input${fieldErrors.genre ? ' form-input--error' : ''}`}
                value={form.genre}
                onChange={(e) => updateField('genre', e.target.value)}
                placeholder="e.g., Cosmic Horror, Mystery"
                maxLength={60}
                aria-invalid={!!fieldErrors.genre}
                aria-describedby={fieldErrors.genre ? 'err-genre' : undefined}
                disabled={saving}
              />
              {genreSuggestions.length > 0 ? (
                <datalist id="idea-genre-suggestions">
                  {genreSuggestions.map((g) => (
                    <option key={g} value={g} />
                  ))}
                </datalist>
              ) : null}
              {fieldErrors.genre ? (
                <span id="err-genre" className="form-field__error">
                  {fieldErrors.genre}
                </span>
              ) : null}
            </div>

            <div className="form-field">
              <span className="meta-label" id="idea-rating-label">
                Rating (1–5)
              </span>
              <div className="rating-group" role="group" aria-labelledby="idea-rating-label">
                {[1, 2, 3, 4, 5].map((value) => {
                  const active = form.rating === value;
                  return (
                    <button
                      key={value}
                      type="button"
                      className={`rating-btn${active ? ' rating-btn--active' : ''}`}
                      aria-pressed={active}
                      onClick={() => updateField('rating', active ? null : value)}
                      disabled={saving}
                    >
                      {value}
                    </button>
                  );
                })}
                {form.rating !== null ? (
                  <button
                    type="button"
                    className="rating-btn rating-btn--clear"
                    onClick={() => updateField('rating', null)}
                    disabled={saving}
                  >
                    Clear
                  </button>
                ) : null}
              </div>
              {fieldErrors.rating ? (
                <span className="form-field__error">{fieldErrors.rating}</span>
              ) : null}
            </div>
          </div>

          <div className="form-field">
            <div className="form-field__head">
              <label htmlFor="idea-hook" className="meta-label">
                Hook
              </label>
              <span className="form-field__hint font-mono">{form.hook.length}/400</span>
            </div>
            <textarea
              id="idea-hook"
              className={`form-textarea${fieldErrors.hook ? ' form-textarea--error' : ''}`}
              style={{ minHeight: '92px' }}
              value={form.hook}
              onChange={(e) => updateField('hook', e.target.value)}
              placeholder="The arresting opening line or central paradox…"
              maxLength={400}
              aria-invalid={!!fieldErrors.hook}
              aria-describedby={fieldErrors.hook ? 'err-hook' : undefined}
              disabled={saving}
            />
            {fieldErrors.hook ? (
              <span id="err-hook" className="form-field__error">
                {fieldErrors.hook}
              </span>
            ) : null}
          </div>

          <div className="form-field">
            <label htmlFor="idea-premise" className="meta-label">
              Premise
            </label>
            <textarea
              id="idea-premise"
              className="form-textarea"
              style={{ minHeight: '132px' }}
              value={form.premise}
              onChange={(e) => updateField('premise', e.target.value)}
              placeholder="Expand the story premise, stakes, and mystery…"
              disabled={saving}
            />
          </div>

          <div className="form-field">
            <label htmlFor="idea-notes" className="meta-label">
              Development Notes
            </label>
            <textarea
              id="idea-notes"
              className="form-textarea"
              style={{ minHeight: '108px' }}
              value={form.notes}
              onChange={(e) => updateField('notes', e.target.value)}
              placeholder="Tone references, visual thoughts, research leads…"
              disabled={saving}
            />
          </div>

          {mode === 'edit' ? (
            <div className="form-field">
              <label htmlFor="idea-revision-reason" className="meta-label">
                Revision Note (optional)
              </label>
              <input
                id="idea-revision-reason"
                type="text"
                className="form-input"
                value={revisionReason}
                onChange={(e) => setRevisionReason(e.target.value)}
                placeholder="e.g., Tightened hook for Shorts opening"
                maxLength={140}
                disabled={saving}
              />
            </div>
          ) : null}

          <div className="sticky-form-actions">
            <button
              type="button"
              className="btn btn--ghost"
              onClick={handleCancelClick}
              disabled={saving}
            >
              Cancel
            </button>
            <button
              id="btn-save-idea"
              type="submit"
              className="btn btn--primary"
              disabled={saving}
            >
              <Save size={16} aria-hidden="true" />
              {saving
                ? 'Saving…'
                : mode === 'edit'
                  ? 'Save Changes'
                  : 'Save Idea'}
            </button>
          </div>
        </form>
      ) : null}

      <ConfirmDialog
        open={discardOpen}
        title="Discard unsaved changes?"
        description="Your edits to this idea have not been saved to IndexedDB yet."
        confirmLabel="Discard changes"
        variant="danger"
        onCancel={() => setDiscardOpen(false)}
        onConfirm={() => {
          setDiscardOpen(false);
          navigate(backTarget);
        }}
      />
    </div>
  );
}
